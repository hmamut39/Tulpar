// tulpar check <projectDir> [files...] [--format text|github|json]
//
// Reviews component code against the design system, whoever wrote it (a person or a model), with no
// model and no design: the check a team runs on every pull request.
// - Hard-coded values: colours, type and spacing written as literals instead of tokens, found by the
//   framework's own static scan (styles, inline styles, stylesheets, CSS-in-JS).
// - Invented tokens: var(--<prefix>-…) names the design system does not have, which silently fall
//   back or draw nothing.
// - Unsafe code: network calls, code run from strings, cookies, storage, secrets or raw HTML, which a UI
//   component never needs and a prompt injection would add (scanSafety, the verifier's safety check).
// Given files (a pull request's changed files) are mapped to their components: Card.module.css and
// Card.styles.ts to Card.tsx, card.component.html to card.component.ts.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { nearestColorToken, nearestToken, scanSafety, TOKEN_KINDS_FOR, tokenKind, type StyleFact, type TokenSet } from "@tulpar/core";
import { loadProject, withAdapter } from "./project.ts";

export interface CheckFinding {
  kind: "hard-coded" | "invented-token" | "unsafe";
  /** Path relative to the current directory, for editors and CI annotations. */
  file: string;
  line?: number;
  message: string;
}

export interface CheckOptions {
  format?: "text" | "github" | "json";
  quiet?: boolean;
}

/** The files a framework's components live in. */
const COMPONENT_FILE: Record<string, RegExp> = {
  react: /\.(tsx|jsx)$/,
  vue: /\.vue$/,
  svelte: /\.svelte$/,
  angular: /\.component\.ts$/,
  "web-components": /\.html$/,
};

export async function checkCommand(projectDir: string, files: string[], options: CheckOptions = {}): Promise<{ code: number; findings: CheckFinding[] }> {
  const project = await loadProject(projectDir);
  const root = project.root;
  const isComponent = COMPONENT_FILE[project.config.adapter] ?? /\.(tsx|jsx|vue|svelte)$/;
  const entries = [...new Set((files.length ? files.map((f) => resolve(f)) : allFiles(root)).map((f) => componentOf(f, isComponent)).filter((f): f is string => !!f && f.startsWith(root)))];
  const findings: CheckFinding[] = [];
  const here = (abs: string) => relative(process.cwd(), abs).replace(/\\/g, "/");

  await withAdapter(project, async (host) => {
    const caps = host.manifest!.capabilities;
    const tokens = caps.tokens ? await host.call("tokens", project.params) : undefined;
    // A token by its name and as code writes it: Carbon's layout tokens are named spacing-02 but written
    // var(--cds-spacing-02), and the name alone made every real spacing token look invented.
    const known = new Set((tokens?.tokens ?? []).flatMap((t) => [t.name, ...(/var\(\s*--([\w-]+)/.exec(t.codeRef ?? "")?.[1] ? [/var\(\s*--([\w-]+)/.exec(t.codeRef!)![1]!] : [])]));
    const prefix = (project.params.config as { tokens?: { css?: { prefix?: string }; prefix?: string } }).tokens?.css?.prefix ?? (project.params.config as { tokens?: { prefix?: string } }).tokens?.prefix;
    for (const entry of entries) {
      const rel = relative(root, entry).replace(/\\/g, "/");
      // Unsafe code, in every framework: the component and the files beside it, its tests too.
      for (const file of [entry, ...siblings(entry, true)]) {
        for (const item of scanSafety([{ path: file, content: readFileSync(file, "utf8") }]).items) findings.push({ kind: "unsafe", file: here(file), line: item.line, message: item.message });
      }
      if (caps.staticProvenance) {
        const analysis = await host.call("analyze", { ...project.params, entry: rel }).catch(() => undefined);
        for (const fact of analysis?.literals ?? []) findings.push(literalFinding(fact, root, here, tokens));
      }
      // Invented tokens, in the component and the files beside it that share its name. With a token prefix
      // (--cds-), any unknown name under it; without one (Radix's --space-3), an unknown name in a family the
      // design system uses (--space-33), never a variable the code declares itself.
      if (known.size) {
        const files = [entry, ...siblings(entry)];
        const declared = new Set(files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!.slice(2))));
        const families = new Set([...known].map((n) => n.split("-")[0]!));
        for (const file of files) {
          const text = readFileSync(file, "utf8");
          for (const m of text.matchAll(new RegExp(prefix ? String.raw`var\(\s*--(${prefix}-[\w-]+)` : String.raw`var\(\s*--([\w-]+)`, "g"))) {
            if (known.has(m[1]!) || declared.has(m[1]!)) continue;
            if (!prefix && !families.has(m[1]!.split("-")[0]!)) continue;
            const line = text.slice(0, m.index).split("\n").length;
            findings.push({ kind: "invented-token", file: here(file), line, message: `--${m[1]} is not a token of the design system${tokens ? nearestToken(`var(--${m[1]})`, tokens) : ""}` });
          }
        }
      }
    }
  });

  const unique = [...new Map(findings.map((f) => [`${f.kind}|${f.file}|${f.line}|${f.message}`, f])).values()];
  if (!options.quiet) print(unique, entries.length, options.format ?? "text");
  return { code: unique.length ? 1 : 0, findings: unique };
}

function literalFinding(fact: StyleFact, root: string, here: (abs: string) => string, tokens?: TokenSet): CheckFinding {
  const [file, line] = (fact.at ?? "").split(/:(?=\d+$)/);
  const instead = tokens ? tokenFor(fact, tokens) : undefined;
  return {
    kind: "hard-coded",
    file: file ? here(join(root, file)) : "",
    ...(line && { line: Number(line) }),
    message: `hard-coded ${fact.property} ${JSON.stringify(fact.written)}: ${instead ?? "use a design-system token"}`,
  };
}

/** How code writes a token: its codeRef (var(--cds-spacing-05)), else its name. */
const writtenAs = (t: { name: string; codeRef?: string }) => t.codeRef ?? t.name;

/**
 * The token to write instead of a literal: the exact one when the design system has the value, else the nearest of
 * the kind that suits the property, said as nearest. Undefined when the value can't be read (a keyword, a calc()).
 */
export function tokenFor(fact: StyleFact, tokens: TokenSet): string | undefined {
  const color = colorHex(fact.written);
  if (color) {
    const t = nearestColorToken(color, tokens);
    if (!t) return undefined;
    const ref = writtenAs(tokens.tokens.find((x) => x.name === t.name) ?? t);
    return t.distance <= 0.5 ? `use ${ref} (${t.hex})` : `the nearest design-system colour is ${ref} (${t.hex}); use it, or check the colour with your designer`;
  }
  const kinds: string[] | undefined = TOKEN_KINDS_FOR[fact.property]?.filter((k) => k !== "color");
  const px = pixels(fact.written);
  if (!kinds?.length || px === undefined) return undefined;
  const candidates = tokens.tokens.flatMap((t) => {
    const kind = tokenKind(t.name, t.type);
    const v = t.values.default ?? Object.values(t.values)[0];
    // A zero token (Radix's radius-full resolves to 0 without its scaling) is never the answer for a value above zero.
    return kind && kinds.includes(kind) && v?.kind === "dimension" && (v.points > 0 || px === 0) ? [{ t, points: v.points, rank: kinds.indexOf(kind) }] : [];
  });
  if (!candidates.length) return undefined;
  const best = candidates.sort((a, b) => Math.abs(a.points - px) - Math.abs(b.points - px) || a.rank - b.rank)[0]!;
  const off = Math.abs(best.points - px);
  // Far off is no suggestion (6px against a 9999px "pill" radius): only a near token is worth naming.
  if (off > Math.max(4, px * 0.5)) return undefined;
  const round = (n: number) => Math.round(n * 100) / 100;
  return off < 0.01 ? `use ${writtenAs(best.t)} (${round(best.points)}px)` : `no token is ${round(px)}px; the nearest is ${writtenAs(best.t)} (${round(best.points)}px)`;
}

/** #rgb, #rrggbb, #rrggbbaa or rgb()/rgba() as #rrggbb; undefined otherwise. */
function colorHex(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v)?.[1];
  if (h) return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6)}`;
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
  return m ? `#${[m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}` : undefined;
}

/** One length in px (12px, 0.75rem, 1em at 16px, or a bare number as React's style objects write it); else undefined. */
function pixels(value: string): number | undefined {
  const m = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === "rem" || m[2] === "em" ? n * 16 : n;
}

function print(findings: CheckFinding[], checked: number, format: "text" | "github" | "json"): void {
  if (format === "json") {
    console.log(JSON.stringify({ checked, findings }));
    return;
  }
  if (format === "github") {
    // GitHub Actions annotations: each finding is marked on its line in the pull request.
    for (const f of findings) console.log(`::error file=${f.file}${f.line ? `,line=${f.line}` : ""},title=Tulpar ${f.kind}::${f.message}`);
  } else {
    for (const f of findings) console.log(`✗ ${f.file}${f.line ? `:${f.line}` : ""}  ${f.message}`);
  }
  console.log(`${checked} component(s) checked: ${findings.length ? `${findings.length} finding(s)` : "no hard-coded values, no invented tokens, nothing unsafe"}`);
}

/** The component a file belongs to: itself, or the component file sharing its name in the same folder. */
function componentOf(file: string, isComponent: RegExp): string | undefined {
  if (!existsSync(file)) return undefined;
  if (isComponent.test(file)) return file;
  const stem = stemOf(file);
  const dir = dirname(file);
  return readdirSync(dir).map((f) => join(dir, f)).find((f) => isComponent.test(f) && stemOf(f) === stem);
}

/** Card.tsx, Card.module.css, Card.styles.ts → "Card"; card.component.html → "card". */
function stemOf(file: string): string {
  return basename(file).replace(/\.(component|module|styles|test|spec|stories)?\.[^.]+$/, "").replace(/\.[^.]+$/, "");
}

function siblings(entry: string, withTests = false): string[] {
  const dir = dirname(entry);
  const stem = stemOf(entry);
  return readdirSync(dir)
    .map((f) => join(dir, f))
    .filter((f) => f !== entry && stemOf(f) === stem && (withTests ? /\.(css|scss|less|ts|tsx|js|jsx|html)$/ : /\.(css|scss|less|ts|js|html)$/).test(f) && (withTests || !/\.(test|spec)\./.test(f)));
}

/** Every file of the project, outside dependencies and build output. */
function allFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    for (const f of readdirSync(dir)) {
      if (/^(node_modules|dist|build|out|coverage)$/.test(f) || f.startsWith(".")) continue;
      const path = join(dir, f);
      if (statSync(path).isDirectory()) walk(path, depth + 1);
      else if (extname(f)) out.push(path);
    }
  };
  walk(root, 0);
  return out;
}
