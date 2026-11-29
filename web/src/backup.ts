// The nightly backup of the accounts database to Cloudflare R2 (S3's API), off Fly: if the volume were lost, the
// accounts, plans and usage are not. A consistent copy (VACUUM INTO), gzipped, put as accounts/day-<DD>.db.gz: one per
// day of the month, so the bucket always holds about the last month with nothing to delete, and accounts/latest.db.gz.
// The key may write to that bucket only (an R2 token scoped to it). Once a day, the first run ten minutes after a
// start when the last one is over 20 hours old; each one is logged ({"event":"backup"}), so a failure is seen.
// On when TULPAR_BACKUP_ENDPOINT, _BUCKET, _ACCESS_KEY and _SECRET_KEY are set. Restoring: docs/restore.md.

import { createHash, createHmac } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Accounts } from "./accounts.ts";

export interface BackupConfig {
  /** https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  /** R2's region is "auto". */
  region?: string;
}

export function backupFromEnv(env = process.env): BackupConfig | undefined {
  const { TULPAR_BACKUP_ENDPOINT, TULPAR_BACKUP_BUCKET, TULPAR_BACKUP_ACCESS_KEY, TULPAR_BACKUP_SECRET_KEY } = env;
  if (!TULPAR_BACKUP_ENDPOINT || !TULPAR_BACKUP_BUCKET || !TULPAR_BACKUP_ACCESS_KEY || !TULPAR_BACKUP_SECRET_KEY) return undefined;
  return { endpoint: TULPAR_BACKUP_ENDPOINT.replace(/\/+$/, ""), bucket: TULPAR_BACKUP_BUCKET, accessKey: TULPAR_BACKUP_ACCESS_KEY, secretKey: TULPAR_BACKUP_SECRET_KEY };
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/**
 * AWS Signature Version 4 for one request: the Authorization header, over the headers given (host and x-amz-date
 * among them) and the payload's hash. Path and query as they will be sent.
 */
export function signV4(o: { method: string; path: string; query?: string; headers: Record<string, string>; payloadHash: string; accessKey: string; secretKey: string; region: string; service: string; amzDate: string }): string {
  const names = Object.keys(o.headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")]));
  const canonical = [o.method, o.path, o.query ?? "", ...names.map((n) => `${n}:${lower[n]}`), "", names.join(";"), o.payloadHash].join("\n");
  const day = o.amzDate.slice(0, 8);
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", o.amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secretKey}`, day), o.region), o.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${o.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

/** Puts one object, signed. */
export async function putObject(config: BackupConfig, key: string, body: Buffer, fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = new URL(`${config.endpoint}/${config.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`);
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const payloadHash = sha256(body);
  const headers: Record<string, string> = { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, "content-type": "application/gzip" };
  const authorization = signV4({ method: "PUT", path: url.pathname, headers, payloadHash, accessKey: config.accessKey, secretKey: config.secretKey, region: config.region ?? "auto", service: "s3", amzDate });
  const { host: _host, ...sent } = headers;
  const res = await fetchImpl(url, { method: "PUT", headers: { ...sent, authorization }, body: new Uint8Array(body) });
  if (!res.ok) throw new Error(`the bucket answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** One backup now: the copy, gzipped, put for today's day of the month and as the latest. */
export async function backupNow(accounts: Accounts, config: BackupConfig, fetchImpl?: typeof fetch, now = new Date()): Promise<{ key: string; bytes: number }> {
  const file = join(tmpdir(), `tulpar-accounts-${process.pid}.db`);
  try {
    accounts.copyTo(file);
    const body = gzipSync(readFileSync(file));
    const key = `accounts/day-${String(now.getUTCDate()).padStart(2, "0")}.db.gz`;
    await putObject(config, key, body, fetchImpl);
    await putObject(config, "accounts/latest.db.gz", body, fetchImpl);
    return { key, bytes: body.length };
  } finally {
    rmSync(file, { force: true });
  }
}

const DAY = 86_400_000;

/** Backs up once a day (see above); returns a function that stops it. */
export function startBackups(o: { accounts: Accounts; config: BackupConfig; log: (line: string) => void; firstDelayMs?: number; fetch?: typeof fetch }): () => void {
  const run = async () => {
    const last = Number(o.accounts.setting("last_backup_at") ?? 0);
    if (Date.now() - last < 20 * 3_600_000) return;
    try {
      const done = await backupNow(o.accounts, o.config, o.fetch);
      o.accounts.setSetting("last_backup_at", String(Date.now()));
      o.log(JSON.stringify({ event: "backup", at: new Date().toISOString(), ok: true, ...done }));
    } catch (err) {
      o.log(JSON.stringify({ event: "backup", at: new Date().toISOString(), ok: false, error: (err as Error).message.slice(0, 300) }));
    }
  };
  const first = setTimeout(() => void run(), o.firstDelayMs ?? 600_000);
  const daily = setInterval(() => void run(), DAY / 4);
  first.unref();
  daily.unref();
  return () => {
    clearTimeout(first);
    clearInterval(daily);
  };
}
