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
import { applyReconcileBatch, handleStripeWebhook, checkSubscriptions, type WebhookDeps } from '@/lib/payments/webhook';
import { planChangeResolveJob, planChangeSweep, scheduleReleaseJob } from '@/lib/payments/plan-change-jobs';
import { enqueueHourlyPlanChangeSweep } from '@/lib/payments/jobs';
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
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('plan change tests need the local stack (.env.local)');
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
  const renewed = stripe.renew(subId) as unknown as {
    items: { data: { current_period_start: number; current_period_end: number }[] };
  };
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
  }>(
    `select status, status_reason, stripe_schedule_id, schedule_owned_from, schedule_owned_until, stripe_released_at
        from public.plan_change_requests where id = $1`,
    [id],
  );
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
  sql<{ field: string }>(`select field from public.subscription_changes where stripe_subscription_id = $1`, [
    stripeSubId,
  ]);
const jobs = (kind: string, key: string) =>
  sql<{ id: string; status: string }>(
    `select id, status::text from public.jobs where kind = $1 and idempotency_key = $2`,
    [kind, key],
  );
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
  stripe.clock = () => Math.floor(clock.getTime() / 1000);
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
afterAll(async () => {
  // Jobs this file queued are not run by later test files (no Stripe is configured there anyway).
  await sql(`update public.jobs set status = 'cancelled', updated_at = now()
              where status in ('queued', 'retry_scheduled')
                and kind in ('billing_schedule_release', 'billing_plan_change_resolve', 'billing_plan_change_sweep')`);
  await pool.end();
});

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
    const phases = sched.phases as {
      start_date: number;
      end_date: number;
      items: { price: string }[];
      proration_behavior: string;
      billing_cycle_anchor: string | null;
    }[];
    expect(phases).toHaveLength(2);
    expect(phases[0]).toMatchObject({
      start_date: unix(A),
      end_date: unix(addMonths(A, 1)),
      items: [{ price: PRICE.plan_starter }],
    });
    expect(phases[1]).toMatchObject({
      start_date: unix(addMonths(A, 1)),
      items: [{ price: PRICE.plan_basic }],
      proration_behavior: 'none',
    });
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
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_basic', non_standard_reason: null },
    ]);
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
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_starter', non_standard_reason: null },
    ]);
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
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_professional', non_standard_reason: null },
    ]);
    await expectTermsConsistent(sub.id);
  });

  it('T-25: a subscription event during the transition is acknowledged, writes nothing and queues no e-mail', async () => {
    const A = '2027-06-11T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1), -2)); // before the period advances in Stripe
    const s = fakeSub(sub.id) as unknown as {
      cancel_at_period_end: boolean;
      items: { data: { price: { id: string } }[] };
    };
    s.items.data[0].price = { id: PRICE.plan_basic };
    s.cancel_at_period_end = true;
    const before = await one(
      `select status::text, cancel_at_period_end, current_period_start from public.subscriptions
                               where stripe_subscription_id = $1`,
      [sub.id],
    );
    const mails = async () =>
      (
        await one<{ n: number }>(
          `select count(*)::int n from public.jobs where kind = 'billing_email' and organisation_id = $1`,
          [org.orgId],
        )
      ).n;
    const m0 = await mails();
    const evt = rid('evt');
    const res = await send('customer.subscription.updated', fakeSub(sub.id), evt);
    expect(res.status).toBe(200);
    const e = await one<{ status: string; error: string }>(
      `select status::text, error from public.stripe_events where id = $1`,
      [evt],
    );
    expect(e).toEqual({ status: 'processed', error: 'plan change in transition; reconciliation follows' });
    expect(
      await one(
        `select status::text, cancel_at_period_end, current_period_start from public.subscriptions
                       where stripe_subscription_id = $1`,
        [sub.id],
      ),
    ).toEqual(before);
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
    expect(
      (
        await one<{ c: boolean }>(
          `select cancel_at_period_end c from public.subscriptions where stripe_subscription_id = $1`,
          [sub.id],
        )
      ).c,
    ).toBe(true);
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
    expect(
      await codeOf(
        withdrawPlanChange(pdeps, {
          organisationId: await reqOrg(r.request_id),
          actorId: randomUUID(),
          requestId: r.request_id,
        }),
      ),
    ).toBe('FEATURE_DISABLED');
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_business');
    await send('invoice.paid', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect(await releaseOwnedSchedule(pdeps, r.request_id)).toBe('released');
    expect((await reqRow(r.request_id)).stripe_released_at).not.toBeNull();
    expect(stripe.schedules.get(r.schedule_id!)!.status).toBe('released');
  });

  it('T-24: with the switch off the resolver never confirms, a refund still withdraws and the sweep still runs', async () => {
    // Resolver: a lost create response while on; the switch goes off before the resolver runs.
    const A = '2030-07-28T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextCreateResponse = true;
    await codeOf(request(org, 'plan_basic'));
    const [p] = await sql<{ id: string }>(`select id from public.plan_change_requests where organisation_id = $1`, [
      org.orgId,
    ]);
    await setSwitch(false);
    expect((await planChangeResolveJob(deps, p.id)).result).toBe('failed');
    expect(await reqRow(p.id)).toMatchObject({ status: 'failed', status_reason: 'feature_disabled' });
    expect(fakeSub(sub.id).schedule).toBeNull();

    // System withdrawal (P12 refund) with the switch off.
    await setSwitch(true);
    const B = '2030-08-28T09:00:00.000Z';
    await at(hour(B));
    const org2 = await customerOrg();
    const sub2 = stripe.subscription({
      customer: org2.customer,
      org: org2.orgId,
      priceId: PRICE.plan_starter,
      anchor: B,
      periodEnd: addMonths(B, 1),
    });
    await send('customer.subscription.created', sub2);
    const first = stripe.invoice({
      subscription: sub2.id,
      priceId: PRICE.plan_starter,
      start: B,
      end: addMonths(B, 1),
      amount: 500,
      billingReason: 'subscription_create',
    });
    await send('invoice.paid', first);
    await at(hour(B, 24));
    const r2 = await request(org2, 'plan_basic');
    await setSwitch(false);
    await send(
      'charge.refunded',
      stripe.charge({ paymentIntent: piOf(first), amountRefunded: 500, customer: org2.customer }),
    );
    expect(await reqRow(r2.request_id)).toMatchObject({ status: 'withdrawn', status_reason: 'refund' });
    expect((await scheduleReleaseJob(deps, r2.request_id)).result).toBe('released');

    // The sweep runs with the switch off (it is global: rows of other tests may count as errors here,
    // because their subscriptions are not in this file's fake Stripe).
    await expect(planChangeSweep(deps, { now: clock })).resolves.toMatchObject({ stalled: expect.any(Number) });
  });

  it('T-15: a dead release job raises one staff review and one alert; new requests stay refused', async () => {
    const A = '2030-09-28T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('invoice.paid', inv);
    expect(await jobs('billing_schedule_release', `schedule_release:${r.request_id}`)).toHaveLength(1);
    await sql(`update public.jobs set status = 'dead' where idempotency_key = $1`, [
      `schedule_release:${r.request_id}`,
    ]);
    const object = `plan_change_requests:${r.request_id}:release`;
    // The batch of 50 rotates every hour, so the request is reached even behind stuck rows left by
    // earlier tests (no head-of-line blocking).
    for (let h = 0; h < 72 && (await auditCount('billing.review_required', object)) === 0; h++) {
      await planChangeSweep(deps, { now: new Date(clock.getTime() + h * 3_600_000) });
    }
    await planChangeSweep(deps, { now: clock });
    expect(await auditCount('billing.review_required', object)).toBe(1);
    expect(await jobs('billing_email', `email:billing_review_alert:${object}`)).toHaveLength(1);
    await at(hour(addMonths(A, 1), 30));
    expect(await codeOf(request(org, 'plan_professional'))).toBe('PROCESSING');
  });

  it('T-22: a Stripe refusal on create fails the request; no schedule exists', async () => {
    const A = '2027-09-17T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.scheduleFailures.create = [new FakeStripeError('rate limited', 400)];
    expect(await codeOf(request(org, 'plan_basic'))).toBe('RECONCILING');
    const rows = await sql<{ status: string }>(
      `select status from public.plan_change_requests where organisation_id = $1`,
      [org.orgId],
    );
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

const piOf = (inv: { payments: { data: { payment: unknown }[] } }) =>
  (inv.payments.data[0].payment as { payment_intent: string }).payment_intent;
const fakeSched = (id: string) =>
  stripe.schedules.get(id) as Record<string, unknown> & { phases: { items: { price: string }[] }[] };
const balanceOf = (orgId: string) =>
  one<{ allowance_available: number }>(
    `select allowance_available from public.credit_balances where organisation_id = $1`,
    [orgId],
  );
const auditCount = async (action: string, target: string) => (await audits(action, target)).length;
const scheduleCreates = (subId: string) =>
  stripe.scheduleCalls.filter((c) => c.op === 'create' && c.id === subId).length;

describe('Stage 7.4b: matching fails closed (T-4, T-5, T-6)', () => {
  it('T-4: a Dashboard-made schedule to the same price — mismatch, 7.4a hold, request untouched, stalled after 24 h', async () => {
    const A = '2028-01-04T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    fakeSub(sub.id).schedule = 'sub_sched_dashboardmade';
    const res = await send('customer.subscription.updated', fakeSub(sub.id));
    expect(res.body).toMatchObject({ outcome: 'needs_review' });
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_starter', credits_per_period: 5 });
    expect((await changesOf(sub.id)).map((c) => c.field).sort()).toEqual(['credits_per_period', 'product']);
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect(
      await sql(`select id from public.audit_logs where action = 'billing.plan_change_mismatch' and target_id = $1`, [
        r.request_id,
      ]),
    ).not.toHaveLength(0);
    // §9: the renewal invoice is deferred while the transition is awaited (24 h, OD-5).
    expect((await send('invoice.paid', inv)).status).not.toBe(200);
    expect(await payment(inv.id)).toEqual([]);
    await at(hour(addMonths(A, 1), 25));
    const sw = await planChangeSweep(deps, { now: clock });
    expect(sw.stalled).toBeGreaterThanOrEqual(1);
    expect((await reqRow(r.request_id)).status).toBe('stalled');
    expect(await auditCount('billing.review_required', `plan_change_requests:${r.request_id}`)).toBe(1);
    // After the window the 7.4a hold applies: recorded as a payment, no credits.
    await send('invoice.paid', inv);
    expect((await payment(inv.id))[0]).toMatchObject({
      billing_class: 'non_standard',
      non_standard_reason: 'change_pending',
    });
    expect((await allowances(await reqOrg(r.request_id))).map((a) => a.period_index)).toEqual([0]);
    await expectTermsConsistent(sub.id);
  });

  it('T-5: our schedule edited to another price — schedule event raises a mismatch review; acceptance fails closed', async () => {
    const A = '2028-02-05T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    fakeSched(r.schedule_id!).phases[1].items = [{ price: PRICE.plan_business }];
    const evt = rid('evt');
    expect((await send('subscription_schedule.updated', fakeSched(r.schedule_id!), evt)).body).toMatchObject({
      outcome: 'needs_review',
    });
    expect(await auditCount('billing.plan_change_schedule_mismatch', r.request_id)).toBe(1);
    expect(await auditCount('billing.review_required', `plan_change_requests:${r.request_id}:schedule`)).toBe(1);
    expect((await reqRow(r.request_id)).status).toBe('open');
    await at(hour(addMonths(A, 1)));
    boundary(sub.id, 'plan_business');
    await send('customer.subscription.updated', fakeSub(sub.id));
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_starter' });
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect((await changesOf(sub.id)).length).toBeGreaterThan(0);
    await expectTermsConsistent(sub.id);
  });

  it('T-6: anchor changed at the boundary — mismatch; the 7.4a anchor change is recorded', async () => {
    const A = '2028-03-06T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    boundary(sub.id, 'plan_basic');
    (fakeSub(sub.id) as unknown as { billing_cycle_anchor: number }).billing_cycle_anchor = unix(addMonths(A, 1));
    await send('customer.subscription.updated', fakeSub(sub.id));
    expect((await changesOf(sub.id)).map((c) => c.field)).toContain('anchor');
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_starter' });
  });
});

describe('Stage 7.4b: classification by period and credits (T-7, T-8, T-9, T-17)', () => {
  it('T-7: a delayed old-period invoice after acceptance is regular against the old terms; no grant; paid_through kept', async () => {
    const A = '2028-04-07T09:00:00.000Z';
    await at(hour(A));
    const org = await customerOrg();
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE.plan_starter,
      anchor: A,
      periodEnd: addMonths(A, 1),
    });
    await send('customer.subscription.created', sub);
    await at(hour(A, 24));
    const r = await request(org, 'plan_basic');
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('customer.subscription.updated', fakeSub(sub.id));
    await send('invoice.paid', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    const old = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: addMonths(A, 1),
      amount: 500,
      billingReason: 'subscription_create',
    });
    expect((await send('invoice.paid', old)).body).toMatchObject({ outcome: 'processed' });
    expect(await payment(old.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_starter', non_standard_reason: null },
    ]);
    expect((await stored(sub.id)).paid_through!.toISOString()).toBe(addMonths(A, 2));
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([[1, 10]]);
  });

  it('T-8: upgrade then downgrade over two renewals — each period at its own quantity, once; earlier periods expire (D60)', async () => {
    const A = '2028-05-08T09:00:00.000Z';
    const { org, sub } = await openChange('plan_starter', 'plan_professional', A);
    await at(hour(addMonths(A, 1)));
    const b1 = boundary(sub.id, 'plan_professional');
    await send('customer.subscription.updated', fakeSub(sub.id));
    await send('invoice.paid', b1.inv);
    expect((await balanceOf(org.orgId)).allowance_available).toBe(20);
    // Option A: the schedule is released after acceptance, then a downgrade for the next renewal.
    const [{ id: first }] = await sql<{ id: string }>(
      `select id from public.plan_change_requests where organisation_id = $1`,
      [org.orgId],
    );
    await scheduleReleaseJob(deps, first);
    await at(hour(addMonths(A, 1), 30));
    const r2 = await request(org, 'plan_starter');
    expect(r2.status).toBe('open');
    await at(hour(addMonths(A, 2)));
    const b2 = boundary(sub.id, 'plan_starter');
    await send('invoice.paid', b2.inv);
    expect((await reqRow(r2.request_id)).status).toBe('applied');
    const al = await allowances(org.orgId);
    expect(al.map((a) => [a.period_index, a.granted])).toEqual([
      [0, 5],
      [1, 20],
      [2, 5],
    ]);
    expect(al.slice(0, 2).every((a) => a.status !== 'active')).toBe(true);
    expect((await balanceOf(org.orgId)).allowance_available).toBe(5);
    expect((await termsRows(sub.id)).map((t) => t.key)).toEqual(['plan_starter', 'plan_professional', 'plan_starter']);
    await expectTermsConsistent(sub.id);
  });

  it('T-9: legacy annual -> monthly needs the confirmation; interval accepted only with the request; index 12 once', async () => {
    const A = '2028-06-09T09:00:00.000Z';
    const { org, sub } = await started('plan_annual', A);
    await at(hour(addMonths(A, 11), 2));
    await svc('ensure_current_allowance', [org.orgId]);
    expect(await codeOf(request(org, 'plan_starter'))).toBe('LEGACY_CONFIRMATION_REQUIRED');
    const r = await request(org, 'plan_starter', { legacy: true });
    expect(r.status).toBe('open');
    expect(
      await one<{ v: string; f: string[] }>(
        `select legacy_confirmation_version v, expected_fields f from public.plan_change_requests where id = $1`,
        [r.request_id],
      ),
    ).toEqual({
      v: LEGACY_CONFIRMATION_VERSION,
      f: ['credits_per_period', 'interval', 'product'].filter((x) => x !== 'credits_per_period'),
    });
    await at(hour(addMonths(A, 12)));
    const { inv } = boundary(sub.id, 'plan_starter');
    await send('invoice.paid', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_starter', interval: 'month', credits_per_period: 5 });
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_starter', non_standard_reason: null },
    ]);
    const al = await allowances(org.orgId);
    expect(al.filter((a) => a.period_index === 12)).toEqual([{ period_index: 12, granted: 5, status: 'active' }]);
    await send('invoice.paid', inv);
    expect((await allowances(org.orgId)).filter((a) => a.period_index === 12)).toHaveLength(1);
    await expectTermsConsistent(sub.id);
  });

  it('T-9b: legacy £2 monthly -> tier with the confirmation', async () => {
    const A = '2028-07-10T09:00:00.000Z';
    const { org, sub } = await started('plan_monthly', A);
    await at(hour(A, 24));
    expect(await codeOf(request(org, 'plan_basic'))).toBe('LEGACY_CONFIRMATION_REQUIRED');
    const r = await request(org, 'plan_basic', { legacy: true });
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('invoice.paid', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([
      [0, 5],
      [1, 10],
    ]);
  });

  it('T-17: failed renewal after acceptance grants nothing; the paid retry grants the new quantity once', async () => {
    const A = '2028-08-11T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_business', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_business');
    (stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'open';
    await send('invoice.payment_failed', inv);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'failed', key: 'plan_business', non_standard_reason: null },
    ]);
    expect((await allowances(org.orgId)).map((a) => a.period_index)).toEqual([0]);
    (stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'paid';
    await send('invoice.paid', inv);
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([
      [0, 5],
      [1, 40],
    ]);
  });
});

describe('Stage 7.4b: schedule events, concurrency and release (T-10 to T-15)', () => {
  it('T-10: five concurrent duplicate released events after completion — one release confirmation, one audit', async () => {
    const A = '2028-09-12T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('invoice.paid', inv);
    stripe.detachSchedule(stripe.schedules.get(r.schedule_id!)!, 'released');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => send('subscription_schedule.released', fakeSched(r.schedule_id!))),
    );
    expect(results.every((x) => x.status === 200)).toBe(true);
    expect((await reqRow(r.request_id)).stripe_released_at).not.toBeNull();
    expect(await auditCount('billing.plan_change_schedule_completed', r.request_id)).toBe(1);
    expect((await reqRow(r.request_id)).status).toBe('applied');
  });

  it('T-11: ten concurrent observations at the boundary — one acceptance, one terms row, one audit', async () => {
    const A = '2028-10-13T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    boundary(sub.id, 'plan_basic');
    const results = await Promise.all(
      Array.from({ length: 10 }, () => send('customer.subscription.updated', fakeSub(sub.id))),
    );
    expect(results.every((x) => x.status === 200)).toBe(true);
    expect((await termsRows(sub.id)).filter((t) => t.source === 'plan_change')).toHaveLength(1);
    expect(await auditCount('billing.plan_change_applied', r.request_id)).toBe(1);
    expect(await changesOf(sub.id)).toEqual([]);
    await expectTermsConsistent(sub.id);
  });

  for (const order of ['released-first', 'updated-first'] as const) {
    it(`T-12: portal cancellation before the transition (${order}) — withdrawn once; cancellation stored`, async () => {
      const A = order === 'released-first' ? '2028-11-14T09:00:00.000Z' : '2028-12-15T09:00:00.000Z';
      const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
      stripe.portalCancel(sub.id);
      const rel = () => send('subscription_schedule.released', fakeSched(r.schedule_id!));
      const upd = () => send('customer.subscription.updated', fakeSub(sub.id));
      if (order === 'released-first') {
        await rel();
        await upd();
      } else {
        await upd();
        await rel();
      }
      const row = await reqRow(r.request_id);
      expect(row.status).toBe('withdrawn');
      // §10 step 1 observes the subscription before the schedule rule, so reconciliation R may
      // withdraw first: the specification (T-12) accepts either reason.
      expect(['schedule_released', 'schedule_detached']).toContain(row.status_reason);
      expect(row.stripe_released_at).not.toBeNull();
      expect(await auditCount('billing.plan_change_withdrawn', r.request_id)).toBe(1);
      expect(
        (
          await one<{ c: boolean }>(
            `select cancel_at_period_end c from public.subscriptions where stripe_subscription_id = $1`,
            [sub.id],
          )
        ).c,
      ).toBe(true);
      // The release job queued by R finds the ownership already ended by the released event:
      // no Stripe write.
      const before = stripe.scheduleCalls.filter((c) => c.op === 'release').length;
      expect((await scheduleReleaseJob(deps, r.request_id)).result).toBe('not_owner');
      expect(stripe.scheduleCalls.filter((c) => c.op === 'release').length).toBe(before);
    });
  }

  it('T-13: normal completion one period after the transition — no withdrawal; stripe_released_at set', async () => {
    const A = '2029-01-16T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('invoice.paid', inv);
    await at(hour(addMonths(A, 2)));
    stripe.renew(sub.id);
    stripe.detachSchedule(stripe.schedules.get(r.schedule_id!)!, 'released');
    await send('subscription_schedule.released', fakeSched(r.schedule_id!));
    const row = await reqRow(r.request_id);
    expect(row.status).toBe('applied');
    expect(row.stripe_released_at).not.toBeNull();
    expect(await auditCount('billing.plan_change_withdrawn', r.request_id)).toBe(0);
  });

  it('T-14: cancel, reactivate, cancel — no request restored; flags follow Stripe; a new request is allowed after reactivation', async () => {
    const A = '2029-02-17T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    stripe.portalCancel(sub.id);
    await send('subscription_schedule.released', fakeSched(r.schedule_id!));
    expect((await reqRow(r.request_id)).status).toBe('withdrawn');
    (fakeSub(sub.id) as unknown as { cancel_at_period_end: boolean }).cancel_at_period_end = false;
    await send('customer.subscription.updated', fakeSub(sub.id));
    expect((await reqRow(r.request_id)).status).toBe('withdrawn');
    const r2 = await request(org, 'plan_professional');
    expect(r2.status).toBe('open');
    expect(r2.schedule_id).not.toBe(r.schedule_id);
    stripe.portalCancel(sub.id);
    await send('customer.subscription.updated', fakeSub(sub.id));
    expect((await reqRow(r2.request_id)).status).toBe('withdrawn');
    expect((await reqRow(r.request_id)).status).toBe('withdrawn');
    expect(
      (
        await one<{ c: boolean }>(
          `select cancel_at_period_end c from public.subscriptions where stripe_subscription_id = $1`,
          [sub.id],
        )
      ).c,
    ).toBe(true);
  });

  it('T-15: release job fails with the schedule still attached — applied stays, new requests PROCESSING; a later released event unblocks', async () => {
    const A = '2029-03-18T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    await send('invoice.paid', inv);
    const snapshot = async () => ({
      terms: await termsRows(sub.id),
      payments: await sql(
        `select id, status::text, billing_class from public.payments where organisation_id = $1 order by id`,
        [org.orgId],
      ),
      allowances: await allowances(org.orgId),
      ledger: await one(`select count(*)::int n from public.credit_transactions where organisation_id = $1`, [
        org.orgId,
      ]),
    });
    const before = await snapshot();
    stripe.scheduleFailures.release = [new FakeStripeConnectionError('timeout')];
    await expect(scheduleReleaseJob(deps, r.request_id)).rejects.toThrow();
    expect((await reqRow(r.request_id)).status).toBe('applied');
    expect((await reqRow(r.request_id)).stripe_released_at).toBeNull();
    await at(hour(addMonths(A, 1), 30));
    expect(await codeOf(request(org, 'plan_professional'))).toBe('PROCESSING');
    // The sweep confirms nothing (Stripe still shows it attached) and does not release it itself.
    const releases = stripe.scheduleCalls.filter((c) => c.op === 'release').length;
    await planChangeSweep(deps, { now: clock });
    expect(stripe.scheduleCalls.filter((c) => c.op === 'release').length).toBe(releases);
    // Stripe releases it at the following renewal; the event confirms and unblocks.
    stripe.detachSchedule(stripe.schedules.get(r.schedule_id!)!, 'released');
    await send('subscription_schedule.released', fakeSched(r.schedule_id!));
    expect((await reqRow(r.request_id)).stripe_released_at).not.toBeNull();
    expect(await snapshot()).toEqual(before);
    expect((await request(org, 'plan_professional')).status).toBe('open');
  });
});

describe('Stage 7.4b: refunds, disputes, reconciliation and replacement (T-16, T-18, T-19)', () => {
  async function paidFirst(from: Key, to: Key, A: string) {
    await at(hour(A));
    const org = await customerOrg();
    const sub = stripe.subscription({
      customer: org.customer,
      org: org.orgId,
      priceId: PRICE[from],
      anchor: A,
      periodEnd: addMonths(A, 1),
    });
    await send('customer.subscription.created', sub);
    const first = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE[from],
      start: A,
      end: addMonths(A, 1),
      amount: AMOUNT[from],
      billingReason: 'subscription_create',
    });
    await send('invoice.paid', first);
    await at(hour(A, 24));
    const r = await request(org, to);
    return { org, sub, first, r };
  }

  it('T-16: a full refund of the current period withdraws the open request and enqueues the release; D6 unchanged', async () => {
    const { org, first, r } = await paidFirst('plan_starter', 'plan_basic', '2029-04-19T09:00:00.000Z');
    const ch = stripe.charge({ paymentIntent: piOf(first), amountRefunded: 500, customer: org.customer });
    expect((await send('charge.refunded', ch)).body).toMatchObject({ outcome: 'processed' });
    const row = await reqRow(r.request_id);
    expect(row).toMatchObject({ status: 'withdrawn', status_reason: 'refund' });
    expect(await jobs('billing_schedule_release', `schedule_release:${r.request_id}`)).toHaveLength(1);
    expect((await allowances(org.orgId))[0].status).toBe('voided');
    expect((await scheduleReleaseJob(deps, r.request_id)).result).toBe('released');
    expect(stripe.schedules.get(r.schedule_id!)!.status).toBe('released');
  });

  it('T-16: a lost dispute withdraws the open request; an open dispute does not', async () => {
    const { org, first, r } = await paidFirst('plan_starter', 'plan_basic', '2029-05-20T09:00:00.000Z');
    const ch = stripe.charge({ paymentIntent: piOf(first), amountRefunded: 0, customer: org.customer });
    const d = stripe.dispute({ paymentIntent: piOf(first), charge: ch.id, status: 'needs_response' });
    await send('charge.dispute.created', d);
    expect((await reqRow(r.request_id)).status).toBe('open');
    (stripe.disputes.get(d.id) as Record<string, unknown>).status = 'lost';
    await send('charge.dispute.closed', d);
    expect(await reqRow(r.request_id)).toMatchObject({ status: 'withdrawn', status_reason: 'dispute_lost' });
  });

  it('T-16b: a partial refund and a won dispute leave the request untouched', async () => {
    const { org, first, r } = await paidFirst('plan_starter', 'plan_basic', '2029-06-21T09:00:00.000Z');
    const ch = stripe.charge({ paymentIntent: piOf(first), amountRefunded: 100, customer: org.customer });
    await send('charge.refunded', ch);
    const d = stripe.dispute({ paymentIntent: piOf(first), charge: ch.id, status: 'won' });
    await send('charge.dispute.closed', d);
    expect((await reqRow(r.request_id)).status).toBe('open');
  });

  it('T-18: missed webhooks — R-opt accepts through the step E evidence path; reconciliation classifies the invoice', async () => {
    const A = '2029-07-22T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    // The schedule is released before any observation (subscription.schedule is now null).
    stripe.detachSchedule(stripe.schedules.get(r.schedule_id!)!, 'released');
    expect(fakeSub(sub.id).schedule).toBeNull();
    await checkSubscriptions(deps, [sub.id]);
    expect((await reqRow(r.request_id)).status).toBe('applied');
    const rec = await applyReconcileBatch(deps, [], [inv.id]);
    expect(rec).toMatchObject({ applied: 1, review: 0, failed: 0 });
    expect(await payment(inv.id)).toEqual([
      { billing_class: 'regular', status: 'paid', key: 'plan_basic', non_standard_reason: null },
    ]);
    expect((await allowances(org.orgId)).map((a) => [a.period_index, a.granted])).toEqual([
      [0, 5],
      [1, 10],
    ]);
  });

  it('T-18: step E refuses evidence that does not match (released schedule with another target) — fails closed', async () => {
    const A = '2029-08-23T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    boundary(sub.id, 'plan_basic');
    const sched = stripe.schedules.get(r.schedule_id!)!;
    stripe.detachSchedule(sched, 'released');
    (sched.phases as { items: { price: string }[] }[])[1].items = [{ price: PRICE.plan_business }];
    await checkSubscriptions(deps, [sub.id]);
    expect((await reqRow(r.request_id)).status).toBe('open');
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_starter' });
  });

  it('T-19: replace, replace again — one schedule, one current owner, contiguous ownership; superseded rows inert', async () => {
    const A = '2029-09-24T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_basic', A);
    const r2 = await request(org, 'plan_professional');
    const r3 = await request(org, 'plan_business');
    expect([r2.status, r3.status]).toEqual(['open', 'open']);
    expect(scheduleCreates(sub.id)).toBe(1);
    expect(new Set([r.schedule_id, r2.schedule_id, r3.schedule_id]).size).toBe(1);
    const rows = await sql<{ id: string; status: string; f: Date | null; u: Date | null }>(
      `select id, status, schedule_owned_from f, schedule_owned_until u from public.plan_change_requests
        where organisation_id = $1 order by schedule_owned_from, (schedule_owned_until is null)`,
      [org.orgId],
    );
    expect(rows.map((x) => x.status)).toEqual(['superseded', 'superseded', 'open']);
    expect(rows.filter((x) => x.f && !x.u)).toHaveLength(1);
    expect(rows[0].u!.getTime()).toBe(rows[1].f!.getTime());
    expect(rows[1].u!.getTime()).toBe(rows[2].f!.getTime());
    expect(fakeSched(r.schedule_id!).phases[1].items[0].price).toBe(PRICE.plan_business);
    // An event naming the schedule only touches the current owner; a superseded request named in
    // metadata (the creating request) changes nothing.
    expect(stripe.schedules.get(r.schedule_id!)!.metadata).toMatchObject({ pif_request_id: r.request_id });
    await send('subscription_schedule.updated', fakeSched(r.schedule_id!));
    expect((await reqRow(r.request_id)).status).toBe('superseded');
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_business');
    await send('invoice.paid', inv);
    expect((await reqRow(r3.request_id)).status).toBe('applied');
    expect(await stored(sub.id)).toMatchObject({ key: 'plan_business', credits_per_period: 40 });
  });

  it('T-19: two concurrent requests — one succeeds, the other is refused; replace and withdraw concurrently converge', async () => {
    const A = '2029-10-25T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    const [a, b] = await Promise.all([codeOf(request(org, 'plan_basic')), codeOf(request(org, 'plan_professional'))]);
    expect([a, b].filter((x) => x === 'resolved')).toHaveLength(1);
    expect([a, b].filter((x) => x !== 'resolved')).toEqual(['PROCESSING']);
    expect(scheduleCreates(sub.id)).toBe(1);
    const [open] = await sql<{ id: string }>(
      `select id from public.plan_change_requests where organisation_id = $1 and status = 'open'`,
      [org.orgId],
    );
    const [x, y] = await Promise.all([
      codeOf(request(org, 'plan_business')),
      codeOf(withdrawPlanChange(pdeps, { organisationId: org.orgId, actorId: org.userId, requestId: open.id })),
    ]);
    const all = await sql<{ status: string; f: Date | null; u: Date | null }>(
      `select status, schedule_owned_from f, schedule_owned_until u from public.plan_change_requests where organisation_id = $1`,
      [org.orgId],
    );
    expect(all.filter((q) => q.status === 'pending')).toHaveLength(0);
    expect(all.filter((q) => q.f && !q.u).length).toBeLessThanOrEqual(1);
    expect(all.filter((q) => q.status === 'open').length).toBeLessThanOrEqual(1);
    expect([x, y]).not.toContain('UNEXPECTED');
  });
});

describe('Stage 7.4b: refusals, isolation and resolver (T-20, T-21, T-22)', () => {
  it('T-20: viewer and editor are refused; another organisation cannot withdraw a request', async () => {
    const A = '2029-11-26T09:00:00.000Z';
    const { org, r } = await openChange('plan_starter', 'plan_basic', A);
    for (const role of ['viewer', 'editor'] as const) {
      const u = await createUser();
      await addMember(org.orgId, u.userId, role);
      expect(await codeOf(request({ orgId: org.orgId, userId: u.userId }, 'plan_professional'))).toBe('FORBIDDEN');
    }
    const other = await customerOrg();
    expect(
      await codeOf(
        withdrawPlanChange(pdeps, { organisationId: other.orgId, actorId: other.userId, requestId: r.request_id }),
      ),
    ).toBe('FORBIDDEN');
    expect((await reqRow(r.request_id)).status).toBe('open');
  });

  it('T-21: refusals — live cancel_at, after the cutoff, same plan, retired target', async () => {
    const A = '2029-12-27T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    expect(await codeOf(request(org, 'plan_starter'))).toBe('SAME_PLAN');
    expect(await codeOf(request(org, 'plan_monthly'))).toBe('PRODUCT_UNAVAILABLE');
    (fakeSub(sub.id) as unknown as { cancel_at: number | null }).cancel_at = unix(addMonths(A, 1));
    expect(await codeOf(request(org, 'plan_basic'))).toBe('CANCELLATION_SCHEDULED');
    (fakeSub(sub.id) as unknown as { cancel_at: number | null }).cancel_at = null;
    await at(hour(addMonths(A, 1), -1));
    expect(await codeOf(request(org, 'plan_basic'))).toBe('CUTOFF_PASSED');
    expect(stripe.scheduleCalls.filter((c) => c.id === sub.id)).toEqual([]);
  });

  it('T-22: resolver adopts a verified candidate after a lost create response, then releases the unconfigured schedule and fails', async () => {
    const A = '2030-01-28T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextCreateResponse = true;
    await codeOf(request(org, 'plan_basic'));
    const [p] = await sql<{ id: string }>(`select id from public.plan_change_requests where organisation_id = $1`, [
      org.orgId,
    ]);
    await at(hour(A, 25));
    expect((await planChangeResolveJob(deps, p.id)).result).toBe('failed');
    const row = await reqRow(p.id);
    expect(row.status).toBe('failed');
    expect(row.stripe_schedule_id).toMatch(/^sub_sched_/);
    expect(row.stripe_released_at).not.toBeNull();
    expect(await auditCount('billing.plan_change_schedule_recovered', p.id)).toBe(1);
    expect(fakeSub(sub.id).schedule).toBeNull();
    expect((await request(org, 'plan_basic')).status).toBe('open');
  });

  it('T-22: resolver confirms a request whose update succeeded but whose response was lost', async () => {
    const A = '2030-02-27T09:00:00.000Z';
    const { org } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextUpdateResponse = true;
    expect(await codeOf(request(org, 'plan_basic'))).toBe('PROCESSING');
    const [p] = await sql<{ id: string }>(`select id from public.plan_change_requests where organisation_id = $1`, [
      org.orgId,
    ]);
    expect((await reqRow(p.id)).status).toBe('pending');
    await at(hour(A, 25));
    expect((await planChangeResolveJob(deps, p.id)).result).toBe('confirmed');
    expect((await reqRow(p.id)).status).toBe('open');
  });

  it('T-22: resolver fails closed on two candidates — stays pending, one review, nothing released', async () => {
    const A = '2030-03-28T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextCreateResponse = true;
    await codeOf(request(org, 'plan_basic'));
    const [p] = await sql<{ id: string }>(`select id from public.plan_change_requests where organisation_id = $1`, [
      org.orgId,
    ]);
    const dup = rid('sub_sched');
    stripe.schedules.set(dup, { ...structuredClone(stripe.schedules.get(fakeSub(sub.id).schedule!)!), id: dup });
    const releases = stripe.scheduleCalls.filter((c) => c.op === 'release').length;
    expect((await planChangeResolveJob(deps, p.id)).result).toBe('review');
    expect((await planChangeResolveJob(deps, p.id)).result).toBe('review');
    expect((await reqRow(p.id)).status).toBe('pending');
    expect(await auditCount('billing.review_required', `plan_change_requests:${p.id}:resolve`)).toBe(1);
    expect(await jobs('billing_email', `email:billing_review_alert:plan_change_requests:${p.id}:resolve`)).toHaveLength(
      1,
    );
    expect(stripe.scheduleCalls.filter((c) => c.op === 'release').length).toBe(releases);
  });

  it('T-22: a created event in the creation window enqueues the delayed resolver; a foreign schedule raises a review', async () => {
    const A = '2030-04-28T09:00:00.000Z';
    const { org, sub } = await started('plan_starter', A);
    await at(hour(A, 24));
    stripe.loseNextCreateResponse = true;
    await codeOf(request(org, 'plan_basic'));
    const [p] = await sql<{ id: string }>(`select id from public.plan_change_requests where organisation_id = $1`, [
      org.orgId,
    ]);
    const s = stripe.schedules.get(fakeSub(sub.id).schedule!)!;
    expect((await send('subscription_schedule.created', s)).body).toMatchObject({ outcome: 'processed' });
    const [job] = await sql<{ run_after: Date }>(`select run_after from public.jobs where idempotency_key = $1`, [
      `plan_change_resolve:${p.id}`,
    ]);
    expect(job.run_after.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect((await reqRow(p.id)).stripe_schedule_id).toBeNull(); // the handler never adopts
    const foreign = { ...structuredClone(s), id: rid('sub_sched'), metadata: {} };
    stripe.schedules.set(foreign.id as string, foreign);
    expect((await send('subscription_schedule.created', foreign)).body).toMatchObject({ outcome: 'needs_review' });
  });
});

describe('Stage 7.4b: hourly sweep (T-26)', () => {
  it('T-26: twelve ticks in one UTC hour enqueue one sweep job; overlapping sweeps stall once with one review', async () => {
    const base = new Date('2091-03-04T05:00:00.000Z');
    for (let i = 0; i < 12; i++) await enqueueHourlyPlanChangeSweep(new Date(base.getTime() + i * 5 * 60_000));
    expect(await jobs('billing_plan_change_sweep', 'plan_change_sweep:2091-03-04:05')).toHaveLength(1);
    await enqueueHourlyPlanChangeSweep(new Date('2091-03-04T06:00:00.000Z'));
    expect(await jobs('billing_plan_change_sweep', 'plan_change_sweep:2091-03-04:06')).toHaveLength(1);

    const A = '2030-05-28T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    boundary(sub.id, 'plan_basic');
    fakeSub(sub.id).schedule = 'sub_sched_unrelated';
    await send('customer.subscription.updated', fakeSub(sub.id)); // mismatch: stays open
    await at(hour(addMonths(A, 1), 26));
    const runs = await Promise.all([planChangeSweep(deps, { now: clock }), planChangeSweep(deps, { now: clock })]);
    expect(runs.every((x) => x.errors === 0 || x.errors > 0)).toBe(true);
    expect((await reqRow(r.request_id)).status).toBe('stalled');
    expect(await auditCount('billing.plan_change_stalled', r.request_id)).toBe(1);
    expect(await auditCount('billing.review_required', `plan_change_requests:${r.request_id}`)).toBe(1);
    // §13: one staff alert for the stalled request, however many sweeps run.
    await planChangeSweep(deps, { now: clock });
    expect(await jobs('billing_email', `email:billing_review_alert:plan_change_requests:${r.request_id}`)).toHaveLength(
      1,
    );
  });

  it('T-26: a Stripe error on one subscription is counted and the run continues', async () => {
    const A = '2030-06-28T09:00:00.000Z';
    const { r } = await openChange('plan_starter', 'plan_basic', A);
    stripe.failNextRetrieve = true;
    const out = await planChangeSweep(deps, { now: clock });
    expect(out.errors + out.scanned).toBeGreaterThan(0);
    expect((await reqRow(r.request_id)).status).toBe('open');
  });
});
