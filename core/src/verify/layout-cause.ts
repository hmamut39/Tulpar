// Why an element is out of place. The layout check measures where each element landed; a repair needs to
// know what put it there. An element's place along its parent's auto layout is set by what comes before it:
// the parent's padding (the first child) or the space after the previous sibling (the gap). Comparing that
// space in the design and in the render names the cause, and the spacing token of the design's value.
// An element that moved only because the one before it (or its container) is off is told to fix that first.

import type { TokenSet } from "../code-model.ts";
import type { Box, DesignNode } from "../model.ts";
import { tokenKind } from "./token-kind.ts";
import type { RenderedElement } from "./types.ts";

const round = (n: number) => Math.round(n * 10) / 10;

/** The visible child list each node sits in, with its parent. */
function parents(root: DesignNode): Map<string, DesignNode> {
  const out = new Map<string, DesignNode>();
  const visit = (n: DesignNode) => {
    if (!("children" in n)) return;
    for (const c of n.children) {
      out.set(c.id, n);
      visit(c);
    }
  };
  visit(root);
  return out;
}

/** The spacing tokens worth exactly `px`, as code writes them. */
export function spacingTokens(px: number, tokens: TokenSet | undefined): string[] {
  if (!tokens || px <= 0) return [];
  return tokens.tokens
    .filter((t) => tokenKind(t.name, t.type) === "spacing")
    .filter((t) => {
      const v = t.values.default ?? Object.values(t.values)[0];
      return v?.kind === "dimension" && Math.abs(v.points - px) < 0.5;
    })
    .map((t) => `var(--${/var\(\s*--([\w-]+)/.exec(t.codeRef ?? "")?.[1] ?? t.name})`)
    .slice(0, 2);
}

/**
 * The tokens that give a text's size, line height and weight, as code writes them: what "use the type style of
 * that size" means in this design system. A line-height ratio counts when it gives the line height at that size.
 */
export function typeTokens(style: { fontSize?: number; lineHeight?: number; fontWeight?: number }, tokens: TokenSet | undefined): string {
  if (!tokens) return "";
  const name = (t: TokenSet["tokens"][number]) => `var(--${/var\(\s*--([\w-]+)/.exec(t.codeRef ?? "")?.[1] ?? t.name})`;
  const first = (kind: string, ok: (v: NonNullable<TokenSet["tokens"][number]["values"][string]>) => boolean) =>
    tokens.tokens.find((t) => {
      if (tokenKind(t.name, t.type) !== kind) return false;
      const v = t.values.default ?? Object.values(t.values)[0];
      return !!v && ok(v);
    });
  const { fontSize: size, lineHeight: line, fontWeight: weight } = style;
  const found = [
    size && first("font-size", (v) => v.kind === "dimension" && Math.abs(v.points - size) < 0.5),
    line && first("line-height", (v) => (v.kind === "dimension" && Math.abs(v.points - line) < 0.5) || (!!size && v.kind === "number" && Math.abs(v.value * size - line) < 0.5)),
    weight && first("font-weight", (v) => v.kind === "number" && v.value === weight),
  ].filter((t): t is TokenSet["tokens"][number] => !!t);
  const sizeToken = size && found.some((t) => tokenKind(t.name, t.type) === "font-size");
  const missing = size && !sizeToken ? noToken("font-size", size, tokens) : "";
  return `${found.length ? ` (${found.map(name).join(", ")})` : ""}${missing ? `; ${missing}` : ""}`;
}

/** The token of a kind whose length is nearest `px`, with its value, for "no token is Npx". */
function nearestOfKind(kind: string, px: number, tokens: TokenSet): { name: string; points: number } | undefined {
  return tokens.tokens
    .filter((t) => tokenKind(t.name, t.type) === kind)
    .flatMap((t) => {
      const v = t.values.default ?? Object.values(t.values)[0];
      return v?.kind === "dimension" && v.points > 0 ? [{ name: `var(--${/var\(\s*--([\w-]+)/.exec(t.codeRef ?? "")?.[1] ?? t.name})`, points: v.points }] : [];
    })
    .sort((a, b) => Math.abs(a.points - px) - Math.abs(b.points - px))[0];
}

/**
 * No token gives the design's value: the design system's limit, said as such, so the repair takes the nearest
 * token instead of being told to reach a value it may not write, and a reader sees why it stays off.
 */
const noToken = (kind: string, px: number, tokens: TokenSet) => {
  const near = nearestOfKind(kind, px, tokens);
  return near ? `no ${kind} token is ${round(px)}px (the nearest is ${near.name}, ${round(near.points)}px): a limit of the design system, not a mistake` : "";
};

const tokenNote = (px: number, tokens: TokenSet | undefined) => {
  const names = spacingTokens(px, tokens);
  if (names.length) return ` (${names.join(" or ")})`;
  const none = tokens && px > 0 ? noToken("spacing", px, tokens) : "";
  return none ? `; ${none}` : "";
};

/**
 * The likely cause of an element's misplacement along its parent's axis, or undefined when the element's
 * own size is what is off (the type hint covers that) or the design gives no auto layout to reason from.
 */
export function layoutCause(node: DesignNode, root: DesignNode, rendered: Map<string, RenderedElement>, tokens: TokenSet | undefined, tolerance: number, axis?: "x" | "y"): string | undefined {
  const parent = parents(root).get(node.id);
  const el = rendered.get(node.id);
  if (!parent || !el || !node.box || !parent.box || !("children" in parent)) return undefined;
  const stack = "stack" in parent ? parent.stack : undefined;
  // The axis the layout check found it off along; else its parent's flow, or (layers placed by hand) where it is off.
  const v = axis ? axis === "y" : stack ? stack.axis === "vertical" : Math.abs(el.box.y - node.box.y) > tolerance;
  // Across an auto layout's flow (x in a column), only the padding places a child: there is no element before it.
  const along = !stack || (stack.axis === "vertical") === v;
  const start = (b: Box) => (v ? b.y : b.x);
  const end = (b: Box) => (v ? b.y + b.height : b.x + b.width);
  const off = (want: Box, got: Box) => Math.abs(start(got) - start(want)) > tolerance || Math.abs(end(got) - end(want)) > tolerance;
  if (Math.abs(start(el.box) - start(node.box)) <= tolerance) return undefined;
  const parentEl = rendered.get(parent.id);
  const shift = start(el.box) - start(node.box);
  // The container itself moved by about as much: the cause is above this element.
  if (parentEl && parent !== root && Math.abs(start(parentEl.box) - start(parent.box) - shift) <= tolerance) {
    return `it moved with its container "${parent.name}", which is off by the same: fix the container first`;
  }
  const siblings = parent.children.filter((c) => c.visible && c.box && c.id !== node.id);
  const across = (b: Box) => (v ? [b.x, b.x + b.width] : [b.y, b.y + b.height]) as [number, number];
  const [a0, a1] = across(node.box);
  // The element just before it: in auto layout the previous child; otherwise the nearest layer that ends
  // before it starts and lies beside it on the other axis (the line above, the column to the left).
  const prev = !along
    ? undefined
    : stack
    ? parent.children.filter((c) => c.visible && c.box)[parent.children.filter((c) => c.visible && c.box).findIndex((c) => c.id === node.id) - 1]
    : siblings
        .filter((c) => end(c.box!) <= start(node.box!) + 0.5)
        .filter((c) => {
          const [b0, b1] = across(c.box!);
          return b0 < a1 && b1 > a0;
        })
        .sort((x, y) => end(y.box!) - end(x.box!))[0];
  const prevEl = prev && rendered.get(prev.id);
  if (prev && prevEl) {
    const designGap = start(node.box) - end(prev.box!);
    const renderGap = start(el.box) - end(prevEl.box);
    if (Math.abs(renderGap - designGap) > tolerance) {
      const grew = Math.abs(end(prevEl.box) - end(prev.box!)) > 0.5 ? `; "${prev.name}" also ends ${round(Math.abs(end(prevEl.box) - end(prev.box!)))}px ${end(prevEl.box) > end(prev.box!) ? "later" : "earlier"} than in the design (its ${v ? "height or line height" : "width"})` : "";
      return `the space between "${prev.name}" and it is ${round(renderGap)}px, the design's is ${round(designGap)}px${stack && designGap === stack.gap ? ` ("${parent.name}"'s gap)` : ""}: set that space to ${round(designGap)}px${tokenNote(designGap, tokens)}${grew}`;
    }
    if (off(prev.box!, prevEl.box)) return `it follows "${prev.name}", which is out of place or of the wrong ${v ? "height" : "width"}: fix that first`;
    return undefined;
  }
  if (!prev && parentEl) {
    const designPad = start(node.box) - start(parent.box);
    const renderPad = start(el.box) - start(parentEl.box);
    if (Math.abs(renderPad - designPad) > tolerance) {
      return `it sits ${round(renderPad)}px from the ${v ? "top" : "left"} of "${parent.name}", the design's ${round(designPad)}px${!stack || designPad === (v ? stack.padding.top : stack.padding.left) ? ` (${stack ? "its" : "the"} padding)` : ""}: set that to ${round(designPad)}px${tokenNote(designPad, tokens)}`;
    }
  }
  return undefined;
}

/**
 * Why an element is of the wrong width: in the design it fills its container's width (a form's full-width button, a
 * field spanning a card) and in code it is only as wide as its content, or the other way round. A component that
 * sizes itself to its content (Carbon's Button, Material's) must be told to stretch.
 */
export function sizeCause(node: DesignNode, root: DesignNode, rendered: Map<string, RenderedElement>, tolerance: number): string | undefined {
  const parent = parents(root).get(node.id);
  const el = rendered.get(node.id);
  if (!parent || !el || !node.box || !parent.box) return undefined;
  const got = el.drawnBox?.width ?? el.box.width;
  if (Math.abs(got - node.box.width) <= tolerance) return undefined;
  const stack = "stack" in parent ? parent.stack : undefined;
  // The width inside the container's padding: auto layout says; for layers placed by hand, the widest sibling's span.
  const inner = stack ? parent.box.width - stack.padding.left - stack.padding.right : parent.box.width - 2 * (node.box.x - parent.box.x);
  const fills = inner > 0 && Math.abs(node.box.width - inner) <= Math.max(2, inner * 0.02) && node.box.width > parent.box.width * 0.5;
  if (fills && got < node.box.width) {
    return `in the design it fills the width of "${parent.name}" (${round(node.box.width)}px), in the render it is only ${round(got)}px, as wide as its content: make it stretch to the full width (width: 100%, or the component's own full-width option)`;
  }
  if (!fills && got > node.box.width && Math.abs(got - inner) <= Math.max(2, inner * 0.02)) {
    return `in the design it is only as wide as its content (${round(node.box.width)}px), in the render it stretches across "${parent.name}" (${round(got)}px): keep it at its content's width (align-self: flex-start, or inline)`;
  }
  return undefined;
}
