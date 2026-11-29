// The sandbox connection (deploy/adapter-runner.ts and AdapterHost.connect): an adapter on another machine, sent the
// files each call needs, which writes them only inside the built-in projects.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdapterHost, filesFor, withoutSecrets } from "@tulpar/core";
import { writable } from "../../deploy/adapter-runner.ts";

const repo = resolve(import.meta.dirname, "../..");
const port = 18000 + Math.floor(Math.random() * 2000);

describe("the sandbox connection", { timeout: 120_000 }, () => {
  let runner: ChildProcess;

  beforeAll(async () => {
    runner = spawn(process.execPath, [join(repo, "deploy/adapter-runner.ts")], { env: { ...process.env, TULPAR_RUNNER_LOCAL: "1", PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((done) => runner.stdout!.on("data", (d) => /ready/.test(String(d)) && done()));
  });
  afterAll(() => runner?.kill());

  it("runs the named adapter there and answers calls as a local one does", async () => {
    const host = await AdapterHost.connect(`tcp://127.0.0.1:${port}`, "web-components");
    try {
      expect(host.remote).toBe(true);
      expect(host.manifest!.id).toBe("web-components");
      const conventions = await host.call("conventions", { root: join(repo, "examples/shoelace"), config: {} });
      expect(conventions.rules.length).toBeGreaterThan(0);
    } finally {
      await host.stop();
    }
  });

  it("refuses an adapter it does not know, and says the sandbox is unreachable when it is", async () => {
    await expect(AdapterHost.connect(`tcp://127.0.0.1:${port}`, "../../etc")).rejects.toThrow(/closed|exited/);
    await expect(AdapterHost.connect("tcp://127.0.0.1:1", "react")).rejects.toThrow(/could not be reached/);
  });

  it("gives an adapter's tools no keys, tokens, secrets or access codes, and everything else", () => {
    const env = withoutSecrets({ PATH: "/bin", HOME: "/home/node", OPENAI_API_KEY: "x", STRIPE_SECRET_KEY: "x", STRIPE_WEBHOOK_SECRET: "x", GITHUB_CLIENT_SECRET: "x", TULPAR_SESSION_SECRET: "x", FIGMA_TOKEN: "x", TULPAR_ACCESS_CODES: "x", OVSX_PAT: "x", FLY_API_TOKEN: "x", TULPAR_DOTNET_RUNNER: "http://r", PRIMEUI_LICENSE: "l" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH", "PRIMEUI_LICENSE", "TULPAR_DOTNET_RUNNER"]);
  });

  it("sends the folder of a call's entry, and writes only inside a built-in project", () => {
    const dir = join(repo, "examples/carbon-react/.tulpar/sandbox-test");
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    writeFileSync(join(dir, "Card.tsx"), "export default 1;");
    writeFileSync(join(dir, "node_modules", "skip.js"), "x");
    try {
      const files = filesFor({ root: join(repo, "examples/carbon-react"), entry: ".tulpar/sandbox-test/Card.tsx" });
      expect(files.map((f) => f.path)).toEqual([join(dir, "Card.tsx")]);
      expect(Buffer.from(files[0]!.base64, "base64").toString()).toBe("export default 1;");
      expect(filesFor({ root: "/x" })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(writable(join(repo, "examples/carbon-react/.tulpar/generated/Card/Card.tsx"))).toBe(true);
    expect(writable(join(repo, "examples/carbon-react/tulpar.json"))).toBe(false);
    expect(writable(join(repo, "examples/carbon-react/node_modules/react/index.js"))).toBe(false);
    expect(writable(join(repo, "web/src/server.ts"))).toBe(false);
    expect(writable(join(repo, "examples/carbon-react/.tulpar/../../../web/src/server.ts"))).toBe(false);
    expect(writable("/etc/passwd")).toBe(false);
  });
});
