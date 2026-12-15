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
import { loadPricing } from '@/lib/payments/pricing';
import { handleStripeWebhook, reconcileRecentPayments, type WebhookDeps } from '@/lib/payments/webhook';
import { FakeStripe, rid } from '../../support/fake-stripe';
import { addMember, addMonths, balance, createUser, errorOf, one, pool, setClock, sql, svc } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('billing tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const PRICE = {
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
  credits_1: 'price_tcredits1',
  credits_5: 'price_tcredits5',
  credits_10: 'price_tcredits10',
  credits_25: 'price_tcredits25',
} as const;
const AMOUNT = {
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
      interval: key === 'plan_monthly' ? 'month' : key === 'plan_annual' ? 'year' : undefined,
    });
  }
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key as keyof typeof AMOUNT],
        currency: 'gbp',
        interval: key === 'plan_monthly' ? 'month' : key === 'plan_annual' ? 'year' : null,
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
    await recordSession(org, cs.id, 'subscription', plan);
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
    await svc('admin_adjust_credits', [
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
    expect((await balance(b.orgId)).allowance_available).toBe(5);
  });

  it('disputes are flagged for review; won restores the payment; lost removes unused credits', async () => {
    const a = await boughtPack('credits_5', 645);
    const chA = stripe.charge({ paymentIntent: a.pi, amountRefunded: 0 });
    const dA = stripe.dispute({ paymentIntent: a.pi, charge: chA.id, status: 'needs_response' });
    await send('charge.dispute.created', dA);
    await send('charge.dispute.created', dA);
    expect((await payments(a.org.orgId))[0].status).toBe('disputed');
    expect((await reviews(a.org.orgId)).length).toBe(1);
    expect((await balance(a.org.orgId)).purchased_available).toBe(5); // not frozen (open decision D8)
    (stripe.disputes.get(dA.id) as Record<string, unknown>).status = 'won';
    await send('charge.dispute.closed', dA);
    expect((await payments(a.org.orgId))[0].status).toBe('paid');

    const b = await boughtPack('credits_5', 645);
    const chB = stripe.charge({ paymentIntent: b.pi, amountRefunded: 0 });
    const dB = stripe.dispute({ paymentIntent: b.pi, charge: chB.id, status: 'lost' });
    await send('charge.dispute.closed', dB);
    await send('charge.dispute.closed', dB);
    expect((await balance(b.org.orgId)).purchased_available).toBe(0);
    expect((await payments(b.org.orgId))[0]).toMatchObject({ status: 'disputed', credits_clawed_back: 5 });
  });

  it('refunds or disputes for payments the application never recorded are reviewed, not applied', async () => {
    const r = await send('charge.refunded', stripe.charge({ paymentIntent: rid('pi'), amountRefunded: 100 }));
    expect(r.body).toMatchObject({ outcome: 'needs_review' });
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
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_monthly', nonce: n, ipCountry: null },
      cdeps(),
    );
    const b = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_monthly', nonce: n, ipCountry: null },
      cdeps(),
    );
    expect(b).toBe(a);
    // Another attempt (new nonce) returns the checkout that is still open.
    const c = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_annual', nonce: nonce(), ipCountry: null },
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
      'plan_monthly',
      'active',
      new Date().toISOString(),
      new Date().toISOString(),
      addMonths(new Date().toISOString(), 1),
      false,
      null,
    ]);
    const err = await createCheckout(
      { organisationId: u.orgId, actorId: u.userId, productKey: 'plan_annual', nonce: nonce(), ipCountry: null },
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
    expect(
      await sql(`select key, credits, amount_minor, interval::text from public.credit_products order by amount_minor`),
    ).toEqual([
      { key: 'credits_1', credits: 1, amount_minor: 129, interval: null },
      { key: 'plan_monthly', credits: 5, amount_minor: 200, interval: 'month' },
      { key: 'credits_5', credits: 5, amount_minor: 645, interval: null },
      { key: 'credits_10', credits: 10, amount_minor: 1290, interval: null },
      { key: 'plan_annual', credits: 5, amount_minor: 1800, interval: 'year' },
      { key: 'credits_25', credits: 25, amount_minor: 3225, interval: null },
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
