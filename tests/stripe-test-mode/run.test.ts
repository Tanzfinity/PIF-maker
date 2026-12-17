/**
 * Stripe TEST-MODE run (Milestone 4). Not part of `npm test` or CI: it needs a Stripe test-mode
 * key and network access to api.stripe.com, and creates test-mode objects only.
 *
 *   STRIPE_TEST_MODE_RUN=1 NODE_USE_ENV_PROXY=1 STRIPE_SECRET_KEY=sk_test_... \
 *     npx vitest run --project stripe
 *
 * Stripe cannot deliver webhooks to a development container, so the run reads the events Stripe
 * produced from the Events API and passes each through the application's webhook handler, signed
 * with a local secret. Everything after signature verification is the production path, including
 * fetch-on-event against the real Stripe objects. Live keys and live objects are refused.
 *
 * Hosted Checkout pages cannot be completed without a browser on checkout.stripe.com, so pack
 * purchases are verified up to session creation and expiry; subscription payments, renewal,
 * failure, refund, dispute and cancellation are produced with a test clock and test cards.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureCatalog } from '@/lib/payments/catalog';
import { confirmStripePrice, createCheckout, type CheckoutDeps } from '@/lib/payments/checkout';
import { loadPricing, type PriceEntry } from '@/lib/payments/pricing';
import { createStripeApi, STRIPE_API_VERSION } from '@/lib/payments/stripe';
import { handleStripeWebhook, reconcileRecentPayments, type WebhookDeps } from '@/lib/payments/webhook';
import { balance, createUser, one, pool, setClock, sql, svc } from '../integration/db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const key = process.env.STRIPE_SECRET_KEY ?? '';
if (!/^(sk|rk)_test_/.test(key)) throw new Error('A Stripe test-mode key is required (live keys are refused).');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('needs the local stack (.env.local)');

const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const client = new Stripe(key, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient() });
const api = createStripeApi(key);
const WHSEC = 'whsec_localtestmoderun';
const deps: WebhookDeps = { api, db, webhookSecret: WHSEC, taxMode: 'off', allowLive: false };
const report: Record<string, unknown> = {
  started_at: new Date().toISOString(),
  api_version: STRIPE_API_VERSION,
  steps: [],
};
const step = (name: string, data: Record<string, unknown>) => (report.steps as unknown[]).push({ name, ...data });

let prices: PriceEntry[] = [];
const clocks: string[] = [];
const seen = new Set<string>();
const outcomes: Record<string, number> = {};
const HANDLED =
  /^(checkout\.session\.|customer\.subscription\.|invoice\.(paid|payment_succeeded|payment_failed)|charge\.refunded|charge\.dispute\.)/;

/** Reads new events from Stripe and passes each through the webhook handler. */
async function feed(until: (types: Set<string>) => boolean, label: string, timeoutMs = 90_000) {
  const types = new Set<string>();
  const start = Date.now();
  for (;;) {
    const events: Stripe.Event[] = [];
    let starting_after: string | undefined;
    for (let page = 0; page < 3; page++) {
      const res = await client.events.list({ limit: 100, starting_after });
      events.push(...res.data);
      if (!res.has_more) break;
      starting_after = res.data.at(-1)?.id;
    }
    const fresh = events.filter((e) => !seen.has(e.id) && HANDLED.test(e.type)).reverse();
    for (const ev of fresh) {
      seen.add(ev.id);
      expect(ev.livemode).toBe(false);
      const payload = JSON.stringify(ev);
      const signature = client.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
      const res = await handleStripeWebhook(payload, signature, deps);
      const tag = `${ev.type} → ${res.status} ${String(res.body.outcome ?? (res.body.duplicate ? 'duplicate' : res.body.error))}`;
      outcomes[tag] = (outcomes[tag] ?? 0) + 1;
      // Like Stripe, deliver a failed event again later (on the next poll).
      if (res.status >= 500) {
        seen.delete(ev.id);
        continue;
      }
      types.add(ev.type);
    }
    if (until(types)) return types;
    if (Date.now() - start > timeoutMs)
      throw new Error(`${label}: expected events did not arrive (saw ${[...types].join(', ')})`);
    await new Promise((r) => setTimeout(r, 2500));
  }
}

async function advance(clock: string, toUnix: number) {
  await client.testHelpers.testClocks.advance(clock, { frozen_time: toUnix });
  for (let i = 0; i < 120; i++) {
    const c = await client.testHelpers.testClocks.retrieve(clock);
    if (c.status === 'ready') return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('test clock did not become ready');
}

/** An organisation with a Stripe test customer on its own test clock and a default card. */
async function clockedCustomer(card: string, name: string) {
  const now = Math.floor(Date.now() / 1000);
  const clock = await client.testHelpers.testClocks.create({ frozen_time: now, name });
  clocks.push(clock.id);
  const u = await createUser(name);
  const customer = await client.customers.create({
    name,
    test_clock: clock.id,
    metadata: { organisation_id: u.orgId },
  });
  const pm = await client.paymentMethods.attach(card, { customer: customer.id });
  await client.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } });
  await svc('link_stripe_customer', [u.orgId, u.userId, customer.id]);
  return { ...u, customer: customer.id, clock: clock.id, now };
}

const price = (k: string) => prices.find((p) => p.key === k)!;
const iso = (s: number) => new Date(s * 1000).toISOString();

beforeAll(async () => {
  const cat = await ensureCatalog(client, { allowLive: false, returnUrl: 'http://localhost:3000/dashboard/credits' });
  expect(cat.livemode).toBe(false);
  prices = loadPricing(
    Object.fromEntries(Object.entries(cat.prices).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])),
  );
  for (const p of prices) await confirmStripePrice(p, { api, db });
  step('catalogue', {
    livemode: cat.livemode,
    prices: cat.prices,
    portal: cat.portalConfiguration,
    created_now: cat.created.length,
  });
  // Skip events from before this run (Stripe keeps 30 days of events).
  for await (const e of client.events.list({ limit: 100 })) seen.add(e.id);
}, 120_000);

afterAll(async () => {
  for (const c of clocks) await client.testHelpers.testClocks.del(c).catch(() => undefined);
  await setClock(null);
  report.outcomes = outcomes;
  report.finished_at = new Date().toISOString();
  if (process.env.STRIPE_TEST_MODE_OUT)
    writeFileSync(process.env.STRIPE_TEST_MODE_OUT, JSON.stringify(report, null, 2));
  await pool.end();
}, 120_000);

describe('Stripe test mode', () => {
  it('confirms every configured price against Stripe and records the price ids', async () => {
    const rows = await sql<{ key: string; stripe_price_id: string; stripe_livemode: boolean }>(
      `select key, stripe_price_id, stripe_livemode from public.credit_products order by key`,
    );
    expect(rows.every((r) => r.stripe_price_id?.startsWith('price_') && r.stripe_livemode === false)).toBe(true);
  });

  it('creates hosted Checkout sessions with the approved prices; expiry is recorded', async () => {
    const u = await createUser('Test-mode checkout');
    const cdeps: CheckoutDeps = {
      api,
      db,
      prices,
      env: {
        APP_URL: 'http://localhost:3000',
        TAX_MODE: 'off',
        TAX_ID_COLLECTION: false,
        TAX_REQUIRE_BILLING_ADDRESS: true,
        CHECKOUT_EXPIRY_MINUTES: 30,
        STRIPE_PORTAL_CONFIGURATION: undefined,
      },
    };
    const sessions: Record<string, unknown>[] = [];
    // Stage 7.3b: the four monthly tiers are the plans offered. One subscription checkout may be open
    // per organisation, so each tier is tried by its own organisation.
    const orgFor: Record<string, { orgId: string; userId: string }> = {};
    for (const t of ['plan_starter', 'plan_basic', 'plan_professional', 'plan_business']) {
      orgFor[t] = await createUser(`Test-mode ${t}`);
    }
    const tierOrgs = Object.values(orgFor).map((o) => o.orgId);
    for (const k of [
      'credits_1',
      'credits_5',
      'credits_10',
      'credits_25',
      'plan_starter',
      'plan_basic',
      'plan_professional',
      'plan_business',
    ] as const) {
      const who = orgFor[k] ?? u;
      const link = await createCheckout(
        { organisationId: who.orgId, actorId: who.userId, productKey: k, nonce: crypto.randomUUID(), ipCountry: 'GB' },
        cdeps,
      );
      expect(link).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      const row = await one<{ stripe_checkout_session_id: string }>(
        `select stripe_checkout_session_id from public.checkout_sessions where organisation_id = $1 and product_key = $2`,
        [who.orgId, k],
      );
      const s = await client.checkout.sessions.retrieve(row.stripe_checkout_session_id);
      expect(s.livemode).toBe(false);
      expect(s.amount_total).toBe(price(k).amountMinor);
      expect(s.currency).toBe('gbp');
      expect(s.client_reference_id).toBe(who.orgId);
      if (k.startsWith('plan_')) expect(s.mode).toBe('subscription');
      sessions.push({
        product: k,
        mode: s.mode,
        amount_total: s.amount_total,
        status: s.status,
        automatic_tax: s.automatic_tax?.enabled,
      });
      await client.checkout.sessions.expire(s.id);
    }
    // Stage 7.3b (D61): a new legacy checkout is refused before any Stripe call.
    const before = (await client.checkout.sessions.list({ limit: 1 })).data[0]?.id;
    for (const k of ['plan_monthly', 'plan_annual'] as const) {
      const err = await createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey: k, nonce: crypto.randomUUID(), ipCountry: 'GB' },
        cdeps,
      ).catch((e: unknown) => e);
      expect((err as { code?: string }).code, k).toBe('PRODUCT_UNAVAILABLE');
    }
    expect((await client.checkout.sessions.list({ limit: 1 })).data[0]?.id).toBe(before);
    await feed((t) => t.has('checkout.session.expired'), 'expired sessions');
    const statuses = await sql<{ status: string }>(
      `select status from public.checkout_sessions where organisation_id = any($1)`,
      [[u.orgId, ...tierOrgs]],
    );
    expect(statuses).toHaveLength(8);
    expect(statuses.every((r) => r.status === 'expired')).toBe(true);
    // The organisation can start a new subscription checkout once the open one expired.
    expect(await svc('subscription_checkout_allowed', [u.orgId, u.userId])).toEqual({ allowed: true });
    expect((await balance(u.orgId)).purchased_available).toBe(0);
    step('checkout', { sessions, all_expired_recorded: true, credits_granted: 0, legacy_checkout_refused: true });
  }, 300_000);

  it('Stage 7.3b: a tier subscription grants its own monthly credits on the first paid invoice', async () => {
    const c = await clockedCustomer('pm_card_visa', 'Test-mode Business subscriber');
    await setClock(iso(c.now + 60));
    await client.subscriptions.create({
      customer: c.customer,
      items: [{ price: price('plan_business').stripePriceId! }],
      metadata: { organisation_id: c.orgId },
    });
    await feed((t) => t.has('invoice.paid') && t.has('customer.subscription.created'), 'tier first invoice');
    expect((await balance(c.orgId)).allowance_available).toBe(40);
    const row = await one<{ credits_per_period: number; key: string; amount_total_minor: number }>(
      `select s.credits_per_period, p.key, y.amount_total_minor from public.subscriptions s
         join public.credit_products p on p.id = s.credit_product_id
         join public.payments y on y.organisation_id = s.organisation_id
        where s.organisation_id = $1`,
      [c.orgId],
    );
    expect(row).toEqual({ credits_per_period: 40, key: 'plan_business', amount_total_minor: 1400 });
    step('tier_first_invoice', row);
  }, 300_000);

  // Legacy (D61): an existing £2 subscriber, created directly in Stripe as before the retirement.
  it('subscription: first payment, renewal, failed renewal, refund and cancellation', async () => {
    const c = await clockedCustomer('pm_card_visa', 'Test-mode subscriber');
    await setClock(iso(c.now + 60));
    const sub = await client.subscriptions.create({
      customer: c.customer,
      items: [{ price: price('plan_monthly').stripePriceId! }],
      metadata: { organisation_id: c.orgId },
    });
    await feed((t) => t.has('invoice.paid') && t.has('customer.subscription.created'), 'first invoice');
    expect((await balance(c.orgId)).allowance_available).toBe(5);
    const first = await one<{ status: string; amount_total_minor: number }>(
      `select status, amount_total_minor from public.payments where organisation_id = $1`,
      [c.orgId],
    );
    expect(first).toEqual({ status: 'paid', amount_total_minor: 200 });
    step('subscription_first_invoice', { allowance: 5, payment: first });

    // Renewal one month later.
    const fresh = await client.subscriptions.retrieve(sub.id);
    const end1 = fresh.items.data[0].current_period_end;
    await advance(c.clock, end1 + 3600);
    await setClock(iso(end1 + 3600));
    await feed((t) => t.has('invoice.paid'), 'renewal');
    expect((await balance(c.orgId)).allowance_available).toBe(5);
    const expiry = await sql(
      `select quantity from public.credit_transactions where organisation_id = $1 and type = 'subscription_expiry'`,
      [c.orgId],
    );
    expect(expiry).toEqual([{ quantity: -5 }]);
    step('renewal', { allowance: 5, expired_previous: 5 });

    // The card starts declining: the next renewal fails.
    const failing = await client.paymentMethods.attach('pm_card_chargeCustomerFail', { customer: c.customer });
    await client.customers.update(c.customer, { invoice_settings: { default_payment_method: failing.id } });
    const end2 = (await client.subscriptions.retrieve(sub.id)).items.data[0].current_period_end;
    await advance(c.clock, end2 + 3600);
    await setClock(iso(end2 + 3600));
    await feed((t) => t.has('invoice.payment_failed'), 'failed renewal');
    expect((await balance(c.orgId)).allowance_available).toBe(0);
    const state = await one<{ status: string }>(
      `select status from public.subscriptions where stripe_subscription_id = $1`,
      [sub.id],
    );
    const failed = await sql(`select status from public.payments where organisation_id = $1 and status = 'failed'`, [
      c.orgId,
    ]);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    step('failed_renewal', { allowance: 0, subscription_status: state.status, failed_payments: failed.length });

    // Refund the renewal invoice in full.
    const paid = await client.invoices.list({
      subscription: sub.id,
      status: 'paid',
      limit: 10,
      expand: ['data.payments'],
    });
    const latestPaid = paid.data[0];
    const pi = latestPaid.payments?.data[0]?.payment.payment_intent as string;
    await client.refunds.create({ payment_intent: pi });
    await feed((t) => t.has('charge.refunded'), 'refund');
    const refunded = await one<{ status: string; amount_refunded_minor: number }>(
      `select status, amount_refunded_minor from public.payments where stripe_invoice_id = $1`,
      [latestPaid.id],
    );
    expect(refunded).toEqual({ status: 'refunded', amount_refunded_minor: 200 });
    step('refund', { payment: refunded });

    // Cancel at period end, then cancel.
    await client.subscriptions.update(sub.id, { cancel_at_period_end: true });
    await feed((t) => t.has('customer.subscription.updated'), 'cancel at period end');
    const flagged = await one<{ cancel_at_period_end: boolean }>(
      `select cancel_at_period_end from public.subscriptions where stripe_subscription_id = $1`,
      [sub.id],
    );
    expect(flagged.cancel_at_period_end).toBe(true);
    await client.subscriptions.cancel(sub.id);
    await feed((t) => t.has('customer.subscription.deleted'), 'cancellation');
    const ended = await one<{ status: string }>(
      `select status from public.subscriptions where stripe_subscription_id = $1`,
      [sub.id],
    );
    expect(ended.status).toBe('canceled');
    expect(await svc('get_credit_summary', [c.orgId, c.userId])).toMatchObject({ subscribed: false });
    step('cancellation', { cancel_at_period_end_recorded: true, final_status: ended.status });
  }, 900_000);

  it('a disputed payment is flagged for review and its unused credits held', async () => {
    const c = await clockedCustomer('pm_card_createDispute', 'Test-mode dispute');
    await setClock(iso(c.now + 60));
    await client.subscriptions.create({
      customer: c.customer,
      items: [{ price: price('plan_monthly').stripePriceId! }],
      metadata: { organisation_id: c.orgId },
    });
    await feed((t) => t.has('charge.dispute.created'), 'dispute', 180_000);
    const p = await one<{ status: string; dispute_status: string }>(
      `select status, dispute_status from public.payments where organisation_id = $1`,
      [c.orgId],
    );
    expect(p).toEqual({ status: 'disputed', dispute_status: 'open' });
    const flagged = await sql(
      `select 1 from public.audit_logs where organisation_id = $1 and action = 'billing.review_required'`,
      [c.orgId],
    );
    expect(flagged.length).toBeGreaterThanOrEqual(1);
    // D8: the unused allowance from the disputed invoice is put on hold, not removed.
    const summary = await svc('get_credit_summary', [c.orgId, c.userId]);
    expect(summary).toMatchObject({ allowance_available: 0, allowance_restricted: 5 });
    step('dispute', { payment: p, review_flagged: true, allowance_restricted: 5 });
  }, 300_000);

  // Stripe leaves objects on test clocks out of unfiltered list results, so the subscription
  // invoices above are not listed here; the check is that real listing works and fails nothing.
  it('reconciliation lists real paid sessions and invoices and finds nothing missing', async () => {
    const r = await reconcileRecentPayments(deps, 3 * 3600);
    expect(r.failed).toBe(0);
    step('reconciliation', r);
  }, 120_000);
});
