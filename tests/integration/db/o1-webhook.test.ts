/**
 * Stage 7.4b Option O-1, migration 3860 (spec revision 6, §8, §12, §13 O-T7, O-T8, O-T12, O-T13,
 * O-T15, §12.5; Appendix A): webhook-level tests through the real handler against the local
 * database, its PostgREST and the in-memory Stripe. Every PostgREST request is traced. Synthetic
 * data only; no real Stripe call. The `plan_changes` switch is turned on per test inside the local
 * database only and off again afterwards.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyReconcileBatch, DEFERRAL_WINDOW_MS } from '@/lib/payments/webhook';
import { LEGACY_CONFIRMATION_VERSION, requestPlanChange, type PlanChangeDeps } from '@/lib/payments/plan-changes';
import { lineFaultPager, rid } from '../../support/fake-stripe';
import { PRICE, addMonths, hour, ms, o1Env, type Key, type O1Env } from '../../support/o1-env';
import { pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');

let env: O1Env;
let pdeps: PlanChangeDeps;
const created: { id: string; userId: string }[] = [];

const B = 'rpc/begin_stripe_event';
const ORG = 'rpc/org_for_stripe_customer';
const C1 = 'rpc/subscription_observation_context';
const OBS = 'rpc/observe_subscription';
const PAID = 'rpc/record_subscription_invoice_paid';
const FAILED = 'rpc/record_subscription_invoice_failed';
const LINK = 'rpc/link_payment_charge';
const JOB = 'rpc/enqueue_job';
const FIN = 'rpc/finish_stripe_event';
/** Never requested over HTTP under O-1 (O-T7). */
const GONE = [
  'rpc/invoice_classification_context',
  'rpc/record_invoice_paid',
  'rpc/record_invoice_non_standard',
  'rpc/record_payment_failed',
  'rpc/product_for_stripe_price',
];
const noOldPath = (trace: string[]) => {
  for (const g of GONE) expect(trace, g).not.toContain(g);
};

async function openChange(from: Key, to: Key, anchor: string) {
  const s = await env.started(from, anchor);
  await env.at(hour(anchor, 24));
  const r = await requestPlanChange(pdeps, {
    organisationId: s.org.orgId,
    actorId: s.org.userId,
    targetKey: to,
    legacyConfirmationVersion: from === 'plan_annual' || from === 'plan_monthly' ? LEGACY_CONFIRMATION_VERSION : null,
    idempotencyKey: randomUUID(),
  });
  expect(r.status).toBe('open');
  created.push({ id: r.request_id!, userId: s.org.userId });
  return { ...s, r };
}
const reqStatus = async (id: string) =>
  (await env.one<{ status: string }>(`select status from public.plan_change_requests where id = $1`, [id])).status;

beforeAll(async () => {
  env = o1Env({ pool, restUrl: url, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY! });
  pdeps = { api: env.stripe, db: env.db, allowLive: false, now: () => env.clock };
  await env.syncPrices();
});
beforeEach(async () => {
  await env.setSwitch(true);
});
afterEach(async () => {
  await env.setSwitch(false);
  await env.setClock(null);
  env.clock = new Date();
  env.stripe.linePagers.clear();
  env.stripe.lineListErrorOnPage = null;
  env.stripe.embeddedLineLimit = 10;
});
afterAll(async () => {
  await pool.query(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
  for (const r of created) {
    const { rows } = await pool.query(`select status from public.plan_change_requests where id = $1`, [r.id]);
    if (rows[0]?.status === 'open') await env.svc('withdraw_plan_change', [r.id, 'customer', r.userId, null]);
  }
  await pool.query(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
  await env.sql(`update public.jobs set status = 'cancelled', updated_at = now()
                  where status in ('queued', 'retry_scheduled')
                    and kind in ('billing_schedule_release', 'billing_plan_change_resolve', 'billing_plan_change_sweep')`);
  const rb = await env.sql(`select * from public.reconcile_balances()`);
  const rl = await env.sql(`select * from public.reconcile_lots()`);
  expect(rb).toEqual([]); // O-T15
  expect(rl).toEqual([]);
  await pool.end();
});

// ---------------------------------------------------------------------------
describe('O-T7 request traces (O1-D11; Appendix A)', () => {
  it('regular invoice.paid, first sight and renewal: exactly 8 requests; no old-path request', async () => {
    const A = '2031-01-03T09:00:00.000Z';
    await env.at(hour(A));
    const c = await env.customerWith('plan_basic', A);
    const first = env.stripe.invoice({
      subscription: c.sub.id,
      priceId: PRICE.plan_basic,
      start: A,
      end: c.end,
      amount: 700,
      billingReason: 'subscription_create',
    });
    const f = await env.send('invoice.paid', first);
    expect(f.body).toMatchObject({ outcome: 'processed' });
    expect(f.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, JOB, FIN]);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(c.sub.id, 'plan_basic');
    const r = await env.send('invoice.paid', inv);
    expect(r.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, JOB, FIN]);
    expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'regular', status: 'paid', key: 'plan_basic' }]);
    noOldPath([...f.trace, ...r.trace]);
  });

  it('regular without e-mail (other billing reason): 7', async () => {
    const A = '2031-01-05T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    (env.stripe.invoices.get(inv.id) as Record<string, unknown>).billing_reason = 'manual';
    const r = await env.send('invoice.paid', inv);
    expect(r.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, FIN]);
  });

  it('invoice.payment_failed: exactly 7', async () => {
    const A = '2031-01-07T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    (env.stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'open';
    const r = await env.send('invoice.payment_failed', inv);
    expect(r.body).toMatchObject({ outcome: 'processed' });
    expect(r.trace).toEqual([B, ORG, C1, OBS, FAILED, JOB, FIN]);
    noOldPath(r.trace);
    expect(await env.payment(inv.id)).toMatchObject([
      { billing_class: 'regular', status: 'failed', key: 'plan_starter' },
    ]);
  });

  it('non-standard first recording (with the handler alert): 8; duplicate: 7; no product_for_stripe_price over HTTP', async () => {
    const A = '2031-01-09T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const start = addMonths(A, 1);
    const inv = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start,
      end: addMonths(start, 1),
      amount: 300,
      lines: [
        { priceId: PRICE.plan_starter, start, end: addMonths(start, 1), amount: -200, proration: true },
        { priceId: PRICE.plan_basic, start, end: addMonths(start, 1), amount: 500, proration: true },
      ],
    });
    const r = await env.send('invoice.paid', inv);
    expect(r.body).toMatchObject({ outcome: 'needs_review' });
    expect(r.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, JOB, FIN]);
    expect(await env.eventError(r.eventId)).toBe('non-standard subscription invoice: proration');
    const d = await env.send('invoice.payment_succeeded', inv);
    expect(d.body).toMatchObject({ outcome: 'processed' });
    expect(d.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, FIN]);
    expect(await env.eventError(d.eventId)).toBe('invoice already recorded');
    noOldPath([...r.trace, ...d.trace]);
    // Billed product = the first non-negative line priced at one of our plans (app.billed_product_key).
    expect(await env.payment(inv.id)).toMatchObject([
      { billing_class: 'non_standard', reason: 'proration', key: 'plan_basic' },
    ]);
  });

  it('deferred: 6 (the new function aborts); the stored error text is unchanged', async () => {
    const A = '2031-01-11T09:00:00.000Z';
    const { sub } = await openChange('plan_starter', 'plan_basic', A);
    const Bd = addMonths(A, 1);
    await env.at(ms(Bd, DEFERRAL_WINDOW_MS - 1));
    const inv = env.stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_basic,
      start: Bd,
      end: addMonths(Bd, 1),
      amount: 700,
    });
    const r = await env.send('invoice.paid', inv);
    expect(r.status).toBe(500);
    expect(r.trace).toEqual([B, ORG, C1, OBS, PAID, FIN]);
    expect(await env.eventError(r.eventId)).toBe(
      'PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted',
    );
  });

  it('optional: TERMS_CHANGED observation alert +1 on both paths (the paid invoice is then non-standard)', async () => {
    // The 7.4a alert is raised once per recorded change, so each path gets its own subscription.
    const changed = async (A: string) => {
      const s = await env.started('plan_starter', A);
      await env.at(hour(A, 48));
      // Stripe reports another price without any request: a 7.4a change, held for review.
      const item = (env.stripe.subscriptions.get(s.sub.id) as { items: { data: { price: { id: string } }[] } }).items
        .data[0];
      item.price = { id: PRICE.plan_basic };
      return s;
    };
    const A = '2031-01-13T09:00:00.000Z';
    const s = await changed(A);
    const inv = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: s.end,
      amount: 500,
      id: rid('in'),
    });
    const p = await env.send('invoice.paid', inv);
    expect(p.trace).toEqual([B, ORG, C1, OBS, JOB, PAID, LINK, JOB, FIN]);
    expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
    // A second event on the same change raises no second alert (one review per change, 7.4a).
    const f = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: s.end,
      amount: 500,
      status: 'open',
    });
    const fr = await env.send('invoice.payment_failed', f);
    expect(fr.trace).toEqual([B, ORG, C1, OBS, FAILED, JOB, FIN]);
    // The failed path with the alert: 8.
    const A2 = '2031-01-14T09:00:00.000Z';
    const s2 = await changed(A2);
    const f2 = env.stripe.invoice({
      subscription: s2.sub.id,
      priceId: PRICE.plan_starter,
      start: A2,
      end: s2.end,
      amount: 500,
      status: 'open',
    });
    const fr2 = await env.send('invoice.payment_failed', f2);
    expect(fr2.trace).toEqual([B, ORG, C1, OBS, JOB, FAILED, JOB, FIN]);
  });

  it('optional: subscription_ended and cancellation_scheduled +1 each', async () => {
    const A = '2031-01-15T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    const sub = env.stripe.subscriptions.get(s.sub.id) as Record<string, unknown>;
    sub.cancel_at_period_end = true;
    const again = await env.send('invoice.payment_succeeded', s.first);
    expect(again.trace).toEqual([B, ORG, C1, OBS, JOB, PAID, LINK, JOB, FIN]);
    sub.cancel_at_period_end = false;
    sub.status = 'canceled';
    const ended = await env.send('invoice.payment_succeeded', s.first);
    expect(ended.trace).toEqual([B, ORG, C1, OBS, JOB, PAID, LINK, JOB, FIN]);
  });

  it('optional: withdraw_plan_change +1 and its release job +1', async () => {
    const A = '2031-01-17T09:00:00.000Z';
    const { sub, r, first } = await openChange('plan_starter', 'plan_basic', A);
    env.stripe.detachSchedule(env.stripe.schedules.get(r.schedule_id!)!, 'released');
    await env.at(hour(A, 30));
    const res = await env.send('invoice.payment_succeeded', first);
    expect(res.trace).toEqual([B, ORG, C1, OBS, 'rpc/withdraw_plan_change', JOB, PAID, LINK, JOB, FIN]);
    expect(await reqStatus(r.request_id!)).not.toBe('open');
    expect(sub.id).toBeTruthy();
  });

  it('a duplicate live subscription: 6 (unchanged by O-1)', async () => {
    const A = '2031-01-19T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    const second = env.stripe.subscription({
      customer: s.customer,
      org: s.org.orgId,
      priceId: PRICE.plan_starter,
      anchor: A,
      periodEnd: s.end,
    });
    const inv = env.stripe.invoice({
      subscription: second.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: s.end,
      amount: 500,
    });
    const r = await env.send('invoice.paid', inv);
    expect(r.body).toMatchObject({ outcome: 'needs_review' });
    expect(r.trace).toEqual([B, ORG, C1, JOB, JOB, FIN]);
  });

  it('reconciliation (reported): regular 6, non-standard first 7, duplicate 5', async () => {
    const A = '2031-01-21T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    env.takeTrace();
    await applyReconcileBatch(env.deps, [], [inv.id]);
    expect(env.takeTrace()).toEqual([ORG, C1, OBS, PAID, LINK, JOB]);
    const ns = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: addMonths(A, 1),
      end: addMonths(A, 2),
      amount: 999,
    });
    await applyReconcileBatch(env.deps, [], [ns.id]);
    expect(env.takeTrace()).toEqual([ORG, C1, OBS, PAID, LINK, 'rpc/record_billing_review', JOB]);
    await applyReconcileBatch(env.deps, [], [ns.id]);
    expect(env.takeTrace()).toEqual([ORG, C1, OBS, PAID, LINK]);
  });

  it('an invoice with has_more adds Stripe line calls only, never a PostgREST request', async () => {
    const A = '2031-01-23T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const start = addMonths(A, 1);
    const lines = Array.from({ length: 25 }, (_, i) => ({
      priceId: i === 0 ? PRICE.plan_starter : `price_o1_misc_${i}`,
      start,
      end: addMonths(start, 1),
      amount: i === 0 ? 500 : 0,
    }));
    const inv = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start,
      end: addMonths(start, 1),
      amount: 500,
      lines,
    });
    env.stripe.lineListCalls = [];
    const r = await env.send('invoice.paid', inv);
    expect(r.trace).toEqual([B, ORG, C1, OBS, PAID, LINK, JOB, FIN]);
    expect(env.stripe.lineListCalls).toHaveLength(1);
    expect(await env.payment(inv.id)).toMatchObject([
      { billing_class: 'non_standard', reason: 'multiple_or_missing_lines' },
    ]);
  });
});

// ---------------------------------------------------------------------------
describe('O-T8 deferral boundary (U-1 included), paid and failed', () => {
  async function awaiting(A: string, periodOffsetMs: number, now: (b: string) => string, failed = false) {
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    const Bd = addMonths(A, 1);
    await env.at(now(Bd));
    const start = ms(Bd, periodOffsetMs);
    const inv = env.stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_basic,
      start,
      end: addMonths(start, 1),
      amount: 700,
      status: failed ? 'open' : 'paid',
    });
    const res = await env.send(failed ? 'invoice.payment_failed' : 'invoice.paid', inv);
    return { res, inv, r };
  }
  const W = DEFERRAL_WINDOW_MS;
  const TEXT = 'PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted';

  for (const failed of [false, true]) {
    const kind = failed ? 'failed' : 'paid';
    it(`${kind}: boundary + 24 h − 1 ms → 500, exact text, nothing written, the new function traced`, async () => {
      const { res, inv, r } = await awaiting(
        `2031-02-0${failed ? 3 : 1}T09:00:00.000Z`,
        0,
        (b) => ms(b, W - 1),
        failed,
      );
      expect(res.status).toBe(500);
      expect(await env.eventError(res.eventId)).toBe(TEXT);
      expect(await env.payment(inv.id)).toEqual([]);
      expect(await reqStatus(r.request_id!)).toBe('open');
      expect(res.trace).toContain(failed ? FAILED : PAID);
      noOldPath(res.trace);
    });
    it(`${kind}: boundary + 24 h and + 24 h + 1 s → processed`, async () => {
      for (const [i, off] of [W, W + 1000].entries()) {
        const { res, inv } = await awaiting(
          `2031-02-${failed ? 1 : 0}${5 + i}T09:00:00.000Z`,
          0,
          (b) => ms(b, off),
          failed,
        );
        expect(res.status).toBe(200);
        expect(await env.payment(inv.id)).toHaveLength(1);
      }
    });
    it(`${kind}: period at boundary − 1 s inside the window → not deferred; at boundary + 1 s → deferred`, async () => {
      const before = await awaiting(`2031-02-2${failed ? 3 : 1}T09:00:00.000Z`, -1000, (b) => hour(b), failed);
      expect(before.res.status).toBe(200);
      const after = await awaiting(`2031-02-2${failed ? 7 : 5}T09:00:00.000Z`, 1000, (b) => hour(b), failed);
      expect(after.res.status).toBe(500);
      expect(await env.eventError(after.res.eventId)).toBe(TEXT);
    });
  }

  it('an effective_at with sub-millisecond digits is truncated to milliseconds (§5.3)', async () => {
    const A = '2031-03-01T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    const Bd = addMonths(A, 1);
    await env.at(hour(Bd));
    const other = await openChange('plan_starter', 'plan_basic', '2031-03-03T09:00:00.000Z');
    await env.at(hour(Bd));
    // A copy of a real request, re-pointed at `s` with effective_at = boundary + 0.4 ms, inside a
    // transaction that is rolled back: the request table forbids changing effective_at.
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(
        `insert into public.plan_change_requests
         select (jsonb_populate_record(null::public.plan_change_requests,
                   to_jsonb(r) || jsonb_build_object('id', gen_random_uuid(), 'organisation_id', s.organisation_id,
                     'subscription_id', s.id, 'stripe_subscription_id', s.stripe_subscription_id,
                     'stripe_schedule_id', 'sub_sched_' || gen_random_uuid()::text, 'idempotency_key', gen_random_uuid()::text,
                     'effective_at', $3::timestamptz + interval '0.4 milliseconds',
                     'cutoff_at', $3::timestamptz + interval '0.4 milliseconds' - interval '1 hour'))).*
           from public.plan_change_requests r, public.subscriptions s
          where r.id = $1 and s.stripe_subscription_id = $2`,
        [other.r.request_id, s.sub.id, Bd],
      );
      const lines = JSON.stringify([
        { price: PRICE.plan_basic, start: Bd, end: addMonths(Bd, 1), proration: false, amount: 700 },
      ]);
      const inv = JSON.stringify({
        currency: 'GBP',
        total: 700,
        period_start: Bd,
        period_end: addMonths(Bd, 1),
        lines_complete: true,
      });
      const e = (await c
        .query(`select app.subscription_invoice_context($1, $2, $3::jsonb, $4::jsonb)`, [
          s.org.orgId,
          s.sub.id,
          lines,
          inv,
        ])
        .catch((x) => x)) as Error;
      // Truncated: boundary (B + 0.4 ms → B) <= period start B, so deferred. Untruncated it would not be.
      expect(e.message).toBe(TEXT);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

// ---------------------------------------------------------------------------
describe('O-T12 idempotency, duplicates and reconciliation (3860 side; O-T6 compares with 3850)', () => {
  it('invoice.paid then invoice.payment_succeeded; the same event twice; one payment, one allowance', async () => {
    const A = '2031-04-01T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    const a = await env.send('invoice.paid', inv);
    const b = await env.send('invoice.payment_succeeded', inv);
    const ev = env.stripe.delivery('invoice.paid', inv, { eventId: a.eventId });
    const c = await env.handler(ev.payload, ev.signature, env.deps);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(c.body).toMatchObject({ duplicate: true });
    expect(await env.payment(inv.id)).toHaveLength(1);
    const alloc = await env.sql(
      `select count(*)::int as n from public.subscription_allowances where organisation_id = $1`,
      [s.org.orgId],
    );
    expect(alloc).toEqual([{ n: 2 }]);
  });

  it('reconciliation replay of a regular and a non-standard invoice; no second review', async () => {
    const A = '2031-04-03T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const ns = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: addMonths(A, 1),
      end: addMonths(A, 2),
      amount: 999,
    });
    const r1 = await env.send('invoice.paid', ns);
    expect(r1.body).toMatchObject({ outcome: 'needs_review' });
    const out = await applyReconcileBatch(env.deps, [], [ns.id, s.first.id]);
    expect(out).toEqual({ checked: 2, applied: 2, failed: 0, review: 0 });
    // One review alert in all: the first recording's; the replay raises none (§12.3, O-T12).
    const reviews = await env.sql(
      `select count(*)::int as n from public.jobs
        where payload->>'template' = 'billing_review_alert' and payload->>'object' = $1`,
      [ns.id],
    );
    expect(reviews[0]).toEqual({ n: 1 });
    expect(await env.payment(ns.id)).toHaveLength(1);
  });

  it('F-13 pinned (characterisation): failed then paid regular keeps the failed row (period null, its product)', async () => {
    const A = '2031-04-05T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    (env.stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'open';
    await env.send('invoice.payment_failed', inv);
    (env.stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'paid';
    await env.send('invoice.paid', inv);
    const p = await env.payment(inv.id);
    expect(p).toMatchObject([
      { billing_class: 'regular', status: 'paid', key: 'plan_starter', period_start: null, period_end: null },
    ]);
  });

  // FR-Q5 (2026-12-18): this test was titled "F-14 pinned", but it never ran the hold → resolution
  // → second-delivery sequence. Retitled to what it checks; the real F-14 sequence runs in CI in
  // tests/integration/db/f14-targeted.test.ts (case 1).
  it('regular invoice.paid of a renewal records exactly one payment row (not F-14; see f14-targeted.test.ts)', async () => {
    const A = '2031-04-07T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(s.sub.id, 'plan_starter');
    const held = await env.send('invoice.paid', inv, {});
    expect(held.status).toBe(200);
    // The hold-then-clear sequence is in f14-targeted.test.ts (CI) and in O-T6 (3850 and 3860).
    expect(await env.payment(inv.id)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
describe('O-T13 historical terms', () => {
  it('an old-period invoice after acceptance uses the old terms; at the boundary the new ones', async () => {
    const A = '2031-05-01T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await env.at(hour(addMonths(A, 1)));
    const { inv } = env.renewal(sub.id, 'plan_basic');
    expect((await env.send('invoice.paid', inv)).body).toMatchObject({ outcome: 'processed' });
    expect(await reqStatus(r.request_id!)).toBe('applied');
    expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'regular', key: 'plan_basic' }]);
    const old = env.stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: addMonths(A, 1),
      amount: 500,
      billingReason: 'manual',
    });
    expect((await env.send('invoice.paid', old)).body).toMatchObject({ outcome: 'processed' });
    expect(await env.payment(old.id)).toMatchObject([{ billing_class: 'regular', key: 'plan_starter' }]);
  });

  it('a period before the first terms row uses the first row; first sight uses the initial row', async () => {
    const A = '2031-05-03T09:00:00.000Z';
    const s = await env.started('plan_starter', A);
    const early = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: addMonths(A, -1),
      end: A,
      amount: 500,
      billingReason: 'manual',
    });
    expect((await env.send('invoice.paid', early)).body).toMatchObject({ outcome: 'processed' });
    expect(await env.payment(early.id)).toMatchObject([{ billing_class: 'regular', key: 'plan_starter' }]);
    const t = await env.sql<{ source: string }>(
      `select t.source from public.subscription_terms t join public.subscriptions s on s.id = t.subscription_id
        where s.stripe_subscription_id = $1`,
      [s.sub.id],
    );
    expect(t).toEqual([{ source: 'initial' }]);
  });
});

// ---------------------------------------------------------------------------
describe('§12.5 line completion end to end (P-1 to P-5, guards, bound)', () => {
  async function longInvoice(A: string, n: number, opts: { firstOwn?: boolean } = {}) {
    const s = await env.started('plan_starter', A);
    await env.at(hour(addMonths(A, 1)));
    const start = addMonths(A, 1);
    const lines = Array.from({ length: n }, (_, i) => ({
      priceId: i === 0 && opts.firstOwn !== false ? PRICE.plan_starter : i === 1 ? PRICE.plan_basic : `price_o1_x${i}`,
      start: i === 0 ? start : ms(start, i * 1000),
      end: addMonths(start, 1),
      amount: i === 0 ? 500 : 1,
    }));
    const inv = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start,
      end: addMonths(start, 1),
      amount: 500 + n - 1,
      lines,
    });
    const all = (env.stripe.invoices.get(inv.id) as { lines: { data: { id: string }[] } }).lines.data;
    return { s, inv, all, start };
  }

  it('complete listing (P-3): every line obtained; recorded non-standard with the billed product from all lines', async () => {
    env.stripe.embeddedLineLimit = 2;
    const { inv } = await longInvoice('2031-06-01T09:00:00.000Z', 5, { firstOwn: false });
    const r = await env.send('invoice.paid', inv);
    expect(r.status).toBe(200);
    expect(await env.payment(inv.id)).toMatchObject([
      { billing_class: 'non_standard', reason: 'multiple_or_missing_lines', key: 'plan_basic' },
    ]);
  });

  for (const [mode, label] of [
    ['short', 'P-1'],
    ['equal', 'P-2'],
    ['empty_page', 'P-4 / guard (c)'],
    ['inconsistent', 'P-5'],
    ['repeat_page', 'guard (d)/(e)'],
    ['repeat_id', 'guard (e)'],
    ['oversized', 'guard (f)'],
    ['endless', 'page bound (b)'],
  ] as const) {
    it(`${label} (${mode}): incomplete → recorded non-standard, never regular, no grant`, async () => {
      env.stripe.embeddedLineLimit = 3;
      const { inv, all, s } = await longInvoice(
        `2031-06-${String(3 + 2 * ['short', 'equal', 'empty_page', 'inconsistent', 'repeat_page', 'repeat_id', 'oversized', 'endless'].indexOf(mode)).padStart(2, '0')}T09:00:00.000Z`,
        mode === 'oversized' ? 150 : 120,
      );
      env.stripe.linePagers.set(inv.id, lineFaultPager(mode, all, 3));
      const before = await env.sql(
        `select count(*)::int as n from public.subscription_allowances where organisation_id = $1`,
        [s.org.orgId],
      );
      const r = await env.send('invoice.paid', inv);
      expect(r.status).toBe(200);
      expect(await env.payment(inv.id)).toMatchObject([
        { billing_class: 'non_standard', reason: 'multiple_or_missing_lines' },
      ]);
      expect(
        await env.sql(`select count(*)::int as n from public.subscription_allowances where organisation_id = $1`, [
          s.org.orgId,
        ]),
      ).toEqual(before);
      expect(env.stripe.lineListCalls.length).toBeLessThanOrEqual(10 + 50);
    });
  }
});
