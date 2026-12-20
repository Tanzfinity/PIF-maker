/**
 * Milestone 4: Stripe webhooks, checkout and reconciliation, run through the real TypeScript
 * handlers against the local database, with an in-memory Stripe and real signature checks.
 * docs/billing/stripe.md §8 lists what each test proves.
 */
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_ATTEMPTS_PER_HOUR, createCheckout, createPortal, type CheckoutDeps } from '@/lib/payments/checkout';
import { BillingError } from '@/lib/payments/errors';
import { sendBillingEmail } from '@/lib/payments/emails';
import { loadPricing } from '@/lib/payments/pricing';
import {
  applyReconcileBatch,
  findUnreconciledPayments,
  handleStripeWebhook,
  reconcileRecentPayments,
  type WebhookDeps,
} from '@/lib/payments/webhook';
import { FakeStripe, rid } from '../../support/fake-stripe';
import {
  adminImpl,
  addMember,
  addMonths,
  asService,
  asUser,
  balance,
  createUser,
  errorOf,
  one,
  pool,
  setClock,
  sql,
  svc,
} from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('billing tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const PRICE = {
  plan_starter: 'price_tplanstarter',
  plan_basic: 'price_tplanbasic',
  plan_professional: 'price_tplanprofessional',
  plan_business: 'price_tplanbusiness',
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
  credits_1: 'price_tcredits1',
  credits_5: 'price_tcredits5',
  credits_10: 'price_tcredits10',
  credits_25: 'price_tcredits25',
} as const;
const AMOUNT = {
  plan_starter: 500,
  plan_basic: 700,
  plan_professional: 1000,
  plan_business: 1400,
  plan_monthly: 200,
  plan_annual: 1800,
  credits_1: 129,
  credits_5: 645,
  credits_10: 1290,
  credits_25: 3225,
};

let stripe: FakeStripe;
let deps: WebhookDeps;

const send = (type: string, object: Record<string, unknown>, opts: Parameters<FakeStripe['delivery']>[2] = {}) => {
  const d = stripe.delivery(type, object, opts);
  return handleStripeWebhook(d.payload, d.signature, deps);
};

async function customerOrg(role: 'owner' = 'owner') {
  const u = await createUser();
  const customer = rid('cus');
  await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
  return { ...u, customer, role };
}

/**
 * A checkout session that an existing legacy subscriber completed BEFORE the Stage 7.3b retirement
 * (D61). record_checkout_session refuses a new legacy session now (Stage 7.3b test 5), so the row is
 * written as it was recorded then. Used only to set up existing legacy subscribers, whose renewals,
 * invoices, refunds and disputes must keep working (Stage 7.3b test 10).
 */
async function recordLegacySession(org: { orgId: string; userId: string }, sessionId: string, key: string) {
  await sql(
    `insert into public.checkout_sessions (organisation_id, stripe_checkout_session_id, mode, product_key,
                                          livemode, expires_at, created_by)
     values ($1, $2, 'subscription', $3, false, $4, $5)`,
    [org.orgId, sessionId, key, new Date(Date.now() + 30 * 60_000).toISOString(), org.userId],
  );
}

/** A checkout session this server created (as createCheckout records it). */
async function recordSession(
  org: { orgId: string; userId: string },
  sessionId: string,
  mode: 'payment' | 'subscription',
  key: string,
) {
  await svc('record_checkout_session', [
    org.orgId,
    org.userId,
    sessionId,
    mode,
    key,
    false,
    new Date(Date.now() + 30 * 60_000).toISOString(),
  ]);
}

async function restricted(orgId: string) {
  const r = await one<{ purchased: number; allowance: number }>(
    `select b.purchased_restricted as purchased,
            coalesce((select sum(restricted)::int from public.subscription_allowances a
                       where a.organisation_id = b.organisation_id and a.status = 'active'), 0) as allowance
       from public.credit_balances b where b.organisation_id = $1`,
    [orgId],
  );
  return r;
}

async function auditActions(orgId: string) {
  return (
    await sql<{ action: string }>(
      `select action from public.audit_logs where organisation_id = $1 order by created_at`,
      [orgId],
    )
  ).map((r) => r.action);
}

async function payments(orgId: string) {
  return sql<{
    status: string;
    credits_granted: number;
    credits_clawed_back: number;
    refund_shortfall: number;
    amount_refunded_minor: number;
    kind: string;
  }>(
    `select status, credits_granted, credits_clawed_back, refund_shortfall, amount_refunded_minor, kind from public.payments where organisation_id = $1 order by created_at`,
    [orgId],
  );
}

const reviews = (orgId: string | null) =>
  sql(
    `select target_id, metadata from public.audit_logs where action = 'billing.review_required' and organisation_id is not distinct from $1`,
    [orgId],
  );

beforeAll(async () => {
  stripe = new FakeStripe();
  deps = { api: stripe, db, webhookSecret: stripe.webhookSecret, taxMode: 'off', allowLive: false };
  for (const [key, id] of Object.entries(PRICE)) {
    stripe.addPrice(id, {
      unit_amount: AMOUNT[key as keyof typeof AMOUNT],
      interval: key === 'plan_annual' ? 'year' : key.startsWith('plan_') ? 'month' : undefined,
    });
  }
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key as keyof typeof AMOUNT],
        currency: 'gbp',
        interval: key === 'plan_annual' ? 'year' : key.startsWith('plan_') ? 'month' : null,
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
});
afterEach(() => setClock(null));
afterAll(() => pool.end());

// ---------------------------------------------------------------------------
describe('webhook verification', () => {
  it('refuses missing, forged, tampered and stale signatures without recording anything', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, s.id, 'payment', 'credits_5');

    const good = stripe.delivery('checkout.session.completed', s);
    expect((await handleStripeWebhook(good.payload, null, deps)).status).toBe(400);
    const forged = stripe.delivery('checkout.session.completed', s, { secret: 'whsec_wrong' });
    expect((await handleStripeWebhook(forged.payload, forged.signature, deps)).status).toBe(400);
    expect(
      (await handleStripeWebhook(good.payload.replace('"livemode":false', '"livemode":true'), good.signature, deps))
        .status,
    ).toBe(400);
    const stale = stripe.delivery('checkout.session.completed', s, { timestamp: Math.floor(Date.now() / 1000) - 600 });
    expect((await handleStripeWebhook(stale.payload, stale.signature, deps)).status).toBe(400);

    expect((await balance(org.orgId)).purchased_available).toBe(0);
    const ids = [good, forged, stale].map((d) => JSON.parse(d.payload).id);
    expect(await sql(`select 1 from public.stripe_events where id = any($1)`, [ids])).toHaveLength(0);
  });

  it('refuses live-mode events at a test-mode endpoint', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, s.id, 'payment', 'credits_5');
    const res = await send('checkout.session.completed', s, { livemode: true });
    expect(res.status).toBe(400);
    expect((await balance(org.orgId)).purchased_available).toBe(0);
  });

  it('keeps only identifiers from the event, never customer data', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_1, amount: 129 });
    await recordSession(org, s.id, 'payment', 'credits_1');
    const d = stripe.delivery('checkout.session.completed', s);
    expect((await handleStripeWebhook(d.payload, d.signature, deps)).status).toBe(200);
    const ev = await one<{ payload: unknown; status: string; organisation_id: string }>(
      `select payload, status, organisation_id from public.stripe_events where id = $1`,
      [JSON.parse(d.payload).id],
    );
    expect(ev).toEqual({ payload: { object_id: s.id }, status: 'processed', organisation_id: org.orgId });
  });
});

// ---------------------------------------------------------------------------
describe('credit packs', () => {
  it('a paid checkout grants the pack once, whatever the number, order or concurrency of deliveries', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, s.id, 'payment', 'credits_5');

    const first = stripe.delivery('checkout.session.completed', s);
    expect((await handleStripeWebhook(first.payload, first.signature, deps)).body).toMatchObject({
      outcome: 'processed',
    });
    // The same event again, and ten different events for the same session at once.
    expect((await handleStripeWebhook(first.payload, first.signature, deps)).body).toMatchObject({ duplicate: true });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        send(i % 2 ? 'checkout.session.completed' : 'checkout.session.async_payment_succeeded', s),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);

    expect((await balance(org.orgId)).purchased_available).toBe(5);
    expect(await payments(org.orgId)).toEqual([
      {
        status: 'paid',
        credits_granted: 5,
        credits_clawed_back: 0,
        refund_shortfall: 0,
        amount_refunded_minor: 0,
        kind: 'credit_pack',
      },
    ]);
    expect(
      await sql(`select type, quantity from public.credit_transactions where organisation_id = $1`, [org.orgId]),
    ).toEqual([{ type: 'purchase_allocation', quantity: 5 }]);
    const cs = await one(`select status from public.checkout_sessions where stripe_checkout_session_id = $1`, [s.id]);
    expect(cs).toEqual({ status: 'complete' });
  });

  it('a pending payment grants nothing until Stripe confirms it; a failed one never does', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.credits_10,
      amount: 1290,
      paymentStatus: 'unpaid',
    });
    await recordSession(org, s.id, 'payment', 'credits_10');
    await send('checkout.session.completed', s);
    expect((await balance(org.orgId)).purchased_available).toBe(0);
    expect((await payments(org.orgId))[0].status).toBe('pending');

    (stripe.sessions.get(s.id) as Record<string, unknown>).payment_status = 'paid';
    await send('checkout.session.async_payment_succeeded', s);
    expect((await balance(org.orgId)).purchased_available).toBe(10);

    const other = await customerOrg();
    const f = stripe.packSession({
      customer: other.customer,
      org: other.orgId,
      priceId: PRICE.credits_1,
      amount: 129,
      paymentStatus: 'unpaid',
    });
    await recordSession(other, f.id, 'payment', 'credits_1');
    await send('checkout.session.completed', f);
    await send('checkout.session.async_payment_failed', f);
    expect((await balance(other.orgId)).purchased_available).toBe(0);
    expect((await payments(other.orgId))[0].status).toBe('failed');
  });

  it('free customers can buy packs; no allowance is ever created for them', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_25, amount: 3225 });
    await recordSession(org, s.id, 'payment', 'credits_25');
    await send('checkout.session.completed', s);
    expect(await balance(org.orgId)).toEqual({ allowance_available: 0, purchased_available: 25, purchased_held: 0 });
    expect(
      await sql(`select 1 from public.subscription_allowances where organisation_id = $1`, [org.orgId]),
    ).toHaveLength(0);
  });

  it('grants nothing for sessions it cannot attribute safely, and records them for review', async () => {
    const org = await customerOrg();
    const other = await customerOrg();

    // 1. A session this application did not create.
    const unknown = stripe.packSession({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.credits_5,
      amount: 645,
    });
    expect((await send('checkout.session.completed', unknown)).body).toMatchObject({ outcome: 'needs_review' });
    // 2. Claims another organisation than the customer belongs to.
    const mismatch = stripe.packSession({
      customer: org.customer,
      org: other.orgId,
      priceId: PRICE.credits_5,
      amount: 645,
    });
    await recordSession(other, mismatch.id, 'payment', 'credits_5');
    expect((await send('checkout.session.completed', mismatch)).body).toMatchObject({ outcome: 'needs_review' });
    // 3. A price that is not one of ours.
    const foreign = stripe.packSession({
      customer: org.customer,
      org: org.orgId,
      priceId: 'price_notours',
      amount: 645,
    });
    await recordSession(org, foreign.id, 'payment', 'credits_5');
    expect((await send('checkout.session.completed', foreign)).body).toMatchObject({ outcome: 'needs_review' });
    // 4. An amount that does not match the approved price.
    const cheap = stripe.packSession({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.credits_25,
      amount: 100,
    });
    await recordSession(org, cheap.id, 'payment', 'credits_25');
    expect((await send('checkout.session.completed', cheap)).body).toMatchObject({ outcome: 'needs_review' });

    expect((await balance(org.orgId)).purchased_available).toBe(0);
    expect((await balance(other.orgId)).purchased_available).toBe(0);
    // All four are recorded against the organisation that owns the Stripe customer.
    expect((await reviews(org.orgId)).length).toBe(4);
  });

  it('a processing error returns 500, records the failure, and the retry succeeds once', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_1, amount: 129 });
    await recordSession(org, s.id, 'payment', 'credits_1');
    const d = stripe.delivery('checkout.session.completed', s);
    stripe.failNextRetrieve = true;
    expect((await handleStripeWebhook(d.payload, d.signature, deps)).status).toBe(500);
    const failed = await one<{ status: string; error: string }>(
      `select status, error from public.stripe_events where id = $1`,
      [JSON.parse(d.payload).id],
    );
    expect(failed.status).toBe('failed');
    expect((await balance(org.orgId)).purchased_available).toBe(0);
    // Stripe retries the same event.
    expect((await handleStripeWebhook(d.payload, d.signature, deps)).status).toBe(200);
    expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ duplicate: true });
    expect((await balance(org.orgId)).purchased_available).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe('subscriptions', () => {
  const anchor = '2027-03-10T09:00:00.000Z';
  const hour = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();

  async function subscribed(plan: 'plan_monthly' | 'plan_annual' = 'plan_monthly') {
    await setClock(hour(anchor));
    const org = await customerOrg();
    const end = addMonths(anchor, plan === 'plan_annual' ? 12 : 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE[plan],
      anchor,
      periodEnd: end,
    });
    const cs = stripe.subscriptionSession({ customer: org.customer, org: org.orgId, subscription: sub.id });
    // Existing legacy subscribers (D61): their checkout was recorded before the retirement.
    await recordLegacySession(org, cs.id, plan);
    return { org, sub, cs, end };
  }

  it('checkout and subscription events grant nothing; only the paid invoice adds 5 credits, once', async () => {
    const { org, sub, cs, end } = await subscribed();
    await send('checkout.session.completed', cs);
    await send('customer.subscription.created', sub);
    expect((await balance(org.orgId)).allowance_available).toBe(0);

    const inv = stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 });
    await send('invoice.paid', inv);
    await send('invoice.payment_succeeded', inv);
    await send('invoice.paid', inv);
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect(
      await sql(`select count(*)::int as n from public.subscription_allowances where organisation_id = $1`, [
        org.orgId,
      ]),
    ).toEqual([{ n: 1 }]);
    const p = await payments(org.orgId);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ kind: 'subscription_invoice', status: 'paid' });
  });

  it('works when the invoice arrives before any subscription or checkout event', async () => {
    const { org, sub, end } = await subscribed();
    const inv = stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 });
    await send('invoice.paid', inv);
    expect((await balance(org.orgId)).allowance_available).toBe(5);
  });

  it('renewal: unused credits expire, 5 new ones; a failed renewal adds nothing and marks past due', async () => {
    const { org, sub, end } = await subscribed();
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 }),
    );
    expect((await balance(org.orgId)).allowance_available).toBe(5);

    // Second period, paid.
    const end2 = addMonths(anchor, 2);
    await setClock(hour(end));
    const s = stripe.subscriptions.get(sub.id) as {
      items: { data: { current_period_start: number; current_period_end: number }[] };
      status: string;
    };
    s.items.data[0].current_period_start = Math.floor(new Date(end).getTime() / 1000);
    s.items.data[0].current_period_end = Math.floor(new Date(end2).getTime() / 1000);
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: end, end: end2, amount: 200 }),
    );
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect(
      await sql(
        `select quantity from public.credit_transactions where organisation_id = $1 and type = 'subscription_expiry'`,
        [org.orgId],
      ),
    ).toEqual([{ quantity: -5 }]);

    // Third period: the payment fails.
    const end3 = addMonths(anchor, 3);
    await setClock(hour(end2));
    s.items.data[0].current_period_start = Math.floor(new Date(end2).getTime() / 1000);
    s.items.data[0].current_period_end = Math.floor(new Date(end3).getTime() / 1000);
    s.status = 'past_due';
    const failed = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_monthly,
      start: end2,
      end: end3,
      amount: 200,
      status: 'open',
    });
    await send('invoice.payment_failed', failed);
    expect((await balance(org.orgId)).allowance_available).toBe(0);
    const state = await one<{ status: string; paid_through: Date }>(
      `select status, paid_through from public.subscriptions where stripe_subscription_id = $1`,
      [sub.id],
    );
    expect(state.status).toBe('past_due');
    expect(state.paid_through.toISOString()).toBe(end2);
    expect((await payments(org.orgId)).map((p) => p.status)).toEqual(['paid', 'paid', 'failed']);

    // The retried payment succeeds: the same invoice becomes paid and the credits arrive.
    s.status = 'active';
    (stripe.invoices.get(failed.id) as Record<string, unknown>).status = 'paid';
    await send('invoice.paid', failed);
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await payments(org.orgId)).map((p) => p.status)).toEqual(['paid', 'paid', 'paid']);
  });

  it('annual plan: 5 credits per month from one yearly invoice, never 60 at once', async () => {
    const { org, sub, end } = await subscribed('plan_annual');
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_annual, start: anchor, end, amount: 1800 }),
    );
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    await setClock(hour(addMonths(anchor, 1)));
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    const total = await one<{ n: number }>(
      `select coalesce(sum(granted), 0)::int as n from public.subscription_allowances where organisation_id = $1`,
      [org.orgId],
    );
    expect(total.n).toBe(10);
  });

  it('cancellation at period end keeps credits until the end; deletion keeps purchased credits and documents', async () => {
    const { org, sub, end } = await subscribed();
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 }),
    );
    const pack = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, pack.id, 'payment', 'credits_5');
    await send('checkout.session.completed', pack);

    const s = stripe.subscriptions.get(sub.id) as Record<string, unknown>;
    s.cancel_at_period_end = true;
    await send('customer.subscription.updated', s);
    const summary = await svc<Record<string, unknown>>('get_credit_summary', [org.orgId, org.userId]);
    expect(summary).toMatchObject({
      cancel_at_period_end: true,
      next_billing_date: null,
      allowance_available: 5,
      purchased_available: 5,
    });
    expect(new Date(summary.subscription_period_end as string).toISOString()).toBe(end);

    await setClock(hour(end));
    s.status = 'canceled';
    s.canceled_at = Math.floor(new Date(end).getTime() / 1000);
    await send('customer.subscription.deleted', s);
    expect(await balance(org.orgId)).toEqual({ allowance_available: 0, purchased_available: 5, purchased_held: 0 });
    expect(await svc('get_credit_summary', [org.orgId, org.userId])).toMatchObject({
      subscribed: false,
      subscription_status: null,
    });
  });

  it('a second live subscription for the same organisation is never merged: it is held for review', async () => {
    const { org, sub, end } = await subscribed();
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 }),
    );
    const second = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_annual,
      anchor,
      periodEnd: addMonths(anchor, 12),
    });
    expect((await send('customer.subscription.created', second)).body).toMatchObject({ outcome: 'needs_review' });
    const inv = stripe.invoice({
      subscription: second.id,
      priceId: PRICE.plan_annual,
      start: anchor,
      end: addMonths(anchor, 12),
      amount: 1800,
    });
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'needs_review' });
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect(await sql(`select 1 from public.subscriptions where stripe_subscription_id = $1`, [second.id])).toHaveLength(
      0,
    );
  });

  it('an invoice whose amount differs from the plan price grants nothing and is reviewed', async () => {
    const { org, sub, end } = await subscribed();
    const inv = stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 50 });
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'needs_review' });
    expect((await balance(org.orgId)).allowance_available).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe('refunds and disputes', () => {
  async function boughtPack(key: 'credits_5' | 'credits_10', amount: number) {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE[key], amount });
    await recordSession(org, s.id, 'payment', key);
    await send('checkout.session.completed', s);
    return { org, pi: s.payment_intent as string };
  }

  it('a full refund removes the unused pack; replays change nothing', async () => {
    const { org, pi } = await boughtPack('credits_5', 645);
    const ch = stripe.charge({ paymentIntent: pi, amountRefunded: 645 });
    await send('charge.refunded', ch);
    await send('charge.refunded', ch);
    expect((await balance(org.orgId)).purchased_available).toBe(0);
    expect(await payments(org.orgId)).toEqual([
      {
        status: 'refunded',
        credits_granted: 5,
        credits_clawed_back: 5,
        refund_shortfall: 0,
        amount_refunded_minor: 645,
        kind: 'credit_pack',
      },
    ]);
  });

  it('partial refunds remove credits in proportion, rounded up, cumulatively', async () => {
    const { org, pi } = await boughtPack('credits_10', 1290);
    const ch = stripe.charge({ paymentIntent: pi, amountRefunded: 300 }); // 23 % → 3 credits
    await send('charge.refunded', ch);
    expect((await balance(org.orgId)).purchased_available).toBe(7);
    (stripe.charges.get(ch.id) as Record<string, unknown>).amount_refunded = 645; // 50 % → 5 in total
    await send('charge.refunded', ch);
    expect((await balance(org.orgId)).purchased_available).toBe(5);
    expect((await payments(org.orgId))[0]).toMatchObject({
      status: 'partially_refunded',
      credits_clawed_back: 5,
      amount_refunded_minor: 645,
    });
  });

  it('a refund never makes the balance negative: used credits are recorded as a shortfall', async () => {
    const { org, pi } = await boughtPack('credits_5', 645);
    await adminImpl('admin_adjust_credits', [
      org.orgId,
      await platformAdmin(),
      -3,
      'Test: credits used elsewhere',
      rid('adj'),
    ]);
    await send('charge.refunded', stripe.charge({ paymentIntent: pi, amountRefunded: 645 }));
    expect((await balance(org.orgId)).purchased_available).toBe(0);
    expect((await payments(org.orgId))[0]).toMatchObject({ credits_clawed_back: 2, refund_shortfall: 3 });
  });

  it('subscription invoices: a full refund voids that period’s unused allowance; a partial one is reviewed', async () => {
    const anchor = '2027-05-05T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const org = await customerOrg();
    const end = addMonths(anchor, 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    const inv = stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 });
    await send('invoice.paid', inv);
    const pi = (inv.payments.data[0].payment as { payment_intent: string }).payment_intent;

    const ch = stripe.charge({ paymentIntent: pi, amountRefunded: 100 });
    expect((await send('charge.refunded', ch)).body).toMatchObject({ outcome: 'processed' });
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await reviews(org.orgId)).length).toBe(1);

    (stripe.charges.get(ch.id) as Record<string, unknown>).amount_refunded = 200;
    await send('charge.refunded', ch);
    expect((await balance(org.orgId)).allowance_available).toBe(0);
    expect((await payments(org.orgId))[0].status).toBe('refunded');
  });

  it('a paid-invoice event arriving after a refund or a dispute changes nothing (out-of-order delivery)', async () => {
    // Found by the Stripe test-mode run: Stripe sends invoice.paid and invoice.payment_succeeded
    // for one invoice, in no guaranteed order, and either can follow the refund or the dispute.
    const anchor = '2027-06-07T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const end = addMonths(anchor, 1);

    const a = await customerOrg();
    const subA = stripe.subscription({
      customer: a.customer,
      org: a.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    const invA = stripe.invoice({
      subscription: subA.id,
      priceId: PRICE.plan_monthly,
      start: anchor,
      end,
      amount: 200,
    });
    await send('invoice.paid', invA);
    const piA = (invA.payments.data[0].payment as { payment_intent: string }).payment_intent;
    await send('charge.refunded', stripe.charge({ paymentIntent: piA, amountRefunded: 200 }));
    await send('invoice.payment_succeeded', invA);
    expect((await payments(a.orgId))[0].status).toBe('refunded');
    expect((await balance(a.orgId)).allowance_available).toBe(0);

    const b = await customerOrg();
    const subB = stripe.subscription({
      customer: b.customer,
      org: b.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    const invB = stripe.invoice({
      subscription: subB.id,
      priceId: PRICE.plan_monthly,
      start: anchor,
      end,
      amount: 200,
    });
    await send('invoice.paid', invB);
    const piB = (invB.payments.data[0].payment as { payment_intent: string }).payment_intent;
    const chB = stripe.charge({ paymentIntent: piB, amountRefunded: 0 });
    await send(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: piB, charge: chB.id, status: 'needs_response' }),
    );
    await send('invoice.payment_succeeded', invB);
    expect((await payments(b.orgId))[0]).toMatchObject({ status: 'disputed' });
    expect((await balance(b.orgId)).allowance_available).toBe(0); // on hold (D8)
    expect(await restricted(b.orgId)).toEqual({ purchased: 0, allowance: 5 });
  });

  // D8 (owner decision 2026-12-15): unused credits of a disputed payment are put on hold; won
  // releases them, lost removes them; used credits are never reversed; all steps in the ledger.
  async function disputeCredits(orgId: string) {
    return sql<{ type: string; source: string; quantity: number }>(
      `select type, source, quantity from public.credit_transactions
        where organisation_id = $1 and type in ('dispute_hold', 'dispute_release', 'refund', 'subscription_expiry')
        order by type::text, quantity`,
      [orgId],
    );
  }
  async function noDrift(orgId: string) {
    expect(await sql(`select * from public.reconcile_balances($1)`, [orgId])).toEqual([]);
  }

  it('pack dispute: unused credits are held, duplicates change nothing, won releases them', async () => {
    const a = await boughtPack('credits_5', 645);
    const ch = stripe.charge({ paymentIntent: a.pi, amountRefunded: 0 });
    const d = stripe.dispute({ paymentIntent: a.pi, charge: ch.id, status: 'needs_response' });
    await send('charge.dispute.created', d);
    await send('charge.dispute.created', d);
    await send('charge.dispute.updated', d);
    expect((await payments(a.org.orgId))[0].status).toBe('disputed');
    expect((await reviews(a.org.orgId)).length).toBe(1);
    expect((await balance(a.org.orgId)).purchased_available).toBe(0);
    expect(await restricted(a.org.orgId)).toEqual({ purchased: 5, allowance: 0 });
    // Held credits cannot be used for a generation.
    expect(await one(`select app.credit_available($1) as ok`, [a.org.orgId])).toEqual({ ok: false });
    expect(await auditActions(a.org.orgId)).toContain('credit.dispute_hold');

    (stripe.disputes.get(d.id) as Record<string, unknown>).status = 'won';
    await send('charge.dispute.closed', d);
    expect((await payments(a.org.orgId))[0].status).toBe('paid');
    expect((await balance(a.org.orgId)).purchased_available).toBe(5);
    expect(await restricted(a.org.orgId)).toEqual({ purchased: 0, allowance: 0 });
    // A late or stale "open" state for the closed dispute changes nothing.
    await svc('record_dispute', [a.pi, ch.id, d.id, 'needs_response']);
    await send('charge.dispute.created', d);
    expect((await payments(a.org.orgId))[0].status).toBe('paid');
    expect((await balance(a.org.orgId)).purchased_available).toBe(5);
    expect(await disputeCredits(a.org.orgId)).toEqual([
      { type: 'dispute_hold', source: 'purchased', quantity: -5 },
      { type: 'dispute_release', source: 'purchased', quantity: 5 },
    ]);
    expect(await auditActions(a.org.orgId)).toEqual(
      expect.arrayContaining(['billing.dispute_open', 'billing.dispute_won', 'credit.dispute_released']),
    );
    await noDrift(a.org.orgId);
  });

  it('pack dispute lost: held credits are removed, used credits are not reversed, never negative', async () => {
    const a = await boughtPack('credits_5', 645);
    await adminImpl('admin_adjust_credits', [
      a.org.orgId,
      await platformAdmin(),
      -2,
      'Test: two credits used',
      rid('adj'),
    ]);
    const ch = stripe.charge({ paymentIntent: a.pi, amountRefunded: 0 });
    const d = stripe.dispute({ paymentIntent: a.pi, charge: ch.id, status: 'needs_response' });
    await send('charge.dispute.created', d);
    expect(await restricted(a.org.orgId)).toEqual({ purchased: 3, allowance: 0 });
    (stripe.disputes.get(d.id) as Record<string, unknown>).status = 'lost';
    await send('charge.dispute.closed', d);
    await send('charge.dispute.closed', d);
    // A late "won" or "open" read for the same dispute cannot reverse a lost one.
    await svc('record_dispute', [a.pi, ch.id, d.id, 'won']);
    expect((await balance(a.org.orgId)).purchased_available).toBe(0);
    expect(await restricted(a.org.orgId)).toEqual({ purchased: 0, allowance: 0 });
    expect((await payments(a.org.orgId))[0]).toMatchObject({
      status: 'disputed',
      credits_clawed_back: 3,
      refund_shortfall: 2,
    });
    expect(await disputeCredits(a.org.orgId)).toEqual([
      { type: 'dispute_hold', source: 'purchased', quantity: -3 },
      { type: 'dispute_release', source: 'purchased', quantity: 3 },
      { type: 'refund', source: 'purchased', quantity: -3 },
    ]);
    expect(await auditActions(a.org.orgId)).toEqual(expect.arrayContaining(['credit.refund_shortfall']));
    await noDrift(a.org.orgId);

    // Lost without the opening event ever arriving: held and removed in one step.
    const b = await boughtPack('credits_5', 645);
    const chB = stripe.charge({ paymentIntent: b.pi, amountRefunded: 0 });
    await send('charge.dispute.closed', stripe.dispute({ paymentIntent: b.pi, charge: chB.id, status: 'lost' }));
    expect((await balance(b.org.orgId)).purchased_available).toBe(0);
    expect((await payments(b.org.orgId))[0]).toMatchObject({ credits_clawed_back: 5, refund_shortfall: 0 });
    await noDrift(b.org.orgId);
  });

  it('a refund during an open dispute removes the held credits too', async () => {
    const a = await boughtPack('credits_5', 645);
    const ch = stripe.charge({ paymentIntent: a.pi, amountRefunded: 0 });
    await send(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: a.pi, charge: ch.id, status: 'needs_response' }),
    );
    (stripe.charges.get(ch.id) as Record<string, unknown>).amount_refunded = 645;
    await send('charge.refunded', ch);
    expect((await balance(a.org.orgId)).purchased_available).toBe(0);
    expect(await restricted(a.org.orgId)).toEqual({ purchased: 0, allowance: 0 });
    expect((await payments(a.org.orgId))[0]).toMatchObject({
      status: 'disputed',
      credits_clawed_back: 5,
      refund_shortfall: 0,
    });
    await noDrift(a.org.orgId);
  });

  it('invoice dispute: the period’s included credits are held; won releases them, lost voids them', async () => {
    const anchor = '2027-08-03T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const end = addMonths(anchor, 1);
    async function paidSubscriber() {
      const o = await customerOrg();
      const sub = stripe.subscription({
        customer: o.customer,
        org: o.orgId,
        priceId: PRICE.plan_monthly,
        anchor,
        periodEnd: end,
      });
      const inv = stripe.invoice({
        subscription: sub.id,
        priceId: PRICE.plan_monthly,
        start: anchor,
        end,
        amount: 200,
      });
      await send('invoice.paid', inv);
      const pi = (inv.payments.data[0].payment as { payment_intent: string }).payment_intent;
      const ch = stripe.charge({ paymentIntent: pi, amountRefunded: 0 });
      return { o, pi, ch, d: stripe.dispute({ paymentIntent: pi, charge: ch.id, status: 'needs_response' }) };
    }

    const won = await paidSubscriber();
    await send('charge.dispute.created', won.d);
    expect((await balance(won.o.orgId)).allowance_available).toBe(0);
    expect(await restricted(won.o.orgId)).toEqual({ purchased: 0, allowance: 5 });
    (stripe.disputes.get(won.d.id) as Record<string, unknown>).status = 'won';
    await send('charge.dispute.closed', won.d);
    expect((await balance(won.o.orgId)).allowance_available).toBe(5);
    expect((await payments(won.o.orgId))[0].status).toBe('paid');
    await noDrift(won.o.orgId);

    const lost = await paidSubscriber();
    await send('charge.dispute.created', lost.d);
    (stripe.disputes.get(lost.d.id) as Record<string, unknown>).status = 'lost';
    await send('charge.dispute.closed', lost.d);
    expect((await balance(lost.o.orgId)).allowance_available).toBe(0);
    expect(await restricted(lost.o.orgId)).toEqual({ purchased: 0, allowance: 0 });
    expect(await disputeCredits(lost.o.orgId)).toEqual([
      { type: 'dispute_hold', source: 'subscription', quantity: -5 },
      { type: 'dispute_release', source: 'subscription', quantity: 5 },
      { type: 'subscription_expiry', source: 'subscription', quantity: -5 },
    ]);
    await noDrift(lost.o.orgId);

    // Won after the period ended: the held credits expire as they would have, not later.
    const late = await paidSubscriber();
    await send('charge.dispute.created', late.d);
    await setClock(new Date(new Date(end).getTime() + 3_600_000).toISOString());
    await balance(late.o.orgId); // the period ends; held credits stay held
    expect(await restricted(late.o.orgId)).toEqual({ purchased: 0, allowance: 0 }); // no active period
    (stripe.disputes.get(late.d.id) as Record<string, unknown>).status = 'won';
    await send('charge.dispute.closed', late.d);
    expect((await balance(late.o.orgId)).allowance_available).toBe(0);
    expect((await disputeCredits(late.o.orgId)).map((r) => r.type)).toEqual([
      'dispute_hold',
      'dispute_release',
      'subscription_expiry',
    ]);
    await noDrift(late.o.orgId);
  });

  it('refunds or disputes for payments the application never recorded are reviewed, not applied', async () => {
    const r = await send('charge.refunded', stripe.charge({ paymentIntent: rid('pi'), amountRefunded: 100 }));
    expect(r.body).toMatchObject({ outcome: 'needs_review' });
    const ch = stripe.charge({ paymentIntent: rid('pi'), amountRefunded: 0, customer: rid('cus') });
    const d = await send(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: rid('pi'), charge: ch.id, status: 'needs_response' }),
    );
    expect(d.body).toMatchObject({ outcome: 'needs_review' });
  });

  it('a dispute that arrives before its payment is recorded is retried, then held (real Stripe order)', async () => {
    const anchor = '2027-09-03T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const o = await customerOrg();
    const sub = stripe.subscription({
      customer: o.customer,
      org: o.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: addMonths(anchor, 1),
    });
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_monthly,
      start: anchor,
      end: addMonths(anchor, 1),
      amount: 200,
    });
    const pi = (inv.payments.data[0].payment as { payment_intent: string }).payment_intent;
    const ch = stripe.charge({ paymentIntent: pi, amountRefunded: 0, customer: o.customer });
    const disputeEvent = stripe.delivery(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: pi, charge: ch.id, status: 'needs_response' }),
    );
    const refundEvent = stripe.delivery('charge.refunded', ch);
    const deliver = (x: { payload: string; signature: string }) => handleStripeWebhook(x.payload, x.signature, deps);

    // First delivery: the payment is not recorded yet, so Stripe is asked to retry.
    expect((await deliver(disputeEvent)).status).toBe(500);
    expect((await deliver(refundEvent)).status).toBe(500);
    expect(await auditActions(o.orgId)).not.toContain('billing.review_required');

    await send('invoice.paid', inv);
    expect((await balance(o.orgId)).allowance_available).toBe(5);

    // Stripe's retry of the same event now applies: the payment is disputed and its credits held.
    expect((await deliver(disputeEvent)).body).toMatchObject({ outcome: 'processed' });
    expect((await payments(o.orgId))[0]).toMatchObject({ status: 'disputed' });
    expect(await restricted(o.orgId)).toEqual({ purchased: 0, allowance: 5 });
    // A late invoice event cannot move the payment back to paid.
    await send('invoice.payment_succeeded', inv);
    expect((await payments(o.orgId))[0]).toMatchObject({ status: 'disputed' });
    expect((await deliver(refundEvent)).status).toBe(200);
    await noDrift(o.orgId);
  });
});

// ---------------------------------------------------------------------------
describe('B7: webhook storm (Stage 4.7)', () => {
  it('50 payment events x 10 concurrent, shuffled deliveries, first attempt 500: credits granted exactly once', async () => {
    const orgs = [];
    for (let i = 0; i < 10; i++) orgs.push(await customerOrg());
    const events: Array<{ payload: string; signature: string; sessionId: string }> = [];
    for (let i = 0; i < 50; i++) {
      const org = orgs[i % orgs.length]!;
      const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
      await recordSession(org, s.id, 'payment', 'credits_5');
      events.push({ ...stripe.delivery('checkout.session.completed', s), sessionId: s.id });
    }
    // The first retrieval of every session fails (Stripe or the network was down for that attempt).
    const failedOnce = new Set<string>();
    const api = Object.create(stripe) as typeof stripe;
    api.retrieveCheckoutSession = (id: string) => {
      if (!failedOnce.has(id)) {
        failedOnce.add(id);
        return Promise.reject(new Error('stripe unavailable'));
      }
      return stripe.retrieveCheckoutSession(id);
    };
    const stormDeps: WebhookDeps = { ...deps, api };
    // Seeded shuffle (reproducible): 500 deliveries in a random order, all in flight together.
    let seed = 4_700;
    const rand = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
    const deliveries = events.flatMap((e) => Array.from({ length: 10 }, () => e));
    for (let i = deliveries.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [deliveries[i], deliveries[j]] = [deliveries[j]!, deliveries[i]!];
    }
    const t0 = performance.now();
    const results = await Promise.all(
      deliveries.map((e) => handleStripeWebhook(e.payload, e.signature, stormDeps).then((r) => ({ e, r }))),
    );
    const stormMs = performance.now() - t0;
    const statuses: Record<number, number> = {};
    for (const { r } of results) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    // Every event's first retrieval failed, so every event saw at least one 500.
    expect(failedOnce.size).toBe(50);
    expect(statuses[500]).toBeGreaterThanOrEqual(50);
    // Stripe keeps retrying an event until it is acknowledged: one more delivery of each.
    for (const e of events) {
      const r = await handleStripeWebhook(e.payload, e.signature, stormDeps);
      expect(r.status, e.sessionId).toBe(200);
    }
    console.log(JSON.stringify({ B7: { deliveries: deliveries.length, statuses, storm_ms: Math.round(stormMs) } }));
    // Exactly once: 5 sessions per organisation, 5 credits each, one ledger row per payment.
    for (const org of orgs) {
      expect((await balance(org.orgId)).purchased_available).toBe(25);
      const rows = await sql<{ type: string; n: number }>(
        `select type::text, count(*)::int as n from public.credit_transactions where organisation_id = $1 group by 1`,
        [org.orgId],
      );
      expect(rows).toEqual([{ type: 'purchase_allocation', n: 5 }]);
      expect(await sql(`select 1 from public.payments where organisation_id = $1`, [org.orgId])).toHaveLength(5);
      expect(await sql(`select * from public.reconcile_balances($1)`, [org.orgId])).toEqual([]);
    }
    const processed = await one<{ n: number }>(
      `select count(*)::int as n from public.stripe_events where id = any($1) and status = 'processed'`,
      [events.map((e) => JSON.parse(e.payload).id)],
    );
    expect(processed.n).toBe(50);
  });
});

async function platformAdmin() {
  const admin = await createUser();
  await pool.query(`insert into public.platform_admins (user_id) values ($1) on conflict do nothing`, [admin.userId]);
  return admin.userId;
}

// ---------------------------------------------------------------------------
describe('reconciliation', () => {
  it('applies paid sessions and invoices whose webhooks never arrived, once', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, s.id, 'payment', 'credits_5');
    const r1 = await reconcileRecentPayments(deps);
    expect(r1.applied).toBeGreaterThanOrEqual(1);
    expect((await balance(org.orgId)).purchased_available).toBe(5);
    await reconcileRecentPayments(deps);
    expect((await balance(org.orgId)).purchased_available).toBe(5);
    expect(
      await sql(`select type from public.credit_transactions where organisation_id = $1`, [org.orgId]),
    ).toHaveLength(1);
  });

  it('in batches (Stage 4.6): sorted ids, each payment applied once even when batches overlap or repeat', async () => {
    const orgs = [await customerOrg(), await customerOrg(), await customerOrg()];
    for (const org of orgs) {
      const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
      await recordSession(org, s.id, 'payment', 'credits_5');
    }
    const found = await findUnreconciledPayments(deps);
    expect(found.sessions).toEqual([...found.sessions].sort());
    expect(found.sessions.length).toBeGreaterThanOrEqual(3);
    // Two batches, then the first again and an overlapping one (a retry and a re-plan).
    const half = Math.ceil(found.sessions.length / 2);
    await applyReconcileBatch(deps, found.sessions.slice(0, half), []);
    await applyReconcileBatch(deps, found.sessions.slice(half), []);
    await applyReconcileBatch(deps, found.sessions.slice(0, half), []);
    await applyReconcileBatch(deps, found.sessions, found.invoices);
    for (const org of orgs) {
      expect((await balance(org.orgId)).purchased_available).toBe(5);
      expect(
        await sql(`select type from public.credit_transactions where organisation_id = $1`, [org.orgId]),
      ).toHaveLength(1);
    }
    // A later full reconciliation (the old single-job path) changes nothing either.
    await reconcileRecentPayments(deps);
    for (const org of orgs) expect((await balance(org.orgId)).purchased_available).toBe(5);
  });

  it('records sessions it cannot apply for review once, without granting', async () => {
    const org = await customerOrg();
    const s = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_1, amount: 129 });
    await reconcileRecentPayments(deps);
    await reconcileRecentPayments(deps);
    expect((await balance(org.orgId)).purchased_available).toBe(0);
    expect(
      await sql(`select 1 from public.audit_logs where action = 'billing.review_required' and target_id = $1`, [s.id]),
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
describe('checkout creation', () => {
  const env: CheckoutDeps['env'] = {
    APP_URL: 'http://localhost:3000',
    TAX_MODE: 'off',
    TAX_ID_COLLECTION: false,
    TAX_REQUIRE_BILLING_ADDRESS: true,
    CHECKOUT_EXPIRY_MINUTES: 30,
    STRIPE_PORTAL_CONFIGURATION: undefined,
  };
  const prices = () =>
    loadPricing(Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])));
  const cdeps = (): CheckoutDeps => ({ api: stripe, db, env, prices: prices() });
  const nonce = () => crypto.randomUUID();

  it('builds the session on the server: our price, our customer, organisation reference, expiry, no tax', async () => {
    const u = await createUser();
    const url = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_10', nonce: nonce(), ipCountry: 'GB' },
      cdeps(),
    );
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const created = stripe.createdSessions.at(-1)!.params;
    const customer = (
      await one<{ stripe_customer_id: string }>(`select stripe_customer_id from public.organisations where id = $1`, [
        u.orgId,
      ])
    ).stripe_customer_id;
    expect(created).toMatchObject({
      mode: 'payment',
      customer,
      client_reference_id: u.orgId,
      line_items: [{ price: PRICE.credits_10, quantity: 1 }],
      allowed_payment_method_types: ['card'],
      automatic_tax: { enabled: false },
      billing_address_collection: 'required',
      metadata: { organisation_id: u.orgId, product_key: 'credits_10', initiated_by: u.userId, ip_country: 'GB' },
    });
    expect(created.expires_at! - Math.floor(Date.now() / 1000)).toBeGreaterThan(29 * 60);
    expect(
      await sql(`select mode, product_key, status from public.checkout_sessions where organisation_id = $1`, [u.orgId]),
    ).toEqual([{ mode: 'payment', product_key: 'credits_10', status: 'open' }]);
    // A second purchase reuses the customer.
    await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_1', nonce: nonce(), ipCountry: null },
      cdeps(),
    );
    expect(
      stripe.createdCustomers.filter(
        (c) => (c.params.metadata as Record<string, string> | undefined)?.organisation_id === u.orgId,
      ),
    ).toHaveLength(1);
  });

  it('a double click opens one session; one open subscription checkout at a time; none while subscribed', async () => {
    const u = await createUser();
    const n = nonce();
    const a = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_starter', nonce: n, ipCountry: null },
      cdeps(),
    );
    const b = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_starter', nonce: n, ipCountry: null },
      cdeps(),
    );
    expect(b).toBe(a);
    // Another attempt (new nonce) returns the checkout that is still open.
    const c = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_basic', nonce: nonce(), ipCountry: null },
      cdeps(),
    );
    expect(c).toBe(a);
    expect(
      await sql(`select 1 from public.checkout_sessions where organisation_id = $1 and mode = 'subscription'`, [
        u.orgId,
      ]),
    ).toHaveLength(1);

    await svc('sync_subscription', [
      u.orgId,
      rid('sub'),
      'plan_starter',
      'active',
      new Date().toISOString(),
      new Date().toISOString(),
      addMonths(new Date().toISOString(), 1),
      false,
      null,
    ]);
    const err = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_business', nonce: nonce(), ipCountry: null },
      cdeps(),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect((err as BillingError).code).toBe('SUBSCRIPTION_EXISTS');
    // Packs are still allowed for subscribers.
    await expect(
      createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_1', nonce: nonce(), ipCountry: null },
        cdeps(),
      ),
    ).resolves.toMatch(/^https:/);
  });

  it('refuses a price whose amount in Stripe differs from the approved price', async () => {
    const u = await createUser();
    const bad = prices().map((p) => (p.key === 'credits_5' ? { ...p, stripePriceId: 'price_tbadcredits5' } : p));
    stripe.addPrice('price_tbadcredits5', { unit_amount: 500 });
    const err = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_5', nonce: nonce(), ipCountry: null },
      { ...cdeps(), prices: bad },
    ).catch((e) => e);
    expect((err as BillingError).code).toBe('PRICING_MISMATCH');
    expect(await svc('product_for_stripe_price', ['price_tbadcredits5'])).toBeNull();
  });

  it('only owners and administrators can start a checkout or link a customer', async () => {
    const owner = await createUser();
    const editor = await createUser();
    await addMember(owner.orgId, editor.userId, 'editor');
    expect(await errorOf(svc('subscription_checkout_allowed', [owner.orgId, editor.userId]))).toMatch(/FORBIDDEN/);
    expect(await errorOf(svc('link_stripe_customer', [owner.orgId, editor.userId, rid('cus')]))).toMatch(/FORBIDDEN/);
    expect(
      await errorOf(
        svc('record_checkout_session', [
          owner.orgId,
          editor.userId,
          rid('cs_test'),
          'payment',
          'credits_1',
          false,
          new Date().toISOString(),
        ]),
      ),
    ).toMatch(/FORBIDDEN/);
  });

  it('limits checkout attempts per organisation before any Stripe call', async () => {
    const u = await createUser();
    for (let i = 0; i < CHECKOUT_ATTEMPTS_PER_HOUR; i++) {
      await createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_1', nonce: nonce(), ipCountry: null },
        cdeps(),
      );
    }
    const before = stripe.createdSessions.length;
    const err = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_1', nonce: nonce(), ipCountry: null },
      cdeps(),
    ).catch((e) => e);
    expect((err as BillingError).code).toBe('RATE_LIMITED');
    expect(stripe.createdSessions.length).toBe(before);
    // Another organisation is unaffected.
    const other = await createUser();
    await expect(
      createCheckout(
        {
          organisationId: other.orgId,
          actorId: other.userId,
          productKey: 'credits_1',
          nonce: nonce(),
          ipCountry: null,
        },
        cdeps(),
      ),
    ).resolves.toMatch(/^https:/);
  });

  it('the portal needs an existing billing account', async () => {
    const u = await createUser();
    const err = await createPortal(u.orgId, cdeps()).catch((e) => e);
    expect((err as BillingError).code).toBe('NO_CUSTOMER');
    const org = await customerOrg();
    await expect(createPortal(org.orgId, cdeps())).resolves.toMatch(/billing\.stripe\.test/);
  });
});

// ---------------------------------------------------------------------------
describe('price configuration and privileges', () => {
  it('refuses Stripe prices that differ from the approved products', async () => {
    const base = {
      key: 'credits_1',
      stripe_price_id: 'price_tcredits1',
      amount_minor: 129,
      currency: 'gbp',
      interval: null,
      tax_behavior: 'inclusive',
      active: true,
      livemode: false,
    };
    for (const bad of [
      { amount_minor: 100 },
      { currency: 'eur' },
      { interval: 'month' },
      { tax_behavior: 'exclusive' },
      { active: false },
    ]) {
      expect(await errorOf(svc('sync_stripe_prices', [JSON.stringify([{ ...base, ...bad }])]))).toMatch(
        /PRICING_MISMATCH/,
      );
    }
    expect(await errorOf(svc('sync_stripe_prices', [JSON.stringify([{ ...base, key: 'credits_999' }])]))).toMatch(
      /UNKNOWN_PRODUCT/,
    );
  });

  it('the approved products exist as reference data with the approved prices', async () => {
    // Stage 7.3b (D61, D64-A/B/C): four monthly tiers offered; packs unchanged; the legacy plans are
    // recognised (active) but no longer offered (sellable = false).
    expect(
      await sql(
        `select key, credits, amount_minor, interval::text, active, sellable from public.credit_products order by amount_minor`,
      ),
    ).toEqual([
      { key: 'credits_1', credits: 1, amount_minor: 129, interval: null, active: true, sellable: true },
      { key: 'plan_monthly', credits: 5, amount_minor: 200, interval: 'month', active: true, sellable: false },
      { key: 'plan_starter', credits: 5, amount_minor: 500, interval: 'month', active: true, sellable: true },
      { key: 'credits_5', credits: 5, amount_minor: 645, interval: null, active: true, sellable: true },
      { key: 'plan_basic', credits: 10, amount_minor: 700, interval: 'month', active: true, sellable: true },
      { key: 'plan_professional', credits: 20, amount_minor: 1000, interval: 'month', active: true, sellable: true },
      { key: 'credits_10', credits: 10, amount_minor: 1290, interval: null, active: true, sellable: true },
      { key: 'plan_business', credits: 40, amount_minor: 1400, interval: 'month', active: true, sellable: true },
      { key: 'plan_annual', credits: 5, amount_minor: 1800, interval: 'year', active: true, sellable: false },
      { key: 'credits_25', credits: 25, amount_minor: 3225, interval: null, active: true, sellable: true },
    ]);
  });

  it('billing functions are callable by the server only; customers see only their own checkouts', async () => {
    const a = await createUser();
    const b = await createUser();
    const s = rid('cs_test');
    await svc('record_checkout_session', [
      a.orgId,
      a.userId,
      s,
      'payment',
      'credits_1',
      false,
      new Date(Date.now() + 1e6).toISOString(),
    ]);
    const { asUser } = await import('./helpers');
    for (const call of [
      `select public.begin_stripe_event('evt_x', 't', false, null, null)`,
      `select public.sync_stripe_prices('[]')`,
      `select public.record_charge_refund('pi_x', null, 1, 'x')`,
      `select public.record_dispute('pi_x', null, 'dp_x', 'lost')`,
      `select public.link_stripe_customer('${a.orgId}', '${a.userId}', 'cus_x')`,
    ]) {
      expect(await errorOf(asUser(a.userId, (c) => c.query(call)))).toMatch(/permission denied/);
    }
    expect(
      await asUser(a.userId, (c) => c.query(`select stripe_checkout_session_id from public.checkout_sessions`)).then(
        (r) => r.rows,
      ),
    ).toEqual([{ stripe_checkout_session_id: s }]);
    expect(
      await asUser(b.userId, (c) => c.query(`select 1 from public.checkout_sessions`)).then((r) => r.rows),
    ).toEqual([]);
    expect(
      await asUser(a.userId, (c) => c.query(`select 1 from public.stripe_events`).catch((e) => e.message)),
    ).toMatch(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// D31 billing emails and D28 duplicate-subscription prevention (owner review, 2026-12-15).
// ---------------------------------------------------------------------------
describe('billing emails and duplicate subscriptions', () => {
  const MAILBOX = 'http://127.0.0.1:54324';
  const emailJobs = (orgId: string | null) =>
    sql<{ idempotency_key: string; payload: Record<string, unknown> }>(
      `select idempotency_key, payload from public.jobs
        where kind = 'billing_email' and organisation_id is not distinct from $1 order by created_at`,
      [orgId],
    );
  const templates = async (orgId: string) => (await emailJobs(orgId)).map((j) => j.payload.template as string);
  async function mailTo(address: string) {
    const r = await fetch(`${MAILBOX}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`);
    return ((await r.json()) as { messages: { Subject: string }[] }).messages;
  }
  async function runEmailJobs(orgId: string, transport: 'none' | 'mailpit') {
    const jobs = await sql<{ id: string; kind: string; organisation_id: string; payload: Record<string, unknown> }>(
      `select id, kind, organisation_id, payload from public.jobs
        where kind = 'billing_email' and organisation_id = $1 and status = 'queued'`,
      [orgId],
    );
    const out = [];
    for (const j of jobs) {
      out.push(
        await sendBillingEmail(
          { ...j, attempts: 1, lease_token: 'test', timeout_seconds: 60 },
          {
            db,
            transport: { transport, testUrl: MAILBOX, from: 'billing@pif-studio.test' },
            appUrl: 'http://localhost:3000',
            testMode: true,
          },
        ),
      );
    }
    return out;
  }

  it('each billing event queues its email once, holding identifiers and amounts only', async () => {
    const anchor = '2027-09-01T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const end = addMonths(anchor, 1);
    const org = await customerOrg();

    const pack = stripe.packSession({ customer: org.customer, org: org.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(org, pack.id, 'payment', 'credits_5');
    await send('checkout.session.completed', pack);
    await send('checkout.session.completed', pack);

    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    const first = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_monthly,
      start: anchor,
      end,
      amount: 200,
      billingReason: 'subscription_create',
    });
    await send('invoice.paid', first);
    await send('invoice.payment_succeeded', first);
    const failed = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_monthly,
      start: end,
      end: addMonths(anchor, 2),
      amount: 200,
      status: 'open',
    });
    await send('invoice.payment_failed', failed);
    await send('invoice.payment_failed', failed);

    const s = stripe.subscriptions.get(sub.id) as Record<string, unknown>;
    s.cancel_at_period_end = true;
    await send('customer.subscription.updated', s);
    await send('customer.subscription.updated', s);

    const ch = stripe.charge({ paymentIntent: pack.payment_intent as string, amountRefunded: 645 });
    await send('charge.refunded', ch);
    await send('charge.refunded', ch);

    expect((await templates(org.orgId)).sort()).toEqual(
      ['cancellation_scheduled', 'pack_purchased', 'refund_confirmed', 'renewal_failed', 'subscription_started'].sort(),
    );
    for (const j of await emailJobs(org.orgId)) {
      expect(JSON.stringify(j.payload)).not.toMatch(/@/); // no addresses in job payloads
    }
    const byTemplate = Object.fromEntries((await emailJobs(org.orgId)).map((j) => [j.payload.template, j.payload]));
    expect(byTemplate.pack_purchased).toMatchObject({ amount_minor: 645, credits: 5 });
    expect(byTemplate.refund_confirmed).toMatchObject({ amount_minor: 645, credits_removed: 5 });
    expect(byTemplate.subscription_started).toMatchObject({ plan: 'plan_monthly', amount_minor: 200 });
  });

  it('test delivery reaches owners and admins only; the audit log keeps no addresses', async () => {
    const org = await customerOrg();
    const admin = await createUser();
    const editor = await createUser();
    await addMember(org.orgId, admin.userId, 'admin');
    await addMember(org.orgId, editor.userId, 'editor');
    const pack = stripe.packSession({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.credits_10,
      amount: 1290,
    });
    await recordSession(org, pack.id, 'payment', 'credits_10');
    await send('checkout.session.completed', pack);

    const results = await runEmailJobs(org.orgId, 'mailpit');
    expect(results).toEqual([{ template: 'pack_purchased', recipients: 2, sent: 2, transport: 'mailpit' }]);
    expect((await mailTo(org.email)).map((m) => m.Subject)).toEqual(['[TEST] 10 PIF credits added to your account']);
    expect(await mailTo(admin.email)).toHaveLength(1);
    expect(await mailTo(editor.email)).toHaveLength(0);
    const audit = await one<{ metadata: Record<string, unknown> }>(
      `select metadata from public.audit_logs where organisation_id = $1 and action = 'email.sent'`,
      [org.orgId],
    );
    expect(audit.metadata).toEqual({
      template: 'pack_purchased',
      audience: 'organisation_admins',
      recipients: 2,
      transport: 'mailpit',
    });

    // Transport "none" records the email without sending anything.
    const quiet = await customerOrg();
    const p2 = stripe.packSession({
      customer: quiet.customer,
      org: quiet.orgId,
      priceId: PRICE.credits_1,
      amount: 129,
    });
    await recordSession(quiet, p2.id, 'payment', 'credits_1');
    await send('checkout.session.completed', p2);
    expect(await runEmailJobs(quiet.orgId, 'none')).toEqual([
      { template: 'pack_purchased', recipients: 1, sent: 0, transport: 'none' },
    ]);
    expect(await mailTo(quiet.email)).toHaveLength(0);
    expect(
      await sql(`select 1 from public.audit_logs where organisation_id = $1 and action = 'email.recorded'`, [
        quiet.orgId,
      ]),
    ).toHaveLength(1);
  });

  it('a duplicate subscription is never cancelled: staff are alerted and the customer is told', async () => {
    const anchor = '2027-10-01T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const org = await customerOrg();
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: addMonths(anchor, 1),
    });
    await send('customer.subscription.created', sub);
    const second = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: addMonths(anchor, 1),
    });
    expect((await send('customer.subscription.created', second)).body).toMatchObject({ outcome: 'needs_review' });
    await send('customer.subscription.updated', second);
    expect((await templates(org.orgId)).sort()).toEqual(['billing_review_alert', 'duplicate_subscription']);
    // Both subscriptions stay as they are in Stripe; nothing was cancelled.
    expect((stripe.subscriptions.get(sub.id) as Record<string, unknown>).status).toBe('active');
    expect((stripe.subscriptions.get(second.id) as Record<string, unknown>).status).toBe('active');

    const staff = await createUser();
    await pool.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.userId]);
    await runEmailJobs(org.orgId, 'mailpit');
    expect((await mailTo(staff.email)).map((m) => m.Subject)).toEqual([
      '[TEST] [PIF Studio billing review] organisation already has another live subscription',
    ]);
    expect((await mailTo(org.email)).map((m) => m.Subject)).toEqual([
      '[TEST] A second PIF Studio subscription needs our attention',
    ]);
  });

  it('a subscription checkout is refused while Stripe has a live subscription the application has not recorded', async () => {
    const org = await customerOrg();
    stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor: new Date().toISOString(),
      periodEnd: addMonths(new Date().toISOString(), 1),
    });
    const before = stripe.createdSessions.length;
    const prices = loadPricing(
      Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])),
    );
    const err = await createCheckout(
      {
        organisationId: org.orgId,
        actorId: org.userId,
        productKey: 'plan_professional',
        nonce: crypto.randomUUID(),
        ipCountry: null,
      },
      {
        api: stripe,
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
      },
    ).catch((e) => e);
    expect((err as BillingError).code).toBe('SUBSCRIPTION_EXISTS');
    expect(stripe.createdSessions.length).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Stage 7.3a: "offered" (sellable) versus "recognised" (active). docs/reviews/
// milestone-7-stage-3a-implementation-report.md §6 maps each test to the required case (1–15).
// Products are retired only inside a test and always restored in `finally`: the catalogue is
// shared reference data and database files run one at a time.
// ---------------------------------------------------------------------------
describe('Stage 7.3a: sellable versus active', () => {
  const env: CheckoutDeps['env'] = {
    APP_URL: 'http://localhost:3000',
    TAX_MODE: 'off',
    TAX_ID_COLLECTION: false,
    TAX_REQUIRE_BILLING_ADDRESS: true,
    CHECKOUT_EXPIRY_MINUTES: 30,
    STRIPE_PORTAL_CONFIGURATION: undefined,
  };
  const prices = () =>
    loadPricing(Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])));
  const nonce = () => crypto.randomUUID();

  /** A Stripe API that counts every call, so a test can prove that no Stripe call was made. */
  function counting(hooks: Partial<Record<string, () => Promise<void>>> = {}) {
    const calls: string[] = [];
    const api = new Proxy(stripe, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof v !== 'function' || typeof prop !== 'string') return v;
        return async (...args: unknown[]) => {
          calls.push(prop);
          await hooks[prop]?.();
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { calls, deps: (): CheckoutDeps => ({ api, db, env, prices: prices() }) };
  }

  async function retire(keys: string[], opts: { inactive?: boolean } = {}) {
    await sql(`update public.credit_products set sellable = false where key = any($1)`, [keys]);
    if (opts.inactive) await sql(`update public.credit_products set active = false where key = any($1)`, [keys]);
  }
  async function restore(keys: string[]) {
    await sql(`update public.credit_products set active = true where key = any($1)`, [keys]);
    await sql(`update public.credit_products set sellable = true where key = any($1)`, [keys]);
  }
  const reconciliationClean = async () => {
    expect(await sql(`select * from public.reconcile_balances()`)).toEqual([]);
    expect(await sql(`select * from public.reconcile_lots()`)).toEqual([]);
  };
  const reviewJobs = (orgId: string) =>
    sql<{ payload: Record<string, unknown> }>(
      `select payload from public.jobs where kind = 'billing_email' and organisation_id = $1
          and payload ->> 'template' = 'billing_review_alert'`,
      [orgId],
    );

  it('14: every existing product keeps its data and defaults to sellable; switches stay off', async () => {
    // Since Stage 7.3b (migration 3500, D61) the two legacy plans are retired from sale but keep their
    // data and stay recognised; every other pre-existing product is unchanged and sellable.
    expect(
      await sql(
        `select key, active, sellable, credits, amount_minor from public.credit_products
          where key in ('credits_1', 'credits_5', 'credits_10', 'credits_25', 'plan_monthly', 'plan_annual')
          order by key`,
      ),
    ).toEqual([
      { key: 'credits_1', active: true, sellable: true, credits: 1, amount_minor: 129 },
      { key: 'credits_10', active: true, sellable: true, credits: 10, amount_minor: 1290 },
      { key: 'credits_25', active: true, sellable: true, credits: 25, amount_minor: 3225 },
      { key: 'credits_5', active: true, sellable: true, credits: 5, amount_minor: 645 },
      { key: 'plan_annual', active: true, sellable: false, credits: 5, amount_minor: 1800 },
      { key: 'plan_monthly', active: true, sellable: false, credits: 5, amount_minor: 200 },
    ]);
    expect(
      await one(
        `select column_default, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'credit_products' and column_name = 'sellable'`,
      ),
    ).toEqual({ column_default: 'true', is_nullable: 'NO' });
    expect(
      await sql(
        `select key, enabled from app.feature_flags where key in ('credit_rollover', 'signup_credits') order by key`,
      ),
    ).toEqual([
      { key: 'credit_rollover', enabled: false },
      { key: 'signup_credits', enabled: false },
    ]);
  });

  it('15: the database rejects sellable = true with active = false', async () => {
    expect(await errorOf(sql(`update public.credit_products set active = false where key = 'credits_1'`))).toMatch(
      /credit_products_sellable_requires_active/,
    );
    expect(
      await errorOf(
        sql(
          `insert into public.credit_products (key, kind, credits, amount_minor, active, sellable)
           values ('m73a_bad', 'credit_pack', 1, 1, false, true)`,
        ),
      ),
    ).toMatch(/credit_products_sellable_requires_active/);
    expect(await one(`select active, sellable from public.credit_products where key = 'credits_1'`)).toEqual({
      active: true,
      sellable: true,
    });
  });

  it('1: an active and sellable product can be bought', async () => {
    const u = await createUser();
    const c = counting();
    const url = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_5', nonce: nonce(), ipCountry: null },
      c.deps(),
    );
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    expect(c.calls).toContain('createCheckoutSession');
    expect(
      await sql(`select product_key, status from public.checkout_sessions where organisation_id = $1`, [u.orgId]),
    ).toEqual([{ product_key: 'credits_5', status: 'open' }]);
  });

  it('2 and 3: a non-sellable or inactive product is refused before any Stripe call', async () => {
    const u = await createUser();
    try {
      // plan_monthly and plan_annual are retired by migration 3500 (D61); credits_1 is made inactive here.
      await retire(['credits_1'], { inactive: true });
      for (const productKey of ['plan_monthly', 'plan_annual', 'credits_1'] as const) {
        const c = counting();
        const err = await createCheckout(
          { organisationId: u.orgId, actorId: u.userId, productKey, nonce: nonce(), ipCountry: null },
          c.deps(),
        ).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BillingError);
        expect((err as BillingError).code).toBe('PRODUCT_UNAVAILABLE');
        expect(c.calls, productKey).toEqual([]);
      }
      expect(await sql(`select 1 from public.checkout_sessions where organisation_id = $1`, [u.orgId])).toEqual([]);
      // Refused before the checkout rate limit too: no attempt was counted.
      expect(await sql(`select 1 from public.rate_limit_buckets where key = $1`, [`checkout:${u.orgId}`])).toEqual([]);
      expect(await svc('product_offered', ['plan_annual'])).toBe(false);
      expect(await svc('product_offered', ['credits_1'])).toBe(false);
      expect(await svc('product_offered', ['credits_5'])).toBe(true);
      expect(await svc('product_offered', ['no_such_product'])).toBe(false);
    } finally {
      await restore(['credits_1']);
    }
  });

  it('4, 5 and 13: recording a session refuses a non-sellable product, even when called directly', async () => {
    const u = await createUser();
    const recorded = `cs_test_${randomPart()}`;
    await recordSession(u, recorded, 'payment', 'credits_10');
    try {
      await retire(['credits_10']);
      expect(await errorOf(recordSession(u, `cs_test_${randomPart()}`, 'payment', 'credits_10'))).toMatch(
        /PRODUCT_UNAVAILABLE: credits_10/,
      );
      // A replay of a session recorded while the product was sellable keeps its old behaviour.
      expect(await errorOf(recordSession(u, recorded, 'payment', 'credits_10'))).toMatch(/CHECKOUT_OPEN/);
      // Customers cannot call either function, read-only access to the catalogue is unchanged, and
      // they cannot change the flag.
      expect(await errorOf(asUser(u.userId, (c) => c.query(`select public.product_offered('credits_5')`)))).toMatch(
        /permission denied/,
      );
      expect(
        await errorOf(
          asUser(u.userId, (c) =>
            c.query(
              `select public.record_checkout_session($1, $2, 'cs_test_x', 'payment', 'credits_5', false, now())`,
              [u.orgId, u.userId],
            ),
          ),
        ),
      ).toMatch(/permission denied/);
      expect(
        await asUser(
          u.userId,
          async (c) => (await c.query(`select key from public.credit_products where key = 'credits_10'`)).rows,
        ),
      ).toEqual([{ key: 'credits_10' }]);
      expect(
        await errorOf(asUser(u.userId, (c) => c.query(`update public.credit_products set sellable = true`))),
      ).toMatch(/permission denied/);
      expect(
        await sql(`select count(*)::int as n from public.checkout_sessions where organisation_id = $1`, [u.orgId]),
      ).toEqual([{ n: 1 }]);
    } finally {
      await restore(['credits_10']);
    }
  });

  it('6, 7, 8, 10 and 12: an existing subscription stays recognised and keeps its allowance after retirement', async () => {
    const anchor = '2027-09-07T09:00:00.000Z';
    const hour = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();
    await setClock(hour(anchor));
    const org = await customerOrg();
    const end = addMonths(anchor, 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_starter,
      anchor,
      periodEnd: end,
    });
    const cs = stripe.subscriptionSession({ customer: org.customer, org: org.orgId, subscription: sub.id });
    await recordSession(org, cs.id, 'subscription', 'plan_starter');
    await send('checkout.session.completed', cs);
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_starter, start: anchor, end, amount: 500 }),
    );
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    try {
      await retire(['plan_starter']);
      expect(await svc('product_for_stripe_price', [PRICE.plan_starter])).toBe('plan_starter');
      // 6: a subscription update is processed, not sent to review.
      const upd = await send('customer.subscription.updated', sub);
      expect(upd.body).toMatchObject({ outcome: 'processed' });
      // 7, 8: the renewal is processed and grants the next period's 5 credits.
      const end2 = addMonths(anchor, 2);
      await setClock(hour(end));
      const s = stripe.subscriptions.get(sub.id) as {
        items: { data: { current_period_start: number; current_period_end: number }[] };
      };
      s.items.data[0].current_period_start = Math.floor(new Date(end).getTime() / 1000);
      s.items.data[0].current_period_end = Math.floor(new Date(end2).getTime() / 1000);
      const renewal = stripe.invoice({
        subscription: sub.id,
        priceId: PRICE.plan_starter,
        start: end,
        end: end2,
        amount: 500,
      });
      const d = stripe.delivery('invoice.paid', renewal);
      const first = await handleStripeWebhook(d.payload, d.signature, deps);
      expect(first.body).toMatchObject({ outcome: 'processed' });
      // 12: the same event again is a duplicate and changes nothing.
      const again = await handleStripeWebhook(d.payload, d.signature, deps);
      expect(again.body).toMatchObject({ duplicate: true });
      expect((await balance(org.orgId)).allowance_available).toBe(5);
      expect(
        await sql(
          `select period_index, granted from public.subscription_allowances where organisation_id = $1 order by period_index`,
          [org.orgId],
        ),
      ).toEqual([
        { period_index: 0, granted: 5 },
        { period_index: 1, granted: 5 },
      ]);
      expect(await sql(`select status from public.subscriptions where organisation_id = $1`, [org.orgId])).toEqual([
        { status: 'active' },
      ]);
      // 10: a third period paid at Stripe whose webhook never arrives is applied by reconciliation.
      const end3 = addMonths(anchor, 3);
      await setClock(hour(end2));
      s.items.data[0].current_period_start = Math.floor(new Date(end2).getTime() / 1000);
      s.items.data[0].current_period_end = Math.floor(new Date(end3).getTime() / 1000);
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_starter, start: end2, end: end3, amount: 500 });
      await reconcileRecentPayments(deps);
      expect(
        await sql(`select count(*)::int as n from public.subscription_allowances where organisation_id = $1`, [
          org.orgId,
        ]),
      ).toEqual([{ n: 3 }]);
      expect((await balance(org.orgId)).allowance_available).toBe(5);
      expect(await reviews(org.orgId)).toEqual([]);
      await reconciliationClean();
    } finally {
      await restore(['plan_starter']);
    }
  });

  it('9: refunds and disputes of a retired product work as before', async () => {
    const a = await customerOrg();
    const sa = stripe.packSession({ customer: a.customer, org: a.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(a, sa.id, 'payment', 'credits_5');
    await send('checkout.session.completed', sa);
    const b = await customerOrg();
    const sb = stripe.packSession({ customer: b.customer, org: b.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(b, sb.id, 'payment', 'credits_5');
    await send('checkout.session.completed', sb);
    try {
      await retire(['credits_5']);
      await send('charge.refunded', stripe.charge({ paymentIntent: sa.payment_intent as string, amountRefunded: 645 }));
      expect((await balance(a.orgId)).purchased_available).toBe(0);
      expect((await payments(a.orgId))[0]).toMatchObject({ status: 'refunded', credits_clawed_back: 5 });

      const ch = stripe.charge({ paymentIntent: sb.payment_intent as string, amountRefunded: 0 });
      const dsp = stripe.dispute({
        paymentIntent: sb.payment_intent as string,
        charge: ch.id,
        status: 'needs_response',
      });
      await send('charge.dispute.created', dsp);
      expect((await payments(b.orgId))[0].status).toBe('disputed');
      expect(await restricted(b.orgId)).toEqual({ purchased: 5, allowance: 0 });
      (stripe.disputes.get(dsp.id) as Record<string, unknown>).status = 'won';
      await send('charge.dispute.closed', dsp);
      expect((await payments(b.orgId))[0].status).toBe('paid');
      expect((await balance(b.orgId)).purchased_available).toBe(5);
      await reconciliationClean();
    } finally {
      await restore(['credits_5']);
    }
  });

  it('11a: retired between the pre-check and recording: refused, nothing recorded, session expired', async () => {
    const u = await createUser();
    const c = counting({ createCheckoutSession: () => retire(['credits_25']) });
    try {
      const err = await createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey: 'credits_25', nonce: nonce(), ipCountry: null },
        c.deps(),
      ).catch((e: unknown) => e);
      expect((err as BillingError).code).toBe('PRODUCT_UNAVAILABLE');
      const created = stripe.createdSessions.at(-1)!.params as unknown as { __id: string };
      expect(c.calls).toContain('expireCheckoutSession');
      expect(stripe.expiredSessions).toContain(created.__id);
      expect((stripe.sessions.get(created.__id) as { status: string }).status).toBe('expired');
      expect(await sql(`select 1 from public.checkout_sessions where organisation_id = $1`, [u.orgId])).toEqual([]);
    } finally {
      await restore(['credits_25']);
    }
  });

  it('11b and 12: retired while the checkout was open: processed, recognised, flagged once for review', async () => {
    const anchor = '2027-10-04T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const org = await customerOrg();
    const end = addMonths(anchor, 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_professional,
      anchor,
      periodEnd: end,
    });
    const cs = stripe.subscriptionSession({ customer: org.customer, org: org.orgId, subscription: sub.id });
    await recordSession(org, cs.id, 'subscription', 'plan_professional');
    try {
      await retire(['plan_professional']);
      const d = stripe.delivery('checkout.session.completed', cs);
      const r1 = await handleStripeWebhook(d.payload, d.signature, deps);
      expect(r1.body).toMatchObject({ outcome: 'processed' });
      expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ duplicate: true });
      // A different event for the same session (reconciliation, or another delivery) flags nothing new.
      await send('checkout.session.completed', cs);
      await reconcileRecentPayments(deps);
      expect(await send('customer.subscription.created', sub)).toMatchObject({ body: { outcome: 'processed' } });
      await send(
        'invoice.paid',
        stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_professional, start: anchor, end, amount: 1000 }),
      );
      expect((await balance(org.orgId)).allowance_available).toBe(20);
      expect(await sql(`select status from public.subscriptions where organisation_id = $1`, [org.orgId])).toEqual([
        { status: 'active' },
      ]);
      const flagged = await reviews(org.orgId);
      expect(flagged).toHaveLength(1);
      expect(flagged[0]).toMatchObject({
        target_id: cs.id,
        metadata: { reason: 'product was retired from sale while this checkout was open (plan_professional)' },
      });
      expect(await reviewJobs(org.orgId)).toHaveLength(1);
      expect(
        await sql(`select status from public.stripe_events where object_id = $1 order by received_at`, [cs.id]),
      ).toEqual([{ status: 'processed' }, { status: 'processed' }]);
      await reconciliationClean();
    } finally {
      await restore(['plan_professional']);
    }
  });

  describe('R3: recording a checkout races a retirement of the same product (row lock, both orders)', () => {
    const RECORD = `select public.record_checkout_session($1, $2, $3, 'payment', 'credits_10', false, $4) as id`;
    const RETIRE = `update public.credit_products set sellable = false where key = 'credits_10'`;
    const expires = () => new Date(Date.now() + 30 * 60_000).toISOString();

    /**
     * Deterministic ordering: wait until the database itself reports that `waiter` is blocked by
     * `holder` (pg_blocking_pids), never for a fixed time. Fails if that never happens.
     */
    async function blockedBy(waiter: number, holder: number) {
      for (let i = 0; i < 500; i++) {
        const [r] = await sql<{ b: boolean }>(`select $2::int = any(pg_blocking_pids($1::int)) as b`, [waiter, holder]);
        if (r!.b) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`backend ${waiter} was never blocked by ${holder}`);
    }
    async function twoConnections() {
      const a = await pool.connect();
      const b = await pool.connect();
      const pid = async (c: typeof a) => (await c.query<{ p: number }>('select pg_backend_pid() as p')).rows[0]!.p;
      return { a, b, aPid: await pid(a), bPid: await pid(b) };
    }
    const product = () =>
      one<{ active: boolean; sellable: boolean }>(
        `select active, sellable from public.credit_products where key = 'credits_10'`,
      );
    const sessionsOf = (orgId: string) =>
      sql(
        `select stripe_checkout_session_id, product_key, status from public.checkout_sessions where organisation_id = $1`,
        [orgId],
      );
    async function invariants(orgId: string, other: { userId: string; orgId: string }) {
      // Valid product state, recognition unchanged, customer roles still cannot call the guard.
      expect(await product()).toEqual({ active: true, sellable: false });
      expect(await svc('product_for_stripe_price', [PRICE.credits_10])).toBe('credits_10');
      expect(
        await one(
          `select has_function_privilege('authenticated', 'public.record_checkout_session(uuid, uuid, text, text, text, boolean, timestamptz)', 'execute') as x`,
        ),
      ).toEqual({ x: false });
      // Organisation isolation: another organisation's member sees none of this organisation's sessions.
      expect(
        await asUser(other.userId, (c) =>
          c.query(`select 1 from public.checkout_sessions where organisation_id = $1`, [orgId]),
        ).then((r) => r.rows),
      ).toEqual([]);
      expect(
        await errorOf(asUser(other.userId, (c) => c.query(RECORD, [orgId, other.userId, 'cs_x', expires()]))),
      ).toMatch(/permission denied/);
      expect(await sessionsOf(other.orgId)).toEqual([]);
    }

    it('R3a: retirement holds the row lock first: recording waits, then is refused (PRODUCT_UNAVAILABLE)', async () => {
      const u = await createUser();
      const other = await createUser();
      const { a, b, aPid, bPid } = await twoConnections();
      try {
        await a.query('begin');
        await a.query(RETIRE);
        const recording = b.query(RECORD, [u.orgId, u.userId, `cs_r3a_${randomPart()}`, expires()]).then(
          () => null,
          (e: Error) => e,
        );
        await blockedBy(bPid, aPid);
        await a.query('commit');
        const err = await recording;
        expect(err?.message).toMatch(/PRODUCT_UNAVAILABLE: credits_10/);
        expect(await sessionsOf(u.orgId)).toEqual([]);
        expect(
          await sql(`select 1 from public.audit_logs where organisation_id = $1 and action like 'billing.%'`, [
            u.orgId,
          ]),
        ).toEqual([]);
        await invariants(u.orgId, other);
        expect(await reviews(u.orgId)).toEqual([]);
        expect(await reviewJobs(u.orgId)).toEqual([]);
      } finally {
        await a.query('rollback').catch(() => undefined);
        a.release();
        b.release();
        await restore(['credits_10']);
      }
    });

    it('R3b: recording holds the row lock first: retirement waits; the session stands and completes under R4', async () => {
      const org = await customerOrg();
      const other = await createUser();
      const cs = stripe.packSession({
        customer: org.customer,
        org: org.orgId,
        priceId: PRICE.credits_10,
        amount: 1290,
      });
      const { a, b, aPid, bPid } = await twoConnections();
      try {
        await a.query('begin');
        await a.query(RECORD, [org.orgId, org.userId, cs.id, expires()]);
        const retiring = b.query(RETIRE).then(
          () => null,
          (e: Error) => e,
        );
        await blockedBy(bPid, aPid);
        // While the recording transaction is open, the product is still offered.
        expect(await product()).toEqual({ active: true, sellable: true });
        await a.query('commit');
        expect(await retiring).toBeNull();
        expect(await sessionsOf(org.orgId)).toEqual([
          { stripe_checkout_session_id: cs.id, product_key: 'credits_10', status: 'open' },
        ]);
        await invariants(org.orgId, other);
        // A new checkout for the retired product is now refused, also by a direct call.
        expect(
          await errorOf(
            svc('record_checkout_session', [
              org.orgId,
              org.userId,
              `cs_r3b_${randomPart()}`,
              'payment',
              'credits_10',
              false,
              expires(),
            ]),
          ),
        ).toMatch(/PRODUCT_UNAVAILABLE/);
        // The recorded session completes after the retirement: R4 (processed, credited, flagged once).
        const d = stripe.delivery('checkout.session.completed', cs);
        expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ outcome: 'processed' });
        expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ duplicate: true });
        await send('checkout.session.completed', cs);
        expect((await balance(org.orgId)).purchased_available).toBe(10);
        expect(await reviews(org.orgId)).toHaveLength(1);
        expect(await reviewJobs(org.orgId)).toHaveLength(1);
        expect(await sessionsOf(org.orgId)).toHaveLength(1);
        await reconciliationClean();
      } finally {
        await a.query('rollback').catch(() => undefined);
        a.release();
        b.release();
        await restore(['credits_10']);
      }
    });
  });
});

function randomPart() {
  return crypto.randomUUID().replace(/-/g, '');
}

// ---------------------------------------------------------------------------
// Stage 7.3b: commercial catalogue (D61, D64-A, D64-B, D64-C). Numbers refer to the authorised test
// list (docs/reviews/milestone-7-stage-3b-implementation-report.md §10).
// ---------------------------------------------------------------------------
describe('Stage 7.3b: commercial catalogue', () => {
  const TIERS = { plan_starter: 5, plan_basic: 10, plan_professional: 20, plan_business: 40 } as const;
  type Tier = keyof typeof TIERS;
  const env: CheckoutDeps['env'] = {
    APP_URL: 'http://localhost:3000',
    TAX_MODE: 'off',
    TAX_ID_COLLECTION: false,
    TAX_REQUIRE_BILLING_ADDRESS: true,
    CHECKOUT_EXPIRY_MINUTES: 30,
    STRIPE_PORTAL_CONFIGURATION: undefined,
  };
  const prices = () =>
    loadPricing(Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])));
  const cdeps = (): CheckoutDeps => ({ api: stripe, db, env, prices: prices() });
  const nonce = () => crypto.randomUUID();
  const reconciliationClean = async () => {
    expect(await sql(`select * from public.reconcile_balances()`)).toEqual([]);
    expect(await sql(`select * from public.reconcile_lots()`)).toEqual([]);
  };

  async function tierSubscriber(tier: Tier, anchor: string) {
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const org = await customerOrg();
    const end = addMonths(anchor, 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE[tier],
      anchor,
      periodEnd: end,
    });
    const cs = stripe.subscriptionSession({ customer: org.customer, org: org.orgId, subscription: sub.id });
    // A new subscription checkout recorded by the authoritative function: accepted for a tier.
    await recordSession(org, cs.id, 'subscription', tier);
    return { org, sub, cs, end };
  }

  it('1, 2 and 3: the offered subscriptions are exactly the four monthly tiers; legacy plans are recognised, not offered', async () => {
    expect(
      await sql(
        `select key, credits, amount_minor, currency, interval::text, tax_behavior::text from public.credit_products
          where kind = 'subscription' and active and sellable order by amount_minor`,
      ),
    ).toEqual([
      {
        key: 'plan_starter',
        credits: 5,
        amount_minor: 500,
        currency: 'GBP',
        interval: 'month',
        tax_behavior: 'inclusive',
      },
      {
        key: 'plan_basic',
        credits: 10,
        amount_minor: 700,
        currency: 'GBP',
        interval: 'month',
        tax_behavior: 'inclusive',
      },
      {
        key: 'plan_professional',
        credits: 20,
        amount_minor: 1000,
        currency: 'GBP',
        interval: 'month',
        tax_behavior: 'inclusive',
      },
      {
        key: 'plan_business',
        credits: 40,
        amount_minor: 1400,
        currency: 'GBP',
        interval: 'month',
        tax_behavior: 'inclusive',
      },
    ]);
    // D64-B: no annual product is offered.
    expect(await sql(`select key from public.credit_products where interval = 'year' and sellable`)).toEqual([]);
    // D61: legacy plans not sellable but active.
    expect(
      await sql(
        `select key, active, sellable from public.credit_products where key like 'plan\\_%' and not sellable order by key`,
      ),
    ).toEqual([
      { key: 'plan_annual', active: true, sellable: false },
      { key: 'plan_monthly', active: true, sellable: false },
    ]);
    for (const k of Object.keys(TIERS)) expect(await svc('product_offered', [k])).toBe(true);
    for (const k of ['plan_monthly', 'plan_annual', 'plan_free', 'free'])
      expect(await svc('product_offered', [k])).toBe(false);
    // The application configuration agrees with the database for every product it knows.
    const rows = await sql<{ key: string; credits: number; amount_minor: number; interval: string | null }>(
      `select key, credits, amount_minor, interval::text from public.credit_products`,
    );
    for (const e of loadPricing({})) {
      expect(
        rows.find((r) => r.key === e.key),
        e.key,
      ).toEqual({
        key: e.key,
        credits: e.credits,
        amount_minor: e.amountMinor,
        interval: e.interval,
      });
    }
    expect(rows).toHaveLength(loadPricing({}).length);
  });

  it('4 and 8: every price maps to exactly one product; legacy prices stay recognised', async () => {
    for (const [key, id] of Object.entries(PRICE)) expect(await svc('product_for_stripe_price', [id]), key).toBe(key);
    expect(await svc('product_for_stripe_price', ['price_tunknown'])).toBeNull();
    expect(
      await sql(
        `select stripe_price_id, count(*)::int as n from public.credit_products
          where stripe_price_id is not null group by 1 having count(*) > 1`,
      ),
    ).toEqual([]);
    // One price cannot be linked to a second product.
    expect(
      await errorOf(
        svc('sync_stripe_prices', [
          JSON.stringify([
            {
              key: 'plan_basic',
              stripe_price_id: PRICE.plan_starter,
              amount_minor: 700,
              currency: 'gbp',
              interval: 'month',
              tax_behavior: 'inclusive',
              active: true,
              livemode: false,
            },
          ]),
        ]),
      ),
      // Stage 7.3c: once plan_basic is referenced by billing records (earlier tests in a reused
      // database), the price-link guard refuses first (PRICE_LINKED); otherwise the unique index does.
    ).toMatch(/duplicate key|unique|^PRICE_LINKED: product plan_basic/i);
    expect(
      await sql(
        `select key, stripe_price_id from public.credit_products where key in ('plan_basic', 'plan_starter') order by key`,
      ),
    ).toEqual([
      { key: 'plan_basic', stripe_price_id: PRICE.plan_basic },
      { key: 'plan_starter', stripe_price_id: PRICE.plan_starter },
    ]);
  });

  it('5: a new legacy checkout is refused before any Stripe call and by the database', async () => {
    const u = await createUser();
    for (const productKey of ['plan_monthly', 'plan_annual'] as const) {
      const before = stripe.createdSessions.length;
      const err = await createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey, nonce: nonce(), ipCountry: null },
        cdeps(),
      ).catch((e: unknown) => e);
      expect((err as BillingError).code, productKey).toBe('PRODUCT_UNAVAILABLE');
      expect(stripe.createdSessions.length).toBe(before);
      expect(
        await errorOf(
          svc('record_checkout_session', [
            u.orgId,
            u.userId,
            rid('cs_test'),
            'subscription',
            productKey,
            false,
            new Date(Date.now() + 1e6).toISOString(),
          ]),
        ),
      ).toMatch(/PRODUCT_UNAVAILABLE/);
    }
    expect(await sql(`select 1 from public.checkout_sessions where organisation_id = $1`, [u.orgId])).toEqual([]);
  });

  it('6 and 7: a tier checkout is accepted in test mode; a Free organisation has no paid subscription', async () => {
    const free = await createUser();
    expect(await sql(`select 1 from public.subscriptions where organisation_id = $1`, [free.orgId])).toEqual([]);
    expect(await svc('product_offered', ['free'])).toBe(false);
    // An unknown key (there is no "free" product) is refused without any Stripe call.
    const before = stripe.createdSessions.length;
    const err = await createCheckout(
      {
        organisationId: free.orgId,
        actorId: free.userId,
        productKey: 'plan_free' as unknown as 'plan_starter',
        nonce: nonce(),
        ipCountry: null,
      },
      cdeps(),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect(stripe.createdSessions.length).toBe(before);

    for (const tier of Object.keys(TIERS) as Tier[]) {
      const u = await createUser();
      const url = await createCheckout(
        { organisationId: u.orgId, actorId: u.userId, productKey: tier, nonce: nonce(), ipCountry: null },
        cdeps(),
      );
      expect(url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
      const created = stripe.createdSessions.at(-1)!.params;
      expect(created.mode).toBe('subscription');
      expect(created.line_items).toEqual([{ price: PRICE[tier], quantity: 1 }]);
      expect(
        await sql(`select product_key, mode, livemode from public.checkout_sessions where organisation_id = $1`, [
          u.orgId,
        ]),
      ).toEqual([{ product_key: tier, mode: 'subscription', livemode: false }]);
    }
  });

  it('2 and 9: each tier grants its own credits per period, once, on the paid invoice only', async () => {
    let day = 1;
    for (const [tier, credits] of Object.entries(TIERS) as [Tier, number][]) {
      const anchor = `2028-01-${String(day++).padStart(2, '0')}T09:00:00.000Z`;
      const { org, sub, cs, end } = await tierSubscriber(tier, anchor);
      await send('checkout.session.completed', cs);
      await send('customer.subscription.created', sub);
      expect((await balance(org.orgId)).allowance_available).toBe(0);
      const inv = stripe.invoice({
        subscription: sub.id,
        priceId: PRICE[tier],
        start: anchor,
        end,
        amount: AMOUNT[tier],
      });
      const d = stripe.delivery('invoice.paid', inv);
      expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ outcome: 'processed' });
      expect((await handleStripeWebhook(d.payload, d.signature, deps)).body).toMatchObject({ duplicate: true });
      await send('invoice.payment_succeeded', inv);
      expect((await balance(org.orgId)).allowance_available, tier).toBe(credits);
      expect(
        await sql(
          `select s.credits_per_period, s.interval::text, p.key from public.subscriptions s
             join public.credit_products p on p.id = s.credit_product_id where s.organisation_id = $1`,
          [org.orgId],
        ),
      ).toEqual([{ credits_per_period: credits, interval: 'month', key: tier }]);
      expect(
        await sql(`select granted from public.subscription_allowances where organisation_id = $1`, [org.orgId]),
      ).toEqual([{ granted: credits }]);
      expect(await reviews(org.orgId)).toEqual([]);
    }
    await reconciliationClean();
  });

  it('10: an existing legacy subscriber keeps 5 credits per period and its price after renewal', async () => {
    const anchor = '2028-02-03T09:00:00.000Z';
    const hour = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();
    await setClock(hour(anchor));
    const org = await customerOrg();
    const end = addMonths(anchor, 1);
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    // Subscribed before the retirement; only Stripe's renewal events arrive now.
    await send('customer.subscription.created', sub);
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: anchor, end, amount: 200 }),
    );
    const end2 = addMonths(anchor, 2);
    await setClock(hour(end));
    const s = stripe.subscriptions.get(sub.id) as {
      items: { data: { current_period_start: number; current_period_end: number }[] };
    };
    s.items.data[0].current_period_start = Math.floor(new Date(end).getTime() / 1000);
    s.items.data[0].current_period_end = Math.floor(new Date(end2).getTime() / 1000);
    await send('customer.subscription.updated', sub);
    await send(
      'invoice.paid',
      stripe.invoice({ subscription: sub.id, priceId: PRICE.plan_monthly, start: end, end: end2, amount: 200 }),
    );
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect(
      await sql(
        `select period_index, granted from public.subscription_allowances where organisation_id = $1 order by period_index`,
        [org.orgId],
      ),
    ).toEqual([
      { period_index: 0, granted: 5 },
      { period_index: 1, granted: 5 },
    ]);
    expect(
      await sql(
        `select s.status::text, s.credits_per_period, p.key, p.amount_minor from public.subscriptions s
           join public.credit_products p on p.id = s.credit_product_id where s.organisation_id = $1`,
        [org.orgId],
      ),
    ).toEqual([{ status: 'active', credits_per_period: 5, key: 'plan_monthly', amount_minor: 200 }]);
    expect((await payments(org.orgId)).map((p) => p.status)).toEqual(['paid', 'paid']);
    expect(await reviews(org.orgId)).toEqual([]);
    await reconciliationClean();
  });

  it('11: refunds and disputes of a tier invoice work as for any subscription invoice', async () => {
    const a = await tierSubscriber('plan_basic', '2028-03-06T09:00:00.000Z');
    const invA = stripe.invoice({
      subscription: a.sub.id,
      priceId: PRICE.plan_basic,
      start: '2028-03-06T09:00:00.000Z',
      end: a.end,
      amount: 700,
    });
    await send('invoice.paid', invA);
    expect((await balance(a.org.orgId)).allowance_available).toBe(10);
    const piA = (invA.payments.data[0].payment as { payment_intent: string }).payment_intent;
    const ch = stripe.charge({ paymentIntent: piA, amountRefunded: 700 });
    await send('charge.refunded', ch);
    await send('charge.refunded', ch);
    expect((await balance(a.org.orgId)).allowance_available).toBe(0);
    expect((await payments(a.org.orgId))[0].status).toBe('refunded');

    const b = await tierSubscriber('plan_business', '2028-03-07T09:00:00.000Z');
    const invB = stripe.invoice({
      subscription: b.sub.id,
      priceId: PRICE.plan_business,
      start: '2028-03-07T09:00:00.000Z',
      end: b.end,
      amount: 1400,
    });
    await send('invoice.paid', invB);
    const piB = (invB.payments.data[0].payment as { payment_intent: string }).payment_intent;
    const chB = stripe.charge({ paymentIntent: piB, amountRefunded: 0 });
    const dispute = stripe.dispute({ paymentIntent: piB, charge: chB.id, status: 'needs_response' });
    await send('charge.dispute.created', dispute);
    await send('charge.dispute.created', dispute);
    expect((await payments(b.org.orgId))[0]).toMatchObject({ status: 'disputed' });
    expect((await balance(b.org.orgId)).allowance_available).toBe(0);
    expect(await restricted(b.org.orgId)).toEqual({ purchased: 0, allowance: 40 });
    await reconciliationClean();
  });

  it('15: invalid product and price combinations are rejected', async () => {
    const base = {
      key: 'plan_business',
      stripe_price_id: PRICE.plan_business,
      amount_minor: 1400,
      currency: 'gbp',
      interval: 'month',
      tax_behavior: 'inclusive',
      active: true,
      livemode: false,
    };
    for (const bad of [{ amount_minor: 1300 }, { interval: 'year' }, { interval: null }, { currency: 'eur' }]) {
      expect(
        await errorOf(svc('sync_stripe_prices', [JSON.stringify([{ ...base, ...bad }])])),
        JSON.stringify(bad),
      ).toMatch(/PRICING_MISMATCH/);
    }
    expect(await errorOf(svc('sync_stripe_prices', [JSON.stringify([{ ...base, key: 'plan_free' }])]))).toMatch(
      /UNKNOWN_PRODUCT/,
    );
    // An invoice whose amount is not the tier's price grants nothing and is reviewed.
    const t = await tierSubscriber('plan_professional', '2028-04-03T09:00:00.000Z');
    await send(
      'invoice.paid',
      stripe.invoice({
        subscription: t.sub.id,
        priceId: PRICE.plan_professional,
        start: '2028-04-03T09:00:00.000Z',
        end: t.end,
        amount: 500,
      }),
    );
    expect((await balance(t.org.orgId)).allowance_available).toBe(0);
    expect((await reviews(t.org.orgId)).length).toBe(1);
    // A tier checkout using another tier's Stripe price is refused before the session is created.
    const u = await createUser();
    const swapped = prices().map((p) => (p.key === 'plan_starter' ? { ...p, stripePriceId: PRICE.plan_business } : p));
    const err = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_starter', nonce: nonce(), ipCountry: null },
      { ...cdeps(), prices: swapped },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect(await sql(`select 1 from public.checkout_sessions where organisation_id = $1`, [u.orgId])).toEqual([]);
  });

  it('16: constraints reject invalid catalogue states; commercial terms are fixed; changes are audited', async () => {
    expect(await errorOf(sql(`update public.credit_products set sellable = true where key = 'plan_annual'`))).toMatch(
      /credit_products_no_annual_offer/,
    );
    expect(
      await errorOf(
        sql(`insert into public.credit_products (key, kind, credits, amount_minor, interval, active, sellable)
             values ('m73b_annual', 'subscription', 5, 5000, 'year', true, true)`),
      ),
    ).toMatch(/credit_products_no_annual_offer/);
    expect(await errorOf(sql(`update public.credit_products set active = false where key = 'plan_starter'`))).toMatch(
      /credit_products_sellable_requires_active/,
    );
    for (const change of [
      'amount_minor = 600',
      'credits = 6',
      `interval = 'year'`,
      `currency = 'EUR'`,
      `key = 'plan_x'`,
    ]) {
      expect(
        await errorOf(sql(`update public.credit_products set ${change} where key = 'plan_starter'`)),
        change,
      ).toMatch(/IMMUTABLE: the commercial terms/);
    }
    expect(
      await errorOf(sql(`update public.credit_products set amount_minor = 300 where key = 'plan_monthly'`)),
    ).toMatch(/IMMUTABLE/);
    // A reviewed retirement and re-offer of a tier is audited each way.
    try {
      await sql(`update public.credit_products set sellable = false where key = 'plan_basic'`);
      expect(await svc('product_offered', ['plan_basic'])).toBe(false);
      expect(await svc('product_for_stripe_price', [PRICE.plan_basic])).toBe('plan_basic');
    } finally {
      await sql(`update public.credit_products set sellable = true where key = 'plan_basic'`);
    }
    const audited = await sql<{ action: string; metadata: unknown }>(
      `select action, metadata from public.audit_logs
        where target_table = 'credit_products' and target_id = 'plan_basic' and action like 'billing.product_%'
        order by created_at desc limit 2`,
    );
    expect(audited.map((a) => a.action).sort()).toEqual(['billing.product_offered', 'billing.product_retired']);
    expect(
      (
        await sql(
          `select target_id from public.audit_logs where action = 'billing.product_retired' and target_id in ('plan_monthly', 'plan_annual') order by target_id`,
        )
      ).map((r) => (r as { target_id: string }).target_id),
    ).toEqual(['plan_annual', 'plan_monthly']);
  });

  it('13 and 14: customers cannot change the catalogue or see another organisation’s subscription', async () => {
    const t = await tierSubscriber('plan_starter', '2028-05-02T09:00:00.000Z');
    await send('customer.subscription.created', t.sub);
    const other = await createUser();
    expect(
      await asUser(other.userId, (c) =>
        c.query(`select 1 from public.subscriptions where organisation_id = $1`, [t.org.orgId]),
      ).then((r) => r.rows),
    ).toEqual([]);
    expect(
      await asUser(t.org.userId, (c) => c.query(`select credits_per_period from public.subscriptions`)).then(
        (r) => r.rows,
      ),
    ).toEqual([{ credits_per_period: 5 }]);
    for (const call of [
      `update public.credit_products set sellable = true where key = 'plan_monthly'`,
      `update public.credit_products set sellable = false where key = 'plan_starter'`,
      `insert into public.credit_products (key, kind, credits, amount_minor, interval) values ('x', 'subscription', 99, 1, 'month')`,
      `delete from public.credit_products where key = 'plan_business'`,
      `select public.product_offered('plan_starter')`,
      `select public.sync_stripe_prices('[]')`,
      `select app.credit_products_audit()`,
    ]) {
      expect(await errorOf(asUser(t.org.userId, (c) => c.query(call))), call).toMatch(/permission denied/);
    }
    // Customers read the catalogue (active rows) including the offer flag, as the credits page does.
    expect(
      (
        await asUser(t.org.userId, (c) =>
          c.query(
            `select key from public.credit_products where sellable and kind = 'subscription' order by amount_minor`,
          ),
        )
      ).rows.map((r) => r.key),
    ).toEqual(['plan_starter', 'plan_basic', 'plan_professional', 'plan_business']);
    await reconciliationClean();
  });

  it('switches stay off', async () => {
    expect(
      await sql(
        `select key, enabled from app.feature_flags where key in ('credit_rollover', 'signup_credits') order by key`,
      ),
    ).toEqual([
      { key: 'credit_rollover', enabled: false },
      { key: 'signup_credits', enabled: false },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Stage 7.3c (audit finding F2): once billing records reference a product, its Stripe price link
// (stripe_price_id, stripe_livemode) cannot change, so subscribers billed on that price stay
// recognised. docs/reviews/milestone-7-stage-3c-implementation-report.md §6 maps tests to proofs.
describe('Stage 7.3c: Stripe price-link guard', () => {
  const env: CheckoutDeps['env'] = {
    APP_URL: 'http://localhost:3000',
    TAX_MODE: 'off',
    TAX_ID_COLLECTION: false,
    TAX_REQUIRE_BILLING_ADDRESS: true,
    CHECKOUT_EXPIRY_MINUTES: 30,
    STRIPE_PORTAL_CONFIGURATION: undefined,
  };
  const prices = () =>
    loadPricing(Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [`STRIPE_PRICE_${k.toUpperCase()}`, v])));
  const cdeps = (): CheckoutDeps => ({ api: stripe, db, env, prices: prices() });
  type Key = keyof typeof PRICE;
  const mapping = (key: Key, over: Record<string, unknown> = {}) => ({
    key,
    stripe_price_id: PRICE[key],
    amount_minor: AMOUNT[key],
    currency: 'gbp',
    interval: key === 'plan_annual' ? 'year' : key.startsWith('plan_') ? 'month' : null,
    tax_behavior: 'inclusive',
    active: true,
    livemode: false,
    ...over,
  });
  const sync = (entries: Record<string, unknown>[]) => svc<number>('sync_stripe_prices', [JSON.stringify(entries)]);
  const link = (key: Key) =>
    one<{ stripe_price_id: string | null; stripe_livemode: boolean | null }>(
      `select stripe_price_id, stripe_livemode from public.credit_products where key = $1`,
      [key],
    );
  const linkAudits = () =>
    one<{ n: number }>(`select count(*)::int as n from public.audit_logs where action = 'billing.price_linked'`);
  const recognised = (price: string) => svc<string | null>('product_for_stripe_price', [price]);
  const reconciliationClean = async () => {
    expect(await sql(`select * from public.reconcile_balances()`)).toEqual([]);
    expect(await sql(`select * from public.reconcile_lots()`)).toEqual([]);
  };
  const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

  /** Every way of moving a referenced product's link is refused, and nothing changes. */
  async function expectLinkFixed(key: Key) {
    const before = await link(key);
    const audits = await linkAudits();
    for (const over of [{ stripe_price_id: `${PRICE[key]}x73c` }, { livemode: true }]) {
      expect(await errorOf(sync([mapping(key, over)])), JSON.stringify(over)).toMatch(/^PRICE_LINKED: product /);
    }
    for (const set of [`stripe_price_id = 'price_x73c'`, 'stripe_price_id = null', 'stripe_livemode = true']) {
      expect(await errorOf(sql(`update public.credit_products set ${set} where key = $1`, [key])), set).toMatch(
        /^PRICE_LINKED: product /,
      );
      expect(
        await errorOf(asService((c) => c.query(`update public.credit_products set ${set} where key = $1`, [key]))),
        `service_role: ${set}`,
      ).toMatch(/PRICE_LINKED|permission denied/);
    }
    expect(await link(key)).toEqual(before);
    expect(await linkAudits()).toEqual(audits);
    expect(await recognised(PRICE[key])).toBe(key);
    expect(await recognised(`${PRICE[key]}x73c`)).toBeNull();
  }

  async function renew(sub: { id: string }, start: string, end: string, priceId: string, amount: number) {
    await setClock(new Date(new Date(start).getTime() + 3_600_000).toISOString());
    const s = stripe.subscriptions.get(sub.id) as {
      items: { data: { current_period_start: number; current_period_end: number }[] };
    };
    s.items.data[0].current_period_start = unix(start);
    s.items.data[0].current_period_end = unix(end);
    const inv = stripe.invoice({ subscription: sub.id, priceId, start, end, amount });
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'processed' });
    return inv;
  }

  it('first link, a correction on an unused product, then refusal once referenced (one rolled-back transaction)', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(
        `insert into public.credit_products (key, kind, credits, amount_minor, currency, interval, active, sellable)
         values ('m73c_probe', 'credit_pack', 1, 999, 'GBP', null, true, false)`,
      );
      await c.query(`select set_config('role', 'service_role', true)`);
      const probe = (price: string, livemode = false) =>
        c.query(`select public.sync_stripe_prices($1::jsonb) as n`, [
          JSON.stringify([
            {
              key: 'm73c_probe',
              stripe_price_id: price,
              amount_minor: 999,
              currency: 'gbp',
              interval: null,
              tax_behavior: 'inclusive',
              active: true,
              livemode,
            },
          ]),
        ]);
      const audits = async () =>
        (
          await c.query(
            `select count(*)::int as n from public.audit_logs where action = 'billing.price_linked' and target_id = 'm73c_probe'`,
          )
        ).rows[0].n;
      const row = async () =>
        (await c.query(`select stripe_price_id, stripe_livemode from public.credit_products where key = 'm73c_probe'`))
          .rows[0];

      // First link: null to a price, audited once.
      expect((await probe('price_m73cA')).rows[0].n).toBe(1);
      expect(await audits()).toBe(1);
      // Identical mapping: nothing changes, nothing audited.
      expect((await probe('price_m73cA')).rows[0].n).toBe(0);
      expect(await audits()).toBe(1);
      // A product no billing record references may still be corrected (audited).
      expect((await probe('price_m73cB')).rows[0].n).toBe(1);
      expect(await audits()).toBe(2);
      expect((await c.query(`select public.product_for_stripe_price('price_m73cB') as k`)).rows[0].k).toBe(
        'm73c_probe',
      );

      // Once a checkout session references it, the link is fixed.
      await c.query(`select set_config('role', 'postgres', true)`);
      const u = await createUser();
      await c.query(
        `insert into public.checkout_sessions (organisation_id, stripe_checkout_session_id, mode, product_key,
                                              livemode, expires_at, created_by)
         values ($1, 'cs_test_m73c_probe', 'payment', 'm73c_probe', false, now() + interval '30 minutes', $2)`,
        [u.orgId, u.userId],
      );
      await c.query(`select set_config('role', 'service_role', true)`);
      for (const [price, livemode] of [
        ['price_m73cC', false],
        ['price_m73cB', true],
      ] as const) {
        await c.query('savepoint s');
        expect(await errorOf(probe(price, livemode))).toMatch(
          /^PRICE_LINKED: product m73c_probe is linked to Stripe price price_m73cB/,
        );
        await c.query('rollback to savepoint s');
      }
      // The identical mapping stays accepted (idempotent) after the product is referenced.
      expect((await probe('price_m73cB')).rows[0].n).toBe(0);
      expect(await row()).toEqual({ stripe_price_id: 'price_m73cB', stripe_livemode: false });
      expect(await audits()).toBe(2);
    } finally {
      await c.query('rollback').catch(() => {});
      c.release();
    }
    expect(await sql(`select 1 from public.credit_products where key = 'm73c_probe'`)).toEqual([]);
  });

  it('repeating the configured mappings is idempotent, also concurrently', async () => {
    const all = (Object.keys(PRICE) as Key[]).map((k) => mapping(k));
    const audits = await linkAudits();
    expect(await sync(all)).toBe(0);
    expect(await Promise.all([sync(all), sync(all), sync(all)])).toEqual([0, 0, 0]);
    expect(await linkAudits()).toEqual(audits);
  });

  it('a referenced product cannot be re-linked: open checkout session, subscription, pack payment', async () => {
    // Open tier checkout session.
    const a = await customerOrg();
    await recordSession(a, rid('cs_test'), 'subscription', 'plan_starter');
    await expectLinkFixed('plan_starter');
    // Existing legacy subscription (D61).
    const anchor = '2028-06-05T09:00:00.000Z';
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());
    const b = await customerOrg();
    const sub = stripe.subscription({
      customer: b.customer,
      org: b.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: addMonths(anchor, 1),
    });
    await send('customer.subscription.created', sub);
    expect(
      await sql(
        `select p.key from public.subscriptions s join public.credit_products p on p.id = s.credit_product_id
          where s.stripe_subscription_id = $1`,
        [sub.id],
      ),
    ).toEqual([{ key: 'plan_monthly' }]);
    await expectLinkFixed('plan_monthly');
    // Pack payment.
    const c = await customerOrg();
    const s = stripe.packSession({ customer: c.customer, org: c.orgId, priceId: PRICE.credits_5, amount: 645 });
    await recordSession(c, s.id, 'payment', 'credits_5');
    await send('checkout.session.completed', s);
    expect((await balance(c.orgId)).purchased_available).toBe(5);
    await expectLinkFixed('credits_5');
  });

  it('checkout with a different configured price fails with PRODUCT_UNAVAILABLE before any Stripe session', async () => {
    const ref = await customerOrg();
    await recordSession(ref, rid('cs_test'), 'subscription', 'plan_basic'); // plan_basic is referenced
    stripe.addPrice('price_tplanbasic73c', { unit_amount: 700, interval: 'month' });
    const u = await createUser();
    const sessions = stripe.sessions.size;
    const audits = await linkAudits();
    const moved = prices().map((p) => (p.key === 'plan_basic' ? { ...p, stripePriceId: 'price_tplanbasic73c' } : p));
    const err = await createCheckout(
      {
        organisationId: u.orgId,
        actorId: u.userId,
        productKey: 'plan_basic',
        nonce: crypto.randomUUID(),
        ipCountry: null,
      },
      { ...cdeps(), prices: moved },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect((err as BillingError).code).toBe('PRODUCT_UNAVAILABLE');
    expect(stripe.sessions.size).toBe(sessions);
    expect(await sql(`select 1 from public.checkout_sessions where organisation_id = $1`, [u.orgId])).toEqual([]);
    expect(await link('plan_basic')).toEqual({ stripe_price_id: PRICE.plan_basic, stripe_livemode: false });
    expect(await linkAudits()).toEqual(audits);
    // The configured price still works.
    await expect(
      createCheckout(
        {
          organisationId: u.orgId,
          actorId: u.userId,
          productKey: 'plan_basic',
          nonce: crypto.randomUUID(),
          ipCountry: null,
        },
        cdeps(),
      ),
    ).resolves.toMatch(/checkout\.stripe\.test/);
  });

  it('after refused re-links, historical prices stay recognised: renewals, failures, late pack completion, refunds and disputes', async () => {
    const anchor = '2028-07-04T09:00:00.000Z';
    const end = addMonths(anchor, 1);
    const end2 = addMonths(anchor, 2);
    await setClock(new Date(new Date(anchor).getTime() + 3_600_000).toISOString());

    // Legacy £2 subscriber (5 credits) and Business tier subscriber (40 credits), both on the
    // configured prices, plus a pack checkout opened but not completed yet.
    const legacy = await customerOrg();
    const legacySub = stripe.subscription({
      customer: legacy.customer,
      org: legacy.orgId,
      priceId: PRICE.plan_monthly,
      anchor,
      periodEnd: end,
    });
    const legacyCs = stripe.subscriptionSession({
      customer: legacy.customer,
      org: legacy.orgId,
      subscription: legacySub.id,
    });
    // Existing legacy subscriber (D61): its checkout completed before the retirement, so it is not
    // replayed here (replaying it is correctly reviewed as "retired during checkout", Stage 7.3a).
    await recordLegacySession(legacy, legacyCs.id, 'plan_monthly');
    const legacyInv1 = await renew(legacySub, anchor, end, PRICE.plan_monthly, 200);

    const tier = await customerOrg();
    const tierSub = stripe.subscription({
      customer: tier.customer,
      org: tier.orgId,
      priceId: PRICE.plan_business,
      anchor,
      periodEnd: end,
    });
    const tierCs = stripe.subscriptionSession({ customer: tier.customer, org: tier.orgId, subscription: tierSub.id });
    await recordSession(tier, tierCs.id, 'subscription', 'plan_business');
    await send('checkout.session.completed', tierCs);
    await renew(tierSub, anchor, end, PRICE.plan_business, 1400);
    expect((await balance(legacy.orgId)).allowance_available).toBe(5);
    expect((await balance(tier.orgId)).allowance_available).toBe(40);

    const pack = await customerOrg();
    const packCs = stripe.packSession({
      customer: pack.customer,
      org: pack.orgId,
      priceId: PRICE.credits_10,
      amount: 1290,
    });
    await recordSession(pack, packCs.id, 'payment', 'credits_10');

    // An operator configures different prices: every re-link is refused.
    for (const key of ['plan_monthly', 'plan_business', 'credits_10'] as const) {
      expect(await errorOf(sync([mapping(key, { stripe_price_id: `${PRICE[key]}x73c` })]))).toMatch(/^PRICE_LINKED/);
    }

    // Renewals on the historical prices still grant the plan's credits.
    await renew(legacySub, end, end2, PRICE.plan_monthly, 200);
    const tierInv2 = await renew(tierSub, end, end2, PRICE.plan_business, 1400);
    expect((await balance(legacy.orgId)).allowance_available).toBe(5);
    expect((await balance(tier.orgId)).allowance_available).toBe(40);
    // A failed renewal is still recorded for the subscriber.
    const failed = stripe.invoice({
      subscription: legacySub.id,
      priceId: PRICE.plan_monthly,
      start: end2,
      end: addMonths(anchor, 3),
      amount: 200,
      status: 'open',
    });
    expect((await send('invoice.payment_failed', failed)).body).toMatchObject({ outcome: 'processed' });
    expect(
      await sql(`select status from public.payments where organisation_id = $1 and stripe_invoice_id = $2`, [
        legacy.orgId,
        failed.id,
      ]),
    ).toEqual([{ status: 'failed' }]);
    // A subscription update still syncs (cancellation at period end).
    (stripe.subscriptions.get(legacySub.id) as { cancel_at_period_end: boolean }).cancel_at_period_end = true;
    expect((await send('customer.subscription.updated', legacySub)).body).toMatchObject({ outcome: 'processed' });
    expect(
      await sql(`select cancel_at_period_end from public.subscriptions where stripe_subscription_id = $1`, [
        legacySub.id,
      ]),
    ).toEqual([{ cancel_at_period_end: true }]);
    // The pack checkout opened on the historical price completes and grants its credits.
    expect((await send('checkout.session.completed', packCs)).body).toMatchObject({ outcome: 'processed' });
    expect((await balance(pack.orgId)).purchased_available).toBe(10);

    // Refund of the legacy subscriber's first invoice and a dispute on the tier renewal attach to the
    // original payments, products and subscriptions.
    const pi1 = (legacyInv1.payments.data[0].payment as { payment_intent: string }).payment_intent;
    await send('charge.refunded', stripe.charge({ paymentIntent: pi1, amountRefunded: 200 }));
    const pi2 = (tierInv2.payments.data[0].payment as { payment_intent: string }).payment_intent;
    const ch2 = stripe.charge({ paymentIntent: pi2, amountRefunded: 0 });
    await send(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: pi2, charge: ch2.id, status: 'needs_response' }),
    );
    expect(
      await sql(
        `select y.stripe_invoice_id, y.status::text, p.key, s.stripe_subscription_id
           from public.payments y join public.credit_products p on p.id = y.credit_product_id
           join public.subscriptions s on s.id = y.subscription_id
          where y.stripe_invoice_id in ($1, $2) order by y.stripe_invoice_id = $2`,
        [legacyInv1.id, tierInv2.id],
      ),
    ).toEqual([
      {
        stripe_invoice_id: legacyInv1.id,
        status: 'refunded',
        key: 'plan_monthly',
        stripe_subscription_id: legacySub.id,
      },
      { stripe_invoice_id: tierInv2.id, status: 'disputed', key: 'plan_business', stripe_subscription_id: tierSub.id },
    ]);
    expect(await restricted(tier.orgId)).toEqual({ purchased: 0, allowance: 40 }); // held (D8)

    // No event was reviewed as an unrecognised price; the only review is the dispute itself (existing behaviour).
    for (const o of [legacy, pack]) expect(await reviews(o.orgId)).toEqual([]);
    expect((await reviews(tier.orgId)).map((r) => (r.metadata as { reason: string }).reason)).toEqual([
      'dispute opened',
    ]);
    for (const key of ['plan_monthly', 'plan_business', 'credits_10'] as const) {
      expect(await recognised(PRICE[key])).toBe(key);
      expect(await link(key)).toEqual({ stripe_price_id: PRICE[key], stripe_livemode: false });
    }
    await reconciliationClean();
  });

  it('7.3a and 7.3b protections are unchanged; customers cannot run the guard; switches stay off', async () => {
    expect(
      await errorOf(sql(`update public.credit_products set amount_minor = 600 where key = 'plan_starter'`)),
    ).toMatch(/^IMMUTABLE/);
    expect(await errorOf(sql(`update public.credit_products set sellable = true where key = 'plan_annual'`))).toMatch(
      /credit_products_no_annual_offer/,
    );
    expect(await errorOf(sql(`update public.credit_products set active = false where key = 'plan_starter'`))).toMatch(
      /credit_products_sellable_requires_active/,
    );
    expect(await svc('product_offered', ['plan_monthly'])).toBe(false);
    expect(await recognised(PRICE.plan_monthly)).toBe('plan_monthly');
    const u = await createUser();
    expect(await errorOf(asUser(u.userId, (c) => c.query(`select app.credit_products_price_guard()`)))).toMatch(
      /permission denied/,
    );
    expect(
      await sql(
        `select key, enabled from app.feature_flags where key in ('credit_rollover', 'signup_credits') order by key`,
      ),
    ).toEqual([
      { key: 'credit_rollover', enabled: false },
      { key: 'signup_credits', enabled: false },
    ]);
  });
});
