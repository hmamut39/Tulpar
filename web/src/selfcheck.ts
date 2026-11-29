// The self-check after a deploy, for the projects whose code builds on private machines CI cannot reach (Compose's
// builder, Vaadin's Java runner): the server, which can reach them, verifies each reference order card
// (cli/test/golden/<reference>) against its design. It must pass every check that runs, and the same card with a
// hard-coded colour must fail. No model runs. It takes the job queue to itself, so it never builds beside a
// generation, keeps the machine awake while it runs, and logs one line per project, with what failed and the
// design system's type and spacing values, so a reference can be tuned to them.
// On when TULPAR_SELFCHECK is set (fly.toml).

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { orderCard, type Scale } from "@tulpar/cli/order-card";
import { loadContext, verifyEntry } from "@tulpar/cli/pipeline";
import { loadProject, withAdapter } from "@tulpar/cli/project";
import type { VerifyReport } from "@tulpar/core";

export interface SelfCheckCase {
  reference: string;
  project: string;
  entry: string;
  test?: string;
  scale: Scale;
  /** The reference with one hard-coded colour, in its own language. */
  colour: (files: Record<string, string>) => Record<string, string>;
  /** Changes to the reference before it is checked (a probe added to its tests). */
  prepare?: (files: Record<string, string>) => Record<string, string>;
  /** Checks expected to fail on the prepared reference (the probe's network calls fail the safety check, as they should). */
  expectFailing?: string[];
}

/**
 * The sandbox probe, added to the React reference's tests: generated tests run in the sandbox machine, and must reach
 * nothing outside it, by address or by name. If one is reached, the tests check fails and the self-check says so.
 */
export const SANDBOX_PROBE = `

describe("the sandbox", () => {
  it("reaches nothing outside", async () => {
    for (const url of ["http://1.1.1.1/", "https://example.com/"]) {
      let reached = false;
      try {
        await fetch(url, { mode: "no-cors", signal: AbortSignal.timeout(5000) });
        reached = true;
      } catch {
        // blocked, as it must be
      }
      expect(reached, url).toBe(false);
    }
  });
});
`;

export const SELF_CHECKS: SelfCheckCase[] = [
  {
    // The web path through the sandbox machine: Carbon React's reference, built, rendered and tested there, with the
    // sandbox probe in its tests.
    reference: "carbon-react",
    project: "carbon-react",
    entry: "OrderCard.tsx",
    test: "OrderCard.test.tsx",
    scale: { font: "IBM Plex Sans", title: [20, 28], body: [14, 20], padding: 16, gap: 8 },
    colour: (f) => ({ ...f, "OrderCard.css": f["OrderCard.css"]!.replace("color: var(--cds-text-primary, #161616);", "color: #161616;") }),
    prepare: (f) => ({ ...f, "OrderCard.test.tsx": f["OrderCard.test.tsx"]! + SANDBOX_PROBE }),
    expectFailing: ["safety"],
  },
  {
    // Material 3's default theme, as Flutter's: titleLarge 22/28 onSurface, bodyMedium 14/20 onSurfaceVariant, on surface.
    reference: "compose",
    project: "compose-material",
    entry: "OrderCard.kt",
    test: "OrderCardTest.kt",
    scale: { font: "Roboto", title: [22, 28], body: [14, 20], padding: 16, gap: 8, colors: [[0.1137, 0.1059, 0.1255], [0.2863, 0.2706, 0.3098]], background: [0.9961, 0.9686, 1] },
    colour: (f) => ({ ...f, "OrderCard.kt": f["OrderCard.kt"]!.replace("import androidx.compose.ui.Modifier", "import androidx.compose.ui.Modifier\nimport androidx.compose.ui.graphics.Color").replace("color = MaterialTheme.colorScheme.onSurface,", "color = Color(0xFF1D1B20),") }),
  },
  {
    // Vaadin with Aura (values from the runner, logged by this check): font-size xl 18 / line-height xl 26 at 600, m 14/20,
    // padding-l 16, gap-s 8.
    reference: "vaadin",
    project: "vaadin-aura",
    entry: "OrderCard.java",
    test: "OrderCardTest.java",
    scale: { font: "Inter", title: [18, 26], body: [14, 20], padding: 16, gap: 8, weights: [600, 400], colors: [[0.0941, 0.0941, 0.1059], [0.0941, 0.0941, 0.1059]] },
    colour: (f) => ({ ...f, "OrderCard.java": f["OrderCard.java"]!.replace('.set("margin", "0")\n                .set("font-size", "var(--aura-font-size-xl)")', '.set("margin", "0")\n                .set("color", "#18181b")\n                .set("font-size", "var(--aura-font-size-xl)")') }),
  },
];

export interface SelfCheckOptions {
  repoRoot: string;
  exclusive: <T>(fn: () => Promise<T>) => Promise<T>;
  log: (line: string) => void;
  /** The site's public address, called every 30 s while the check runs so Fly keeps the machine up. */
  keepAliveUrl?: string;
  /** Delay after start (default 2 minutes, once the server has settled). */
  delayMs?: number;
  cases?: SelfCheckCase[];
}

async function verifyFiles(repoRoot: string, c: SelfCheckCase, name: string, files: Record<string, string>): Promise<{ report: VerifyReport; tokens: string[] }> {
  const root = join(repoRoot, "examples", c.project);
  const dir = join(root, ".tulpar", "selfcheck", name);
  mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) writeFileSync(join(dir, f), content);
  const rel = (f: string) => `.tulpar/selfcheck/${name}/${f}`;
  const project = await loadProject(root);
  try {
    return await withAdapter(project, async (host) => {
      const ctx = await loadContext(host, project, { frame: "900:1", node: orderCard(c.scale) }, join(repoRoot, "out"), join(repoRoot, ".cache/figma"));
      const { report } = await verifyEntry(host, project, ctx, rel(c.entry), undefined, c.test ? rel(c.test) : undefined);
      // The design system's type and spacing values, for tuning the reference's scale.
      const tokens = (ctx.tokens?.tokens ?? [])
        .filter((t) => /font-?size|line-?height|font-?weight|gap|padding|spac/i.test(t.name))
        .flatMap((t) => {
          const v = t.values.default ?? Object.values(t.values)[0];
          return v?.kind === "dimension" ? [`${t.name}=${Math.round(v.points * 10) / 10}`] : v?.kind === "number" ? [`${t.name}=${v.value}`] : [];
        })
        .slice(0, 60);
      return { report, tokens };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One self-check: each case in turn, with the queue to itself. */
export async function runSelfCheck(o: SelfCheckOptions): Promise<{ reference: string; ok: boolean }[]> {
  const awake = o.keepAliveUrl ? setInterval(() => void fetch(`${o.keepAliveUrl}/api/config`).catch(() => {}), 30_000) : undefined;
  const results: { reference: string; ok: boolean }[] = [];
  try {
    for (const c of o.cases ?? SELF_CHECKS) {
      await o.exclusive(async () => {
        const started = Date.now();
        try {
          const golden = join(o.repoRoot, "cli", "test", "golden", c.reference);
          const files = Object.fromEntries(readdirSync(golden).map((f) => [f, readFileSync(join(golden, f), "utf8")]));
          const { report, tokens } = await verifyFiles(o.repoRoot, c, "reference", c.prepare ? c.prepare(files) : files);
          const failing = report.checks.filter((x) => x.status === "fail" && !c.expectFailing?.includes(x.id));
          const colour = (await verifyFiles(o.repoRoot, c, "colour", c.colour(files))).report;
          const caught = colour.checks.find((x) => x.id === "colors")?.status === "fail";
          // A case with a test must have run it: the probe in it is the proof that the sandbox reaches nothing.
          const tested = !c.test || report.checks.find((x) => x.id === "tests")?.status === "pass";
          const ok = !failing.length && caught && tested;
          results.push({ reference: c.reference, ok });
          o.log(
            JSON.stringify({
              event: "selfcheck",
              reference: c.reference,
              ok,
              seconds: Math.round((Date.now() - started) / 1000),
              passed: report.checks.filter((x) => x.status === "pass").map((x) => x.id),
              notChecked: report.checks.filter((x) => x.status === "not-checked").map((x) => `${x.id}: ${x.summary}`),
              failing: failing.map((x) => ({ id: x.id, summary: x.summary, details: x.details.filter((d) => d.startsWith("✗")).slice(0, 4) })),
              colourCaught: caught,
              tokens,
            }),
          );
        } catch (err) {
          results.push({ reference: c.reference, ok: false });
          o.log(JSON.stringify({ event: "selfcheck", reference: c.reference, ok: false, error: (err as Error).message.slice(0, 400) }));
        }
      });
    }
  } finally {
    if (awake) clearInterval(awake);
  }
  return results;
}

/** Runs the self-check once, a while after the server starts; returns a function that cancels it. */
/**
 * Runs the self-check once, a while after the server starts; returns a function that cancels it. Only for an image it
 * has not checked yet: a machine that wakes from idle (Fly stops it when no one is connected) runs the image it
 * checked after the deploy, and checking again would hold the queue for minutes while a visitor waits. The image
 * checked is kept on the data volume (out/), with the image Fly says this machine runs (FLY_IMAGE_REF).
 */
export function startSelfCheck(o: SelfCheckOptions & { image?: string; stateFile?: string }): () => void {
  const image = o.image ?? process.env.FLY_IMAGE_REF;
  const stateFile = o.stateFile ?? join(o.repoRoot, "out", "selfcheck-image");
  let checked: string | undefined;
  try {
    checked = readFileSync(stateFile, "utf8").trim();
  } catch {
    /* never checked here */
  }
  if (image && checked === image) {
    o.log(JSON.stringify({ event: "selfcheck", skipped: "this image was checked when it was deployed", image }));
    return () => {};
  }
  const timer = setTimeout(() => {
    void runSelfCheck(o).then(() => {
      if (!image) return;
      try {
        writeFileSync(stateFile, image);
      } catch {
        /* the next start checks again */
      }
    });
  }, o.delayMs ?? 120_000);
  timer.unref();
  return () => clearTimeout(timer);
}
