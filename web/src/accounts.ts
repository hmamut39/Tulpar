// Accounts, plans and usage, in one SQLite file on the data volume (Node's built-in node:sqlite).
//
// - Everyone signs in with GitHub; a new account starts on the free trial.
// - Trial: TULPAR_TRIAL_GENERATIONS generations in total (default 20), no card.
// - Pro: TULPAR_PRO_GENERATIONS generations per billing month (default 300), while the Stripe
//   subscription is active or trialing. Stripe's webhook is the only thing that changes the plan.
// - A generation is counted when it is accepted, and refunded if it fails before reaching the
//   model, so a server error never costs a user their trial.
// - Apps (the VS Code extension) act for an account with a personal token. Only its SHA-256 is
//   stored, so the database cannot give a token away; signing in to an app again replaces it.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Plan = "trial" | "pro";

export interface Account {
  id: number;
  githubId: number;
  login: string;
  name: string | null;
  email: string | null;
  createdAt: string;
  plan: Plan;
  stripeCustomer: string | null;
  subscriptionStatus: string | null;
  /** Generations counted in the current allowance (all-time on the trial; this month on Pro). */
  used: number;
  /** When the current Pro month started (ISO), for the monthly reset. */
  periodStart: string | null;
}

export interface Allowance {
  plan: Plan;
  used: number;
  limit: number;
  remaining: number;
  /** Why the account cannot generate, if it cannot. */
  blocked?: string;
}

export interface GenerationRecord {
  at: string;
  account?: string | null;
  invite?: string | null;
  project: string;
  source: string;
  state: string;
  status?: string | null;
  attempts?: number | null;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens the provider served from its prompt cache. */
  cachedTokens?: number;
  /** Whether the first attempt passed every check that ran (null: no result). */
  firstPass?: boolean | null;
  /** The checks the result still fails. */
  failing?: string[];
  ms: number;
}

export interface DashboardStats {
  days: number;
  accounts: { total: number; recent: number; pro: number; lapsed: number };
  generations: { total: number; passed: number; failed: number; errors: number; invite: number; inputTokens: number; outputTokens: number; avgSeconds: number };
  series: { day: string; generations: number; signUps: number }[];
  topProjects: { project: string; generations: number }[];
  /** People's ratings of results, and their latest comments. */
  feedback: { up: number; down: number; comments: { at: string; project: string; status: string | null; rating: string; comment: string }[] };
  recentAccounts: { login: string; plan: string; status: string | null; used: number; createdAt: string }[];
  /**
   * Is Tulpar getting better: of the finished runs, how many passed on the first attempt, the attempts a run takes,
   * the share of input read from the prompt cache, and which checks the results still fail most.
   */
  quality: { finished: number; firstTry: number; avgAttempts: number; cachedShare: number; failingChecks: { check: string; runs: number }[] };
  /** The weekly drift check: its last runs, and the projects that passed before and fail now. */
  canary: { history: { at: string; project: string; status: string; firstPass: boolean; attempts: number; failing: string[] }[]; drift: string[] };
}

export interface CanaryRecord {
  at: string;
  project: string;
  status: string;
  firstPass: boolean;
  attempts: number;
  failing: string[];
  tokens: number;
}

export interface Limits {
  trial: number;
  pro: number;
}

export function limitsFromEnv(): Limits {
  return { trial: Number(process.env.TULPAR_TRIAL_GENERATIONS || 20), pro: Number(process.env.TULPAR_PRO_GENERATIONS || 300) };
}

const ACTIVE = new Set(["active", "trialing"]);

/** Who pays for a generation: a Pro account, a trial account, or an invite code. */
export type StartKind = "pro" | "trial" | "invite";

export class Accounts {
  readonly #db: DatabaseSync;
  readonly #limits: Limits;

  constructor(file: string, limits: Limits = limitsFromEnv()) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#limits = limits;
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY,
        github_id INTEGER NOT NULL UNIQUE,
        login TEXT NOT NULL,
        name TEXT,
        email TEXT,
        created_at TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'trial',
        stripe_customer TEXT UNIQUE,
        subscription_status TEXT,
        used INTEGER NOT NULL DEFAULT 0,
        period_start TEXT
      );
      CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, received_at TEXT NOT NULL);
      -- A charged generation until it finishes. Rows left when the server starts are runs a stop or a
      -- deploy cut short: they are refunded.
      -- What people thought of a result: the rating and an optional comment they typed. No design or code.
      CREATE TABLE IF NOT EXISTS feedback (job TEXT PRIMARY KEY, at TEXT NOT NULL, project TEXT NOT NULL, source TEXT NOT NULL, status TEXT, rating TEXT NOT NULL, comment TEXT);
      CREATE TABLE IF NOT EXISTS open_runs (job TEXT PRIMARY KEY, account INTEGER NOT NULL, started_at TEXT NOT NULL);
      -- Generations started each day (UTC), by who pays: the daily caps that bound the model bill, kept across restarts.
      CREATE TABLE IF NOT EXISTS daily_starts (day TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind));
      -- The owner's switches (generation paused), kept across restarts.
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      -- One row per finished generation, for the owner's dashboard: no design, code or token.
      CREATE TABLE IF NOT EXISTS generations (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        account TEXT,
        invite TEXT,
        project TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL,
        status TEXT,
        attempts INTEGER,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS generations_at ON generations (at);
      CREATE TABLE IF NOT EXISTS canary_runs (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        project TEXT NOT NULL,
        status TEXT NOT NULL,
        first_pass INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        failing TEXT,
        tokens INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS api_tokens (
        id INTEGER PRIMARY KEY,
        account INTEGER NOT NULL REFERENCES accounts (id),
        hash TEXT NOT NULL UNIQUE,
        app TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used TEXT
      );
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY,
        account INTEGER NOT NULL REFERENCES accounts (id),
        job TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL,
        png BLOB
      );
    `);
    // How many generations an open run charged (a page charges one per section and one for itself); databases
    // made before pages have the table without it.
    const columns = this.#db.prepare("PRAGMA table_info(open_runs)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "charged")) this.#db.exec("ALTER TABLE open_runs ADD COLUMN charged INTEGER NOT NULL DEFAULT 1");
    // The quality numbers (first-try passes, cached input, the checks that fail); databases made before them lack these.
    const gen = (this.#db.prepare("PRAGMA table_info(generations)").all() as { name: string }[]).map((c) => c.name);
    if (!gen.includes("cached_tokens")) this.#db.exec("ALTER TABLE generations ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0");
    if (!gen.includes("first_pass")) this.#db.exec("ALTER TABLE generations ADD COLUMN first_pass INTEGER");
    if (!gen.includes("failing")) this.#db.exec("ALTER TABLE generations ADD COLUMN failing TEXT");
  }

  /** The account for a GitHub user, created on first sign-in (on the trial). */
  signIn(user: { githubId: number; login: string; name?: string | null; email?: string | null }): Account {
    const now = new Date().toISOString();
    this.#db
      .prepare(`INSERT INTO accounts (github_id, login, name, email, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(github_id) DO UPDATE SET login = excluded.login, name = excluded.name, email = COALESCE(excluded.email, accounts.email)`)
      .run(user.githubId, user.login, user.name ?? null, user.email ?? null, now);
    return this.byGithub(user.githubId)!;
  }

  get(id: number): Account | undefined {
    return row(this.#db.prepare("SELECT * FROM accounts WHERE id = ?").get(id));
  }

  byGithub(githubId: number): Account | undefined {
    return row(this.#db.prepare("SELECT * FROM accounts WHERE github_id = ?").get(githubId));
  }

  byCustomer(customer: string): Account | undefined {
    return row(this.#db.prepare("SELECT * FROM accounts WHERE stripe_customer = ?").get(customer));
  }

  setCustomer(id: number, customer: string): void {
    this.#db.prepare("UPDATE accounts SET stripe_customer = ? WHERE id = ?").run(customer, id);
  }

  allowance(account: Account, now = new Date()): Allowance {
    if (account.plan === "pro" && ACTIVE.has(account.subscriptionStatus ?? "")) {
      const used = this.#monthStarted(account, now) ? 0 : account.used;
      return { plan: "pro", used, limit: this.#limits.pro, remaining: Math.max(0, this.#limits.pro - used), ...(used >= this.#limits.pro && { blocked: `You have used this month's ${this.#limits.pro} generations. They reset at the start of your next billing month.` }) };
    }
    // Pro whose payment failed (past_due, unpaid): blocked until the card is fixed, nothing else lost.
    if (account.plan === "pro") {
      return { plan: "pro", used: account.used, limit: this.#limits.pro, remaining: 0, blocked: "Your subscription payment did not go through. Update your payment method to keep generating." };
    }
    const limit = this.#limits.trial;
    const remaining = Math.max(0, limit - account.used);
    return { plan: "trial", used: account.used, limit, remaining, ...(!remaining && { blocked: `Your free trial's ${limit} generations are used. Upgrade to Pro to keep generating.` }) };
  }

  /**
   * Counts one generation if the allowance has room: `consumed` says whether it did. Synchronous,
   * so two requests at once cannot both take the last generation.
   */
  /** Charges `count` generations (a whole page: one per section and one for the page), all or none. */
  consume(id: number, now = new Date(), count = 1): Allowance & { consumed: boolean } {
    const account = this.get(id);
    if (!account) return { plan: "trial", used: 0, limit: 0, remaining: 0, blocked: "No such account.", consumed: false };
    const before = this.allowance(account, now);
    if (before.blocked) return { ...before, consumed: false };
    const fresh = account.plan === "pro" && this.#monthStarted(account, now);
    const remaining = fresh ? before.limit : before.remaining;
    if (remaining < count) return { ...before, consumed: false, blocked: `This page needs ${count} generations (one per section, one for the page); you have ${remaining} left.` };
    if (fresh) {
      // The new month starts on the billing date, not on the day of first use: periods never drift.
      this.#db.prepare("UPDATE accounts SET used = ?, period_start = ? WHERE id = ?").run(count, currentPeriod(account.periodStart!, now), id);
    } else {
      this.#db.prepare("UPDATE accounts SET used = used + ? WHERE id = ?").run(count, id);
    }
    return { ...this.allowance(this.get(id)!, now), consumed: true };
  }

  /** Generations started today (UTC), of one kind (pro, trial, invite) or all. */
  startsToday(kind?: StartKind, now = new Date()): number {
    const day = now.toISOString().slice(0, 10);
    const r = (kind
      ? this.#db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM daily_starts WHERE day = ? AND kind = ?").get(day, kind)
      : this.#db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM daily_starts WHERE day = ?").get(day)) as { n: number };
    return Number(r.n);
  }

  /** Counts generations started (or, with a negative count, gives them back) on the day they started. */
  countStarts(kind: StartKind, count: number, now = new Date()): void {
    const day = now.toISOString().slice(0, 10);
    this.#db
      .prepare("INSERT INTO daily_starts (day, kind, count) VALUES (?, ?, MAX(0, ?)) ON CONFLICT(day, kind) DO UPDATE SET count = MAX(0, count + ?)")
      .run(day, kind, count, count);
  }

  /** A consistent copy of the whole database at `file` (SQLite's VACUUM INTO), safe while the site runs. */
  copyTo(file: string): void {
    rmSync(file, { force: true });
    this.#db.prepare("VACUUM INTO ?").run(file);
  }

  setting(key: string): string | undefined {
    return (this.#db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setSetting(key: string, value: string | undefined): void {
    if (value === undefined) this.#db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.#db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Gives a generation back (it failed before reaching the model). */
  refund(id: number, count = 1): void {
    this.#db.prepare("UPDATE accounts SET used = MAX(0, used - ?) WHERE id = ?").run(count, id);
  }

  /** A person's rating of one result, once per job. False when that job was already rated. */
  recordFeedback(f: { job: string; project: string; source: string; status: string | null; rating: "up" | "down"; comment?: string }): boolean {
    const r = this.#db
      .prepare("INSERT OR IGNORE INTO feedback (job, at, project, source, status, rating, comment) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(f.job, new Date().toISOString(), f.project, f.source, f.status, f.rating, f.comment ?? null);
    return r.changes > 0;
  }

  /** Notes a charged generation as running. */
  openRun(job: string, account: number, charged = 1): void {
    this.#db.prepare("INSERT OR REPLACE INTO open_runs (job, account, started_at, charged) VALUES (?, ?, ?, ?)").run(job, account, new Date().toISOString(), charged);
  }

  /** The generation finished (whatever its outcome): it is no longer open. */
  closeRun(job: string): void {
    this.#db.prepare("DELETE FROM open_runs WHERE job = ?").run(job);
  }

  /** At start-up: generations still open were cut short by a stop or a deploy, so each is given back. Returns how many. */
  refundLostRuns(): number {
    const lost = this.#db.prepare("SELECT job, account, charged FROM open_runs").all() as { job: string; account: number; charged: number }[];
    for (const run of lost) {
      this.refund(run.account, run.charged);
      this.closeRun(run.job);
    }
    return lost.length;
  }

  /**
   * Applies a subscription's state from Stripe. Becoming Pro starts a fresh month; anything that
   * is not active or trialing leaves the account unable to generate until payment is fixed.
   */
  applySubscription(customer: string, status: string, periodStart?: number): Account | undefined {
    const account = this.byCustomer(customer);
    if (!account) return undefined;
    const active = ACTIVE.has(status);
    const start = periodStart ? new Date(periodStart * 1000).toISOString() : new Date().toISOString();
    const becomingPro = active && !(account.plan === "pro" && ACTIVE.has(account.subscriptionStatus ?? ""));
    // A renewal (Stripe starts a new billing period) gives the month's generations back, on the billing date.
    const renewed = active && !becomingPro && !!periodStart && (!account.periodStart || start > account.periodStart);
    const fresh = becomingPro || renewed;
    this.#db
      .prepare("UPDATE accounts SET plan = ?, subscription_status = ?, used = CASE WHEN ? THEN 0 ELSE used END, period_start = CASE WHEN ? THEN ? ELSE period_start END WHERE id = ?")
      .run(active || status === "past_due" || status === "unpaid" ? "pro" : status === "canceled" ? "trial" : account.plan, status, fresh ? 1 : 0, fresh ? 1 : 0, start, account.id);
    if (status === "canceled") this.#db.prepare("UPDATE accounts SET used = ? WHERE id = ?").run(this.#limits.trial, account.id); // back on a used-up trial
    return this.get(account.id);
  }

  /** True the first time an event id is seen (Stripe retries deliveries). */
  firstDelivery(eventId: string): boolean {
    const result = this.#db.prepare("INSERT OR IGNORE INTO stripe_events (id, received_at) VALUES (?, ?)").run(eventId, new Date().toISOString());
    return Number(result.changes) > 0;
  }

  /** Records a finished generation (what ran and what it cost; never the design, the code or a token). */
  recordGeneration(g: GenerationRecord): void {
    this.#db
      .prepare("INSERT INTO generations (at, account, invite, project, source, state, status, attempts, input_tokens, output_tokens, cached_tokens, first_pass, failing, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(g.at, g.account ?? null, g.invite ?? null, g.project, g.source, g.state, g.status ?? null, g.attempts ?? null, g.inputTokens, g.outputTokens, g.cachedTokens ?? 0, g.firstPass == null ? null : g.firstPass ? 1 : 0, g.failing?.length ? g.failing.join(",") : null, g.ms);
  }

  /** One project's result in a weekly drift check (web/src/canary.ts). */
  recordCanary(c: CanaryRecord): void {
    this.#db
      .prepare("INSERT INTO canary_runs (at, project, status, first_pass, attempts, failing, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(c.at, c.project, c.status, c.firstPass ? 1 : 0, c.attempts, c.failing.length ? c.failing.join(",") : null, c.tokens);
  }

  /** When the last drift check ran, if ever. */
  lastCanary(): string | undefined {
    return (this.#db.prepare("SELECT MAX(at) AS at FROM canary_runs").get() as { at: string | null }).at ?? undefined;
  }

  /** The last drift checks, newest first, and the projects that passed the check before and fail the latest one. */
  canary(runs = 6): DashboardStats["canary"] {
    const ats = (this.#db.prepare("SELECT DISTINCT at FROM canary_runs ORDER BY at DESC LIMIT ?").all(runs) as { at: string }[]).map((r) => r.at);
    const rows = ats.length
      ? (this.#db.prepare(`SELECT at, project, status, first_pass AS firstPass, attempts, failing FROM canary_runs WHERE at >= ? ORDER BY at DESC, project`).all(ats.at(-1)!) as { at: string; project: string; status: string; firstPass: number; attempts: number; failing: string | null }[])
      : [];
    const history = rows.map((r) => ({ at: r.at, project: r.project, status: r.status, firstPass: !!r.firstPass, attempts: r.attempts, failing: r.failing ? r.failing.split(",") : [] }));
    const ok = (s: string) => s === "verified" || s === "unchecked-remain";
    const [latest, before] = ats;
    const drift = latest && before
      ? history.filter((h) => h.at === latest && !ok(h.status) && history.some((p) => p.at === before && p.project === h.project && ok(p.status))).map((h) => h.project)
      : [];
    return { history, drift };
  }

  /** What the owner's dashboard shows, from this database (revenue comes from Stripe). */
  stats(days = 30, now = new Date()): DashboardStats {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const one = (sql: string, ...args: (string | number)[]) => this.#db.prepare(sql).get(...args) as Record<string, number | null>;
    const all = (sql: string, ...args: (string | number)[]) => this.#db.prepare(sql).all(...args) as Record<string, unknown>[];
    const acc = one(`SELECT COUNT(*) AS total, SUM(created_at >= ?) AS recent, SUM(plan = 'pro' AND subscription_status IN ('active','trialing')) AS pro, SUM(plan = 'pro' AND subscription_status NOT IN ('active','trialing')) AS lapsed FROM accounts`, since);
    const gen = one(
      `SELECT COUNT(*) AS total, SUM(state = 'done' AND status IN ('verified','unchecked-remain')) AS passed, SUM(state = 'done' AND status = 'failed') AS failed, SUM(state = 'error') AS errors,
              SUM(input_tokens) AS input, SUM(output_tokens) AS output, AVG(ms) AS avgMs, SUM(invite IS NOT NULL) AS invite FROM generations WHERE at >= ?`,
      since,
    );
    const perDay = (table: string, column: string) =>
      Object.fromEntries(all(`SELECT substr(${column}, 1, 10) AS day, COUNT(*) AS n FROM ${table} WHERE ${column} >= ? GROUP BY day`, since).map((x) => [String(x.day), Number(x.n)]));
    const generationsPerDay = perDay("generations", "at");
    const signUpsPerDay = perDay("accounts", "created_at");
    const series = Array.from({ length: days }, (_, i) => new Date(now.getTime() - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10)).map((day) => ({ day, generations: generationsPerDay[day] ?? 0, signUps: signUpsPerDay[day] ?? 0 }));
    return {
      days,
      accounts: { total: Number(acc.total ?? 0), recent: Number(acc.recent ?? 0), pro: Number(acc.pro ?? 0), lapsed: Number(acc.lapsed ?? 0) },
      generations: { total: Number(gen.total ?? 0), passed: Number(gen.passed ?? 0), failed: Number(gen.failed ?? 0), errors: Number(gen.errors ?? 0), invite: Number(gen.invite ?? 0), inputTokens: Number(gen.input ?? 0), outputTokens: Number(gen.output ?? 0), avgSeconds: Math.round(Number(gen.avgMs ?? 0) / 1000) },
      series,
      topProjects: all(`SELECT project, COUNT(*) AS n FROM generations WHERE at >= ? GROUP BY project ORDER BY n DESC LIMIT 8`, since).map((x) => ({ project: String(x.project), generations: Number(x.n) })),
      feedback: (() => {
        const f = one(`SELECT SUM(rating = 'up') AS up, SUM(rating = 'down') AS down FROM feedback WHERE at >= ?`, since);
        const comments = all(`SELECT at, project, status, rating, comment FROM feedback WHERE at >= ? AND comment IS NOT NULL ORDER BY at DESC LIMIT 10`, since).map((x) => ({ at: String(x.at), project: String(x.project), status: (x.status as string | null) ?? null, rating: String(x.rating), comment: String(x.comment) }));
        return { up: Number(f.up ?? 0), down: Number(f.down ?? 0), comments };
      })(),
      recentAccounts: all(`SELECT login, plan, subscription_status AS status, used, created_at AS createdAt FROM accounts ORDER BY created_at DESC LIMIT 15`).map((x) => ({ login: String(x.login), plan: String(x.plan), status: (x.status as string | null) ?? null, used: Number(x.used), createdAt: String(x.createdAt) })),
      quality: (() => {
        // Runs recorded before these numbers existed (first_pass is null) are left out of them.
        const q = one(`SELECT COUNT(*) AS finished, SUM(first_pass) AS firstTry, AVG(attempts) AS attempts, SUM(cached_tokens) AS cached, SUM(input_tokens) AS input FROM generations WHERE at >= ? AND state = 'done' AND first_pass IS NOT NULL`, since);
        const counts = new Map<string, number>();
        for (const row of all(`SELECT failing FROM generations WHERE at >= ? AND failing IS NOT NULL`, since)) for (const id of String(row.failing).split(",")) counts.set(id, (counts.get(id) ?? 0) + 1);
        const finished = Number(q.finished ?? 0);
        return {
          finished,
          firstTry: finished ? Math.round((100 * Number(q.firstTry ?? 0)) / finished) : 0,
          avgAttempts: Math.round(Number(q.attempts ?? 0) * 10) / 10,
          cachedShare: Number(q.input ?? 0) ? Math.round((100 * Number(q.cached ?? 0)) / Number(q.input)) : 0,
          failingChecks: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([check, runs]) => ({ check, runs })),
        };
      })(),
      canary: this.canary(),
    };
  }

  /** A new token for an app to act as the account. Shown once; one per app, so signing in again replaces the old one. */
  createToken(accountId: number, app: string): string {
    const token = `tlp_${randomBytes(32).toString("base64url")}`;
    this.#db.prepare("DELETE FROM api_tokens WHERE account = ? AND app = ?").run(accountId, app);
    this.#db.prepare("INSERT INTO api_tokens (account, hash, app, created_at) VALUES (?, ?, ?, ?)").run(accountId, tokenHash(token), app, new Date().toISOString());
    return token;
  }

  /** The account a token acts for, or undefined for an unknown or revoked one. */
  byToken(token: string): Account | undefined {
    if (!/^tlp_[\w-]{43}$/.test(token)) return undefined;
    const found = this.#db.prepare("SELECT id, account FROM api_tokens WHERE hash = ?").get(tokenHash(token)) as { id: number; account: number } | undefined;
    if (!found) return undefined;
    this.#db.prepare("UPDATE api_tokens SET last_used = ? WHERE id = ?").run(new Date().toISOString(), found.id);
    return this.get(found.account);
  }

  /** Signs every app out of the account. */
  revokeTokens(accountId: number): number {
    return Number(this.#db.prepare("DELETE FROM api_tokens WHERE account = ?").run(accountId).changes);
  }

  /**
   * A result kept at a link of its own, for its owner to show someone: the same job shared again gets the same link.
   * The id is random and unguessable; only someone given the link can open it.
   */
  createShare(accountId: number, job: string, data: unknown, png?: Buffer): string {
    const existing = this.#db.prepare("SELECT id FROM shares WHERE job = ?").get(job) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = randomBytes(12).toString("base64url");
    this.#db.prepare("INSERT INTO shares (id, account, job, created_at, data, png) VALUES (?, ?, ?, ?, ?, ?)").run(id, accountId, job, new Date().toISOString(), JSON.stringify(data), png ?? null);
    return id;
  }

  /** A shared result, or undefined (never shared, or no longer). */
  share(id: string): { account: number; createdAt: string; data: unknown; png?: Buffer } | undefined {
    if (!/^[\w-]{16}$/.test(id)) return undefined;
    const row = this.#db.prepare("SELECT account, created_at, data, png FROM shares WHERE id = ?").get(id) as { account: number; created_at: string; data: string; png: Uint8Array | null } | undefined;
    return row && { account: row.account, createdAt: row.created_at, data: JSON.parse(row.data), ...(row.png && { png: Buffer.from(row.png) }) };
  }

  /** How many results an account has shared. */
  shareCount(accountId: number): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM shares WHERE account = ?").get(accountId) as { n: number }).n;
  }

  /** Stops sharing: the link no longer opens. Only the owner's own shares; false when there was nothing to remove. */
  deleteShare(id: string, accountId: number): boolean {
    return Number(this.#db.prepare("DELETE FROM shares WHERE id = ? AND account = ?").run(id, accountId).changes) > 0;
  }

  close(): void {
    this.#db.close();
  }

  /** A Pro month has passed since the period started: the allowance resets on the next generation. */
  #monthStarted(account: Account, now: Date): boolean {
    if (!account.periodStart) return false;
    const next = new Date(account.periodStart);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return now >= next;
  }
}

function row(r: unknown): Account | undefined {
  if (!r) return undefined;
  const x = r as Record<string, unknown>;
  return {
    id: Number(x.id),
    githubId: Number(x.github_id),
    login: String(x.login),
    name: (x.name as string | null) ?? null,
    email: (x.email as string | null) ?? null,
    createdAt: String(x.created_at),
    plan: x.plan === "pro" ? "pro" : "trial",
    stripeCustomer: (x.stripe_customer as string | null) ?? null,
    subscriptionStatus: (x.subscription_status as string | null) ?? null,
    used: Number(x.used),
    periodStart: (x.period_start as string | null) ?? null,
  };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The start of the billing month that contains `now`, counted in whole months from the first period's start. */
function currentPeriod(first: string, now: Date): string {
  const start = new Date(first);
  let months = (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + now.getUTCMonth() - start.getUTCMonth();
  const at = (m: number) => {
    const d = new Date(start);
    d.setUTCMonth(start.getUTCMonth() + m);
    return d;
  };
  if (at(months) > now) months--;
  return at(months).toISOString();
}
