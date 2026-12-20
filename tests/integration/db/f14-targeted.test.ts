/**
 * FR-Q4 (owner decision 4-C, 2026-12-18): targeted local tests for F-14 and the proposed 7.4b
 * variant FR-10 (docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md §4.5, §8).
 * Synthetic data, the local database and the in-memory fake Stripe only; no real Stripe call.
 *
 * What these tests do and do not decide:
 * - They establish ACTUAL behaviour. They never declare it intended: F-14 stays open and the owner
 *   decides the intended outcome later.
 * - Only the confirmed F-14 7.4a sequence (case 1) is pinned as a characterisation, as the owner
 *   asked (FR-Q5: "promote the real F-14 sequence into an automated CI test"). If the behaviour
 *   changes, that test fails and must be updated deliberately with the owner's decision.
 * - For the FR-10 variant, refunds and disputes, the outcome is RECORDED (`observe`), not asserted
 *   (FR-Q5: no assumed FR-10 outcome is tested before the owner decides it). What is asserted there
 *   is only what must hold under every outcome: invariants (case 7), one payment row per invoice,
 *   and the facts that set the scenario up.
 * - With F14_EVIDENCE=<file> set, every observation is written to that JSON file.
 *
 * The `plan_changes` switch is turned on only inside the local database for the cases that need a
 * plan-change request, and off again after each test.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFERRAL_WINDOW_MS } from '@/lib/payments/webhook';
import { requestPlanChange, type PlanChangeDeps } from '@/lib/payments/plan-changes';
import { PRICE, addMonths, hour, ms, o1Env, type Key, type O1Env } from '../../support/o1-env';
import { adminImpl, makePlatformAdmin, pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');

let env: O1Env;
let pdeps: PlanChangeDeps;
const created: { id: string; userId: string }[] = [];
const observations: Record<string, unknown> = {};
const observe = (name: string, value: unknown) => {
  observations[name] = value;
};

type Inv = Record<string, unknown> & { id: string };
const W = DEFERRAL_WINDOW_MS;
const DEFERRED = 'PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted';
const stored = (id: string) => env.stripe.invoices.get(id) as Inv;
const fakeItem = (subId: string) =>
  (env.stripe.subscriptions.get(subId) as { items: { data: { price: { id: string } }[] } }).items.data[0];
const piOf = (inv: Inv) =>
  (inv.payments as { data: { payment: { payment_intent: string } }[] }).data[0].payment.payment_intent as string;

// ---------------------------------------------------------------------------------------------
// State capture and invariants (case 7)
// ---------------------------------------------------------------------------------------------
type Snap = Awaited<ReturnType<typeof snap>>;
async function snap(org: string, subId: string, invoiceId: string) {
  const payments = await env.sql<{
    billing_class: string;
    reason: string | null;
    status: string;
    credits_granted: number;
    credits_restricted: number;
    amount_refunded_minor: number | null;
    period_start: string | null;
    period_end: string | null;
  }>(
    `select billing_class, non_standard_reason as reason, status::text, credits_granted, credits_restricted,
            amount_refunded_minor, period_start::text, period_end::text
       from public.payments where stripe_invoice_id = $1`,
    [invoiceId],
  );
  const allowances = await env.sql<{
    period_index: number;
    granted: number;
    restricted: number;
    expired: number;
    status: string;
    period_start: string;
  }>(
    `select period_index, granted, restricted, expired, status::text, period_start::text
       from public.subscription_allowances where organisation_id = $1 order by period_index`,
    [org],
  );
  const { paid_through } = await env.one<{ paid_through: string | null }>(
    `select paid_through::text from public.subscriptions where stripe_subscription_id = $1`,
    [subId],
  );
  const balance = await env.one<Record<string, number>>(
    `select allowance_available, purchased_available from public.credit_balances where organisation_id = $1`,
    [org],
  );
  const { ledger } = await env.one<{ ledger: number }>(
    `select count(*)::int as ledger from public.credit_transactions where organisation_id = $1`,
    [org],
  );
  return { payments, allowances, paid_through, balance, ledger };
}

/**
 * Case 7: what must hold after every case, whatever the intended F-14 outcome turns out to be.
 * The F-14 inconsistency itself (an allowance whose period is paid only by a non-standard row) is
 * returned as an observation, never asserted: whether it is acceptable is the owner's decision.
 */
async function invariants(org: string, subId: string, invoiceIds: string[]) {
  expect(await env.sql(`select * from public.reconcile_balances($1)`, [org])).toEqual([]);
  expect(await env.sql(`select * from public.reconcile_lots($1)`, [org])).toEqual([]);
  for (const id of invoiceIds) {
    const rows = await env.sql(`select 1 from public.payments where stripe_invoice_id = $1`, [id]);
    expect(rows.length, `payment rows for ${id}`).toBeLessThanOrEqual(1);
  }
  // The 7.4a table constraint, checked explicitly: a non-standard row records no granted credits.
  expect(
    await env.sql(
      `select id from public.payments where organisation_id = $1 and billing_class = 'non_standard' and credits_granted <> 0`,
      [org],
    ),
  ).toEqual([]);
  // paid_through never precedes the start of an active allowance period that a paid row covers.
  const unpaid = await env.sql(
    `select a.period_index from public.subscription_allowances a
       join public.subscriptions s on s.id = a.subscription_id
      where a.organisation_id = $1 and a.status = 'active' and s.stripe_subscription_id = $2
        and s.paid_through is not null and a.period_start >= s.paid_through`,
    [org, subId],
  );
  expect(unpaid).toEqual([]);
  // Observation only: active allowance periods covered by no regular paid row, only by a
  // non-standard one (the F-14 inconsistency).
  return env.sql<{ period_index: number; invoice: string; reason: string }>(
    `select a.period_index, p.stripe_invoice_id as invoice, p.non_standard_reason as reason
       from public.subscription_allowances a
       join public.payments p on p.subscription_id = a.subscription_id and p.billing_class = 'non_standard'
            and p.period_start is not null and a.period_start >= p.period_start and a.period_start < p.period_end
      where a.organisation_id = $1 and a.status = 'active'
        and not exists (select 1 from public.payments r where r.subscription_id = a.subscription_id
                          and r.billing_class = 'regular' and r.status in ('paid', 'refunded', 'disputed')
                          and r.period_start is not null
                          and a.period_start >= r.period_start and a.period_start < r.period_end)
      order by a.period_index`,
    [org],
  );
}

// ---------------------------------------------------------------------------------------------
// Scenario builders
// ---------------------------------------------------------------------------------------------
/** A started subscription and its next renewal invoice (stored in the fake, not yet delivered). */
async function renewalOf(key: Key, A: string) {
  const s = await env.started(key, A);
  await env.at(hour(addMonths(A, 1)));
  const { inv } = env.renewal(s.sub.id, key);
  return { s, inv: inv as unknown as Inv };
}

/** Case 1 set-up: a renewal held by a 7.4a change (`change_pending`), then the hold cleared by staff. */
async function heldThenCleared(A: string) {
  const { s, inv } = await renewalOf('plan_starter', A);
  const item = fakeItem(s.sub.id);
  item.price = { id: PRICE.plan_basic }; // Stripe reports another price with no request: a 7.4a change
  const held = await env.send('invoice.paid', stored(inv.id));
  expect(held.status).toBe(200);
  expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
  const before = await snap(s.org.orgId, s.sub.id, inv.id);
  item.price = { id: PRICE.plan_starter }; // the price is back in Stripe
  const staff = await env.createUser();
  await makePlatformAdmin(staff.userId);
  const changes = await env.sql<{ id: string }>(
    `select c.id from public.subscription_changes c join public.subscriptions s on s.id = c.subscription_id
      where s.stripe_subscription_id = $1 order by c.field`,
    [s.sub.id],
  );
  expect(changes.length).toBeGreaterThan(0);
  for (const ch of changes) {
    await adminImpl('resolve_subscription_change', [ch.id, staff.userId, 'stripe_reverted', 'Reverted in Stripe']);
  }
  return { s, inv, before };
}

async function openChange(from: Key, to: Key, anchor: string) {
  const s = await env.started(from, anchor);
  await env.at(hour(anchor, 24));
  const r = await requestPlanChange(pdeps, {
    organisationId: s.org.orgId,
    actorId: s.org.userId,
    targetKey: to,
    legacyConfirmationVersion: null,
    idempotencyKey: randomUUID(),
  });
  expect(r.status).toBe('open');
  created.push({ id: r.request_id!, userId: s.org.userId });
  return { ...s, requestId: r.request_id! };
}
const reqStatus = async (id: string) =>
  (await env.one<{ status: string }>(`select status from public.plan_change_requests where id = $1`, [id])).status;

/**
 * Cases 3 and 4 set-up: a starter → basic change open at boundary Bd. Stripe has generated the
 * new-period invoice at the target price, but the fake subscription has not advanced yet (the
 * subscription still reports the old period and price), so the observation cannot accept.
 */
async function openAtBoundary(A: string) {
  await env.setSwitch(true);
  const c = await openChange('plan_starter', 'plan_basic', A);
  const Bd = addMonths(A, 1);
  const inv = env.stripe.invoice({
    subscription: c.sub.id,
    priceId: PRICE.plan_basic,
    start: Bd,
    end: addMonths(Bd, 1),
    amount: 700,
  }) as unknown as Inv;
  return { ...c, Bd, inv };
}

// ---------------------------------------------------------------------------------------------
beforeAll(async () => {
  env = o1Env({ pool, restUrl: url, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY! });
  pdeps = { api: env.stripe, db: env.db, allowLive: false, now: () => env.clock };
  await env.syncPrices();
  await env.setSwitch(false);
});
afterEach(async () => {
  await env.setSwitch(false);
  await env.setClock(null);
  env.clock = new Date();
});
afterAll(async () => {
  await env.setSwitch(true);
  for (const r of created) {
    const { rows } = await pool.query(`select status from public.plan_change_requests where id = $1`, [r.id]);
    if (rows[0]?.status === 'open') await env.svc('withdraw_plan_change', [r.id, 'customer', r.userId, null]);
  }
  await env.setSwitch(false);
  await env.sql(`update public.jobs set status = 'cancelled', updated_at = now()
                  where status in ('queued', 'retry_scheduled')
                    and kind in ('billing_schedule_release', 'billing_plan_change_resolve', 'billing_plan_change_sweep')`);
  expect(await env.sql(`select * from public.reconcile_balances()`)).toEqual([]);
  expect(await env.sql(`select * from public.reconcile_lots()`)).toEqual([]);
  if (process.env.F14_EVIDENCE) writeFileSync(process.env.F14_EVIDENCE, JSON.stringify(observations, null, 2) + '\n');
  await pool.end();
});

// ---------------------------------------------------------------------------------------------
describe('case 1: F-14, hold (change_pending) → staff resolution → second invoice.paid', () => {
  it('F-14 characterisation (current behaviour, not a decision; F-14 open): the second delivery grants and extends paid_through while the row stays non-standard', async () => {
    const { s, inv, before } = await heldThenCleared('2036-01-03T09:00:00.000Z');
    const r = await env.send('invoice.paid', stored(inv.id));
    expect(r.status).toBe(200);
    const after = await snap(s.org.orgId, s.sub.id, inv.id);
    expect(after.payments).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending', status: 'paid' }]);
    expect(after.allowances.length).toBe(before.allowances.length + 1);
    expect(after.paid_through).not.toBe(before.paid_through);
    expect(after.payments[0].credits_granted).toBe(0);
    const flagged = await invariants(s.org.orgId, s.sub.id, [inv.id]);
    expect(flagged).toHaveLength(1); // the F-14 inconsistency, present today
    observe('case1_f14', { response: r.body, before, after, nonStandardOnlyPeriods: flagged });
  });
});

// ---------------------------------------------------------------------------------------------
describe('case 2: independent invoice.paid and invoice.payment_succeeded retries', () => {
  for (const order of [
    ['invoice.paid', 'invoice.payment_succeeded'],
    ['invoice.payment_succeeded', 'invoice.paid'],
  ] as const) {
    it(`regular renewal, ${order[0]} then ${order[1]}: one row, one grant, one paid_through extension`, async () => {
      const A = order[0] === 'invoice.paid' ? '2036-02-03T09:00:00.000Z' : '2036-02-05T09:00:00.000Z';
      const { s, inv } = await renewalOf('plan_starter', A);
      const before = await snap(s.org.orgId, s.sub.id, inv.id);
      const r1 = await env.send(order[0], stored(inv.id));
      const mid = await snap(s.org.orgId, s.sub.id, inv.id);
      const r2 = await env.send(order[1], stored(inv.id));
      const after = await snap(s.org.orgId, s.sub.id, inv.id);
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect(after.payments).toMatchObject([{ billing_class: 'regular', status: 'paid' }]);
      expect(after.allowances.length).toBe(before.allowances.length + 1);
      expect(after.allowances).toEqual(mid.allowances);
      expect(after.paid_through).toBe(mid.paid_through);
      expect(after.ledger).toBe(mid.ledger);
      expect(await invariants(s.org.orgId, s.sub.id, [inv.id])).toEqual([]);
    });
    it(`held renewal (change_pending), ${order[0]} then ${order[1]}: one non-standard row, no grant`, async () => {
      const A = order[0] === 'invoice.paid' ? '2036-02-07T09:00:00.000Z' : '2036-02-09T09:00:00.000Z';
      const { s, inv } = await renewalOf('plan_starter', A);
      fakeItem(s.sub.id).price = { id: PRICE.plan_basic };
      const before = await snap(s.org.orgId, s.sub.id, inv.id);
      const r1 = await env.send(order[0], stored(inv.id));
      const r2 = await env.send(order[1], stored(inv.id));
      const after = await snap(s.org.orgId, s.sub.id, inv.id);
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect(r2.body).toMatchObject({ outcome: 'processed' });
      expect(after.payments).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
      // No allowance is created (period 0 may expire on the way: it has ended).
      expect(after.allowances.map((a) => a.period_index)).toEqual(before.allowances.map((a) => a.period_index));
      expect(after.paid_through).toBe(before.paid_through);
      expect(await invariants(s.org.orgId, s.sub.id, [inv.id])).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('case 3: deliveries either side of the OD-5 24-hour boundary (change unaccepted)', () => {
  for (const [first, second] of [
    ['invoice.paid', 'invoice.payment_succeeded'],
    ['invoice.payment_succeeded', 'invoice.paid'],
  ] as const) {
    it(`${first} at boundary + 24 h − 1 ms is deferred; ${second} at + 24 h + 1 ms is recorded non-standard`, async () => {
      const A = first === 'invoice.paid' ? '2036-03-03T09:00:00.000Z' : '2036-03-05T09:00:00.000Z';
      const o = await openAtBoundary(A);
      await env.at(ms(o.Bd, W - 1));
      const r1 = await env.send(first, stored(o.inv.id));
      expect(r1.status).toBe(500);
      expect(await env.eventError(r1.eventId)).toBe(DEFERRED);
      expect(await env.payment(o.inv.id)).toEqual([]);
      await env.at(ms(o.Bd, W + 1));
      const r2 = await env.send(second, stored(o.inv.id));
      expect(r2.status).toBe(200);
      expect(await env.payment(o.inv.id)).toMatchObject([
        { billing_class: 'non_standard', reason: 'price_not_stored_product' },
      ]);
      expect(await reqStatus(o.requestId)).toBe('open');
      const after = await snap(o.org.orgId, o.sub.id, o.inv.id);
      expect(await invariants(o.org.orgId, o.sub.id, [o.inv.id])).toEqual([]);
      observe(`case3_${first}_first`, { first: r1.status, second: r2.body, after });
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('case 4: plan-change acceptance between the two deliveries (FR-10 investigation)', () => {
  for (const [first, second] of [
    ['invoice.paid', 'invoice.payment_succeeded'],
    ['invoice.payment_succeeded', 'invoice.paid'],
  ] as const) {
    it(`[observation] ${first} after the window (non-standard), acceptance, then ${second}: outcome recorded`, async () => {
      const A = first === 'invoice.paid' ? '2036-04-03T09:00:00.000Z' : '2036-04-05T09:00:00.000Z';
      const o = await openAtBoundary(A);
      await env.at(ms(o.Bd, W - 1));
      expect((await env.send(first, stored(o.inv.id))).status).toBe(500); // deferred in the window
      await env.at(ms(o.Bd, W + 1));
      expect((await env.send(first, stored(o.inv.id))).status).toBe(200); // Stripe's retry of `first`
      const recorded = await snap(o.org.orgId, o.sub.id, o.inv.id);
      expect(recorded.payments).toMatchObject([{ billing_class: 'non_standard', reason: 'price_not_stored_product' }]);
      // Stripe now advances the subscription onto the scheduled phase; its update event is observed.
      await env.at(ms(o.Bd, W + 60_000));
      const sub = env.stripe.renew(o.sub.id);
      const upd = await env.send('customer.subscription.updated', sub as unknown as Inv);
      const status = await reqStatus(o.requestId);
      const accepted = await snap(o.org.orgId, o.sub.id, o.inv.id);
      // The other event type's retry, after acceptance.
      await env.at(ms(o.Bd, W + 120_000));
      const r = await env.send(second, stored(o.inv.id));
      const after = await snap(o.org.orgId, o.sub.id, o.inv.id);
      // Asserted under every outcome: one row, invariants.
      expect(after.payments).toHaveLength(1);
      const flagged = await invariants(o.org.orgId, o.sub.id, [o.inv.id]);
      observe(`case4_${first}_first`, {
        updateResponse: upd.body,
        requestStatusAfterUpdate: status,
        secondResponse: { status: r.status, body: r.body },
        recorded,
        accepted,
        after,
        grantedOnSecondDelivery: after.allowances.length - accepted.allowances.length,
        paidThroughMoved: after.paid_through !== accepted.paid_through,
        nonStandardOnlyPeriods: flagged,
      });
    });
  }

  it('[observation] control: the sweep stalls the request first, so acceptance cannot follow', async () => {
    const o = await openAtBoundary('2036-04-07T09:00:00.000Z');
    await env.at(ms(o.Bd, W + 1));
    expect((await env.send('invoice.paid', stored(o.inv.id))).status).toBe(200);
    await env.at(ms(o.Bd, W + 1000));
    await env.svc('sweep_plan_changes', [null]);
    expect(await reqStatus(o.requestId)).toBe('stalled');
    const sub = env.stripe.renew(o.sub.id);
    const upd = await env.send('customer.subscription.updated', sub as unknown as Inv);
    const r = await env.send('invoice.payment_succeeded', stored(o.inv.id));
    const after = await snap(o.org.orgId, o.sub.id, o.inv.id);
    expect(after.payments).toHaveLength(1);
    const flagged = await invariants(o.org.orgId, o.sub.id, [o.inv.id]);
    observe('case4_control_stalled', {
      updateResponse: upd.body,
      requestStatus: await reqStatus(o.requestId),
      secondResponse: { status: r.status, body: r.body },
      after,
      nonStandardOnlyPeriods: flagged,
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe('case 5: duplicate delivery and reversed ordering', () => {
  it('F-14 sequence: the same event id re-delivered, then a third delivery: no second grant', async () => {
    const { s, inv } = await heldThenCleared('2036-05-03T09:00:00.000Z');
    const r = await env.send('invoice.paid', stored(inv.id));
    const once = await snap(s.org.orgId, s.sub.id, inv.id);
    const dup = await env.send('invoice.paid', stored(inv.id), { eventId: r.eventId });
    expect(dup.status).toBe(200);
    const third = await env.send('invoice.payment_succeeded', stored(inv.id));
    expect(third.status).toBe(200);
    const after = await snap(s.org.orgId, s.sub.id, inv.id);
    expect(after.allowances).toEqual(once.allowances);
    expect(after.paid_through).toBe(once.paid_through);
    expect(after.ledger).toBe(once.ledger);
    await invariants(s.org.orgId, s.sub.id, [inv.id]);
    observe('case5_duplicate', { duplicate: dup.body, third: third.body });
  });

  it('F-14 sequence, reversed types: invoice.payment_succeeded holds, invoice.paid after resolution', async () => {
    const { s, inv } = await renewalOf('plan_starter', '2036-05-05T09:00:00.000Z');
    const item = fakeItem(s.sub.id);
    item.price = { id: PRICE.plan_basic };
    expect((await env.send('invoice.payment_succeeded', stored(inv.id))).status).toBe(200);
    const before = await snap(s.org.orgId, s.sub.id, inv.id);
    item.price = { id: PRICE.plan_starter };
    const staff = await env.createUser();
    await makePlatformAdmin(staff.userId);
    for (const ch of await env.sql<{ id: string }>(
      `select c.id from public.subscription_changes c join public.subscriptions s on s.id = c.subscription_id
        where s.stripe_subscription_id = $1`,
      [s.sub.id],
    )) {
      await adminImpl('resolve_subscription_change', [ch.id, staff.userId, 'stripe_reverted', 'Reverted in Stripe']);
    }
    const r = await env.send('invoice.paid', stored(inv.id));
    const after = await snap(s.org.orgId, s.sub.id, inv.id);
    expect(after.payments).toHaveLength(1);
    const flagged = await invariants(s.org.orgId, s.sub.id, [inv.id]);
    observe('case5_reversed', {
      response: r.body,
      before,
      after,
      granted: after.allowances.length - before.allowances.length,
      nonStandardOnlyPeriods: flagged,
    });
  });

  it('a regular paid invoice followed by a late invoice.payment_failed changes nothing', async () => {
    const { s, inv } = await renewalOf('plan_starter', '2036-05-07T09:00:00.000Z');
    expect((await env.send('invoice.paid', stored(inv.id))).status).toBe(200);
    const once = await snap(s.org.orgId, s.sub.id, inv.id);
    const late = await env.send('invoice.payment_failed', stored(inv.id));
    expect(late.status).toBe(200);
    expect(late.body).toMatchObject({ outcome: 'processed' });
    expect(await snap(s.org.orgId, s.sub.id, inv.id)).toEqual(once);
    expect(await invariants(s.org.orgId, s.sub.id, [inv.id])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('case 6: refund and dispute after the sequences', () => {
  async function f14Done(A: string) {
    const x = await heldThenCleared(A);
    expect((await env.send('invoice.paid', stored(x.inv.id))).status).toBe(200);
    return x;
  }
  async function fr10Done(A: string) {
    const o = await openAtBoundary(A);
    await env.at(ms(o.Bd, W + 1));
    await env.send('invoice.paid', stored(o.inv.id));
    await env.at(ms(o.Bd, W + 60_000));
    await env.send('customer.subscription.updated', env.stripe.renew(o.sub.id) as unknown as Inv);
    await env.at(ms(o.Bd, W + 120_000));
    await env.send('invoice.payment_succeeded', stored(o.inv.id));
    return { s: { org: o.org, sub: o.sub, customer: o.customer }, inv: o.inv };
  }
  async function regularDone(A: string) {
    const { s, inv } = await renewalOf('plan_starter', A);
    await env.send('invoice.paid', stored(inv.id));
    return { s, inv };
  }

  const SEQ = [
    ['regular (reference)', regularDone, '2036-06-03T09:00:00.000Z', '2036-06-05T09:00:00.000Z'],
    ['F-14', f14Done, '2036-06-07T09:00:00.000Z', '2036-06-09T09:00:00.000Z'],
    ['FR-10 variant', fr10Done, '2036-06-11T09:00:00.000Z', '2036-06-13T09:00:00.000Z'],
  ] as const;

  for (const [label, done, refundAt, disputeAt] of SEQ) {
    it(`[observation] ${label}: full refund of the invoice`, async () => {
      const { s, inv } = await done(refundAt);
      const before = await snap(s.org.orgId, s.sub.id, inv.id);
      const ch = env.stripe.charge({
        paymentIntent: piOf(stored(inv.id)),
        amountRefunded: Number(stored(inv.id).total),
        customer: s.customer,
      });
      const r = await env.send('charge.refunded', ch as unknown as Inv);
      expect(r.status).toBe(200);
      const after = await snap(s.org.orgId, s.sub.id, inv.id);
      const flagged = await invariants(s.org.orgId, s.sub.id, [inv.id]);
      observe(`case6_refund_${label}`, { response: r.body, before, after, nonStandardOnlyPeriods: flagged });
    });

    it(`[observation] ${label}: dispute opened, then lost`, async () => {
      const { s, inv } = await done(disputeAt);
      const before = await snap(s.org.orgId, s.sub.id, inv.id);
      const ch = env.stripe.charge({ paymentIntent: piOf(stored(inv.id)), amountRefunded: 0, customer: s.customer });
      const d = env.stripe.dispute({ paymentIntent: piOf(stored(inv.id)), charge: ch.id, status: 'needs_response' });
      const opened = await env.send('charge.dispute.created', d as unknown as Inv);
      expect(opened.status).toBe(200);
      const held = await snap(s.org.orgId, s.sub.id, inv.id);
      (env.stripe.disputes.get(d.id) as Record<string, unknown>).status = 'lost';
      const closed = await env.send('charge.dispute.closed', d as unknown as Inv);
      expect(closed.status).toBe(200);
      const after = await snap(s.org.orgId, s.sub.id, inv.id);
      const flagged = await invariants(s.org.orgId, s.sub.id, [inv.id]);
      observe(`case6_dispute_${label}`, {
        opened: opened.body,
        closed: closed.body,
        before,
        held,
        after,
        nonStandardOnlyPeriods: flagged,
      });
    });
  }
});

// Case 7 (invariants) runs inside every case above through `invariants()`; snapshots for the record:
export type { Snap };
