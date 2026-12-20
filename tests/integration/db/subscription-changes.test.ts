/**
 * Milestone 7, Stage 7.4a: subscription change safety
 * (docs/reviews/milestone-7-stage-4a-specification.md).
 *
 * Runs the real webhook handlers against the local database with the in-memory Stripe. The cases
 * C1–C7 assert the corrected behaviour; they were run first against migration 3600 and the previous
 * webhook code, where they fail (implementation report §3).
 */
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findUnreconciledPayments, handleStripeWebhook, type WebhookDeps } from '@/lib/payments/webhook';
import { FakeStripe, rid, unix } from '../../support/fake-stripe';
import {
  adminImpl,
  addMonths,
  asService,
  balance,
  createUser,
  makePlatformAdmin,
  one,
  pool,
  setClock,
  sql,
  svc,
} from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('subscription change tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

export const PRICE = {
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
type Key = keyof typeof PRICE;
const AMOUNT: Record<Key, number> = {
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

const send = (type: string, object: Record<string, unknown>) => {
  const d = stripe.delivery(type, object);
  return handleStripeWebhook(d.payload, d.signature, deps);
};
const hour = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString();
const days = (iso: string, n: number) => new Date(new Date(iso).getTime() + n * 86_400_000).toISOString();

type FakeSub = {
  status: string;
  billing_cycle_anchor: number;
  cancel_at_period_end: boolean;
  items: { data: { price: { id: string }; current_period_start: number; current_period_end: number }[] };
};

async function customerOrg() {
  const u = await createUser();
  const customer = rid('cus');
  await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
  return { ...u, customer };
}

async function admin() {
  const u = await createUser();
  await makePlatformAdmin(u.userId);
  return u.userId;
}

/** A subscription created and paid for its first period, as the webhooks record it. */
async function started(key: Key, anchor: string) {
  await setClock(hour(anchor));
  const org = await customerOrg();
  const end = addMonths(anchor, key === 'plan_annual' ? 12 : 1);
  const sub = stripe.subscription({
    customer: org.customer,
    org: org.orgId,
    priceId: PRICE[key],
    anchor,
    periodEnd: end,
  });
  await send('customer.subscription.created', sub);
  const first = stripe.invoice({
    subscription: sub.id,
    priceId: PRICE[key],
    start: anchor,
    end,
    amount: AMOUNT[key],
    billingReason: 'subscription_create',
  });
  expect((await send('invoice.paid', first)).body).toMatchObject({ outcome: 'processed' });
  return { org, sub, end, first };
}

const fake = (id: string) => stripe.subscriptions.get(id) as unknown as FakeSub;

function setPeriod(id: string, start: string, end: string) {
  const s = fake(id);
  s.items.data[0].current_period_start = unix(start);
  s.items.data[0].current_period_end = unix(end);
}

/** A regular renewal invoice paid at `start` (clock set one hour later). */
async function renew(id: string, key: Key, start: string, end: string) {
  await setClock(hour(start));
  setPeriod(id, start, end);
  const inv = stripe.invoice({ subscription: id, priceId: PRICE[key], start, end, amount: AMOUNT[key] });
  return { inv, res: await send('invoice.paid', inv) };
}

async function stored(id: string) {
  return one<{
    anchor: Date;
    key: string;
    interval: string;
    credits_per_period: number;
    status: string;
    cancel_at_period_end: boolean;
    paid_through: Date | null;
    entitlement_start: Date;
  }>(
    `select s.billing_cycle_anchor as anchor, p.key, s.interval::text, s.credits_per_period, s.status::text,
            s.cancel_at_period_end, s.paid_through, s.entitlement_start
       from public.subscriptions s join public.credit_products p on p.id = s.credit_product_id
      where s.stripe_subscription_id = $1`,
    [id],
  );
}

async function invoicePayment(invoiceId: string) {
  return one<{
    status: string;
    billing_class: string;
    non_standard_reason: string | null;
    credits_granted: number;
    amount_total_minor: number;
    amount_refunded_minor: number;
    stripe_payment_intent_id: string | null;
    product_key: string | null;
    dispute_status: string | null;
  }>(
    `select y.status::text, y.billing_class, y.non_standard_reason, y.credits_granted, y.amount_total_minor,
            y.amount_refunded_minor, y.stripe_payment_intent_id, p.key as product_key, y.dispute_status
       from public.payments y left join public.credit_products p on p.id = y.credit_product_id
      where y.stripe_invoice_id = $1`,
    [invoiceId],
  );
}

const changes = (id: string) =>
  sql<{ id: string; field: string; stored_value: string; reported_value: string | null; occurrence: number }>(
    `select id, field, stored_value, reported_value, occurrence from public.subscription_changes
      where stripe_subscription_id = $1 order by field, occurrence`,
    [id],
  );

const allowances = (orgId: string) =>
  sql<{ period_index: number; granted: number; status: string; period_start: Date }>(
    `select period_index, granted, status::text, period_start from public.subscription_allowances
      where organisation_id = $1 order by period_index`,
    [orgId],
  );

/**
 * Review entries per kind: `object` = the reviewed object (payment, subscription change);
 * `event` = the per-event entry finish_stripe_event (1700) writes for every needs_review event.
 */
const reviewCount = async (orgId: string) =>
  one<{ object: number; event: number }>(
    `select count(*) filter (where target_table <> 'stripe_events')::int as object,
            count(*) filter (where target_table = 'stripe_events')::int as event
       from public.audit_logs where action = 'billing.review_required' and organisation_id = $1`,
    [orgId],
  );

const piOf = (inv: { payments: { data: { payment: unknown }[] } }) =>
  (inv.payments.data[0].payment as { payment_intent: string }).payment_intent;

beforeAll(async () => {
  stripe = new FakeStripe();
  deps = { api: stripe, db, webhookSecret: stripe.webhookSecret, taxMode: 'off', allowLive: false };
  for (const [key, id] of Object.entries(PRICE)) {
    stripe.addPrice(id, {
      unit_amount: AMOUNT[key as Key],
      interval: key === 'plan_annual' ? 'year' : key.startsWith('plan_') ? 'month' : undefined,
    });
  }
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key as Key],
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
describe('Stage 7.4a: reproduction of C1–C7 (assert the corrected behaviour)', () => {
  it('C1: an anchor reset in Stripe keeps the stored anchor; no period is lost or doubled over three renewals', async () => {
    const A = '2027-01-10T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    for (let k = 1; k <= 3; k++) {
      const { res } = await renew(sub.id, 'plan_starter', addMonths(A, k), addMonths(A, k + 1));
      expect(res.body).toMatchObject({ outcome: 'processed' });
    }
    expect((await balance(org.orgId)).allowance_available).toBe(5);

    // Stripe resets the billing date ten days into period 3, with a proration.
    const B = days(addMonths(A, 3), 10);
    await setClock(hour(B));
    fake(sub.id).billing_cycle_anchor = unix(B);
    setPeriod(sub.id, B, addMonths(B, 1));
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'needs_review' });
    expect((await stored(sub.id)).anchor.toISOString()).toBe(A);

    const proration = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: B,
      end: addMonths(B, 1),
      amount: 333,
      billingReason: 'subscription_update',
      lines: [
        { priceId: PRICE.plan_starter, start: B, end: addMonths(A, 4), amount: -167, proration: true },
        { priceId: PRICE.plan_starter, start: B, end: addMonths(B, 1), amount: 500 },
      ],
    });
    expect((await send('invoice.paid', proration)).body).toMatchObject({ outcome: 'needs_review' });

    const s = await stored(sub.id);
    expect(s.anchor.toISOString()).toBe(A);
    expect(s.entitlement_start.toISOString()).toBe(A);
    expect(s.paid_through!.toISOString()).toBe(addMonths(A, 4));
    expect((await changes(sub.id)).map((c) => c.field)).toEqual(['anchor']);
    expect(await invoicePayment(proration.id)).toMatchObject({
      status: 'paid',
      billing_class: 'non_standard',
      non_standard_reason: 'proration',
      credits_granted: 0,
    });
    expect((await balance(org.orgId)).allowance_available).toBe(5);

    // D76-A: staff keep the stored calendar. Renewals follow Stripe's new dates.
    const [c] = await changes(sub.id);
    await adminImpl('resolve_subscription_change', [
      c.id,
      await admin(),
      'stored_terms_kept',
      'Anchor reset; calendar kept',
    ]);

    const r1 = await renew(sub.id, 'plan_starter', addMonths(B, 1), addMonths(B, 2));
    expect(r1.res.body).toMatchObject({ outcome: 'processed' });
    expect((await balance(org.orgId)).allowance_available).toBe(5); // period 4 of the stored calendar
    await setClock(hour(addMonths(A, 5)));
    expect((await balance(org.orgId)).allowance_available).toBe(5); // period 5
    const r2 = await renew(sub.id, 'plan_starter', addMonths(B, 2), addMonths(B, 3));
    expect(r2.res.body).toMatchObject({ outcome: 'processed' });
    await setClock(hour(addMonths(A, 6)));
    expect((await balance(org.orgId)).allowance_available).toBe(5); // period 6

    const a = await allowances(org.orgId);
    expect(a.map((x) => x.period_index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(a.every((x) => x.granted === 5)).toBe(true);
    expect(a.map((x) => x.period_start.toISOString())).toEqual([0, 1, 2, 3, 4, 5, 6].map((k) => addMonths(A, k)));
    expect((await changes(sub.id)).length).toBe(1);
  });

  it('C2: a plan change made in Stripe keeps the stored plan, interval and credits; the next renewal is held', async () => {
    const A = '2027-02-03T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    const mid = days(A, 12);
    await setClock(hour(mid));
    fake(sub.id).items.data[0].price = { id: PRICE.plan_business };
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'needs_review' });

    let s = await stored(sub.id);
    expect(s).toMatchObject({ key: 'plan_starter', interval: 'month', credits_per_period: 5, status: 'active' });
    expect(s.anchor.toISOString()).toBe(A);
    expect((await changes(sub.id)).map((c) => [c.field, c.stored_value, c.reported_value])).toEqual([
      ['credits_per_period', '5', '40'],
      ['product', 'plan_starter', 'plan_business'],
    ]);

    const proration = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_business,
      start: mid,
      end: addMonths(A, 1),
      amount: 581,
      billingReason: 'subscription_update',
      lines: [
        { priceId: PRICE.plan_starter, start: mid, end: addMonths(A, 1), amount: -306, proration: true },
        { priceId: PRICE.plan_business, start: mid, end: addMonths(A, 1), amount: 887, proration: true },
      ],
    });
    expect((await send('invoice.paid', proration)).body).toMatchObject({ outcome: 'needs_review' });
    expect(await invoicePayment(proration.id)).toMatchObject({
      billing_class: 'non_standard',
      non_standard_reason: 'proration',
      credits_granted: 0,
      product_key: 'plan_business',
    });

    const { inv, res } = await renew(sub.id, 'plan_business', addMonths(A, 1), addMonths(A, 2));
    expect(res.body).toMatchObject({ outcome: 'needs_review' });
    expect(await invoicePayment(inv.id)).toMatchObject({
      billing_class: 'non_standard',
      non_standard_reason: 'change_pending',
      credits_granted: 0,
    });
    s = await stored(sub.id);
    expect(s.key).toBe('plan_starter');
    expect(s.paid_through!.toISOString()).toBe(addMonths(A, 1));
    expect((await balance(org.orgId)).allowance_available).toBe(0);
    expect((await allowances(org.orgId)).length).toBe(1);
  });

  it('C3: a prorated invoice is recorded without credits; reconciliation knows it; its refund is applied', async () => {
    const A = '2027-03-04T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    const mid = days(A, 15);
    await setClock(hour(mid));
    const proration = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: mid,
      end: addMonths(A, 1),
      amount: 120,
      billingReason: 'subscription_update',
      lines: [{ priceId: PRICE.plan_starter, start: mid, end: addMonths(A, 1), amount: 120, proration: true }],
    });
    const before = await reviewCount(org.orgId);
    expect((await send('invoice.paid', proration)).body).toMatchObject({ outcome: 'needs_review' });
    await send('invoice.paid', proration);
    expect(await invoicePayment(proration.id)).toMatchObject({
      status: 'paid',
      billing_class: 'non_standard',
      non_standard_reason: 'proration',
      credits_granted: 0,
      amount_total_minor: 120,
      stripe_payment_intent_id: piOf(proration),
    });
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
    // One review: the entry for the one needs_review event (as for every reviewed invoice before
    // 7.4a); no second, per-payment entry; the repeat adds none.
    const after = await reviewCount(org.orgId);
    expect(after.object - before.object).toBe(0);
    expect(after.event - before.event).toBe(1);
    expect((await findUnreconciledPayments(deps)).invoices).not.toContain(proration.id);

    const ch = stripe.charge({ paymentIntent: piOf(proration), amountRefunded: 120, customer: org.customer });
    const r = await send('charge.refunded', ch);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ outcome: 'processed' });
    expect(await invoicePayment(proration.id)).toMatchObject({ status: 'refunded', amount_refunded_minor: 120 });
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
  });

  /** Period 1 of the stored calendar starts inside the proration's line period. */
  async function overlapping(anchor: string) {
    const { org, sub } = await started('plan_starter', anchor);
    const B = days(anchor, 20);
    await setClock(hour(B));
    fake(sub.id).billing_cycle_anchor = unix(B);
    setPeriod(sub.id, B, addMonths(B, 1));
    await send('customer.subscription.updated', sub);
    const proration = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: B,
      end: addMonths(B, 1),
      amount: 333,
      billingReason: 'subscription_update',
      lines: [
        { priceId: PRICE.plan_starter, start: B, end: addMonths(anchor, 1), amount: -167, proration: true },
        { priceId: PRICE.plan_starter, start: B, end: addMonths(B, 1), amount: 500 },
      ],
    });
    await send('invoice.paid', proration);
    const [c] = await changes(sub.id);
    await adminImpl('resolve_subscription_change', [
      c.id,
      await admin(),
      'stored_terms_kept',
      'Anchor reset; calendar kept',
    ]);
    const { res } = await renew(sub.id, 'plan_starter', addMonths(B, 1), addMonths(B, 2));
    expect(res.body).toMatchObject({ outcome: 'processed' });
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    const [, p1] = await allowances(org.orgId);
    expect(p1).toMatchObject({ period_index: 1, status: 'active' });
    expect(p1.period_start.getTime()).toBeGreaterThanOrEqual(new Date(B).getTime());
    expect(p1.period_start.getTime()).toBeLessThan(new Date(addMonths(B, 1)).getTime());
    return { org, sub, proration, paidThrough: addMonths(B, 2) };
  }

  it('C4a: a full refund of a proration never voids a regular period nor shortens paid_through', async () => {
    const { org, sub, proration, paidThrough } = await overlapping('2027-04-05T09:00:00.000Z');
    const ch = stripe.charge({ paymentIntent: piOf(proration), amountRefunded: 333, customer: org.customer });
    expect((await send('charge.refunded', ch)).body).toMatchObject({ outcome: 'processed' });
    expect(await invoicePayment(proration.id)).toMatchObject({ status: 'refunded', amount_refunded_minor: 333 });
    expect((await allowances(org.orgId))[1].status).toBe('active');
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(paidThrough);
  });

  it('C4b: a dispute of a proration (opened, then lost) never holds or removes a regular period’s credits', async () => {
    const { org, sub, proration, paidThrough } = await overlapping('2027-05-06T09:00:00.000Z');
    const ch = stripe.charge({ paymentIntent: piOf(proration), amountRefunded: 0, customer: org.customer });
    const d = stripe.dispute({ paymentIntent: piOf(proration), charge: ch.id, status: 'needs_response' });
    await send('charge.dispute.created', d);
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect(await invoicePayment(proration.id)).toMatchObject({ status: 'disputed', dispute_status: 'open' });
    (stripe.disputes.get(d.id) as Record<string, unknown>).status = 'lost';
    await send('charge.dispute.closed', d);
    expect(await invoicePayment(proration.id)).toMatchObject({ status: 'disputed', dispute_status: 'lost' });
    expect((await allowances(org.orgId))[1].status).toBe('active');
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(paidThrough);
  });

  it('C5: a full-price invoice for a price other than the stored product grants nothing', async () => {
    const A = '2027-06-07T09:00:00.000Z';
    // (a) A one-off invoice for another plan while Stripe still bills the stored plan.
    const a = await started('plan_starter', A);
    await setClock(hour(days(A, 5)));
    const manual = stripe.invoice({
      subscription: a.sub.id,
      priceId: PRICE.plan_business,
      start: days(A, 5),
      end: addMonths(A, 1),
      amount: 1400,
      billingReason: 'manual',
    });
    expect((await send('invoice.paid', manual)).body).toMatchObject({ outcome: 'needs_review' });
    expect(await invoicePayment(manual.id)).toMatchObject({
      billing_class: 'non_standard',
      non_standard_reason: 'price_not_stored_product',
      product_key: 'plan_business',
      credits_granted: 0,
    });
    expect((await stored(a.sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));

    // (b) Stripe moved the subscription to another plan and only the renewal is delivered.
    const b = await started('plan_starter', A);
    fake(b.sub.id).items.data[0].price = { id: PRICE.plan_business };
    const { inv, res } = await renew(b.sub.id, 'plan_business', addMonths(A, 1), addMonths(A, 2));
    expect(res.body).toMatchObject({ outcome: 'needs_review' });
    expect((await stored(b.sub.id)).key).toBe('plan_starter');
    expect(await invoicePayment(inv.id)).toMatchObject({ billing_class: 'non_standard', credits_granted: 0 });
    expect((await balance(b.org.orgId)).allowance_available).toBe(0);
    expect((await changes(b.sub.id)).map((c) => c.field)).toEqual(['credits_per_period', 'product']);
  });

  it('C6: a stored subscription moved to an unknown price still syncs its cancellation; the change is recorded', async () => {
    const A = '2027-07-08T09:00:00.000Z';
    const { sub } = await started('plan_starter', A);
    await setClock(hour(days(A, 3)));
    fake(sub.id).items.data[0].price = { id: 'price_tunknown_7_4a' };
    fake(sub.id).cancel_at_period_end = true;
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'needs_review' });
    const s = await stored(sub.id);
    expect(s.cancel_at_period_end).toBe(true);
    expect(s.key).toBe('plan_starter');
    expect(await changes(sub.id)).toMatchObject([
      { field: 'price', stored_value: 'plan_starter', reported_value: null, occurrence: 1 },
    ]);
  });

  it('C7: an interval change (legacy annual to monthly) keeps the stored plan, interval and anchor', async () => {
    const A = '2027-08-09T09:00:00.000Z';
    const { org, sub } = await started('plan_annual', A);
    const C = days(addMonths(A, 2), 4);
    await setClock(hour(C));
    fake(sub.id).items.data[0].price = { id: PRICE.plan_monthly };
    fake(sub.id).billing_cycle_anchor = unix(C);
    setPeriod(sub.id, C, addMonths(C, 1));
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'needs_review' });
    const s = await stored(sub.id);
    expect(s).toMatchObject({ key: 'plan_annual', interval: 'year', credits_per_period: 5 });
    expect(s.anchor.toISOString()).toBe(A);
    expect((await changes(sub.id)).map((c) => c.field)).toEqual(['anchor', 'interval', 'product']);
    expect((await balance(org.orgId)).allowance_available).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// §H.2 items 8–12, §H.3 item 15 (e-mails), §H.4 item 18, and R-opt.
// ---------------------------------------------------------------------------
/** A set-returning service function, as the server calls it. */
const svcRows = <T>(fnName: string, args: unknown[]) =>
  asService(async (c) => {
    const ph = args.map((_, i) => `$${i + 1}`).join(', ');
    return (await c.query(`select * from public.${fnName}(${ph})`, args)).rows as T[];
  });
const objectReviews = async (orgId: string) => (await reviewCount(orgId)).object;
const emails = (orgId: string) =>
  sql<{ template: string }>(
    `select payload->>'template' as template from public.jobs
      where kind = 'billing_email' and organisation_id = $1 order by created_at, id`,
    [orgId],
  );
const staffAlerts = async (orgId: string) =>
  (await emails(orgId)).filter((e) => e.template === 'billing_review_alert').length;
const changeAnchor = (id: string, iso: string) => {
  fake(id).billing_cycle_anchor = unix(iso);
};

describe('Stage 7.4a: idempotency and concurrency (H.2.8)', () => {
  it('one change row and one review for replays, a second event and 10 concurrent observes', async () => {
    const A = '2027-05-02T09:00:00.000Z';
    const { org, sub, end } = await started('plan_starter', A);
    const before = await objectReviews(org.orgId);
    changeAnchor(sub.id, days(A, 9));
    const d = stripe.delivery('customer.subscription.updated', sub);
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await handleStripeWebhook(d.payload, d.signature, deps));
    expect(results.map((r) => r.body)).toMatchObject([
      { outcome: 'needs_review' },
      { duplicate: true },
      { duplicate: true },
    ]);
    // The same difference from a different event: no new row, no new review, no new alert.
    const alerts = await staffAlerts(org.orgId);
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'processed' });
    expect(await staffAlerts(org.orgId)).toBe(alerts);
    const args = [org.orgId, sub.id, PRICE.plan_starter, 'plan_starter', 'active', days(A, 9), A, end, false, null];
    await Promise.all(Array.from({ length: 10 }, () => svc('observe_subscription', [...args, 'webhook', null])));
    expect((await changes(sub.id)).map((c) => [c.field, c.occurrence])).toEqual([['anchor', 1]]);
    expect((await objectReviews(org.orgId)) - before).toBe(1);
    expect((await stored(sub.id)).anchor.toISOString()).toBe(A);
  });

  it('a non-standard invoice delivered five times concurrently gives one payment row and one review', async () => {
    const A = '2027-05-03T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    const mid = days(A, 10);
    await setClock(hour(mid));
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: mid,
      end: addMonths(A, 1),
      amount: 90,
      billingReason: 'subscription_update',
      lines: [{ priceId: PRICE.plan_starter, start: mid, end: addMonths(A, 1), amount: 90, proration: true }],
    });
    const before = await reviewCount(org.orgId);
    const res = await Promise.all(Array.from({ length: 5 }, () => send('invoice.paid', inv)));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(
      await sql(`select 1 from public.payments where stripe_invoice_id = $1 and billing_class = 'non_standard'`, [
        inv.id,
      ]),
    ).toHaveLength(1);
    const after = await reviewCount(org.orgId);
    expect(after.object - before.object).toBe(0);
    expect(after.event - before.event).toBe(1);
    expect(res.filter((r) => (r.body as { outcome?: string }).outcome === 'needs_review')).toHaveLength(1);
  });

  it('a refund delivered before its non-standard invoice is retried, then applied once the invoice is recorded', async () => {
    const A = '2027-05-04T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    const mid = days(A, 12);
    await setClock(hour(mid));
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: mid,
      end: addMonths(A, 1),
      amount: 80,
      billingReason: 'subscription_update',
      lines: [{ priceId: PRICE.plan_starter, start: mid, end: addMonths(A, 1), amount: 80, proration: true }],
    });
    const ch = stripe.charge({ paymentIntent: piOf(inv), amountRefunded: 80, customer: org.customer });
    expect((await send('charge.refunded', ch)).status).toBe(500); // PAYMENT_NOT_YET_RECORDED: Stripe retries
    await send('invoice.paid', inv);
    expect((await send('charge.refunded', ch)).body).toMatchObject({ outcome: 'processed' });
    expect(await invoicePayment(inv.id)).toMatchObject({ status: 'refunded', amount_refunded_minor: 80 });
    expect((await balance(org.orgId)).allowance_available).toBe(5);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
  });
});

describe('Stage 7.4a: resolution rules (H.2.9)', () => {
  it('only a platform admin resolves, once, with a note', async () => {
    const A = '2027-06-01T09:00:00.000Z';
    const { sub } = await started('plan_starter', A);
    changeAnchor(sub.id, days(A, 3));
    await send('customer.subscription.updated', sub);
    const [c] = await changes(sub.id);
    const notAdmin = (await createUser()).userId;
    await expect(
      adminImpl('resolve_subscription_change', [c.id, notAdmin, 'stored_terms_kept', 'Note']),
    ).rejects.toThrow(/FORBIDDEN/);
    const staff = await admin();
    await expect(adminImpl('resolve_subscription_change', [c.id, staff, 'stored_terms_kept', ' x '])).rejects.toThrow(
      /REASON_REQUIRED/,
    );
    await expect(adminImpl('resolve_subscription_change', [c.id, staff, 'accepted', 'Note'])).rejects.toThrow(
      /OUTCOME_NOT_ALLOWED/,
    );
    await adminImpl('resolve_subscription_change', [c.id, staff, 'stored_terms_kept', 'Anchor reset; calendar kept']);
    await expect(adminImpl('resolve_subscription_change', [c.id, staff, 'stripe_reverted', 'Again'])).rejects.toThrow(
      /ALREADY_RESOLVED/,
    );
    expect(
      await one(
        `select count(*)::int as n from public.audit_logs where action = 'billing.subscription_change_resolved'
                  and target_id = $1 and actor_type = 'admin' and actor_user_id = $2`,
        [c.id, staff],
      ),
    ).toEqual({ n: 1 });
  });

  it('stored_terms_kept is refused for product, price, interval and credits changes', async () => {
    const A = '2027-06-02T09:00:00.000Z';
    const { sub } = await started('plan_starter', A);
    fake(sub.id).items.data[0].price.id = PRICE.plan_annual; // product, interval (credits equal: 5)
    await send('customer.subscription.updated', sub);
    const b = await started('plan_starter', A);
    fake(b.sub.id).items.data[0].price.id = PRICE.plan_business; // product and credits
    await send('customer.subscription.updated', b.sub);
    const c = await started('plan_starter', A);
    fake(c.sub.id).items.data[0].price.id = 'price_tunknown_resolution'; // price
    await send('customer.subscription.updated', c.sub);
    const rows = [...(await changes(sub.id)), ...(await changes(b.sub.id)), ...(await changes(c.sub.id))];
    expect(rows.map((r) => r.field).sort()).toEqual(['credits_per_period', 'interval', 'price', 'product', 'product']);
    const staff = await admin();
    for (const r of rows) {
      await expect(
        adminImpl('resolve_subscription_change', [r.id, staff, 'stored_terms_kept', 'Keep']),
      ).rejects.toThrow(/OUTCOME_NOT_ALLOWED/);
    }
    await adminImpl('resolve_subscription_change', [rows[0].id, staff, 'subscription_ended', 'Cancelled in Stripe']);
  });

  it('after stored_terms_kept the same anchor is not raised again and regular invoices extend paid_through', async () => {
    const A = '2027-06-03T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    changeAnchor(sub.id, days(A, 4));
    await send('customer.subscription.updated', sub);
    const [c] = await changes(sub.id);
    await adminImpl('resolve_subscription_change', [c.id, await admin(), 'stored_terms_kept', 'Calendar kept']);
    const before = await objectReviews(org.orgId);
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'processed' });
    expect(await svcRows('pending_subscription_changes', [org.orgId])).toEqual([]);
    const { res } = await renew(sub.id, 'plan_starter', addMonths(A, 1), addMonths(A, 2));
    expect(res.body).toMatchObject({ outcome: 'processed' });
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 2));
    expect((await stored(sub.id)).anchor.toISOString()).toBe(A);
    expect(await changes(sub.id)).toHaveLength(1);
    expect(await objectReviews(org.orgId)).toBe(before);
  });

  it('after stripe_reverted with the difference still present, a new occurrence and a new review are raised', async () => {
    const A = '2027-06-04T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    fake(sub.id).items.data[0].price.id = PRICE.plan_basic;
    await send('customer.subscription.updated', sub);
    const first = await changes(sub.id);
    const staff = await admin();
    for (const c of first) await adminImpl('resolve_subscription_change', [c.id, staff, 'stripe_reverted', 'Reverted']);
    const before = await objectReviews(org.orgId);
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'needs_review' });
    expect((await changes(sub.id)).map((c) => [c.field, c.occurrence])).toEqual([
      ['credits_per_period', 1],
      ['credits_per_period', 2],
      ['product', 1],
      ['product', 2],
    ]);
    expect((await objectReviews(org.orgId)) - before).toBe(2);
    // Reverted for real: nothing differs, nothing is pending once resolved, normal sync resumes.
    fake(sub.id).items.data[0].price.id = PRICE.plan_starter;
    for (const c of await svcRows<{ id: string }>('pending_subscription_changes', [org.orgId]))
      await adminImpl('resolve_subscription_change', [c.id, staff, 'stripe_reverted', 'Reverted']);
    expect((await send('customer.subscription.updated', sub)).body).toMatchObject({ outcome: 'processed' });
    expect(await svcRows('pending_subscription_changes', [org.orgId])).toEqual([]);
  });
});

describe('Stage 7.4a: append-only history (H.2.10)', () => {
  it('update, delete and truncate are refused for postgres, service_role and authenticated', async () => {
    const A = '2027-06-05T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    changeAnchor(sub.id, days(A, 2));
    await send('customer.subscription.updated', sub);
    const [c] = await changes(sub.id);
    await adminImpl('resolve_subscription_change', [c.id, await admin(), 'stored_terms_kept', 'Calendar kept']);
    for (const t of ['subscription_changes', 'subscription_change_resolutions']) {
      for (const role of [null, 'service_role', 'authenticated']) {
        for (const stmt of [
          `update public.${t} set organisation_id = organisation_id where organisation_id = '${org.orgId}'`,
          `delete from public.${t} where organisation_id = '${org.orgId}'`,
          `truncate public.${t}`,
        ]) {
          const client = await pool.connect();
          try {
            await client.query('begin');
            if (role) await client.query(`set local role ${role}`);
            await expect(client.query(stmt), `${t} ${role ?? 'postgres'} ${stmt}`).rejects.toThrow(
              /IMMUTABLE|immutable|not allowed|permission denied|truncate/i,
            );
          } finally {
            await client.query('rollback');
            client.release();
          }
        }
      }
    }
    expect(await changes(sub.id)).toHaveLength(1);
  });
});

describe('Stage 7.4a: defence in depth and failed invoices (H.2.11, H.2.12)', () => {
  it('record_invoice_paid refuses with CHANGE_PENDING while a change awaits review', async () => {
    const A = '2027-07-01T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    changeAnchor(sub.id, days(A, 5));
    await send('customer.subscription.updated', sub);
    await expect(
      svc('record_invoice_paid', [
        org.orgId,
        sub.id,
        rid('in'),
        addMonths(A, 1),
        addMonths(A, 2),
        JSON.stringify({ amount_total_minor: 500, currency: 'GBP' }),
      ]),
    ).rejects.toThrow(/CHANGE_PENDING/);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
  });

  it('a failed invoice later paid as non-standard becomes paid and non-standard', async () => {
    const A = '2027-07-02T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    const mid = days(A, 8);
    await setClock(hour(mid));
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: mid,
      end: addMonths(A, 1),
      amount: 150,
      status: 'open',
      billingReason: 'subscription_update',
      lines: [{ priceId: PRICE.plan_starter, start: mid, end: addMonths(A, 1), amount: 150, proration: true }],
    });
    await send('invoice.payment_failed', inv);
    expect(await invoicePayment(inv.id)).toMatchObject({ status: 'failed', billing_class: 'regular' });
    const live = stripe.invoices.get(inv.id) as Record<string, unknown> & {
      payments: { data: { status: string }[] };
      status_transitions: { paid_at: number | null };
    };
    live.status = 'paid';
    live.payments.data[0].status = 'paid';
    live.status_transitions.paid_at = unix(hour(mid));
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'needs_review' });
    expect(await invoicePayment(inv.id)).toMatchObject({
      status: 'paid',
      billing_class: 'non_standard',
      non_standard_reason: 'proration',
      credits_granted: 0,
      amount_total_minor: 150,
    });
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
    expect((await balance(org.orgId)).allowance_available).toBe(5);
  });

  it('an invoice recorded as regular is never reclassified when re-delivered after a change appears', async () => {
    const A = '2027-07-03T09:00:00.000Z';
    const { sub, first } = await started('plan_starter', A);
    changeAnchor(sub.id, days(A, 6));
    await send('customer.subscription.updated', sub);
    expect((await send('invoice.paid', first)).body).toMatchObject({ outcome: 'processed' });
    expect(await invoicePayment(first.id)).toMatchObject({
      status: 'paid',
      billing_class: 'regular',
      non_standard_reason: null,
    });
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 1));
  });
});

describe('Stage 7.4a: isolation (H.4.18)', () => {
  it('observing another organisation’s subscription is FORBIDDEN and writes nothing', async () => {
    const A = '2027-07-04T09:00:00.000Z';
    const { sub, end } = await started('plan_starter', A);
    const other = await customerOrg();
    const err = svc('observe_subscription', [
      other.orgId,
      sub.id,
      PRICE.plan_business,
      'plan_business',
      'canceled',
      days(A, 1),
      A,
      end,
      true,
      null,
      'webhook',
      null,
    ]);
    await expect(err).rejects.toThrow(/FORBIDDEN/);
    expect(await changes(sub.id)).toEqual([]);
    expect(await stored(sub.id)).toMatchObject({ status: 'active', cancel_at_period_end: false, key: 'plan_starter' });
    await expect(
      svc('record_invoice_non_standard', [
        other.orgId,
        sub.id,
        rid('in'),
        A,
        end,
        JSON.stringify({ amount_total_minor: 1, currency: 'GBP' }),
        null,
        'proration',
      ]),
    ).rejects.toThrow(/NOT_FOUND/);
  });
});

describe('Stage 7.4a: e-mails through the webhook (H.3.15)', () => {
  it('one staff alert per change, no customer e-mail for non-standard invoices, regular renewal e-mail unchanged', async () => {
    const A = '2027-08-01T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    expect((await emails(org.orgId)).map((e) => e.template)).toEqual(['subscription_started']);
    const { res } = await renew(sub.id, 'plan_starter', addMonths(A, 1), addMonths(A, 2));
    expect(res.body).toMatchObject({ outcome: 'processed' });
    expect((await emails(org.orgId)).map((e) => e.template)).toEqual(['subscription_started', 'subscription_renewed']);

    fake(sub.id).items.data[0].price.id = PRICE.plan_business;
    await send('customer.subscription.updated', sub);
    await send('customer.subscription.updated', sub);
    const mid = days(addMonths(A, 1), 10);
    await setClock(hour(mid));
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_business,
      start: mid,
      end: addMonths(A, 2),
      amount: 600,
      billingReason: 'subscription_update',
      lines: [{ priceId: PRICE.plan_business, start: mid, end: addMonths(A, 2), amount: 600, proration: true }],
    });
    await send('invoice.paid', inv);
    await send('invoice.payment_succeeded', inv);
    const templates = (await emails(org.orgId)).map((e) => e.template);
    // One alert for the change (one delivery, idempotent per object) and one for the invoice.
    expect(templates).toEqual([
      'subscription_started',
      'subscription_renewed',
      'billing_review_alert',
      'billing_review_alert',
    ]);
  });
});

// ---------------------------------------------------------------------------
// R-opt: daily subscription reconciliation (read-only Stripe, bounded, paced, idempotent).
// ---------------------------------------------------------------------------
describe('Stage 7.4a R-opt: daily subscription reconciliation', () => {
  it('detects a change made without a webhook, once; grants nothing; counts failures and continues', async () => {
    const { checkSubscriptions } = await import('@/lib/payments/webhook');
    const A = '2027-09-01T09:00:00.000Z';
    const quiet = await started('plan_starter', A);
    const changed = await started('plan_starter', A);
    fake(changed.sub.id).items.data[0].price.id = PRICE.plan_professional; // no webhook delivered
    const sleeps: number[] = [];
    const opts = { pauseMs: 100, sleep: async (ms: number) => void sleeps.push(ms) };
    const ledgerBefore = await one<{ n: number }>(`select count(*)::int as n from public.credit_transactions`);
    const paymentsBefore = await one<{ n: number }>(`select count(*)::int as n from public.payments`);
    const reviewsBefore = await objectReviews(changed.org.orgId);
    const batch = [quiet.sub.id, 'sub_missing_in_stripe', changed.sub.id];

    const r1 = await checkSubscriptions(deps, batch, opts);
    expect(r1).toMatchObject({ checked: 3, applied: 1, review: 1, failed: 1 });
    expect(r1.errors).toEqual([{ id: 'sub_missing_in_stripe', error: 'no such object sub_missing_in_stripe' }]);
    expect(sleeps).toEqual([100, 100]); // paced: no pause before the first read
    expect((await changes(changed.sub.id)).map((c) => c.field)).toEqual(['credits_per_period', 'product']);
    expect(await changes(quiet.sub.id)).toEqual([]);
    expect(
      await sql(`select source from public.subscription_changes where stripe_subscription_id = $1`, [changed.sub.id]),
    ).toEqual([{ source: 'reconciliation' }, { source: 'reconciliation' }]);
    expect((await stored(changed.sub.id)).key).toBe('plan_starter');

    // The next day's run: nothing new, no duplicate review.
    const r2 = await checkSubscriptions(deps, batch, opts);
    expect(r2).toMatchObject({ checked: 3, applied: 2, review: 0, failed: 1 });
    expect((await objectReviews(changed.org.orgId)) - reviewsBefore).toBe(2);
    expect(
      await sql(`select 1 from public.audit_logs where action = 'billing.review_required' and target_id = $1`, [
        changed.sub.id,
      ]),
    ).toEqual([]); // tally recorded no second review of its own
    // Grants nothing, records no payment.
    expect(await one(`select count(*)::int as n from public.credit_transactions`)).toEqual(ledgerBefore);
    expect(await one(`select count(*)::int as n from public.payments`)).toEqual(paymentsBefore);
    expect((await balance(changed.org.orgId)).allowance_available).toBe(5);
  });

  it('stops at the job deadline before the next read', async () => {
    const { checkSubscriptions } = await import('@/lib/payments/webhook');
    let calls = 0;
    const beforeEach = () => {
      if (++calls > 1) throw new Error('DEADLINE');
    };
    const a = await started('plan_starter', '2027-09-02T09:00:00.000Z');
    await expect(checkSubscriptions(deps, [a.sub.id, a.sub.id], { beforeEach })).rejects.toThrow('DEADLINE');
  });

  it('pages stored live subscriptions by Stripe id, bounded, without terminal ones', async () => {
    const a = await started('plan_starter', '2027-09-03T09:00:00.000Z');
    fake(a.sub.id).status = 'canceled';
    await send('customer.subscription.deleted', a.sub);
    const all = await svcRows<{ stripe_subscription_id: string }>('subscriptions_for_stripe_check', [null, 500]);
    const ids = all.map((r) => r.stripe_subscription_id);
    expect(ids).toEqual([...ids].sort());
    expect(ids).not.toContain(a.sub.id);
    const first = await svcRows<{ stripe_subscription_id: string }>('subscriptions_for_stripe_check', [null, 2]);
    const next = await svcRows<{ stripe_subscription_id: string }>('subscriptions_for_stripe_check', [
      first[1].stripe_subscription_id,
      2,
    ]);
    expect(first.map((r) => r.stripe_subscription_id)).toEqual(ids.slice(0, 2));
    expect(next.map((r) => r.stripe_subscription_id)).toEqual(ids.slice(2, 4));
    expect(await svcRows('subscriptions_for_stripe_check', [null, 100000])).toHaveLength(Math.min(ids.length, 500));
    expect(await svcRows('subscriptions_for_stripe_check', [null, 0])).toHaveLength(1);
  });
});
