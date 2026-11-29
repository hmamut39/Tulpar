// The self-check after a deploy, run here on a project this machine can build (Leptos): the reference passes, a
// hard-coded colour is caught, and one line is logged per project. In production it runs Compose and Vaadin.

import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cargoFound } from "../../adapters/leptos/src/sdk.ts";
import { crateSource } from "../../adapters/leptos/src/components.ts";
import { runSelfCheck, SELF_CHECKS, startSelfCheck, type SelfCheckCase } from "../src/selfcheck.ts";

const repo = resolve(import.meta.dirname, "../..");
const ready = cargoFound() && existsSync(join(repo, "examples/leptos-thaw/Cargo.lock")) && !!crateSource(join(repo, "examples/leptos-thaw"), "thaw");

const leptos: SelfCheckCase = {
  reference: "leptos",
  project: "leptos-thaw",
  entry: "order_card.rs",
  test: "order_card_test.rs",
  scale: { font: "Segoe UI", title: [20, 28], body: [14, 20], padding: 16, gap: 12, weights: [600, 400], colors: [[0.1412, 0.1412, 0.1412], [0.2588, 0.2588, 0.2588]] },
  colour: (f) => ({ ...f, "order_card.css": f["order_card.css"]!.replace("color: var(--colorNeutralForeground1, #242424);", "color: #242424;") }),
};

describe("self-check after a deploy", () => {
  it("runs once per image: a machine waking on an image it checked skips it, a new image is checked and noted", async () => {
    const state = join(mkdtempSync(join(tmpdir(), "tulpar-selfcheck-")), "selfcheck-image");
    writeFileSync(state, "registry.fly.io/tulpar:old");
    const lines: string[] = [];
    let turns = 0;
    const exclusive = async <T>(fn: () => Promise<T>) => (turns++, fn());
    startSelfCheck({ repoRoot: repo, exclusive, log: (l) => lines.push(l), cases: [], delayMs: 0, image: "registry.fly.io/tulpar:old", stateFile: state });
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "selfcheck", skipped: expect.stringMatching(/checked/) });
    startSelfCheck({ repoRoot: repo, exclusive, log: (l) => lines.push(l), cases: [], delayMs: 0, image: "registry.fly.io/tulpar:new", stateFile: state });
    await new Promise((r) => setTimeout(r, 200));
    expect(readFileSync(state, "utf8")).toBe("registry.fly.io/tulpar:new");
  });

  it("has a reference on disk for every project it checks, and a colour defect that changes it", () => {
    for (const c of SELF_CHECKS) {
      expect(existsSync(join(repo, "cli/test/golden", c.reference, c.entry)), c.reference).toBe(true);
      const dir = join(repo, "cli/test/golden", c.reference);
      const files = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
      expect(c.colour(files), `${c.reference}: the colour defect changes nothing`).not.toEqual(files);
      if (c.prepare) expect(c.prepare(files), `${c.reference}: the probe changes nothing`).not.toEqual(files);
    }
  });

  it.skipIf(!ready)("passes a reference, catches its hard-coded colour, and logs one line, with the queue to itself", { timeout: 600_000 }, async () => {
    const lines: string[] = [];
    let turns = 0;
    const results = await runSelfCheck({ repoRoot: repo, exclusive: async (fn) => (turns++, fn()), log: (l) => lines.push(l), cases: [leptos] });
    expect(results).toEqual([{ reference: "leptos", ok: true }]);
    expect(turns).toBe(1);
    const line = JSON.parse(lines[0]!);
    expect(line).toMatchObject({ event: "selfcheck", reference: "leptos", ok: true, colourCaught: true, failing: [] });
    expect(line.passed).toEqual(expect.arrayContaining(["build", "render", "colors", "layout", "text", "tests", "reusable", "accessible"]));
    expect(line.tokens.some((t: string) => /font-size|fontSize|lineHeight|spacing/i.test(t))).toBe(true);
  });

  // The web case runs its tests with the sandbox probe added: here, as in the sandbox, the test browser reaches nothing
  // outside, so the probe passes; its network calls fail the safety check, which this case expects.
  it.skipIf(!existsSync(join(repo, "examples/carbon-react/node_modules/@carbon/react")))("runs the React reference with the sandbox probe, which finds the network shut", { timeout: 600_000 }, async () => {
    const lines: string[] = [];
    const react = SELF_CHECKS.find((c) => c.reference === "carbon-react")!;
    const results = await runSelfCheck({ repoRoot: repo, exclusive: (fn) => fn(), log: (l) => lines.push(l), cases: [react] });
    const line = JSON.parse(lines[0]!);
    expect(results, JSON.stringify(line.failing)).toEqual([{ reference: "carbon-react", ok: true }]);
    expect(line.passed).toContain("tests");
  });
});
