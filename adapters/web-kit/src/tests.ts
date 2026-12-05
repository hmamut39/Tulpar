// Run a generated test file with Vitest in browser mode: the test code executes only in
// headless Chromium (Playwright), never in Node on the host, and the browser can reach
// nothing but the local test server. Vitest is run from the project's own dependencies,
// as a child process, with its JSON report as the result.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import type { TestRunResult } from "@tulpar/core";

export interface VitestOptions {
  root: string;
  /** Test file, relative to the root. */
  testFile: string;
  /** Extra lines at the top of the config (imports of plugins), and the plugins expression. */
  pluginImports?: string[];
  plugins?: string;
  /** Packages to take from Tulpar's own installation when the project has none (styled-components, Emotion). */
  fallbackModules?: string[];
  /** Packages to pre-bundle before the run: imports Vite's start-up scan cannot see (inside an .html file). */
  optimize?: string[];
  /** The project's own import aliases (tsconfig paths, e.g. "@" → its src folder), as absolute paths. */
  aliases?: Record<string, string>;
  /** Setup files, relative to the root, run in the browser before the tests. */
  setupFiles?: string[];
  timeoutMs?: number;
}

const ownRequire = createRequire(import.meta.url);

/**
 * Vite found a dependency mid-run and optimized again, removing the files the test file was importing
 * ("The file does not exist at …/.vite/…"). It says nothing about the generated code, and the cache is warm
 * after it: the run is made once more.
 */
export const staleOptimizedDeps = (r: TestRunResult) => /does not exist at[^\n]*(?:[\\/]\.vite[\\/]|-cache[\\/])/.test(r.status === "ran" ? (r.fileError ?? "") : r.reason);

const CUT_OFF = "Vitest's report was empty or cut off";

export async function runVitestBrowser(o: VitestOptions): Promise<TestRunResult> {
  const first = await runOnce(o);
  return staleOptimizedDeps(first) || (first.status === "failed" && first.reason.startsWith(CUT_OFF)) ? runOnce(o) : first;
}

async function runOnce(o: VitestOptions): Promise<TestRunResult> {
  const vitest = join(o.root, "node_modules", "vitest", "vitest.mjs");
  if (!existsSync(vitest) || !existsSync(join(o.root, "node_modules", "@vitest", "browser-playwright"))) {
    return { status: "unsupported", reason: "the project has no Vitest browser mode installed (vitest, @vitest/browser-playwright)" };
  }
  const dir = join(o.root, ".tulpar", "vitest");
  await mkdir(dir, { recursive: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const configFile = join(dir, `${id}.config.mjs`);
  // Vite's optimized-dependency cache is shared by the runs on a project (warm, fast) but only one at a
  // time: two runs optimizing into one folder break each other's imports. A run that finds the cache
  // taken uses a folder of its own, removed afterwards.
  const shared = await takeCache(join(dir, "cache.lock"));
  const cacheDir = shared ? join(o.root, "node_modules", ".vite") : join(dir, `${id}-cache`);
  // Missing styling libraries come from Tulpar's copies; React stays the project's single copy.
  const aliases = Object.fromEntries(
    (o.fallbackModules ?? []).filter((m) => !existsSync(join(o.root, "node_modules", m))).flatMap((m) => {
      try {
        return [[m, dirname(ownRequire.resolve(`${m}/package.json`)).replace(/\\/g, "/")]];
      } catch {
        return [];
      }
    }),
  );
  const projectAliases = Object.fromEntries(Object.entries(o.aliases ?? {}).map(([k, v]) => [k, v.replace(/\\/g, "/")]));
  const reportFile = join(dir, `${id}.json`);
  const config = `import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
${(o.pluginImports ?? []).join("\n")}
export default defineConfig({
  root: ${JSON.stringify(o.root.replace(/\\/g, "/"))},
  cacheDir: ${JSON.stringify(cacheDir.split(sep).join("/"))},
  ${o.plugins ? `plugins: ${o.plugins},` : ""}
  resolve: { alias: ${JSON.stringify({ ...aliases, ...projectAliases })}, dedupe: ["react", "react-dom"] },
  // The test server serves the project's files, never the server's own: its data, databases, caches and secrets.
  server: { fs: { deny: [".env", ".env.*", "*.{crt,pem,key}", "**/.git/**", "**/*.db", "**/*.db-*", "**/*.sqlite*", "**/data/**", "**/out/**", "**/.cache/**", "/proc/**", "/etc/**"] } },
  // Modules supplied from Tulpar's copies live outside the project, where Vite's start-up scan does not
  // look: found mid-run, they would be optimized late and the page reloaded with a second React.
  ${Object.keys(aliases).length || o.optimize?.length ? `optimizeDeps: { include: ${JSON.stringify([...Object.keys(aliases), ...(o.optimize ?? [])])} },` : ""}
  test: {
    // Vitest's module cache lives in the workspace's node_modules, shared by every run: two runs at once (two
    // projects checked side by side) cleared and wrote it together (ENOTEMPTY). Each generated test runs once, so no
    // cache is kept, and nothing of one run's code is kept for another.
    fsModuleCache: false,
    globals: true,
    include: [${JSON.stringify(o.testFile.replace(/\\/g, "/"))}],
    ${o.setupFiles?.length ? `setupFiles: ${JSON.stringify(o.setupFiles)},` : ""}
    testTimeout: 15000,
    browser: {
      enabled: true,
      headless: true,
      // Nothing but the local test server is reachable: names do not resolve, and everything else, raw IP addresses
      // included, goes to a proxy that is not there (loopback is never proxied). WebRTC may not go around it.
      provider: playwright({ launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:9", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] } }),
      instances: [{ browser: "chromium" }],
      // A failure screenshot is a picture of someone's generated component, written outside the
      // job's folders and kept after it: none are taken.
      screenshotFailures: false,
    },
  },
});
`;
  await writeFile(configFile, config);
  try {
    const { code, output } = await run(process.execPath, [vitest, "run", "--config", configFile, "--reporter=json", `--outputFile=${reportFile}`], o.root, o.timeoutMs ?? 120_000);
    if (!existsSync(reportFile)) return { status: "failed", reason: `Vitest produced no report (exit ${code}). ${output.slice(-800)}` };
    // A run stopped while writing (its time ran out, the machine was busy) leaves an empty or cut-off report:
    // that says nothing about the tests, so it is said plainly and the run is made once more.
    let report: JestLikeReport;
    try {
      report = JSON.parse(await readFile(reportFile, "utf8")) as JestLikeReport;
    } catch {
      return { status: "failed", reason: `${CUT_OFF} (exit ${code}). ${output.slice(-400)}` };
    }
    const file = report.testResults[0];
    // No result for the file: Vitest failed before running it (the browser didn't start), which is not a pass.
    if (!file) return { status: "failed", reason: `Vitest ran no tests (exit ${code}). ${output.slice(-800)}` };
    const tests = (file?.assertionResults ?? []).map((a) => ({
      name: a.fullName || a.title,
      status: a.status === "passed" ? ("passed" as const) : a.status === "failed" ? ("failed" as const) : ("skipped" as const),
      ...(a.failureMessages?.length && { error: clean(a.failureMessages.join("\n")) }),
    }));
    // No tests and an unhandled error: the run broke before the file's tests were collected (the browser
    // did not launch), which says nothing about the file.
    const unhandled = /Unhandled Error[^\n]*\n(?:[^\n]*\n)*?\s*((?:\w*Error|browserType)[^\n]*)/.exec(output.replace(/\x1b\[[0-9;]*m/g, ""));
    if (!tests.length && unhandled) return { status: "failed", reason: `Vitest could not run the tests: ${unhandled[1]!.trim().slice(0, 300)}` };
    // "Failed to import test file" alone does not say why: the reason is in Vitest's own output.
    const why = /Failed to import test file/.test(file?.message ?? "") ? importError(output) : "";
    const fileError = file?.status === "failed" && !tests.some((t) => t.status === "failed") ? clean([file.message || "the test file failed", why].filter(Boolean).join(": ")) : undefined;
    return { status: "ran", runner: "Vitest in Chromium", tests, ...(fileError && { fileError }) };
  } finally {
    await rm(configFile, { force: true });
    await rm(reportFile, { force: true });
    if (shared) await rm(join(dir, "cache.lock"), { force: true });
    else await rm(cacheDir, { recursive: true, force: true });
  }
}

/** Takes the project's shared Vite cache, unless another run holds it (a lock older than 10 minutes is a crashed run's). */
async function takeCache(lock: string): Promise<boolean> {
  try {
    await (await open(lock, "wx")).close();
    return true;
  } catch {
    try {
      if (Date.now() - (await stat(lock)).mtimeMs < 600_000) return false;
      await rm(lock, { force: true });
      await (await open(lock, "wx")).close();
      return true;
    } catch {
      return false;
    }
  }
}

interface JestLikeReport {
  testResults: { status: string; message?: string; assertionResults: { title: string; fullName?: string; status: string; failureMessages?: string[] }[] }[];
}

/** The error lines Vitest printed while importing the file (e.g. a module that does not resolve). */
export function importError(output: string): string {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim());
  // A parse error: "[PARSE_ERROR] Expected `}` but found `EOF`", its place framed below ("╭─[ file.ts:93:7 ]").
  const parse = lines.find((l) => /^\[[A-Z_]+\] /.test(l));
  if (parse) {
    const where = lines.map((l) => /─\[ (.+?:\d+:\d+) \]/.exec(l)?.[1]).find(Boolean);
    return `${parse}${where ? ` at ${where}` : ""}`.slice(0, 500);
  }
  // Otherwise the error lines; esbuild's come in capitals ("file.ts:94:0: ERROR: Unexpected end of file").
  return lines.filter((l) => /error:|Cannot find|Failed to resolve|does not provide/i.test(l) && !/Failed to import test file|Failed to run dependency scan/.test(l)).slice(0, 3).join(" ").slice(0, 500);
}

/** First line of an assertion error, without the dev-server stack. */
function clean(message: string): string {
  return message
    .split("\n")
    .filter((l) => !/^\s+at /.test(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 400)
    .trim();
}

/**
 * The environment Vitest runs in: NODE_ENV=test whatever the server's is (in production, React's
 * production build has no act(), and every React test would fail), and none of the server's secrets.
 */
export function testEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(env).filter(([k]) => !/KEY|TOKEN|SECRET|PASSWORD|_PAT$|ACCESS_CODES|LICENSE|DATABASE|STRIPE/i.test(k)));
  return { ...kept, NODE_ENV: "test" };
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: testEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output = (output + d).slice(-4000)));
    child.stderr.on("data", (d) => (output = (output + d).slice(-4000)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}
