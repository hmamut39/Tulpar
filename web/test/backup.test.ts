// The nightly backup: requests signed as S3 (and R2) expect, the database copied whole and gzipped, put for the day
// of the month and as the latest, once a day, and every run logged.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Accounts } from "../src/accounts.ts";
import { backupFromEnv, backupNow, signV4, startBackups } from "../src/backup.ts";

describe("the nightly backup", () => {
  it("signs a request as AWS's own test suite says (get-vanilla)", () => {
    const authorization = signV4({
      method: "GET",
      path: "/",
      headers: { Host: "example.amazonaws.com", "X-Amz-Date": "20150830T123600Z" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      accessKey: "AKIDEXAMPLE",
      secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "service",
      amzDate: "20150830T123600Z",
    });
    expect(authorization).toBe("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  });

  it("is on only with all four settings", () => {
    expect(backupFromEnv({})).toBeUndefined();
    expect(backupFromEnv({ TULPAR_BACKUP_ENDPOINT: "https://a.r2.cloudflarestorage.com/", TULPAR_BACKUP_BUCKET: "b", TULPAR_BACKUP_ACCESS_KEY: "k" })).toBeUndefined();
    expect(backupFromEnv({ TULPAR_BACKUP_ENDPOINT: "https://a.r2.cloudflarestorage.com/", TULPAR_BACKUP_BUCKET: "b", TULPAR_BACKUP_ACCESS_KEY: "k", TULPAR_BACKUP_SECRET_KEY: "s" })).toMatchObject({ endpoint: "https://a.r2.cloudflarestorage.com", bucket: "b" });
  });

  it("puts the whole database, gzipped, for the day and as the latest, signed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tulpar-backup-"));
    const accounts = new Accounts(join(dir, "accounts.db"), { trial: 5, pro: 50 });
    accounts.signIn({ githubId: 1, login: "kept" });
    const puts: { url: string; auth: string; body: Buffer }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      puts.push({ url: String(url), auth: String((init.headers as Record<string, string>).authorization), body: Buffer.from(init.body as Uint8Array) });
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;
    const config = { endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "tulpar-backups", accessKey: "AK", secretKey: "SK" };
    const done = await backupNow(accounts, config, fake, new Date("2026-12-05T03:00:00Z"));
    expect(done.key).toBe("accounts/day-05.db.gz");
    expect(puts.map((p) => p.url)).toEqual(["https://acct.r2.cloudflarestorage.com/tulpar-backups/accounts/day-05.db.gz", "https://acct.r2.cloudflarestorage.com/tulpar-backups/accounts/latest.db.gz"]);
    expect(puts[0]!.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    // The copy is a working database with the account in it.
    const restored = join(dir, "restored.db");
    writeFileSync(restored, gunzipSync(puts[0]!.body));
    const db = new DatabaseSync(restored);
    expect((db.prepare("SELECT login FROM accounts").get() as { login: string }).login).toBe("kept");
    db.close();
  });

  it("runs once a day and logs each run, a failure too", async () => {
    const accounts = new Accounts(join(mkdtempSync(join(tmpdir(), "tulpar-backup-")), "a.db"), { trial: 5, pro: 50 });
    const lines: string[] = [];
    let status = 500;
    const fake = (async () => new Response("no", { status })) as unknown as typeof fetch;
    const config = { endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "b", accessKey: "AK", secretKey: "SK" };
    let stop = startBackups({ accounts, config, log: (l) => lines.push(l), firstDelayMs: 0, fetch: fake });
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "backup", ok: false, error: expect.stringMatching(/500/) });
    status = 200;
    stop = startBackups({ accounts, config, log: (l) => lines.push(l), firstDelayMs: 0, fetch: fake });
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(JSON.parse(lines[1]!)).toMatchObject({ event: "backup", ok: true });
    // Done today: a restart within the day does not back up again.
    stop = startBackups({ accounts, config, log: (l) => lines.push(l), firstDelayMs: 0, fetch: fake });
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(lines).toHaveLength(2);
  });
});
