// Render: load the built harness in headless Chromium, then report what was drawn.
//
// - The network is blocked: only local files load, so a render never depends on a CDN.
// - Style provenance comes from the Chrome DevTools Protocol (CSS.getMatchedStylesForNode),
//   which shows the declaration that set a value — `var(--token)` or a literal.
//   getComputedStyle cannot tell those apart.

import { platform, release } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import type { RenderParams, RenderResult, RenderedElement, StyleFact } from "@tulpar/core";
import { classify } from "./css.ts";
import { FRAME_ID, IMPL_SOURCE_URL, type RenderConfig } from "./harness.ts";
import { measureStates } from "./states.ts";
import { auditA11y } from "./a11y.ts";

/** The only framework-specific parts of rendering. */
export interface FrameworkHooks {
  /** Wait until the framework has finished rendering the frame. Returns warnings. */
  settle(page: Page, frameId: string): Promise<string[]>;
  /** For each tagged element (by Figma id): the component it is, as the index names it, and whether it loaded. */
  identify(page: Page): Promise<Record<string, { component: string; defined: boolean }>>;
}

let browser: Browser | undefined;

export async function closeBrowser(): Promise<void> {
  await browser?.close();
  browser = undefined;
}

export async function render(params: RenderParams, config: RenderConfig, prefix: string, framework: FrameworkHooks): Promise<RenderResult> {
  const entry = params.entry ?? "implementation";
  browser ??= await chromium.launch();
  const context = await browser.newContext({ viewport: { width: Math.ceil(params.width), height: Math.ceil(params.height) }, deviceScaleFactor: params.scale });
  const warnings: string[] = [];
  try {
    const blocked = new Set<string>();
    // Readable files: the project's own folder, and the package folders (node_modules) above it, where workspaces keep
    // shared packages such as fonts. Never the server's data, caches or anything else on disk.
    const projectRoot = resolve(params.root).toLowerCase();
    const readable = [projectRoot];
    for (let d = dirname(projectRoot); d !== dirname(d); d = dirname(d)) readable.push(join(d, "node_modules"));
    readable.push(join(dirname(projectRoot) === projectRoot ? projectRoot : parse(projectRoot).root, "node_modules"));
    const insideProject = (url: string) => {
      try {
        const path = resolve(fileURLToPath(url)).toLowerCase();
        return readable.some((r) => path === r || path.startsWith(r + sep));
      } catch {
        return false;
      }
    };
    // A page that cannot load from a file (WebAssembly) is served on localhost by its adapter: only that origin is open.
    const served = /^http:\/\/127\.0\.0\.1:\d+\//.exec(params.artifact)?.[0];
    await context.route("**/*", (route) => {
      const url = route.request().url();
      // Files only from the project (its build, its packages): never the server's own data or anything else on disk.
      if (url.startsWith("file:") && insideProject(url)) return route.continue();
      if (url.startsWith("data:") || (served && url.startsWith(served))) return route.continue();
      blocked.add(new URL(url).host);
      return route.abort();
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const cdp = await context.newCDPSession(page);
    const implSheets = new Set<string>();
    cdp.on("CSS.styleSheetAdded", ({ header }) => {
      if (header.sourceURL === IMPL_SOURCE_URL) implSheets.add(header.styleSheetId);
    });
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");

    await page.goto(served ? params.artifact : pathToFileURL(params.artifact).href, { waitUntil: "load" });
    // The design's typefaces, fetched by Tulpar: the code may load them from the web, which is blocked here.
    if (params.fontFaces) await page.addStyleTag({ content: params.fontFaces });
    // An app always renders inside a theme; without one, theme variables are undefined.
    // Use the requested theme, else the first configured one.
    const themeName = params.theme ?? Object.keys(config.themes ?? {})[0];
    let themeClass = themeName ? config.themes?.[themeName] : undefined;
    if (params.theme && !themeClass) {
      themeClass = Object.values(config.themes ?? {})[0];
      warnings.push(`Theme "${params.theme}" has no class configured; rendered with the default theme.`);
    }

    // The library's root class (Radix's <Theme> adds "radix-themes") and the theme class, as an app has them.
    const frameClasses = [config.rootClass, themeClass].filter((c): c is string => !!c && /^[\w-]+$/.test(c));
    // A page drawn from a server (Vaadin) adds the frame after it loads.
    await page.waitForSelector(`#${FRAME_ID}`, { state: "attached", timeout: 60_000 });
    await page.evaluate(({ frameId, frameClasses }) => document.getElementById(frameId)!.classList.add(...frameClasses), { frameId: FRAME_ID, frameClasses });
    // A framework that failed to start (Angular's bootstrap rejected) is a crash like a page error.
    const startup = await framework.settle(page, FRAME_ID);
    warnings.push(...startup);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    if (blocked.size) warnings.push(`Blocked network requests to: ${[...blocked].join(", ")}`);
    for (const e of errors) warnings.push(`Page error: ${e}`);

    const identity = await framework.identify(page);
    const measured = await page.evaluate((frameId) => {
      const frame = document.getElementById(frameId)!.getBoundingClientRect();
      // The composed tree: shadow roots and slotted content, as the page draws it.
      const childrenOf = (n: Node): Node[] => {
        if (n instanceof HTMLSlotElement) {
          const assigned = n.assignedNodes({ flatten: true });
          return assigned.length ? assigned : [...n.childNodes];
        }
        if (n instanceof Element && n.shadowRoot) return [...n.shadowRoot.childNodes];
        return [...n.childNodes];
      };
      const SKIP = new Set(["style", "script", "template", "link", "meta"]);
      // Invisible characters libraries draw for layout (MUI's outlined input holds a zero-width space).
      const ZERO_WIDTH = /[​-‍﻿]/g;
      const visible = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      // What is drawn inside an element: its text, and descendants that paint a background, a border,
      // an image or a form control. A block-level host can be wider than what it draws (a checkbox and its label).
      // Fields measured from their wrapper (see fieldOf): their labels are theirs, not their container's text.
      const fields = new Set<Element>();
      const drawn = (host: Element, self: Element = host) => {
        const text: string[] = [];
        // Text present in the DOM but not drawn (screen-reader-only, fully transparent): innerText still has it.
        const hidden: string[] = [];
        let box: { l: number; t: number; r: number; b: number } | undefined;
        const add = (r: DOMRect) => {
          if (r.width <= 0 || r.height <= 0) return;
          box = box ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom };
        };
        let budget = 3000;
        // Text inside an element tagged with its own Figma id belongs to that element, not to its container (a
        // card's title is the card's text; the fields in it are checked on their own). Its box still counts.
        const visit = (n: Node, own = true) => {
          if (--budget < 0) return;
          if (n.nodeType === Node.TEXT_NODE) {
            const s = n.textContent ?? "";
            if (!s.trim()) return;
            if (own) text.push(s);
            const range = document.createRange();
            range.selectNodeContents(n);
            add(range.getBoundingClientRect());
            return;
          }
          if (!(n instanceof Element) || SKIP.has(n.localName)) return;
          // Slots and other "display: contents" elements have no box, so checkVisibility() calls them
          // hidden; their content is visible all the same.
          const contents = n instanceof HTMLSlotElement || getComputedStyle(n).display === "contents";
          if (!contents && !visible(n)) return;
          // Text for screen readers only (.sr-only, assistive text): clipped to nothing or a 1 px box. Not drawn.
          if (!contents && n !== host) {
            const cs = getComputedStyle(n);
            const r = n.getBoundingClientRect();
            if (/rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip) || cs.clipPath === "inset(50%)" || cs.opacity === "0" || (cs.position === "absolute" && r.width <= 1 && r.height <= 1)) {
              const s = (n.textContent ?? "").replace(/\s+/g, " ").trim();
              if (s) hidden.push(s);
              return;
            }
          }
          if (n !== host) {
            const cs = getComputedStyle(n);
            const paints = !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) || ["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs[`border${s}Width` as "borderTopWidth"]) > 0 && cs[`border${s}Style` as "borderTopStyle"] !== "none") || /^(img|svg|canvas|video|input|textarea|select)$/.test(n.localName);
            if (paints) add(n.getBoundingClientRect());
          }
          // What CSS draws in ::before and ::after (a checkbox's square, a radio's dot, an icon) has no element of
          // its own: measured from its computed position and size, or a checkbox would count as its label alone.
          if (!contents) {
            const r = n.getBoundingClientRect();
            const cs = getComputedStyle(n);
            for (const which of ["::before", "::after"]) {
              const p = getComputedStyle(n, which);
              if (p.content === "none" || p.content === "normal" || p.display === "none" || p.visibility === "hidden" || p.opacity === "0") continue;
              const border = (s: string) => (p[`border${s}Style` as "borderTopStyle"] !== "none" ? parseFloat(p[`border${s}Width` as "borderTopWidth"]) || 0 : 0);
              const paintsP = !/rgba\(0, 0, 0, 0\)|transparent/.test(p.backgroundColor) || p.backgroundImage !== "none" || ["Top", "Right", "Bottom", "Left"].some((s) => border(s) > 0);
              if (!paintsP) continue;
              // Computed width and height are the content box unless border-box.
              const extra = (a: string, b: string) => (p.boxSizing === "border-box" ? 0 : (parseFloat(p[`padding${a}` as "paddingTop"]) || 0) + (parseFloat(p[`padding${b}` as "paddingTop"]) || 0) + border(a) + border(b));
              const w = (parseFloat(p.width) || 0) + extra("Left", "Right");
              const h = (parseFloat(p.height) || 0) + extra("Top", "Bottom");
              if (!(w > 0 && h > 0)) continue;
              const placed = p.position === "absolute" || p.position === "fixed";
              const x = r.left + (placed ? (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(p.left) || 0) : (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0));
              const y = r.top + (placed ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(p.top) || 0) : (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0));
              add(new DOMRect(x, y, w, h));
            }
          }
          if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement) {
            // A checkbox's or radio's value ("on") is form data, never drawn.
            if (n instanceof HTMLInputElement && /^(checkbox|radio|hidden|range|color|file)$/.test(n.type)) return;
            const value = n.value ? (n.type === "password" ? "•".repeat(n.value.length) : n.value) : n.placeholder;
            if (value && own) text.push(value);
            return;
          }
          const tagged = n !== host && n !== self && ((n instanceof HTMLElement && !!n.dataset.figmaId) || fields.has(n));
          for (const c of childrenOf(n)) visit(c, own && !tagged);
        };
        visit(host);
        return { text: text.join(" ").replace(ZERO_WIDTH, "").replace(/\s+/g, " ").trim(), box, hidden };
      };
      // A form field's component can hand the id to its input (Carbon's TextInput and Checkbox pass extra props to the
      // <input>, not the field): the design's field is the label and the input together, so it is measured from the
      // nearest element holding both and no other tagged element. A checkbox's input is often hidden; its label draws.
      // Fluent UI's fields are custom elements (<fluent-text-input>) whose label is a sibling in a <fluent-field>, tied
      // by for= and aria-labelledby: the labels are found by any of those, and only ones outside the element count.
      const labelsOf = (el: HTMLElement): Element[] => {
        const found = new Set<Element>([...((el as HTMLInputElement).labels ?? [])]);
        if (el.id) for (const l of document.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`)) found.add(l);
        for (const id of (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)) {
          const l = document.getElementById(id);
          if (l) found.add(l);
        }
        return [...found].filter((l) => !el.contains(l) && !!(l.textContent ?? "").trim());
      };
      const fieldOf = (el: HTMLElement): HTMLElement => {
        const labels = labelsOf(el);
        if (!labels.length) return el;
        for (let a = el.parentElement; a && a.id !== frameId && !a.dataset.figmaId; a = a.parentElement) {
          if (a.querySelectorAll("[data-figma-id]").length > 1) return el;
          if (labels.every((l) => a!.contains(l))) return a;
        }
        return el;
      };
      const tags = [...document.querySelectorAll<HTMLElement>("[data-figma-id]")];
      for (const tag of tags) {
        const f = fieldOf(tag);
        if (f !== tag) fields.add(f);
      }
      return tags.map((tag) => {
        const el = fieldOf(tag);
        const r = el.getBoundingClientRect();
        // Light-DOM text first; a component that draws its text in its shadow root (a label or
        // placeholder set by attribute) is read through it.
        const d = drawn(el, tag);
        // A container of tagged elements: innerText would hold their text too, so only its own drawn text counts.
        const nested = [...el.querySelectorAll("[data-figma-id]")].some((x) => x !== tag);
        let inner = nested ? "" : (el.innerText || el.textContent || "").replace(ZERO_WIDTH, "").replace(/\s+/g, " ").trim();
        for (const h of d.hidden) inner = inner.replace(h, " ").replace(/\s+/g, " ").trim();
        return {
          figmaId: tag.dataset.figmaId!,
          tag: tag.localName,
          box: { x: r.x - frame.x, y: r.y - frame.y, width: r.width, height: r.height },
          ...(d.box && { drawnBox: { x: d.box.l - frame.x, y: d.box.t - frame.y, width: d.box.r - d.box.l, height: d.box.b - d.box.t } }),
          // The composed text includes slotted light-DOM text, so it is used when it is the fuller reading.
          // The drawn reading adds what innerText leaves out (an input's placeholder or value), so it
          // wins when it contains the plain text; it also covers text drawn inside shadow roots.
          text: d.text.includes(inner) && d.text.length > inner.length ? d.text : inner || d.text,
          visible: visible(el) && r.width > 0 && r.height > 0,
        };
      });
    }, FRAME_ID);
    // One element per id: when several carry it (a hidden input copying a component's attributes),
    // the visible one with the largest box stands for it.
    const best = new Map<string, (typeof measured)[number]>();
    for (const m of measured) {
      const prev = best.get(m.figmaId);
      const area = (x: typeof m) => (x.visible ? 1 : 0) * 1e9 + x.box.width * x.box.height;
      if (!prev || area(m) > area(prev)) best.set(m.figmaId, m);
    }
    // A page that threw and drew nothing tagged did not render: saying "rendered" would let a blank
    // page pass the pixel check against a mostly white design.
    const crashes = [...startup, ...errors];
    if (!measured.some((m) => m.visible) && crashes.length) {
      return { status: "failed", reason: `The component drew nothing the design tags: ${crashes[0]}` };
    }
    const facts = [...best.values()].map(({ tag, ...m }) => ({ ...m, ...(identity[m.figmaId] ?? { component: tag, defined: true }) }));

    const styles = await styleFacts(cdp, implSheets, prefix, entry);
    const elements: RenderedElement[] = facts.map((f) => ({ ...f, styles: styles.get(f.figmaId)?.facts ?? [], fonts: styles.get(f.figmaId)?.fonts ?? [] }));
    await markUndefinedTokens(page, elements);
    // Fonts the project requires but that drew none of the tagged text: text metrics are then untrustworthy.
    const used = new Set(elements.flatMap((e) => e.fonts));
    const missing = (config.fonts ?? []).filter((f) => !used.has(f) && (!params.designFamilies || params.designFamilies.includes(f)));
    if (missing.length && elements.some((e) => e.text)) warnings.push(`Required fonts drew no text: ${missing.join(", ")} (used: ${[...used].join(", ") || "none"}). Text sizes are untrustworthy.`);
    const png = (await page.locator(`#${FRAME_ID}`).screenshot({ type: "png" })).toString("base64");
    // Accessibility, on the page as rendered, before the states below change it.
    const a11y = await auditA11y(page, FRAME_ID).catch((err: Error) => {
      warnings.push(`The accessibility audit could not run: ${err.message.split("\n")[0]}`);
      return undefined;
    });
    // Last: hovering, pressing and focusing changes the page.
    const states = await measureStates(page, FRAME_ID).catch((err: Error) => {
      warnings.push(`Interaction states could not be rendered: ${err.message.split("\n")[0]}`);
      return undefined;
    });
    return { status: "ok", png, elements, ...(states && { states }), ...(a11y && { a11y }), renderer: { name: "chromium", version: browser.version(), os: `${platform()} ${release()}` }, warnings };
  } catch (err) {
    return { status: "failed", reason: err instanceof Error ? err.message : String(err) };
  } finally {
    await context.close();
  }
}

/**
 * Ask the browser whether each variable a token fact uses is defined on its element.
 * An undefined variable (a misspelt or invented token) silently falls back or drops the
 * declaration; the render is the ground truth, including variables outside the token files.
 */
async function markUndefinedTokens(page: Page, elements: RenderedElement[]): Promise<void> {
  const queries = elements.flatMap((e) =>
    e.styles.filter((s) => s.source === "token").map((s) => ({ figmaId: e.figmaId, vars: [...s.written.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]!) })),
  );
  if (!queries.length) return;
  const answers = await page.evaluate((qs) => {
    return qs.map((q) => {
      const el = document.querySelector(`[data-figma-id="${CSS.escape(q.figmaId)}"]`);
      if (!el) return true;
      const style = getComputedStyle(el);
      // Tailwind's own --tw-* variables are unset until a utility sets them, by design.
      return q.vars.filter((v) => !v.startsWith("--tw-")).every((v) => style.getPropertyValue(v).trim() !== "");
    });
  }, queries);
  let i = 0;
  for (const e of elements) for (const s of e.styles) if (s.source === "token") s.defined = answers[i++]!;
}

interface CssProperty {
  name: string;
  value: string;
  implicit?: boolean;
  disabled?: boolean;
  parsedOk?: boolean;
  range?: { startLine: number };
}

/**
 * Font families the renderer actually used to draw an element's text. Chrome reports
 * fonts per text node, so this gathers every text node below the element, including
 * inside shadow roots.
 */
async function fontsDrawing(cdp: CDPSession, nodeId: number): Promise<string[]> {
  const { node } = await cdp.send("DOM.describeNode", { nodeId, depth: -1, pierce: true });
  const backendNodeIds: number[] = [];
  const walk = (n: typeof node) => {
    if (n.nodeType === 3 && n.nodeValue.trim()) backendNodeIds.push(n.backendNodeId);
    for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c);
  };
  walk(node);
  if (!backendNodeIds.length) return [];
  const { nodeIds } = await cdp.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds });
  const families = new Set<string>();
  for (const id of nodeIds) {
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: id }).catch(() => ({ fonts: [] }));
    for (const f of fonts) if (f.glyphCount > 0) families.add(f.familyName);
  }
  return [...families];
}

/** For each tagged element: the declarations the implementation's own code applies to it. */
async function styleFacts(cdp: CDPSession, implSheets: Set<string>, prefix: string, entry: string): Promise<Map<string, { facts: StyleFact[]; fonts: string[] }>> {
  const out = new Map<string, { facts: StyleFact[]; fonts: string[] }>();
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-figma-id]" });
  for (const nodeId of nodeIds) {
    const { attributes } = await cdp.send("DOM.getAttributes", { nodeId });
    const figmaId = attributes[attributes.indexOf("data-figma-id") + 1]!;
    const matched = await cdp.send("CSS.getMatchedStylesForNode", { nodeId });
    const facts: StyleFact[] = [];
    const add = (props: CssProperty[], at: (p: CssProperty) => string) => {
      for (const p of props) {
        if (p.implicit || p.disabled || p.parsedOk === false || !p.value) continue;
        const fact = classify(p.name, p.value, prefix, at(p));
        if (fact) facts.push(fact);
      }
    };
    // Rules come in ascending cascade order; only the implementation's own stylesheet counts.
    for (const m of matched.matchedCSSRules ?? []) {
      if (!m.rule.styleSheetId || !implSheets.has(m.rule.styleSheetId)) continue;
      add(m.rule.style.cssProperties as CssProperty[], () => `${entry} <style>, rule "${m.rule.selectorList.text}"`);
    }
    if (matched.inlineStyle) add(matched.inlineStyle.cssProperties as CssProperty[], () => `${entry} style attribute on data-figma-id="${figmaId}"`);
    out.set(figmaId, { facts, fonts: await fontsDrawing(cdp, nodeId) });
  }
  return out;
}
