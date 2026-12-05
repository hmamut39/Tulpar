// Payments with Stripe, through its REST API (no SDK).
//
// - Upgrade: a Stripe Checkout session for the Pro price, tied to the account's Stripe customer.
// - Manage: Stripe's billing portal (card, invoices, cancel), so Tulpar never handles card data.
// - The webhook is the only thing that changes a plan: every event's signature is verified
//   (Stripe-Signature, HMAC-SHA256 over "<timestamp>.<body>", 5-minute tolerance), and each event
//   is applied once.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Account, Accounts } from "./accounts.ts";

export interface BillingConfig {
  secretKey: string;
  /** The Pro plan's recurring price id (price_…). */
  priceId: string;
  webhookSecret: string;
  origin: string;
}

export function billingFromEnv(): BillingConfig | undefined {
  const { STRIPE_SECRET_KEY, STRIPE_PRICE_ID, STRIPE_WEBHOOK_SECRET, TULPAR_ORIGIN } = process.env;
  if (!STRIPE_SECRET_KEY || !STRIPE_PRICE_ID || !STRIPE_WEBHOOK_SECRET) return undefined;
  // The price new subscribers get: TULPAR_PRO_PRICE_ID (fly.toml; a price id is not a secret) over the older secret.
  return { secretKey: STRIPE_SECRET_KEY, priceId: process.env.TULPAR_PRO_PRICE_ID || STRIPE_PRICE_ID, webhookSecret: STRIPE_WEBHOOK_SECRET, origin: TULPAR_ORIGIN || "http://localhost:4173" };
}

/** A form-encoded call to the Stripe API. Nested objects use Stripe's bracket notation. */
export async function stripe<T = Record<string, unknown>>(config: Pick<BillingConfig, "secretKey">, method: "GET" | "POST", path: string, params: Record<string, unknown> = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  const body = new URLSearchParams();
  const add = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((v, i) => add(`${key}[${i}]`, v));
    else if (typeof value === "object") for (const [k, v] of Object.entries(value)) add(`${key}[${k}]`, v);
    else body.append(key, String(value));
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  const res = await fetchImpl(`https://api.stripe.com/v1${path}${method === "GET" && [...body].length ? `?${body}` : ""}`, {
    method,
    headers: { authorization: `Bearer ${config.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    ...(method === "POST" && { body }),
  });
  const json = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe: ${json.error?.message ?? res.status}`);
  return json;
}

/** The account's Stripe customer, created on first use. */
async function customerFor(account: Account, accounts: Accounts, config: BillingConfig, fetchImpl?: typeof fetch): Promise<string> {
  if (account.stripeCustomer) return account.stripeCustomer;
  const customer = await stripe<{ id: string }>(config, "POST", "/customers", { ...(account.email && { email: account.email }), name: account.name ?? account.login, metadata: { tulpar_account: account.id, github: account.login } }, fetchImpl);
  accounts.setCustomer(account.id, customer.id);
  return customer.id;
}

/**
 * Every price of Tulpar Pro, past and present: those marked tulpar_plan=pro in Stripe (stripe-setup.ts marks each),
 * and the one new subscribers get. A price change leaves earlier subscribers on their price, still Pro, still
 * counted. Asked again every ten minutes.
 */
const PRICE_IDS = new Map<string, { at: number; ids: Set<string> }>();
export async function tulparPriceIds(config: Pick<BillingConfig, "secretKey" | "priceId">, fetchImpl?: typeof fetch): Promise<Set<string>> {
  const known = PRICE_IDS.get(config.secretKey);
  if (known && Date.now() - known.at < 600_000 && known.ids.has(config.priceId)) return known.ids;
  const list = await stripe<{ data: { id: string; metadata?: Record<string, string> }[] }>(config, "GET", "/prices", { limit: 100 }, fetchImpl);
  const ids = new Set([config.priceId, ...list.data.filter((pr) => pr.metadata?.tulpar_plan === "pro").map((pr) => pr.id)]);
  PRICE_IDS.set(config.secretKey, { at: Date.now(), ids });
  return ids;
}

type Subscription = { status: string; current_period_start?: number; items: { data: { current_period_start?: number; price: { id: string } }[] } };
const STANDING: Record<string, number> = { active: 3, trialing: 3, past_due: 2, unpaid: 2, incomplete: 1 };

/**
 * What Stripe says now about a customer's Tulpar Pro subscription: the best standing of them (active beats past due
 * beats incomplete), or canceled when there is none. Events can arrive late or out of order (an "active" retried
 * after a "deleted"); the plan follows this, never one event's copy.
 */
export async function currentSubscription(customer: string, config: BillingConfig, fetchImpl?: typeof fetch): Promise<{ status: string; periodStart?: number }> {
  const list = await stripe<{ data: Subscription[] }>(config, "GET", "/subscriptions", { customer, status: "all", limit: 20 }, fetchImpl);
  const ours = await tulparPriceIds(config, fetchImpl);
  const tulpar = list.data.filter((s) => s.items.data.some((i) => ours.has(i.price.id)));
  const best = tulpar.sort((a, b) => (STANDING[b.status] ?? 0) - (STANDING[a.status] ?? 0))[0];
  if (!best || !(STANDING[best.status] ?? 0)) return { status: "canceled" };
  return { status: best.status, periodStart: best.current_period_start ?? best.items.data[0]?.current_period_start };
}

/** Sets a customer's plan from what Stripe says now (see currentSubscription). */
export async function syncCustomer(customer: string, accounts: Accounts, config: BillingConfig, fetchImpl?: typeof fetch): Promise<string> {
  const now = await currentSubscription(customer, config, fetchImpl);
  const account = accounts.applySubscription(customer, now.status, now.periodStart);
  return account ? `${account.login}: ${now.status} (from Stripe)` : "unknown customer";
}

export async function checkoutUrl(account: Account, accounts: Accounts, config: BillingConfig, fetchImpl?: typeof fetch): Promise<string> {
  const customer = await customerFor(account, accounts, config, fetchImpl);
  // Someone with a subscription already (one the webhook has not told us about yet, or a second tab) is sent to
  // Billing, never to a second checkout and a second charge.
  const existing = await currentSubscription(customer, config, fetchImpl);
  if ((STANDING[existing.status] ?? 0) >= 2) return portalUrl(account, accounts, config, fetchImpl);
  const session = await stripe<{ url: string }>(
    config,
    "POST",
    "/checkout/sessions",
    {
      mode: "subscription",
      customer,
      client_reference_id: account.id,
      line_items: [{ price: config.priceId, quantity: 1 }],
      allow_promotion_codes: true,
      // Sales tax and VAT, where Stripe Tax is set up for the account (TULPAR_STRIPE_TAX=1): Stripe works out what is
      // owed from the address it asks for, and business customers can give their tax id.
      ...(process.env.TULPAR_STRIPE_TAX === "1" && { automatic_tax: { enabled: true }, customer_update: { address: "auto", name: "auto" }, tax_id_collection: { enabled: true } }),
      // Tulpar's own terms on Tulpar's checkout only: the Stripe account's public details are shared with another product.
      custom_text: { submit: { message: `By subscribing you agree to Tulpar's Terms (${config.origin}/terms), Privacy Policy (${config.origin}/privacy) and Refund Policy (${config.origin}/refunds). Cancel any time from Billing.` } },
      success_url: `${config.origin}/?upgraded=1`,
      cancel_url: `${config.origin}/pricing`,
    },
    fetchImpl,
  );
  return session.url;
}

export async function portalUrl(account: Account, accounts: Accounts, config: BillingConfig, fetchImpl?: typeof fetch): Promise<string> {
  const customer = await customerFor(account, accounts, config, fetchImpl);
  const session = await stripe<{ url: string }>(config, "POST", "/billing_portal/sessions", { customer, return_url: `${config.origin}/` }, fetchImpl);
  return session.url;
}

/** Verifies a webhook's Stripe-Signature header against the raw body. */
export function verifyWebhook(body: string, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]).filter(([k]) => k === "t"));
  const t = Number(parts.t);
  const signatures = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !signatures.length || Math.abs(now / 1000 - t) > 300) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  return signatures.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), expected));
}

/** Applies one verified webhook event. Returns what it did, for the log. */
export function applyEvent(event: { id: string; type: string; data: { object: Record<string, unknown> } }, accounts: Accounts): string {
  if (!accounts.firstDelivery(event.id)) return "duplicate";
  const o = event.data.object;
  if (event.type === "checkout.session.completed") {
    // Links the customer to the account; the subscription events set the plan.
    const id = Number(o.client_reference_id);
    if (id && typeof o.customer === "string" && accounts.get(id) && !accounts.get(id)!.stripeCustomer) accounts.setCustomer(id, o.customer);
    return "linked";
  }
  if (event.type.startsWith("customer.subscription.")) {
    const status = event.type === "customer.subscription.deleted" ? "canceled" : String(o.status);
    // current_period_start lives on the subscription in older API versions, on its items in newer ones.
    const items = (o.items as { data?: { current_period_start?: number }[] } | undefined)?.data;
    const start = (o.current_period_start as number | undefined) ?? items?.[0]?.current_period_start;
    const account = typeof o.customer === "string" ? accounts.applySubscription(o.customer, status, start) : undefined;
    return account ? `${account.login}: ${status}` : "unknown customer";
  }
  return "ignored";
}

export interface Revenue {
  /** Active (or trialing) Tulpar Pro subscriptions. */
  subscribers: number;
  /** Monthly recurring revenue at list price, in dollars. */
  mrr: number;
  /** Money actually collected for Tulpar in the period, in dollars (after discounts). */
  collected: number;
  currency: string;
}

/**
 * Tulpar's revenue from Stripe. The account can be shared with another product, so only
 * subscriptions and invoice lines for Tulpar's own price are counted.
 */
export async function revenue(config: BillingConfig, days = 30, fetchImpl?: typeof fetch): Promise<Revenue> {
  type Sub = { status: string; items: { data: { quantity?: number; price: { id: string; unit_amount: number | null; currency: string } }[] } };
  type Line = { amount: number; price?: { id: string } | null; pricing?: { price_details?: { price?: string } } };
  type Invoice = { amount_paid: number; currency: string; lines: { data: Line[] } };
  let subscribers = 0;
  let mrrCents = 0;
  let currency = "usd";
  const ids = await tulparPriceIds(config, fetchImpl);
  for (const status of ["active", "trialing"]) {
    const subs = await stripe<{ data: Sub[] }>(config, "GET", "/subscriptions", { status, limit: 100 }, fetchImpl);
    for (const s of subs.data) {
      if (!s.items.data.some((i) => ids.has(i.price.id))) continue;
      subscribers++;
      for (const item of s.items.data) {
        if (!ids.has(item.price.id)) continue;
        mrrCents += (item.price.unit_amount ?? 0) * (item.quantity ?? 1);
        currency = item.price.currency;
      }
    }
  }
  const since = Math.floor(Date.now() / 1000) - days * 86_400;
  const invoices = await stripe<{ data: Invoice[] }>(config, "GET", "/invoices", { status: "paid", created: { gte: since }, limit: 100 }, fetchImpl);
  let collectedCents = 0;
  for (const inv of invoices.data) {
    const ours = inv.lines.data.filter((l) => ids.has(l.price?.id ?? l.pricing?.price_details?.price ?? ""));
    if (!ours.length) continue;
    // A paid invoice for Tulpar alone: what was paid. A mixed one: Tulpar's lines only.
    collectedCents += ours.length === inv.lines.data.length ? inv.amount_paid : ours.reduce((n, l) => n + l.amount, 0);
  }
  return { subscribers, mrr: mrrCents / 100, collected: collectedCents / 100, currency };
}
