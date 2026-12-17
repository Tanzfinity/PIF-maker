/**
 * Stage 7.2 (docs/reviews/milestone-7-stage-2-specification.md §8): subscription credit rollover and
 * signup credits, T1-T14. LOCAL stack only, synthetic data only. Every database is a throwaway clone
 * of m7_base (migration 3000) with 3100, 3200 and 3300 applied by the Supabase CLI. The switches
 * `credit_rollover` and `signup_credits` are turned on and off ONLY inside these test databases, with
 * direct SQL (there is no setter function); the repository and the local database keep them off.
 *
 * T12 (existing suites) and the rerun of the 7.1 LOT_DRIFT cases P-LD1 to P-LD7 on this schema
 * (M7_WITH_72=1 tests/migration/rev3-triggers.test.ts) run separately; see the Stage 7.2 report.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  createDb,
  dropDb,
  functionDefs,
  HOUR,
  MIGRATION_3100,
  MIGRATION_3200,
  MIGRATION_3300,
  migration3100,
  plusMs,
  readRepo,
  rollback3300,
  stage72Files,
  type Db,
} from './harness';
import { buildAtoG } from './fixtures';
import { postconditionsHold, saveEvidence } from './checks';

const keep = process.env.M7_KEEP === '1';
const results: Record<string, unknown> = {};
type User = { userId: string; orgId: string };
type PgError = { code?: string; message: string };

async function failure(p: Promise<unknown>): Promise<PgError> {
  try {
    await p;
  } catch (e) {
    return e as PgError;
  }
  throw new Error('the call succeeded but was expected to fail');
}

// ---------------------------------------------------------------------------
// Helpers (test databases only)
// ---------------------------------------------------------------------------
async function stage72Db(name: string) {
  const db = await createDb(name);
  await db.setGenerationEnabled(true);
  const r = await applyWithCli(db, await stage72Files());
  if (r.code !== 0) console.log(r.output);
  expect(r.code).toBe(0);
  // Fixture products, test databases only: Professional (20 per period) and a downgrade target (3).
  await db.sql(
    `insert into public.credit_products (key, kind, credits, amount_minor, currency, interval)
     values ('plan_m7_pro', 'subscription', 20, 1000, 'GBP', 'month'),
            ('plan_m7_lite', 'subscription', 3, 100, 'GBP', 'month')
     on conflict (key) do nothing`,
  );
  return db;
}

const setFlag = (db: Db, key: 'credit_rollover' | 'signup_credits', on: boolean) =>
  db.sql(`update app.feature_flags set enabled = $2 where key = $1`, [key, on]);

const confirmEmail = (db: Db, userId: string) =>
  db.sql(`update auth.users set email_confirmed_at = app.now() where id = $1`, [userId]);

/** Sets the test clock to a timestamp read in SQL (microsecond precision) plus `us` microseconds. */
const clockAt = (db: Db, tsSql: string, us = 0) =>
  db.sql(
    `insert into app.clock_override (singleton, fixed_now)
     values (true, (${tsSql}) + make_interval(secs => $1::double precision / 1000000))
     on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
    [us],
  );

const PRICE: Record<string, number> = { plan_monthly: 200, plan_m7_pro: 1000, plan_m7_lite: 100 };

async function subscribeTo(db: Db, orgId: string, key: string, anchor: string) {
  const subId = `sub_m7_${randomUUID()}`;
  await db.svc('sync_subscription', [orgId, subId, key, 'active', anchor, anchor, addMonths(anchor, 1), false, null]);
  await db.payInvoice(orgId, subId, anchor, addMonths(anchor, 1), PRICE[key]);
  return { subId, anchor, key };
}
/** Pays period k (the clock must already be inside it). */
const renew = (db: Db, orgId: string, s: { subId: string; anchor: string; key: string }, k: number) =>
  db.payInvoice(orgId, s.subId, addMonths(s.anchor, k), addMonths(s.anchor, k + 1), PRICE[s.key]);

const summary = (db: Db, u: User) => db.svc<Record<string, unknown>>('get_credit_summary', [u.orgId, u.userId]);

const allowances = (db: Db, org: string) =>
  db.sql<{
    id: string;
    period_index: number;
    granted: number;
    consumed: number;
    held: number;
    expired: number;
    status: string;
    rolled: boolean;
    available: number;
  }>(
    `select a.id, a.period_index, a.granted, a.consumed, a.held, a.expired, a.status::text,
            a.expires_at > a.period_end as rolled, app.allowance_available(a) as available
       from public.subscription_allowances a where a.organisation_id = $1 order by a.period_index, a.created_at`,
    [org],
  );

const signupRows = (db: Db, org: string) =>
  db.sql<Record<string, unknown>>(
    `select s.granted, s.consumed, s.held, s.expired, s.status::text,
            s.expires_at = timezone('UTC', timezone('UTC', s.granted_at) + interval '12 months') as twelve_months,
            g.granted as lot_granted, g.consumed as lot_consumed, g.held as lot_held, g.expired as lot_expired,
            g.status::text as lot_status, g.expires_at = s.expires_at as lot_expiry
       from public.signup_credit_grants s left join public.credit_grants g on g.signup_grant_id = s.id
      where s.organisation_id = $1`,
    [org],
  );

const ledger = (db: Db, org: string, where = 'true') =>
  db.sql<{ type: string; source: string; quantity: number; key: string }>(
    `select type::text, source::text, quantity, idempotency_key as key from public.credit_transactions
      where organisation_id = $1 and (${where}) order by created_at, id`,
    [org],
  );

/** Every lot equals its inventory row; reconciliations clean; lot remaining = Σ ledger (checks.ts). */
async function clean(db: Db) {
  await postconditionsHold(db);
  const lotsVsInventory = await db.sql(
    `select g.id from public.credit_grants g join public.subscription_allowances a on a.id = g.allowance_id
      where (g.granted, g.consumed, g.held, g.expired, g.restricted, g.expires_at, g.status::text)
         is distinct from (a.granted, a.consumed, a.held, a.expired, a.restricted, a.expires_at, a.status::text)
     union all
     select g.id from public.credit_grants g join public.signup_credit_grants s on s.id = g.signup_grant_id
      where (g.granted, g.consumed, g.held, g.expired, g.expires_at, g.status::text)
         is distinct from (s.granted, s.consumed, s.held, s.expired, s.expires_at, s.status::text)`,
  );
  expect(lotsVsInventory, 'lots equal their inventory rows').toEqual([]);
}

/** The summary agrees with the lots (T9). */
async function summaryMatchesLots(db: Db, u: User) {
  const s = await summary(db, u);
  const lots = await db.sql<{ available: number; expires_at: string }>(
    `select app.allowance_available(a) as available, a.expires_at from public.subscription_allowances a
      where a.organisation_id = $1 and a.status = 'active' and a.period_start <= app.now() and a.expires_at > app.now()
      order by a.expires_at, a.created_at, a.id`,
    [u.orgId],
  );
  const sig = await db.sql<{ available: number }>(
    `select app.signup_available(s) as available from public.signup_credit_grants s
      where s.organisation_id = $1 and s.status = 'active' and s.expires_at > app.now()`,
    [u.orgId],
  );
  const bal = await db.one<{ allowance_available: number }>(
    `select allowance_available from public.credit_balances where organisation_id = $1`,
    [u.orgId],
  );
  expect(s.allowance_available).toBe(bal.allowance_available);
  expect((s.subscription_lots as { available: number }[]).map((l) => l.available)).toEqual(
    lots.map((l) => l.available),
  );
  expect(s.signup_available).toBe(sig[0]?.available ?? 0);
  return s;
}

/** Source and lot expiry of each held/consumed reservation, in creation order. */
const reservations = (db: Db, org: string) =>
  db.sql<{ source: string; status: string; lot_expires: string; period_index: number | null }>(
    `select r.source::text, r.status::text, g.expires_at::text as lot_expires, a.period_index
       from public.credit_reservations r join public.credit_grants g on g.id = r.grant_id
       left join public.subscription_allowances a on a.id = r.allowance_id
      where r.organisation_id = $1 order by r.created_at, r.id`,
    [org],
  );

const poolRow = (db: Db, org: string) =>
  db.one<{ row: string }>(
    `select to_jsonb(g)::text as row from public.credit_grants g where g.organisation_id = $1 and g.source = 'purchased_pool'`,
    [org],
  );

afterAll(async () => {
  await closeHarness();
});

// ---------------------------------------------------------------------------
describe('Stage 7.2: rollover, signup credits and the five lot triggers', () => {
  let db: Db;

  beforeAll(async () => {
    db = await stage72Db('s72_main');
  });
  afterAll(async () => {
    if (db && !keep) await dropDb(db);
  });

  it('T10: both switches off equals 7.1 (no rollover, no signup grant, additive keys 0 and null)', async () => {
    const flags = await db.sql(
      `select key, enabled from app.feature_flags where key in ('credit_rollover', 'signup_credits') order by key`,
    );
    expect(flags).toEqual([
      { key: 'credit_rollover', enabled: false },
      { key: 'signup_credits', enabled: false },
    ]);
    const A = '2027-01-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T10');
    await confirmEmail(db, u.userId);
    const s0 = await summary(db, u);
    expect(s0).toMatchObject({ signup_available: 0, signup_expires_at: null, subscription_lots: [] });
    await subscribeTo(db, u.orgId, 'plan_monthly', A);
    const s1 = await summary(db, u);
    expect(s1).toMatchObject({ allowance_available: 5, signup_available: 0, signup_expires_at: null });
    expect(s1.subscription_lots).toHaveLength(1);
    expect(await db.sql(`select 1 from public.signup_credit_grants where organisation_id = $1`, [u.orgId])).toEqual([]);
    const a = await db.one<{ same: boolean }>(
      `select bool_and(expires_at = period_end) as same from public.subscription_allowances where organisation_id = $1`,
      [u.orgId],
    );
    expect(a.same).toBe(true);
    // Next period: the unused 5 expire at period_end exactly as in 7.1.
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await db.ensure(u.orgId);
    expect((await allowances(db, u.orgId)).map((x) => [x.expired, x.status])).toEqual([[5, 'expired']]);
    await clean(db);
  });

  it('T1: rollover across billing periods replays ADR 0006 §6.2 exactly, boundaries to the microsecond', async () => {
    await setFlag(db, 'credit_rollover', true);
    const A = '2027-02-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T1');
    const sub = await subscribeTo(db, u.orgId, 'plan_m7_pro', A);
    const steps: unknown[] = [];
    const step = async (label: string, available: number, lots: [number, number, number, string][]) => {
      await db.ensure(u.orgId);
      const s = await summaryMatchesLots(db, u);
      expect(s.allowance_available, label).toBe(available);
      expect(
        (await allowances(db, u.orgId)).map((x) => [x.period_index, x.available, x.expired, x.status]),
        label,
      ).toEqual(lots);
      await clean(db);
      steps.push({ label, available, lots });
    };
    await step('Month 1: grant 20', 20, [[0, 20, 0, 'active']]);
    expect(
      (
        await db.one<{ ok: boolean }>(
          `select expires_at = $2::timestamptz and period_end = $3::timestamptz as ok from public.subscription_allowances
        where organisation_id = $1`,
          [u.orgId, addMonths(A, 2), addMonths(A, 1)],
        )
      ).ok,
    ).toBe(true);
    for (let i = 0; i < 12; i++) await db.consume(u);
    await step('Month 1: use 12', 8, [[0, 8, 0, 'active']]);
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await renew(db, u.orgId, sub, 1);
    await step('Month 2: grant 20', 28, [
      [0, 8, 0, 'active'],
      [1, 20, 0, 'active'],
    ]);
    for (let i = 0; i < 15; i++) await db.consume(u);
    await step('Month 2: use 15 (8 from M1, 7 from M2)', 13, [
      [0, 0, 0, 'active'],
      [1, 13, 0, 'active'],
    ]);
    const m1 = `(select expires_at from public.subscription_allowances where organisation_id = '${u.orgId}' and period_index = 0)`;
    await clockAt(db, m1, -1);
    await step('M1 expires_at - 1 µs', 13, [
      [0, 0, 0, 'active'],
      [1, 13, 0, 'active'],
    ]);
    await clockAt(db, m1, 0);
    await step('M1 expires_at: expires with 0', 13, [
      [0, 0, 0, 'expired'],
      [1, 13, 0, 'active'],
    ]);
    await renew(db, u.orgId, sub, 2);
    await step('Month 3: grant 20', 33, [
      [0, 0, 0, 'expired'],
      [1, 13, 0, 'active'],
      [2, 20, 0, 'active'],
    ]);
    await clockAt(db, m1, 1);
    await step('M1 expires_at + 1 µs', 33, [
      [0, 0, 0, 'expired'],
      [1, 13, 0, 'active'],
      [2, 20, 0, 'active'],
    ]);
    for (let i = 0; i < 5; i++) await db.consume(u);
    await step('Month 3: use 5 (from M2)', 28, [
      [0, 0, 0, 'expired'],
      [1, 8, 0, 'active'],
      [2, 20, 0, 'active'],
    ]);
    const m2 = `(select expires_at from public.subscription_allowances where organisation_id = '${u.orgId}' and period_index = 1)`;
    await clockAt(db, m2, -1);
    await step('M2 expires_at - 1 µs', 28, [
      [0, 0, 0, 'expired'],
      [1, 8, 0, 'active'],
      [2, 20, 0, 'active'],
    ]);
    await clockAt(db, m2, 0);
    await step('M2 expires_at: 8 expire', 20, [
      [0, 0, 0, 'expired'],
      [1, 0, 8, 'expired'],
      [2, 20, 0, 'active'],
    ]);
    await clockAt(db, m2, 1);
    await step('M2 expires_at + 1 µs', 20, [
      [0, 0, 0, 'expired'],
      [1, 0, 8, 'expired'],
      [2, 20, 0, 'active'],
    ]);
    // Arithmetic check: 20 + 20 + 20 = 12 + 15 + 5 used + 8 expired + 20 remaining.
    const t = await db.one<Record<string, number>>(
      `select sum(granted)::int as granted, sum(consumed)::int as consumed, sum(expired)::int as expired,
              sum(app.allowance_available(a))::int as remaining
         from public.subscription_allowances a where organisation_id = $1`,
      [u.orgId],
    );
    expect(t).toEqual({ granted: 60, consumed: 32, expired: 8, remaining: 20 });
    const exp = await ledger(db, u.orgId, `type = 'subscription_expiry'`);
    expect(exp.map((r) => r.quantity)).toEqual([-8]);
    // M1 expired with nothing left: no expiry row for it.
    results.T1 = { steps, totals: t };
    await setFlag(db, 'credit_rollover', false);
  });

  it('T2: soonest-expiring first across subscription lots and the signup lot; purchased last', async () => {
    await setFlag(db, 'credit_rollover', true);
    await setFlag(db, 'signup_credits', true);
    // (a) signup expires after both subscription lots: M1, M2, signup, purchased.
    const A = '2027-03-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T2a');
    await confirmEmail(db, u.userId);
    const sub = await subscribeTo(db, u.orgId, 'plan_monthly', A);
    await db.buyPack(u.orgId, 5);
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await renew(db, u.orgId, sub, 1);
    await summaryMatchesLots(db, u);
    for (let i = 0; i < 14; i++) await db.hold(u);
    const ra = await reservations(db, u.orgId);
    expect(ra.map((r) => (r.source === 'subscription' ? `M${r.period_index! + 1}` : r.source))).toEqual([
      ...Array(5).fill('M1'),
      ...Array(5).fill('M2'),
      ...Array(3).fill('signup'),
      'purchased',
    ]);
    await clean(db);

    // (b) the signup lot expires before both subscription lots: signup, M1, M2, purchased.
    const G = '2026-02-01T12:00:00.000Z';
    await db.setClock(G);
    const v = await db.createUser('S72 T2b');
    await confirmEmail(db, v.userId);
    await db.ensure(v.orgId); // signup lot: 2026-02-01 + 12 months
    const B = '2026-12-15T00:00:00.000Z';
    await db.setClock(plusMs(B, HOUR));
    const subB = await subscribeTo(db, v.orgId, 'plan_monthly', B);
    await db.buyPack(v.orgId, 1);
    await db.setClock(plusMs(addMonths(B, 1), HOUR));
    await renew(db, v.orgId, subB, 1);
    await summaryMatchesLots(db, v);
    for (let i = 0; i < 14; i++) await db.hold(v);
    const rb = await reservations(db, v.orgId);
    expect(rb.map((r) => (r.source === 'subscription' ? `M${r.period_index! + 1}` : r.source))).toEqual([
      ...Array(3).fill('signup'),
      ...Array(5).fill('M1'),
      ...Array(5).fill('M2'),
      'purchased',
    ]);
    await clean(db);
    results.T2 = { a: ra.map((r) => r.source), b: rb.map((r) => r.source) };
    await setFlag(db, 'credit_rollover', false);
    await setFlag(db, 'signup_credits', false);
  });

  it('T3: no unlimited accumulation: at most two active subscription lots, available <= 2 x 5', async () => {
    await setFlag(db, 'credit_rollover', true);
    const A = '2027-04-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T3');
    const sub = await subscribeTo(db, u.orgId, 'plan_monthly', A);
    const seen: number[] = [];
    for (let k = 0; k <= 4; k++) {
      await db.setClock(plusMs(addMonths(A, k), HOUR));
      if (k > 0) await renew(db, u.orgId, sub, k);
      await db.ensure(u.orgId);
      const s = await summaryMatchesLots(db, u);
      const active = (await allowances(db, u.orgId)).filter((x) => x.status === 'active');
      expect(active.length).toBeLessThanOrEqual(2);
      expect(s.allowance_available as number).toBeLessThanOrEqual(10);
      seen.push(s.allowance_available as number);
    }
    expect(seen).toEqual([5, 10, 10, 10, 10]);
    expect((await ledger(db, u.orgId, `type = 'subscription_expiry'`)).map((r) => r.quantity)).toEqual([-5, -5, -5]);
    await clean(db);
    results.T3 = seen;
    await setFlag(db, 'credit_rollover', false);
  });

  it('T4: cancellation keeps rolled-over lots to their expiry; downgrade; switch off keeps live expiries', async () => {
    await setFlag(db, 'credit_rollover', true);
    // Cancellation.
    const A = '2027-05-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T4 cancel');
    const sub = await subscribeTo(db, u.orgId, 'plan_monthly', A);
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await renew(db, u.orgId, sub, 1);
    await db.setClock(plusMs(addMonths(A, 1), 2 * HOUR));
    await db.svc('sync_subscription', [
      u.orgId,
      sub.subId,
      'plan_monthly',
      'canceled',
      A,
      addMonths(A, 1),
      addMonths(A, 2),
      false,
      plusMs(addMonths(A, 1), 2 * HOUR),
    ]);
    await db.setClock(plusMs(addMonths(A, 2), HOUR));
    await db.ensure(u.orgId);
    expect((await allowances(db, u.orgId)).map((x) => [x.period_index, x.available, x.status])).toEqual([
      [0, 0, 'expired'],
      [1, 5, 'active'],
    ]);
    const h = await db.hold(u);
    await db.settle(h.generation_job_id, 'success');
    expect((await reservations(db, u.orgId)).at(-1)).toMatchObject({ source: 'subscription', period_index: 1 });
    await db.setClock(plusMs(addMonths(A, 3), HOUR));
    await db.ensure(u.orgId);
    expect((await allowances(db, u.orgId)).map((x) => [x.period_index, x.consumed, x.expired, x.status])).toEqual([
      [0, 0, 5, 'expired'],
      [1, 1, 4, 'expired'],
    ]);
    await clean(db);

    // Downgrade: existing lots unchanged, next allowance uses the new amount.
    const B = '2027-06-01T00:00:00.000Z';
    await db.setClock(plusMs(B, HOUR));
    const d = await db.createUser('S72 T4 downgrade');
    const subD = await subscribeTo(db, d.orgId, 'plan_m7_pro', B);
    await db.setClock(plusMs(B, 2 * HOUR));
    await db.svc('sync_subscription', [
      d.orgId,
      subD.subId,
      'plan_m7_lite',
      'active',
      B,
      B,
      addMonths(B, 1),
      false,
      null,
    ]);
    await db.setClock(plusMs(addMonths(B, 1), HOUR));
    await db.payInvoice(d.orgId, subD.subId, addMonths(B, 1), addMonths(B, 2), PRICE.plan_m7_lite);
    expect((await allowances(db, d.orgId)).map((x) => [x.period_index, x.granted, x.available, x.rolled])).toEqual([
      [0, 20, 20, true],
      [1, 3, 3, true],
    ]);

    // Switch off with live rolled-over lots: their expiry is unchanged; the next allowance does not roll.
    await setFlag(db, 'credit_rollover', false);
    const before = await db.sql(
      `select id, expires_at::text from public.subscription_allowances where organisation_id = $1 order by period_index`,
      [d.orgId],
    );
    await db.setClock(plusMs(addMonths(B, 2), HOUR));
    await db.payInvoice(d.orgId, subD.subId, addMonths(B, 2), addMonths(B, 3), PRICE.plan_m7_lite);
    const after = await db.sql<{ id: string; expires_at: string; period_end: string }>(
      `select id, expires_at::text, period_end::text from public.subscription_allowances where organisation_id = $1
        order by period_index`,
      [d.orgId],
    );
    expect(after.slice(0, 2).map(({ id, expires_at }) => ({ id, expires_at }))).toEqual(before);
    expect(after[2].expires_at).toBe(after[2].period_end);
    expect((await allowances(db, d.orgId)).map((x) => [x.period_index, x.available, x.status])).toEqual([
      [0, 0, 'expired'],
      [1, 3, 'active'],
      [2, 3, 'active'],
    ]);
    await clean(db);
  });

  it('T5 and T11: purchased accounting untouched by signup and subscription operations; no repair of corrupt lots', async () => {
    await setFlag(db, 'credit_rollover', true);
    await setFlag(db, 'signup_credits', true);
    const A = '2027-07-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T5');
    await db.buyPack(u.orgId, 5);
    const pool0 = await poolRow(db, u.orgId);
    const bal0 = await db.one(
      `select purchased_available, purchased_held, purchased_restricted
                                 from public.credit_balances where organisation_id = $1`,
      [u.orgId],
    );
    const purchasedRows0 = (await ledger(db, u.orgId, `source = 'purchased'`)).length;
    await confirmEmail(db, u.userId);
    const sub = await subscribeTo(db, u.orgId, 'plan_monthly', A);
    for (let i = 0; i < 8; i++) await db.consume(u); // 5 subscription + 3 signup
    await db.release(u); // M1 and the signup lot are used up: this hold and release use the purchased pool
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await renew(db, u.orgId, sub, 1);
    await db.consume(u);
    const res = await reservations(db, u.orgId);
    expect(res.map((r) => r.source)).toEqual([
      ...Array(5).fill('subscription'),
      ...Array(3).fill('signup'),
      'purchased',
      'subscription',
    ]);
    expect(res[8].status).toBe('released');
    const pool1 = await poolRow(db, u.orgId);
    const p0 = JSON.parse(pool0.row);
    const p1 = JSON.parse(pool1.row);
    // Only the purchased hold and release touched the pool; it is back to its values.
    expect([p1.granted, p1.consumed, p1.held, p1.expired, p1.restricted, p1.revoked]).toEqual([
      p0.granted,
      p0.consumed,
      p0.held,
      p0.expired,
      p0.restricted,
      p0.revoked,
    ]);
    expect(
      await db.one(
        `select purchased_available, purchased_held, purchased_restricted
                      from public.credit_balances where organisation_id = $1`,
        [u.orgId],
      ),
    ).toEqual(bal0);
    // Signup and subscription rows never carry source purchased (T-L2 is WHEN source = 'purchased').
    expect((await ledger(db, u.orgId, `source = 'purchased'`)).length).toBe(purchasedRows0 + 2);
    expect(
      (await ledger(db, u.orgId, `type in ('signup_grant', 'grant_expiry')`)).every((r) => r.source === 'signup'),
    ).toBe(true);
    // Pool unchanged by a signup-only and a subscription-only operation, byte for byte.
    const w = await db.createUser('S72 T11');
    await db.buyPack(w.orgId, 1);
    await confirmEmail(db, w.userId);
    const wp0 = await poolRow(db, w.orgId);
    await db.consume(w); // signup credit (soonest-expiring; purchased last)
    await subscribeTo(db, w.orgId, 'plan_monthly', addMonths(A, 1));
    await db.consume(w);
    expect((await poolRow(db, w.orgId)).row).toBe(wp0.row);
    await clean(db);

    // T11: hand-corrupt the signup lot and an allowance lot: reported, never repaired.
    const recon = async () =>
      (
        await db.asService(
          async (c) => (await c.query(`select scope from public.reconcile_lots($1) order by scope`, [w.orgId])).rows,
        )
      ).map((r: { scope: string }) => r.scope.replace(/[0-9a-f-]{36}/g, '<id>'));
    await db.asAdmin(
      [
        `update public.credit_grants set consumed = consumed + 1 where organisation_id = '${w.orgId}' and source = 'signup'`,
        `update public.credit_grants set expired = expired + 1 where organisation_id = '${w.orgId}' and source = 'subscription'`,
      ],
      true,
    );
    const drift = await recon();
    expect(drift.length).toBeGreaterThanOrEqual(2);
    expect(drift.some((s) => /signup/.test(s))).toBe(true);
    await db.ensure(w.orgId);
    await summary(db, { userId: w.userId, orgId: w.orgId });
    expect(await recon()).toEqual(drift);
    results.T11 = { drift };
    // Test hygiene only.
    await db.asAdmin(
      [
        `update public.credit_grants set consumed = consumed - 1 where organisation_id = '${w.orgId}' and source = 'signup'`,
        `update public.credit_grants set expired = expired - 1 where organisation_id = '${w.orgId}' and source = 'subscription'`,
      ],
      true,
    );
    expect(await recon()).toEqual([]);
    await setFlag(db, 'credit_rollover', false);
    await setFlag(db, 'signup_credits', false);
  });

  it('T6: reservations: commit, release inside the rollover window, release after expiry (subscription and signup)', async () => {
    await setFlag(db, 'credit_rollover', true);
    await setFlag(db, 'signup_credits', true);
    const A = '2027-08-01T00:00:00.000Z';
    await db.setClock(plusMs(A, HOUR));
    const u = await db.createUser('S72 T6 sub');
    const sub = await subscribeTo(db, u.orgId, 'plan_monthly', A);
    await db.setClock(plusMs(addMonths(A, 1), HOUR));
    await renew(db, u.orgId, sub, 1);
    // M1 is past its period_end, inside its rollover window.
    await db.consume(u);
    await db.release(u);
    expect((await allowances(db, u.orgId))[0]).toMatchObject({ consumed: 1, held: 0, available: 4, status: 'active' });
    const held = await db.hold(u);
    await db.setClock(plusMs(addMonths(A, 2), HOUR));
    await db.ensure(u.orgId);
    expect((await allowances(db, u.orgId))[0]).toMatchObject({ held: 1, expired: 3, status: 'expired' });
    await db.settle(held.generation_job_id, 'fatal');
    expect((await allowances(db, u.orgId))[0]).toMatchObject({ consumed: 1, held: 0, expired: 4, status: 'expired' });
    expect(
      (await ledger(db, u.orgId, `type = 'subscription_expiry'`)).map((r) => [r.quantity, /:expire$/.test(r.key)]),
    ).toEqual([
      [-3, false],
      [-1, true],
    ]);
    await clean(db);

    // Signup lot.
    const G = '2027-08-01T12:00:00.000Z';
    await db.setClock(G);
    const v = await db.createUser('S72 T6 signup');
    await confirmEmail(db, v.userId);
    await db.consume(v);
    await db.release(v);
    expect((await signupRows(db, v.orgId))[0]).toMatchObject({ consumed: 1, held: 0, expired: 0, status: 'active' });
    const h2 = await db.hold(v);
    await clockAt(db, `(select expires_at from public.signup_credit_grants where organisation_id = '${v.orgId}')`, 0);
    await db.ensure(v.orgId);
    expect((await signupRows(db, v.orgId))[0]).toMatchObject({ held: 1, expired: 1, status: 'expired' });
    await db.settle(h2.generation_job_id, 'fatal');
    expect((await signupRows(db, v.orgId))[0]).toMatchObject({
      consumed: 1,
      held: 0,
      expired: 2,
      status: 'expired',
      lot_consumed: 1,
      lot_held: 0,
      lot_expired: 2,
      lot_status: 'expired',
    });
    expect(
      (await ledger(db, v.orgId, `type = 'grant_expiry'`)).map((r) => [r.quantity, /:expire$/.test(r.key)]),
    ).toEqual([
      [-1, false],
      [-1, true],
    ]);
    await clean(db);
    await setFlag(db, 'credit_rollover', false);
    await setFlag(db, 'signup_credits', false);
  });

  it('T7: signup grant only after verified e-mail; subscribed organisations granted like free ones (B2)', async () => {
    await setFlag(db, 'signup_credits', true);
    const G = '2027-09-01T12:00:00.000Z';
    await db.setClock(G);
    const u = await db.createUser('S72 T7');
    expect(await summary(db, u)).toMatchObject({ signup_available: 0, signup_expires_at: null });
    const args = [...(await db.prepareGeneration(u)), `gen_m7_${randomUUID()}`];
    const e = await failure(db.svc('request_generation', args));
    expect(e.message).toMatch(/^INSUFFICIENT_CREDITS/);
    expect(await signupRows(db, u.orgId)).toEqual([]);
    await confirmEmail(db, u.userId);
    const s = await summary(db, u);
    expect(s).toMatchObject({ signup_available: 3 });
    expect(new Date(s.signup_expires_at as string).toISOString()).toBe(addMonths(G, 12));
    expect(await signupRows(db, u.orgId)).toEqual([
      {
        granted: 3,
        consumed: 0,
        held: 0,
        expired: 0,
        status: 'active',
        twelve_months: true,
        lot_granted: 3,
        lot_consumed: 0,
        lot_held: 0,
        lot_expired: 0,
        lot_status: 'active',
        lot_expiry: true,
      },
    ]);
    expect((await ledger(db, u.orgId, `type = 'signup_grant'`)).map((r) => [r.source, r.quantity, r.key])).toEqual([
      ['signup', 3, `signup:${u.orgId}`],
    ]);
    const audit = await db.sql(
      `select actor_user_id from public.audit_logs where organisation_id = $1 and action = 'credit.signup_granted'`,
      [u.orgId],
    );
    expect(audit).toEqual([{ actor_user_id: u.userId }]);
    await summaryMatchesLots(db, u);

    // B2: a subscribed organisation is granted like a free one.
    const v = await db.createUser('S72 T7 subscribed');
    await subscribeTo(db, v.orgId, 'plan_monthly', G);
    await confirmEmail(db, v.userId);
    expect(await summary(db, v)).toMatchObject({ allowance_available: 5, signup_available: 3 });
    await clean(db);
    await setFlag(db, 'signup_credits', false);
  });

  it('T8: no duplicate signup grants under concurrency, repetition, replayed confirmation or a second organisation', async () => {
    await setFlag(db, 'signup_credits', true);
    await db.setClock('2027-10-01T12:00:00.000Z');
    const u = await db.createUser('S72 T8');
    const args = [];
    for (let i = 0; i < 5; i++) args.push([...(await db.prepareGeneration(u)), `gen_m7_${randomUUID()}`]);
    await confirmEmail(db, u.userId);
    const calls = [
      ...Array.from({ length: 5 }, () => summary(db, u)),
      ...args.map((a) => db.svc('request_generation', a)),
    ];
    const settled = await Promise.allSettled(calls);
    const rejected = settled.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
    // Three signup credits for five requests: two find no credit; nothing else may fail.
    expect(rejected.map((x) => String((x.reason as Error).message).slice(0, 20))).toEqual(
      Array(2).fill('INSUFFICIENT_CREDITS'),
    );
    for (let i = 0; i < 3; i++) await summary(db, u);
    await confirmEmail(db, u.userId); // replayed confirmation
    await db.ensure(u.orgId);
    // A second organisation of the same creator.
    const second = await db.one<{ id: string }>(
      `select app.create_organisation_with_owner($1, 'S72 T8 second') as id`,
      [u.userId],
    );
    await db.ensure(second.id);
    const counts = await db.one<Record<string, number>>(
      `select (select count(*)::int from public.signup_credit_grants where creator_user_id = $1) as grants,
              (select count(*)::int from public.credit_transactions t join public.organisations o on o.id = t.organisation_id
                where o.created_by = $1 and t.type = 'signup_grant') as ledger_rows,
              (select count(*)::int from public.credit_grants g join public.organisations o on o.id = g.organisation_id
                where o.created_by = $1 and g.source = 'signup') as lots,
              (select count(*)::int from public.signup_credit_grants where organisation_id = $2) as second_org`,
      [u.userId, second.id],
    );
    expect(counts).toEqual({ grants: 1, ledger_rows: 1, lots: 1, second_org: 0 });
    expect((await signupRows(db, u.orgId))[0]).toMatchObject({ held: 3, lot_held: 3 });
    results.T8 = counts;
    await clean(db);
    await setFlag(db, 'signup_credits', false);
  });

  it('T9: 12-month signup expiry to the microsecond; summaries match the lots', async () => {
    await setFlag(db, 'signup_credits', true);
    const G = '2027-11-01T12:00:00.000Z';
    await db.setClock(G);
    const u = await db.createUser('S72 T9');
    await confirmEmail(db, u.userId);
    await db.ensure(u.orgId);
    const exp = `(select expires_at from public.signup_credit_grants where organisation_id = '${u.orgId}')`;
    await clockAt(db, exp, -1);
    expect(await summaryMatchesLots(db, u)).toMatchObject({ signup_available: 3 });
    expect((await db.one<{ ok: boolean }>(`select app.credit_available($1) as ok`, [u.orgId])).ok).toBe(true);
    await clockAt(db, exp, 0);
    expect(await summaryMatchesLots(db, u)).toMatchObject({ signup_available: 0, signup_expires_at: null });
    expect((await db.one<{ ok: boolean }>(`select app.credit_available($1) as ok`, [u.orgId])).ok).toBe(false);
    await clockAt(db, exp, 1);
    await db.ensure(u.orgId);
    expect((await ledger(db, u.orgId, `type = 'grant_expiry'`)).map((r) => [r.quantity, r.key])).toEqual([
      [
        -3,
        `expire:signup:${(await db.one<{ id: string }>(`select id from public.signup_credit_grants where organisation_id = $1`, [u.orgId])).id}`,
      ],
    ]);
    expect((await signupRows(db, u.orgId))[0]).toMatchObject({ expired: 3, status: 'expired', lot_status: 'expired' });
    await clean(db);
    await setFlag(db, 'signup_credits', false);
  });

  it('T9b: switch turned off with a live signup grant: still usable, still expires (ensure gate)', async () => {
    await setFlag(db, 'signup_credits', true);
    await db.setClock('2027-11-15T12:00:00.000Z');
    const u = await db.createUser('S72 T9b');
    await confirmEmail(db, u.userId);
    await db.ensure(u.orgId);
    await setFlag(db, 'signup_credits', false);
    // A new verified creator gets nothing while the switch is off.
    const v = await db.createUser('S72 T9b off');
    await confirmEmail(db, v.userId);
    expect(await summary(db, v)).toMatchObject({ signup_available: 0 });
    expect(await signupRows(db, v.orgId)).toEqual([]);
    // The existing grant stays usable.
    await db.consume(u);
    expect((await reservations(db, u.orgId)).map((r) => r.source)).toEqual(['signup']);
    expect(await summaryMatchesLots(db, u)).toMatchObject({ signup_available: 2 });
    // And it still expires at its own expiry with the switch off.
    await clockAt(db, `(select expires_at from public.signup_credit_grants where organisation_id = '${u.orgId}')`, 0);
    await db.ensure(u.orgId);
    expect((await signupRows(db, u.orgId))[0]).toMatchObject({ consumed: 1, expired: 2, status: 'expired' });
    expect((await ledger(db, u.orgId, `type = 'grant_expiry'`)).map((r) => r.quantity)).toEqual([-2]);
    await clean(db);
  });

  it('T12 (new case): organisation isolation of signup grants and lots; no role writes them', async () => {
    await setFlag(db, 'signup_credits', true);
    await db.setClock('2027-12-01T12:00:00.000Z');
    const a = await db.createUser('S72 T12 A');
    const b = await db.createUser('S72 T12 B');
    await confirmEmail(db, a.userId);
    await db.ensure(a.orgId);
    const asUser = async (userId: string, q: string) => {
      const c = await db.pool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('role', 'authenticated', true)`);
        await c.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ sub: userId, role: 'authenticated' }),
        ]);
        return (await c.query(q)).rows;
      } finally {
        await c.query('rollback').catch(() => {});
        c.release();
      }
    };
    const readA = `select id from public.signup_credit_grants where organisation_id = '${a.orgId}'`;
    const lotA = `select id from public.credit_grants where organisation_id = '${a.orgId}' and source = 'signup'`;
    expect(await asUser(a.userId, readA)).toHaveLength(1);
    expect(await asUser(b.userId, readA)).toEqual([]);
    expect(await asUser(b.userId, lotA)).toEqual([]);
    for (const q of [
      `update public.signup_credit_grants set consumed = 0 where organisation_id = '${a.orgId}'`,
      `insert into public.signup_credit_grants (organisation_id, creator_user_id, granted, granted_at, expires_at)
         values ('${b.orgId}', '${b.userId}', 3, now(), timezone('UTC', timezone('UTC', now()) + interval '12 months'))`,
      `delete from public.signup_credit_grants where organisation_id = '${a.orgId}'`,
    ]) {
      expect((await failure(asUser(a.userId, q))).code).toBe('42501');
    }
    // created_by is immutable, even for the table owner.
    const e = await failure(
      db.sql(`update public.organisations set created_by = $2 where id = $1`, [a.orgId, b.userId]),
    );
    expect(e.message).toMatch(/^IMMUTABLE: organisation creator/);
    await setFlag(db, 'signup_credits', false);
  });

  it('T13: no partial changes when T-S or hold_credit fails; the retry succeeds exactly once', async () => {
    await setFlag(db, 'signup_credits', true);
    await db.setClock('2028-01-01T12:00:00.000Z');
    const u = await db.createUser('S72 T13');
    await confirmEmail(db, u.userId);
    const snapshot = async () =>
      db.one<Record<string, number>>(
        `select (select count(*)::int from public.signup_credit_grants where organisation_id = $1) as grants,
                (select count(*)::int from public.credit_grants where organisation_id = $1 and source = 'signup') as lots,
                (select count(*)::int from public.credit_transactions where organisation_id = $1) as ledger,
                (select count(*)::int from public.credit_reservations where organisation_id = $1) as reservations,
                (select count(*)::int from public.audit_logs where organisation_id = $1) as audit,
                (select coalesce(sum(held), 0)::int from public.signup_credit_grants where organisation_id = $1) as held`,
        [u.orgId],
      );
    // T-S fails after the signup insert.
    const { def: ts } = await db.one<{ def: string }>(
      `select pg_get_functiondef('app.lot_sync_signup()'::regprocedure) as def`,
    );
    const at = ts.indexOf('\nbegin\n');
    await db.asAdmin([`${ts.slice(0, at)}\nbegin\nraise exception 'M7_INJECTED_TS';\n${ts.slice(at + 7)}`]);
    const before = await snapshot();
    try {
      expect((await failure(summary(db, u))).message).toBe('M7_INJECTED_TS');
      expect(await snapshot()).toEqual(before);
    } finally {
      await db.asAdmin([ts]);
    }
    await summary(db, u);
    expect(await snapshot()).toMatchObject({ grants: 1, lots: 1, ledger: before.ledger + 1 });

    // hold_credit fails after the signup held + 1.
    const { def: hc } = await db.one<{ def: string }>(
      `select pg_get_functiondef('app.hold_credit(uuid, uuid, uuid, text, timestamptz)'::regprocedure) as def`,
    );
    const marker = 'update public.signup_credit_grants set held = held + 1 where id = s.id;';
    expect(hc.split(marker).length).toBe(2);
    const args = [...(await db.prepareGeneration(u)), `gen_m7_t13_${randomUUID()}`];
    const before2 = await snapshot();
    await db.asAdmin([hc.replace(marker, `${marker}\n    raise exception 'M7_INJECTED_HOLD';`)]);
    try {
      expect((await failure(db.svc('request_generation', args))).message).toBe('M7_INJECTED_HOLD');
      expect(await snapshot()).toEqual(before2);
    } finally {
      await db.asAdmin([hc]);
    }
    const r1 = await db.svc<Record<string, string>>('request_generation', args);
    const r2 = await db.svc<Record<string, string>>('request_generation', args);
    expect(r2.generation_job_id).toBe(r1.generation_job_id);
    expect(await snapshot()).toMatchObject({ reservations: before2.reservations + 1, held: 1 });
    await clean(db);
    await setFlag(db, 'signup_credits', false);
  });

  it('the database ends reconciled with both switches off', async () => {
    await db.setClock(null);
    await clean(db);
    expect(
      await db.sql(`select key from app.feature_flags where key in ('credit_rollover', 'signup_credits') and enabled`),
    ).toEqual([]);
    await saveEvidence('stage72', results);
  });
});

// ---------------------------------------------------------------------------
describe('Stage 7.2 B1: organisations created before 3300', () => {
  let db: Db;
  const users: Record<string, User> = {};

  beforeAll(async () => {
    db = await createDb('s72_b1');
    await db.setGenerationEnabled(true);
    // Built on the 3000 schema, before any Stage 7 migration.
    users.creator = await db.createUser('B1 creator identified');
    users.unidentified = await db.createUser('B1 creator not identifiable');
    users.x = await db.createUser('B1 creator X');
    users.y = await db.createUser('B1 later owner Y');
    users.removed = await db.createUser('B1 creator removed');
    users.z = await db.createUser('B1 owner Z');
    await db.asAdmin(
      [
        // Two equal-time memberships: no single creator row.
        `update public.organisation_members set created_at = created_at + interval '1 second'
          where organisation_id = '${users.unidentified.orgId}'`,
        // Y becomes owner of X's organisation; X stays a member.
        `insert into public.organisation_members (organisation_id, user_id, role, created_at)
           values ('${users.x.orgId}', '${users.y.userId}', 'owner', now() + interval '1 day')`,
        // Z becomes owner of an organisation whose creator then leaves.
        `insert into public.organisation_members (organisation_id, user_id, role, created_at)
           values ('${users.removed.orgId}', '${users.z.userId}', 'owner', now() + interval '1 day')`,
        `delete from public.organisation_members where organisation_id = '${users.removed.orgId}'
            and user_id = '${users.removed.userId}'`,
      ],
      true,
    );
    const r = await applyWithCli(db, await stage72Files());
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
  });
  afterAll(async () => {
    if (db && !keep) await dropDb(db);
  });

  it('backfills created_by only from a single creator membership; grants only to that creator, once verified', async () => {
    const createdBy = async (org: string) =>
      (await db.one<{ c: string | null }>(`select created_by as c from public.organisations where id = $1`, [org])).c;
    expect(await createdBy(users.creator.orgId)).toBe(users.creator.userId);
    expect(await createdBy(users.unidentified.orgId)).toBeNull();
    expect(await createdBy(users.x.orgId)).toBe(users.x.userId);
    expect(await createdBy(users.removed.orgId)).toBeNull();
    await setFlag(db, 'signup_credits', true);
    for (const k of Object.keys(users)) await confirmEmail(db, users[k].userId);
    // Later owners only: Y owns X's organisation, Z owns the removed creator's one.
    await db.sql(`update auth.users set email_confirmed_at = null where id = $1`, [users.x.userId]);
    const grantFor = async (org: string) => {
      await db.ensure(org);
      return (
        await db.sql(`select creator_user_id from public.signup_credit_grants where organisation_id = $1`, [org])
      ).map((r) => r.creator_user_id);
    };
    expect(await grantFor(users.creator.orgId)).toEqual([users.creator.userId]);
    expect(await grantFor(users.unidentified.orgId)).toEqual([]);
    expect(await grantFor(users.x.orgId)).toEqual([]); // owner Y confirmed, creator X not
    expect(await grantFor(users.removed.orgId)).toEqual([]); // creator unknown, owner Z confirmed
    await confirmEmail(db, users.x.userId);
    expect(await grantFor(users.x.orgId)).toEqual([users.x.userId]);
    await clean(db);
    await setFlag(db, 'signup_credits', false);
  });
});

// ---------------------------------------------------------------------------
describe('Stage 7.2 T14: migration on a 3100 fixture database, rollback and re-apply', () => {
  const ROLLBACK_AS = '20261216003301_rollover_signup_rollback.sql';
  const REAPPLY_AS = '20261216003302_rollover_signup_reapply.sql';
  let db: Db;
  let ref: Db;

  beforeAll(async () => {
    // The 3100 fixture database: fixtures A to G on 7.1.
    db = await createDb('s72_t14');
    let r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    expect(r.code).toBe(0);
    await buildAtoG(db);
    // Reference: 3100 + 3200 (the state a successful rollback must restore, enum values included).
    ref = await createDb('s72_t14_ref');
    r = await applyWithCli(ref, {
      [MIGRATION_3100]: await migration3100(),
      [MIGRATION_3200]: await readRepo(`supabase/migrations/${MIGRATION_3200}`),
    });
    expect(r.code).toBe(0);
  });
  afterAll(async () => {
    if (!keep) {
      if (db) await dropDb(db);
      if (ref) await dropDb(ref);
    }
  });

  it('3200 + 3300 apply to the 3100 fixtures: postconditions hold, reconciliation clean, switches off', async () => {
    const r = await applyWithCli(db, await stage72Files());
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    await clean(db);
    expect(
      await db.sql(`select count(*)::int as n from public.subscription_allowances where expires_at <> period_end`),
    ).toEqual([{ n: 0 }]);
    expect(await db.sql(`select count(*)::int as n from public.organisations where created_by is null`)).toEqual([
      { n: 0 },
    ]);
  });

  it('rollback is refused with a signup grant present, and with a rolled-over allowance present', async () => {
    const files = async () => ({ ...(await stage72Files()), [ROLLBACK_AS]: await rollback3300() });
    const u = await db.createUser('S72 T14 signup');
    await setFlag(db, 'signup_credits', true);
    await confirmEmail(db, u.userId);
    await db.ensure(u.orgId);
    await setFlag(db, 'signup_credits', false);
    let r = await applyWithCli(db, await files());
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/M7_2_ROLLBACK_CHECK_FAILED precondition/);
    expect(r.output).toMatch(/signup grant/);
    expect(await db.sql(`select to_regclass('public.signup_credit_grants')::text as t`)).toEqual([
      { t: 'signup_credit_grants' },
    ]);

    const db2 = await createDb('s72_t14_rolled');
    try {
      await db2.setGenerationEnabled(true);
      expect((await applyWithCli(db2, await stage72Files())).code).toBe(0);
      await setFlag(db2, 'credit_rollover', true);
      const A = '2027-01-01T00:00:00.000Z';
      await db2.setClock(plusMs(A, HOUR));
      const v = await db2.createUser('S72 T14 rolled');
      await subscribeTo(db2, v.orgId, 'plan_monthly', A);
      await setFlag(db2, 'credit_rollover', false);
      r = await applyWithCli(db2, await files());
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/rolled-over allowance/);
    } finally {
      if (!keep) await dropDb(db2);
    }
  });

  it('rollback when clean restores the 3100 definitions (hash-compared) with clean reconciliation; re-apply works', async () => {
    const clone = await createDb('s72_t14_clean');
    try {
      expect((await applyWithCli(clone, await stage72Files())).code).toBe(0);
      await buildAtoG(clone);
      await clone.setClock(null);
      const before = await clone.sql(`select count(*)::int as n from public.credit_transactions`);
      const r = await applyWithCli(clone, { ...(await stage72Files()), [ROLLBACK_AS]: await rollback3300() });
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      const [got, want] = [await functionDefs(clone), await functionDefs(ref)];
      const differ = Object.keys({ ...got, ...want }).filter((k) => got[k] !== want[k]);
      expect(differ).toEqual([]);
      expect(await clone.sql(`select count(*)::int as n from public.credit_transactions`)).toEqual(before);
      await postconditionsHold(clone);
      expect(
        await clone.sql(`select key from app.feature_flags where key in ('credit_rollover', 'signup_credits')`),
      ).toEqual([]);
      // created_by is kept (data).
      expect(
        await clone.sql(`select count(*)::int as n from information_schema.columns
                          where table_name = 'organisations' and column_name = 'created_by'`),
      ).toEqual([{ n: 1 }]);
      const again = await applyWithCli(clone, {
        ...(await stage72Files()),
        [ROLLBACK_AS]: await rollback3300(),
        [REAPPLY_AS]: await readRepo(`supabase/migrations/${MIGRATION_3300}`),
      });
      if (again.code !== 0) console.log(again.output);
      expect(again.code).toBe(0);
      await clean(clone);
      results.T14 = { functions_compared: Object.keys(want).length, differ };
    } finally {
      if (!keep) await dropDb(clone);
    }
  });
});
