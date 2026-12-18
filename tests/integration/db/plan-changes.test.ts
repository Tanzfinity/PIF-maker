/**
 * Milestone 7, Stage 7.4b: plan changes at renewal, end to end through the real webhook handlers,
 * the plan-change service and the jobs, against the local database and the in-memory Stripe
 * (docs/reviews/milestone-7-stage-4b-technical-specification.md §14, T-1 to T-26).
 *
 * No real Stripe call is made (gate G-2): every schedule operation goes to tests/support/fake-stripe.ts.
 * The `plan_changes` switch is turned on per test inside the local database only and turned off
 * again afterwards.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleStripeWebhook, checkSubscriptions, type WebhookDeps } from '@/lib/payments/webhook';
import {
  LEGACY_CONFIRMATION_VERSION,
  releaseOwnedSchedule,
  requestPlanChange,
  withdrawPlanChange,
  type PlanChangeDeps,
} from '@/lib/payments/plan-changes';
import { BillingError } from '@/lib/payments/errors';
import { FakeStripe, FakeStripeConnectionError, FakeStripeError, rid, unix } from '../../support/fake-stripe';
import { addMember, addMonths, createUser, one, pool, setClock, sql, svc } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('plan change tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

export const PRICE = {
  plan_starter: 'price_tplanstarter',
  plan_basic: 'price_tplanbasic',
  plan_professional: 'price_tplanprofessional',
  plan_business: 'price_tplanbusiness',
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
} as const;
type Key = keyof typeof PRICE;
const AMOUNT: Record<Key, number> = {
  plan_starter: 500,
  plan_basic: 700,
  plan_professional: 1000,
  plan_business: 1400,
  plan_monthly: 200,
  plan_annual: 1800,
};
const CREDITS: Record<Key, number> = {
  plan_starter: 5,
  plan_basic: 10,
  plan_professional: 20,
  plan_business: 40,
  plan_monthly: 5,
  plan_annual: 5,
};

let stripe: FakeStripe;
let deps: WebhookDeps;
let pdeps: PlanChangeDeps;
let clock = new Date();

const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
async function at(iso: string) {
  clock = new Date(iso);
  await setClock(iso);
}
const setSwitch = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'plan_changes'`, [on]);

const send = (type: string, object: Record<string, unknown>, eventId?: string) => {
  const d = stripe.delivery(type, object, { eventId });
  return handleStripeWebhook(d.payload, d.signature, deps);
};

async function customerOrg() {
  const u = await createUser();
  const customer = rid('cus');
  await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
  return { ...u, customer };
}

/** A subscription created and paid for its first period, as the webhooks record it. */
async function started(key: Key, anchor: string) {
  await at(hour(anchor));
  const org = await customerOrg();
  const end = addMonths(anchor, key === 'plan_annual' ? 12 : 1);
  const sub = stripe.subscription({ customer: org.customer, org: org.orgId, priceId: PRICE[key], anchor, periodEnd: end });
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
  return { org, sub, end };
}

const request = (org: { orgId: string; userId: string }, target: Key, opts: { legacy?: boolean; key?: string } = {}) =>
  requestPlanChange(pdeps, {
    organisationId: org.orgId,
    actorId: org.userId,
    targetKey: target,
    legacyConfirmationVersion: opts.legacy ? LEGACY_CONFIRMATION_VERSION : null,
    idempotencyKey: opts.key ?? randomUUID(),
  });

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof BillingError ? e.code : (e as Error).message;
  }
  return 'resolved';
};

const fakeSub = (id: string) => stripe.subscriptions.get(id) as Record<string, unknown> & { schedule: string | null };

/** Stripe's renewal at the boundary (the schedule moves the price) and the invoice of the new period. */
function boundary(subId: string, newKey: Key) {
  const renewed = stripe.renew(subId) as unknown as { items: { data: { current_period_start: number; current_period_end: number }[] } };
  const it = renewed.items.data[0];
  const start = new Date(it.current_period_start * 1000).toISOString();
  const end = new Date(it.current_period_end * 1000).toISOString();
  const inv = stripe.invoice({ subscription: subId, priceId: PRICE[newKey], start, end, amount: AMOUNT[newKey] });
  return { start, end, inv };
}

async function stored(stripeSubId: string) {
  return one<{ key: string; interval: string; credits_per_period: number; paid_through: Date | null; anchor: Date }>(
    `select p.key, s.interval::text, s.credits_per_period, s.paid_through, s.billing_cycle_anchor as anchor
       from public.subscriptions s join public.credit_products p on p.id = s.credit_product_id
      where s.stripe_subscription_id = $1`,
    [stripeSubId],
  );
}
const reqRow = (id: string) =>
  one<{
    status: string;
    status_reason: string | null;
    stripe_schedule_id: string | null;
    schedule_owned_from: Date | null;
    schedule_owned_until: Date | null;
    stripe_released_at: Date | null;
  }>(`select status, status_reason, stripe_schedule_id, schedule_owned_from, schedule_owned_until, stripe_released_at
        from public.plan_change_requests where id = $1`, [id]);
const termsRows = (stripeSubId: string) =>
  sql<{ key: string; source: string; effective_from: Date; credits_per_period: number }>(
    `select p.key, t.source, t.effective_from, t.credits_per_period from public.subscription_terms t
       join public.subscriptions s on s.id = t.subscription_id
       join public.credit_products p on p.id = t.credit_product_id
      where s.stripe_subscription_id = $1 order by t.effective_from`,
    [stripeSubId],
  );
const allowances = (orgId: string) =>
  sql<{ period_index: number; granted: number; status: string }>(
    `select period_index, granted, status::text from public.subscription_allowances
      where organisation_id = $1 order by period_index`,
    [orgId],
  );
const payment = (invoiceId: string) =>
  sql<{ billing_class: string; status: string; key: string | null; non_standard_reason: string | null }>(
    `select y.billing_class, y.status::text, p.key, y.non_standard_reason from public.payments y
       left join public.credit_products p on p.id = y.credit_product_id where y.stripe_invoice_id = $1`,
    [invoiceId],
  );
const changesOf = (stripeSubId: string) =>
  sql<{ field: string }>(`select field from public.subscription_changes where stripe_subscription_id = $1`, [stripeSubId]);
const jobs = (kind: string, key: string) =>
  sql<{ id: string; status: string }>(`select id, status::text from public.jobs where kind = $1 and idempotency_key = $2`, [
    kind,
    key,
  ]);
const audits = (action: string, target: string) =>
  sql(`select id from public.audit_logs where action = $1 and target_id = $2`, [action, target]);

/** S-3: the stored terms equal the latest terms row, for every subscription of the test. */
async function expectTermsConsistent(stripeSubId: string) {
  const s = await stored(stripeSubId);
  const rows = await termsRows(stripeSubId);
  const last = rows[rows.length - 1];
  expect(last).toBeDefined();
  expect({ key: last.key, credits: last.credits_per_period }).toEqual({ key: s.key, credits: s.credits_per_period });
}

beforeAll(async () => {
  stripe = new FakeStripe();
  deps = { api: stripe, db, webhookSecret: stripe.webhookSecret, taxMode: 'off', allowLive: false, now: () => clock };
  pdeps = { api: stripe, db, allowLive: false, now: () => clock };
  for (const [key, id] of Object.entries(PRICE)) {
    stripe.addPrice(id, { unit_amount: AMOUNT[key as Key], interval: key === 'plan_annual' ? 'year' : 'month' });
  }
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key as Key],
        currency: 'gbp',
        interval: key === 'plan_annual' ? 'year' : 'month',
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
});
beforeEach(async () => {
  await setSwitch(true);
});
afterEach(async () => {
  await setSwitch(false);
  await setClock(null);
  clock = new Date();
});
afterAll(() => pool.end());

/** An open request starter -> target, created through the service with the fake schedule. */
async function openChange(from: Key, to: Key, anchor: string, opts: { legacy?: boolean } = {}) {
  const s = await started(from, anchor);
  await at(hour(anchor, 24));
  const r = await request(s.org, to, opts);
  expect(r.status).toBe('open');
  return { ...s, r };
}

// ---------------------------------------------------------------------------
describe('Stage 7.4b: request, schedule configuration and acceptance', () => {
  it('creates and configures the schedule exactly as P14 verified (§8.2)', async () => {
    const A = '2027-02-03T10:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    const sched = stripe.schedules.get(r.schedule_id!)!;
    expect(sched.status).toBe('active');
    expect(sched.end_behavior).toBe('release');
    expect(sched.metadata).toMatchObject({ pif_request_id: r.request_id });
    const phases = sched.phases as { start_date: number; end_date: number; items: { price: string }[]; proration_behavior: string; billing_cycle_anchor: string | null }[];
    expect(phases).toHaveLength(2);
    expect(phases[0]).toMatchObject({ start_date: unix(A), end_date: unix(addMonths(A, 1)), items: [{ price: PRICE.plan_starter }] });
    expect(phases[1]).toMatchObject({ start_date: unix(addMonths(A, 1)), items: [{ price: PRICE.plan_basic }], proration_behavior: 'none' });
    expect(phases.every((p) => p.billing_cycle_anchor === null)).toBe(true);
    const update = stripe.scheduleCalls.find((c) => c.op === 'update' && c.id === r.schedule_id)!;
    expect(update.key).toBe(`plan-change:update:${r.request_id}`);
    expect(update.params).toMatchObject({ end_behavior: 'release', proration_behavior: 'none' });
    expect(fakeSub(sub.id).schedule).toBe(r.schedule_id);
    const row = await reqRow(r.request_id);
    expect(row.schedule_owned_from).not.toBeNull();
    expect(row.schedule_owned_until).toBeNull();
  });

  it('T-1/T-3: subscription update before the invoice — accepted, H-1 no revert, new credits once', async () => {
    const A = '2027-03-05T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    expect((await send('customer.subscription.updated', fakeSub(sub.id))).body).toMatchObject({ outcome: 'processed' });
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_basic', interval: 'month', credits_per_period: 10 });
    expect((await reqRow(r.request_id)).status).toBe('applied');
    const terms = await termsRows(sub.id);
    expect(terms.map((t) => [t.key, t.source])).toEqual([
      ['plan_starter', 'initial'],
      ['plan_basic', 'plan_change'],
    ]);
    expect(terms[1].effective_from.toISOString()).toBe(addMonths(A, 1));
    expect(await jobs('billing_schedule_release', `schedule_release:${r.request_id}`)).toHaveLength(1);
    // A second observation leaves the accepted terms unchanged (no revert by the synced path).
    await send('customer.subscription.updated', fakeSub(sub.id));
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_basic', credits_per_period: 10 });
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'processed' });
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'paid', key: 'plan_basic', non_standard_reason: null }]);
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_basic', credits_per_period: 10 });
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([
      [0, 5],
      [1, 10],
    ]);
    expect(await changesOf(sub.id)).toEqual([]);
    await expectTermsConsistent(sub.id);
  });

  it('T-2: invoice before the subscription update — accepted inside the invoice observation; update is a no-op', async () => {
    const A = '2027-04-07T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_basic', 'plan_starter', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_starter');
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'processed' });
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'paid', key: 'plan_starter', non_standard_reason: null }]);
    expect((await send('customer.subscription.updated', fakeSub(sub.id))).body).toMatchObject({ outcome: 'processed' });
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([
      [0, 10],
      [1, 5],
    ]);
    expect(await termsRows(sub.id)).toHaveLength(2);
    await expectTermsConsistent(sub.id);
  });

  it('T-2b: target price reported before the period advances — invoice deferred, nothing recorded, then regular', async () => {
    const A = '2027-05-09T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_professional', A);
    await at(hour(addMonths(A, 1)));
    // Stripe reports the new price, but its period has not yet advanced (stale read).
    const s = fakeSub(sub.id) as unknown as { items: { data: { price: { id: string } }[] } };
    s.items.data[0].price = { id: PRICE.plan_professional };
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_professional,
      start: addMonths(A, 1),
      end: addMonths(A, 2),
      amount: AMOUNT.plan_professional,
    });
    const first = await send('invoice.paid', inv);
    expect(first.status).toBe(500);
    expect(await payment(inv.id)).toEqual([]);
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect(await changesOf(sub.id)).toEqual([]);
    // Stripe's period advances; the retry is accepted and regular.
    s.items.data[0].price = { id: PRICE.plan_starter };
    boundary(sub.id, 'plan_professional');
    expect((await send('invoice.paid', inv)).body).toMatchObject({ outcome: 'processed' });
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'paid', key: 'plan_professional', non_standard_reason: null }]);
    await expectTermsConsistent(sub.id);
  });

  it('T-25: a subscription event during the transition is acknowledged, writes nothing and queues no e-mail', async () => {
    const A = '2027-06-11T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1), -2)); // before the period advances in Stripe
    const s = fakeSub(sub.id) as unknown as { cancel_at_period_end: boolean; items: { data: { price: { id: string } }[] } };
    s.items.data[0].price = { id: PRICE.plan_basic };
    s.cancel_at_period_end = true;
    const before = await one(`select status::text, cancel_at_period_end, current_period_start from public.subscriptions
                               where stripe_subscription_id = $1`, [sub.id]);
    const mails = async () =>
      (await one<{ n: number }>(`select count(*)::int n from public.jobs where kind = 'billing_email' and organisation_id = $1`, [org.orgId])).n;
    const m0 = await mails();
    const evt = rid('evt');
    const res = await send('customer.subscription.updated', fakeSub(sub.id), evt);
    expect(res.status).toBe(200);
    const e = await one<{ status: string; error: string }>(`select status::text, error from public.stripe_events where id = $1`, [evt]);
    expect(e).toEqual({ status: 'processed', error: 'plan change in transition; reconciliation follows' });
    expect(await one(`select status::text, cancel_at_period_end, current_period_start from public.subscriptions
                       where stripe_subscription_id = $1`, [sub.id])).toEqual(before);
    expect(await mails()).toBe(m0);
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect(await changesOf(sub.id)).toEqual([]);
    expect((await send('customer.subscription.updated', fakeSub(sub.id), evt)).body).toMatchObject({ duplicate: true });
    // A later observation (R-opt) after the period advanced stores state and the cancellation flag.
    s.items.data[0].price = { id: PRICE.plan_starter };
    boundary(sub.id, 'plan_basic');
    await at(hour(addMonths(A, 1)));
    await checkSubscriptions(deps, [sub.id]);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect((await one<{ c: boolean }>(`select cancel_at_period_end c from public.subscriptions where stripe_subscription_id = $1`, [sub.id])).c).toBe(true);
  });
});

describe('Stage 7.4b: switch (T-24) and Stripe failures (T-22)', () => {
  it('T-24: with the switch off the service refuses before any Stripe call; no request row', async () => {
    const A = '2027-07-13T09:00:00.000Z';
    const { org } = await started('plan_starter', A);
    await setSwitch(false);
    const calls = stripe.scheduleCalls.length;
    expect(await codeOf(request(org, 'plan_basic'))).toBe('FEATURE_DISABLED');
    expect(stripe.scheduleCalls.length).toBe(calls);
    expect(await sql(`select id from public.plan_change_requests where organisation_id = $1`, [org.orgId])).toEqual([]);
  });

  it('T-24: lifecycle keeps working with the switch off — acceptance and release of a request made while on', async () => {
    const A = '2027-08-15T09:00:00.000Z';
    const { sub, r } = await openChange('plan_basic', 'plan_business', A);
    await setSwitch(false);
    expect(await codeOf(withdrawPlanChange(pdeps, { organisationId: (await reqOrg(r.request_id)), actorId: randomUUID(), requestId: r.request_id }))).toBe('FEATURE_DISABLED');
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_business');
    await send('invoice.paid', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect(await releaseOwnedSchedule(pdeps, r.request_id)).toBe('released');
    expect((await reqRow(r.request_id)).stripe_released_at).not.toBeNull();
    expect(stripe.schedules.get(r.schedule_id!)!.status).toBe('released');
  });

  it('T-22: a Stripe refusal on create fails the request; no schedule exists', async () => {
    const A = '2027-09-17T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.scheduleFailures.create = [new FakeStripeError('rate limited', 400)];
    expect(await codeOf(request(org, 'plan_basic'))).toBe('RECONCILING');
    const rows = await sql<{ status: string }>(`select status from public.plan_change_requests where organisation_id = $1`, [org.orgId]);
    expect(rows).toEqual([{ status: 'failed' }]);
    expect(fakeSub(sub.id).schedule).toBeNull();
    // A new request is allowed afterwards.
    expect((await request(org, 'plan_basic')).status).toBe('open');
  });

  it('T-22: a Stripe refusal on update releases the created schedule and fails the request', async () => {
    const A = '2027-10-19T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.scheduleFailures.update = [new FakeStripeError('invalid phases', 400)];
    expect(await codeOf(request(org, 'plan_basic'))).toBe('RECONCILING');
    const [row] = await sql<{ id: string; status: string; stripe_schedule_id: string }>(
      `select id, status, stripe_schedule_id from public.plan_change_requests where organisation_id = $1`,
      [org.orgId],
    );
    expect(row.status).toBe('failed');
    expect(stripe.schedules.get(row.stripe_schedule_id)!.status).toBe('released');
    expect(fakeSub(sub.id).schedule).toBeNull();
    expect((await reqRow(row.id)).stripe_released_at).not.toBeNull();
  });

  it('T-22: a timeout on create leaves the request pending for the resolver (new requests PROCESSING)', async () => {
    const A = '2027-11-21T09:00:00.000Z';
    const { org } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextCreateResponse = true;
    expect(await codeOf(request(org, 'plan_basic'))).toBe('PROCESSING');
    const rows = await sql<{ status: string; stripe_schedule_id: string | null }>(
      `select status, stripe_schedule_id from public.plan_change_requests where organisation_id = $1`,
      [org.orgId],
    );
    expect(rows).toEqual([{ status: 'pending', stripe_schedule_id: null }]);
    expect(await codeOf(request(org, 'plan_professional'))).toBe('PROCESSING');
  });
});

async function reqOrg(id: string) {
  return (await one<{ o: string }>(`select organisation_id o from public.plan_change_requests where id = $1`, [id])).o;
}

export { addMember, FakeStripeConnectionError };
