// What bounds the model bill: daily caps kept in the accounts database (a restart forgets nothing), a free share of
// them that never takes Pro's room, nothing counted for a refused request, and a switch that pauses generation. And
// Tulpar's own Figma token reads only the built-in kits.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ScriptedLlm } from "@tulpar/core";
import { Accounts } from "../src/accounts.ts";
import { startServer } from "../src/server.ts";

const repo = resolve(import.meta.dirname, "../..");
const dir = mkdtempSync(join(tmpdir(), "tulpar-spend-"));
const auth = { clientId: "id", clientSecret: "secret", sessionSecret: "s3cret", origin: "http://localhost", secureCookies: false };
// A model that never answers keeps jobs pending, so caps can be counted without any model call.
const never = { name: "never", generate: () => new Promise<never>(() => {}) } as unknown as ScriptedLlm;
// The built-in Carbon kit (examples/carbon-react tulpar.json figma.fileKey), and someone else's file.
const KIT = "https://www.figma.com/design/b8xYgmx2Js30XaldxPkOs9/Carbon?node-id=3906-50588";
const THEIRS = "https://www.figma.com/design/AAAAAAAAAAAAAAAAAAAAAA/Client?node-id=1-2";
const screenshot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// The databases may still be open on Windows: what cannot be removed now is left to the system's temp clean-up.
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* still open */
  }
});

async function serve(file: string, opts: { runsPerDay: number; trialRunsPerDay?: number }) {
  const accounts = new Accounts(file, { trial: 20, pro: 300 });
  const server = await startServer({ repoRoot: repo, llm: () => never, auth, accounts, runsPerHour: 100, maxQueue: 50, log: () => {}, rerank: false, ...opts }, 0);
  const keyFor = (githubId: number, login: string) => accounts.createToken(accounts.signIn({ githubId, login }).id, "figma");
  const ask = async (key: string, body: Record<string, unknown> = {}) => {
    const res = await fetch(`${server.url}/api/jobs`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ project: "carbon-react", name: `Card${Math.random().toString(36).slice(2, 8).toUpperCase()}`, image: screenshot, ...body }) });
    return { status: res.status, body: (await res.json()) as { error?: string; id?: string } };
  };
  return { accounts, server, keyFor, ask };
}

describe("spend limits", { timeout: 60_000 }, () => {
  it("keeps the day's count across a restart", async () => {
    const file = join(dir, "restart.db");
    const a = await serve(file, { runsPerDay: 2, trialRunsPerDay: 2 });
    const key = a.keyFor(1, "ana");
    expect((await a.ask(key)).status).toBe(202);
    expect((await a.ask(key)).status).toBe(202);
    await a.server.close();
    const b = await serve(file, { runsPerDay: 2, trialRunsPerDay: 2 });
    try {
      const third = await b.ask(b.keyFor(1, "ana"));
      expect(third.status).toBe(429);
      expect(third.body.error).toMatch(/today's generation limit/);
    } finally {
      await b.server.close();
    }
  });

  it("gives free use its own share, so Pro still runs when the free share is used", async () => {
    const s = await serve(join(dir, "share.db"), { runsPerDay: 10, trialRunsPerDay: 1 });
    try {
      const free = s.keyFor(2, "ben");
      expect((await s.ask(free)).status).toBe(202);
      const second = await s.ask(free);
      expect(second.status).toBe(429);
      expect(second.body.error).toMatch(/free generations are all used/);
      const proAccount = s.accounts.signIn({ githubId: 3, login: "cy" });
      s.accounts.setCustomer(proAccount.id, "cus_pro");
      s.accounts.applySubscription("cus_pro", "active", Math.floor(Date.now() / 1000));
      expect((await s.ask(s.accounts.createToken(proAccount.id, "figma"))).status).toBe(202);
      expect(s.accounts.startsToday("trial")).toBe(1);
      expect(s.accounts.startsToday("pro")).toBe(1);
    } finally {
      await s.server.close();
    }
  });

  it("counts nothing for a refused request, and pauses and resumes generation with the owner's switch", async () => {
    const s = await serve(join(dir, "pause.db"), { runsPerDay: 10 });
    try {
      const key = s.keyFor(4, "dee");
      expect((await s.ask(key, { project: "nope" })).status).toBe(400);
      expect(s.accounts.startsToday()).toBe(0);
      s.accounts.setSetting("generation_paused", "1");
      const paused = await s.ask(key);
      expect(paused.status).toBe(503);
      expect(paused.body.error).toMatch(/paused/);
      expect(s.accounts.startsToday()).toBe(0);
      s.accounts.setSetting("generation_paused", undefined);
      expect((await s.ask(key)).status).toBe(202);
      expect(s.accounts.startsToday()).toBe(1);
    } finally {
      await s.server.close();
    }
  });

  it("reads someone's own Figma file only with their token; the built-in kits with Tulpar's", async () => {
    const s = await serve(join(dir, "figma.db"), { runsPerDay: 10 });
    const saved = process.env.FIGMA_TOKEN;
    process.env.FIGMA_TOKEN = "tulpars-own-token";
    try {
      const key = s.keyFor(5, "eve");
      const theirs = await s.ask(key, { image: undefined, figmaUrl: THEIRS });
      expect(theirs.status).toBe(400);
      expect(theirs.body.error).toMatch(/needs your Figma token/);
      expect((await s.ask(key, { image: undefined, figmaUrl: THEIRS, figmaToken: "their-own" })).status).toBe(202);
      expect((await s.ask(key, { image: undefined, figmaUrl: KIT })).status).toBe(202);
    } finally {
      if (saved === undefined) delete process.env.FIGMA_TOKEN;
      else process.env.FIGMA_TOKEN = saved;
      await s.server.close();
    }
  });
});
