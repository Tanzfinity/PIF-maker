/**
 * Stage 7.4b Option O-1, migration 3860 (spec revision 6, §4.1.1, §6.3, §12.3, §13 O-T9, O-T11,
 * O-T15): the structural refusals S1–S7 with their exact texts and nothing written; NOT_FOUND on
 * both paths; FORBIDDEN before any lock (checked with pg_locks from a second session, with a
 * positive control) and on another organisation's payment row; concurrency (a) 8 concurrent
 * deliveries, (c) a 7.4a change made pending concurrently, (d) the informational 1,000-line
 * measurement, (e) paid and failed concurrently in both orders compared with serial application.
 * Local database, its PostgREST and the in-memory Stripe; synthetic data only.
 */
import { existsSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paymentJsonFromInvoice } from '@/lib/payments/webhook';
import { PRICE, addMonths, hour, o1Env, type O1Env } from '../../support/o1-env';
import { pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');

let env: O1Env;
beforeAll(async () => {
  env = o1Env({ pool, restUrl: url, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY! });
  await env.syncPrices();
});
afterAll(async () => {
  await env.setClock(null);
  // O-T15: balances and lots reconcile after the run.
  expect(await env.sql(`select * from public.reconcile_balances()`)).toEqual([]);
  expect(await env.sql(`select * from public.reconcile_lots()`)).toEqual([]);
  await pool.end();
});

const PAID = `select public.record_subscription_invoice_paid($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8) as v`;
const FAILED = `select public.record_subscription_invoice_failed($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb) as v`;
type Err = { code?: string; message?: string };

async function service(c: PoolClient) {
  await c.query('begin');
  await c.query('set local role service_role');
  await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
}
/** One call as service_role in its own transaction; returns the result or the error. */
async function call(text: string, args: unknown[]): Promise<{ v?: Record<string, unknown>; e?: Err }> {
  const c = await pool.connect();
  try {
    await service(c);
    const r = await c.query(text, args);
    await c.query('commit');
    return { v: r.rows[0].v };
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    return { e: e as Err };
  } finally {
    c.release();
  }
}
/** Every table an invoice write can touch, counted. */
const counts = () =>
  env.one(
    `select (select count(*)::int from public.payments) as payments,
            (select count(*)::int from public.subscription_allowances) as allowances,
            (select count(*)::int from public.credit_transactions) as ledger,
            (select count(*)::int from public.credit_grants) as grants,
            (select count(*)::int from public.audit_logs) as audit,
            (select count(*)::int from public.jobs) as jobs,
            (select count(*)::int from public.subscription_changes) as changes,
            (select md5(string_agg(concat_ws(':', organisation_id, purchased_available, purchased_held, allowance_available, purchased_restricted), ',' order by organisation_id)) from public.credit_balances) as bal,
            (select md5(string_agg(stripe_subscription_id || coalesce(paid_through::text, ''), ',' order by id))
               from public.subscriptions) as paid_through`,
  );

/** A started subscription renewed in Stripe; the renewal invoice's arguments for the public functions. */
async function fixture(A: string) {
  const s = await env.started('plan_starter', A);
  await env.at(hour(addMonths(A, 1)));
  const { inv, start, end } = env.renewal(s.sub.id, 'plan_starter');
  const lines = [{ price: PRICE.plan_starter, start, end, proration: false, amount: 500 }];
  const facts = { currency: 'GBP', total: 500, period_start: start, period_end: end, lines_complete: true };
  const pay = paymentJsonFromInvoice(inv as never, 'off');
  return { s, inv, start, end, lines, facts, pay };
}
const paidArgs = (f: Awaited<ReturnType<typeof fixture>>, o: Partial<Record<string, unknown>> = {}) => [
  'org' in o ? o.org : f.s.org.orgId,
  'sub' in o ? o.sub : f.s.sub.id,
  'inv' in o ? o.inv : f.inv.id,
  'lines' in o ? o.lines : JSON.stringify(f.lines),
  'facts' in o ? o.facts : JSON.stringify(f.facts),
  'pay' in o ? o.pay : JSON.stringify(f.pay),
  'held' in o ? o.held : false,
  'tax' in o ? o.tax : 'off',
];
const failedArgs = (f: Awaited<ReturnType<typeof fixture>>, o: Partial<Record<string, unknown>> = {}) =>
  paidArgs(f, o).slice(0, 6);

// ---------------------------------------------------------------------------------------------
describe('O-T11 S: structural refusals, exact §12.3 texts, nothing written', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => {
    f = await fixture('2036-01-02T09:00:00.000Z');
  });
  const good = { start: '2036-02-02T09:00:00.000Z', end: '2036-03-02T09:00:00.000Z', proration: false, amount: 500 };
  const S_HELPER: [string, Record<string, unknown>, string][] = [
    ['S1 org null', { org: null }, 'INVALID_INPUT: organisation and subscription are required'],
    ['S1 subscription null', { sub: null }, 'INVALID_INPUT: organisation and subscription are required'],
    ['S3 lines null', { lines: null }, 'INVALID_INPUT: lines must be an array of objects'],
    ['S3 lines an object', { lines: '{}' }, 'INVALID_INPUT: lines must be an array of objects'],
    ['S3 a line not an object', { lines: '[1]' }, 'INVALID_INPUT: lines must be an array of objects'],
    [
      'S4 no start',
      { lines: JSON.stringify([{ ...good, start: undefined }]) },
      'INVALID_INPUT: line 1 has no valid period',
    ],
    [
      'S4 start not a date',
      { lines: JSON.stringify([{ ...good, start: 'tomorrow-ish' }]) },
      'INVALID_INPUT: line 1 has no valid period',
    ],
    [
      'S4 end a number',
      {
        lines: JSON.stringify([
          { ...good, price: 'p' },
          { ...good, end: 5 },
        ]),
      },
      'INVALID_INPUT: line 2 has no valid period',
    ],
    [
      'S5 no proration',
      { lines: JSON.stringify([{ ...good, proration: undefined, price: 'p' }]) },
      'INVALID_INPUT: line 1 has an invalid price, proration or amount',
    ],
    [
      'S5 price a number',
      { lines: JSON.stringify([{ ...good, price: 5 }]) },
      'INVALID_INPUT: line 1 has an invalid price, proration or amount',
    ],
    [
      'S5 amount a string',
      { lines: JSON.stringify([{ ...good, price: 'p', amount: '500' }]) },
      'INVALID_INPUT: line 1 has an invalid price, proration or amount',
    ],
    ['S6 facts not an object', { facts: '[]' }, 'INVALID_INPUT: invoice facts are malformed'],
    [
      'S6 lines_complete missing',
      { facts: JSON.stringify({ currency: 'GBP', total: 500 }) },
      'INVALID_INPUT: invoice facts are malformed',
    ],
    [
      'S6 currency null',
      { facts: JSON.stringify({ currency: null, total: 500, lines_complete: true }) },
      'INVALID_INPUT: invoice facts are malformed',
    ],
    [
      'S6 total a string',
      { facts: JSON.stringify({ currency: 'GBP', total: '500', lines_complete: true }) },
      'INVALID_INPUT: invoice facts are malformed',
    ],
    [
      'S6 period_start not a date',
      { facts: JSON.stringify({ currency: 'GBP', total: 500, lines_complete: true, period_start: 'x' }) },
      'INVALID_INPUT: invoice facts are malformed',
    ],
    [
      'S7 zero lines, no period start',
      { lines: '[]', facts: JSON.stringify({ currency: 'GBP', total: 500, lines_complete: true, period_start: null }) },
      'INVALID_INPUT: organisation, subscription, aligned line arrays and a fallback start are required',
    ],
  ];
  const S_PAID: [string, Record<string, unknown>, string][] = [
    ['paid S1 invoice null', { inv: null }, 'INVALID_INPUT: invoice, payment, held and tax mode are required'],
    ['paid S1 payment null', { pay: null }, 'INVALID_INPUT: invoice, payment, held and tax mode are required'],
    ['paid S1 held null', { held: null }, 'INVALID_INPUT: invoice, payment, held and tax mode are required'],
    ['paid S1 tax mode null', { tax: null }, 'INVALID_INPUT: invoice, payment, held and tax mode are required'],
    ['paid S2 tax mode unknown', { tax: 'vat' }, 'INVALID_INPUT: tax mode vat'],
  ];
  const S_FAILED: [string, Record<string, unknown>, string][] = [
    ['failed S1 invoice null', { inv: null }, 'INVALID_INPUT: invoice and payment are required'],
    ['failed S1 payment null', { pay: null }, 'INVALID_INPUT: invoice and payment are required'],
  ];
  const cases = [
    ...S_HELPER.map(([n, o, t]) => ['paid', n, o, t] as const),
    ...S_HELPER.map(([n, o, t]) => ['failed', n, o, t] as const),
    ...S_PAID.map(([n, o, t]) => ['paid', n, o, t] as const),
    ...S_FAILED.map(([n, o, t]) => ['failed', n, o, t] as const),
  ];
  for (const [path, name, o, text] of cases) {
    it(`${path}: ${name} → 22023 "${text}"`, async () => {
      const before = await counts();
      const r = path === 'paid' ? await call(PAID, paidArgs(f, o)) : await call(FAILED, failedArgs(f, o));
      expect(r.e?.code).toBe('22023');
      expect(r.e?.message).toBe(text);
      expect(await counts()).toEqual(before);
    });
  }

  for (const path of ['paid', 'failed'] as const) {
    it(`${path}: unknown subscription → NOT_FOUND (P0002), nothing written`, async () => {
      const before = await counts();
      const r =
        path === 'paid'
          ? await call(PAID, paidArgs(f, { sub: 'sub_o1_unknown' }))
          : await call(FAILED, failedArgs(f, { sub: 'sub_o1_unknown' }));
      expect(r.e?.code).toBe('P0002');
      expect(r.e?.message).toBe('NOT_FOUND: subscription sub_o1_unknown not synced for organisation');
      expect(await counts()).toEqual(before);
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('O-T11 FORBIDDEN before any lock, and on another organisation’s payment row', () => {
  /** Locks held by `pid` on rows or transaction ids (none for a refusal before the lock). */
  const rowLocks = (pid: number) =>
    env.sql<{ locktype: string; mode: string; rel: string | null }>(
      `select l.locktype, l.mode, c.relname as rel from pg_locks l left join pg_class c on c.oid = l.relation
        where l.pid = $1 and l.granted
          and (l.locktype in ('transactionid', 'tuple')
               or c.relname in ('credit_balances', 'subscriptions', 'payments', 'subscription_allowances'))`,
      [pid],
    );

  for (const path of ['paid', 'failed'] as const) {
    it(`${path}: another organisation's subscription → 42501, no lock taken (positive control: own organisation)`, async () => {
      const f = await fixture(path === 'paid' ? '2036-03-02T09:00:00.000Z' : '2036-03-04T09:00:00.000Z');
      const other = await env.createUser();
      const before = await counts();
      const c = await pool.connect();
      try {
        // The refusal: the transaction stays open (aborted), so any lock taken would still be held.
        await service(c);
        const pid = (await c.query('select pg_backend_pid() as p')).rows[0].p as number;
        const args = path === 'paid' ? paidArgs(f, { org: other.orgId }) : failedArgs(f, { org: other.orgId });
        const e = (await c.query(path === 'paid' ? PAID : FAILED, args).catch((x) => x)) as Err;
        expect(e.code).toBe('42501');
        expect(e.message).toBe('FORBIDDEN: subscription belongs to another organisation');
        expect(await rowLocks(pid)).toEqual([]);
        await c.query('rollback');
        // Positive control: the same call for the owning organisation, transaction kept open.
        await service(c);
        await c.query(path === 'paid' ? PAID : FAILED, path === 'paid' ? paidArgs(f) : failedArgs(f));
        const held = await rowLocks(pid);
        expect(held.some((l) => l.rel === 'credit_balances' && l.mode === 'RowShareLock')).toBe(true);
        expect(held.some((l) => l.locktype === 'transactionid')).toBe(true);
      } finally {
        await c.query('rollback').catch(() => undefined);
        c.release();
      }
      expect(await counts()).toEqual(before);
    });
  }

  it('paid: an invoice already recorded by another organisation → 42501 FORBIDDEN, nothing written (regular and non-standard)', async () => {
    const a = await fixture('2036-05-02T09:00:00.000Z');
    const b = await fixture('2036-05-02T09:00:00.000Z');
    expect((await call(PAID, paidArgs(a))).v).toMatchObject({ class: 'regular' });
    const before = await counts();
    const regular = await call(PAID, paidArgs(b, { inv: a.inv.id }));
    expect(regular.e?.code).toBe('42501');
    expect(regular.e?.message).toBe('FORBIDDEN: payment belongs to another organisation');
    const nonStandard = await call(
      PAID,
      paidArgs(b, { inv: a.inv.id, lines: JSON.stringify([{ ...b.lines[0], price: PRICE.plan_basic }]) }),
    );
    expect(nonStandard.e?.code).toBe('42501');
    expect(nonStandard.e?.message).toMatch(/^FORBIDDEN: /);
    const failed = await call(FAILED, failedArgs(b, { inv: a.inv.id }));
    expect(failed.e?.code).toBe('42501');
    expect(failed.e?.message).toMatch(/^FORBIDDEN: /);
    expect(await counts()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------
describe('O-T9 concurrency', () => {
  it('(a) 8 concurrent deliveries of the same invoice → one payment, one allowance, the others duplicate', async () => {
    const f = await fixture('2036-07-02T09:00:00.000Z');
    const allowances = async () =>
      (
        await env.one<{ n: number }>(
          `select count(*)::int as n from public.subscription_allowances where organisation_id = $1`,
          [f.s.org.orgId],
        )
      ).n;
    const before = await allowances();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => env.send(i % 2 ? 'invoice.payment_succeeded' : 'invoice.paid', f.inv)),
    );
    for (const r of results) expect(r.status).toBe(200);
    expect(await env.payment(f.inv.id)).toMatchObject([{ billing_class: 'regular', status: 'paid' }]);
    expect(await allowances()).toBe(before + 1);
    const grants = await env.one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions t join public.subscription_allowances a on a.id = t.allowance_id
        where a.organisation_id = $1 and t.type = 'subscription_allocation' and a.period_start = $2`,
      [f.s.org.orgId, f.start],
    );
    expect(grants.n).toBe(1);
  });

  it('(c) a 7.4a change made pending concurrently: the invoice waits on the balance lock and is change_pending', async () => {
    const f = await fixture('2036-09-02T09:00:00.000Z');
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await service(first);
      // Stripe reports a price change made outside the application (7.4a): recorded, pending review.
      await first.query(
        `select public.observe_subscription($1, $2, $3, $4, $5::public.subscription_status, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          f.s.org.orgId,
          f.s.sub.id,
          PRICE.plan_basic,
          'plan_basic',
          'active',
          '2036-09-02T09:00:00.000Z',
          f.start,
          f.end,
          false,
          null,
          'webhook',
          'evt_o1_c_pending',
          null,
        ],
      );
      await service(second);
      const pid2 = (await second.query('select pg_backend_pid() as p')).rows[0].p as number;
      const pending = second.query(PAID, paidArgs(f));
      await waitBlocked(pid2);
      await first.query('commit');
      const res = (await pending).rows[0].v;
      await second.query('commit');
      expect(res).toMatchObject({ class: 'non_standard', reason: 'change_pending' });
    } finally {
      await first.query('rollback').catch(() => undefined);
      await second.query('rollback').catch(() => undefined);
      first.release();
      second.release();
    }
    expect(await env.payment(f.inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
  });

  /** (e) Two writes for one organisation, the first holding the balance lock until the second waits. */
  type Op = { fn: 'paid' | 'failed'; inv: 'X' | 'Y' };
  const ORDERS: [string, Op, Op][] = [
    ['same invoice, paid then failed', { fn: 'paid', inv: 'X' }, { fn: 'failed', inv: 'X' }],
    ['same invoice, failed then paid', { fn: 'failed', inv: 'X' }, { fn: 'paid', inv: 'X' }],
    ['different invoices, paid X then failed Y', { fn: 'paid', inv: 'X' }, { fn: 'failed', inv: 'Y' }],
    ['different invoices, failed Y then paid X', { fn: 'failed', inv: 'Y' }, { fn: 'paid', inv: 'X' }],
  ];
  async function eFixture(A: string) {
    const f = await fixture(A);
    const y = env.stripe.invoice({
      subscription: f.s.sub.id,
      priceId: PRICE.plan_starter,
      start: f.start,
      end: f.end,
      amount: 500,
      billingReason: 'manual',
    });
    const inv = { X: f.inv.id, Y: y.id };
    const args = (op: Op) =>
      op.fn === 'paid'
        ? paidArgs(f, {
            inv: inv[op.inv],
            pay: JSON.stringify(paymentJsonFromInvoice((op.inv === 'X' ? f.inv : y) as never, 'off')),
          })
        : failedArgs(f, { inv: inv[op.inv] });
    return { f, inv, args };
  }
  /** The organisation's state, ids replaced by roles, comparable across organisations. */
  async function projection(org: string, inv: Record<'X' | 'Y', string>) {
    const roles = new Map([
      [inv.X, 'X'],
      [inv.Y, 'Y'],
    ]);
    const payments = (
      await env.sql<{ i: string; status: string; c: string; r: string | null; total: number }>(
        `select stripe_invoice_id as i, status::text, billing_class as c, non_standard_reason as r, amount_total_minor as total
           from public.payments where organisation_id = $1 and stripe_invoice_id = any($2) order by stripe_invoice_id`,
        [org, [inv.X, inv.Y]],
      )
    )
      .map((p) => ({ ...p, i: roles.get(p.i) }))
      .sort((a, b) => String(a.i).localeCompare(String(b.i)));
    const rest = await env.one(
      `select (select count(*)::int from public.subscription_allowances where organisation_id = $1) as allowances,
              (select count(*)::int from public.credit_transactions where organisation_id = $1) as ledger,
              (select concat_ws(':', purchased_available, purchased_held, allowance_available, purchased_restricted) from public.credit_balances where organisation_id = $1) as bal,
              (select paid_through::text from public.subscriptions where organisation_id = $1) as paid_through,
              (select count(*)::int from public.jobs where organisation_id = $1) as jobs`,
      [org],
    );
    return { payments, rest };
  }
  for (const [name, a, b] of ORDERS) {
    it(`(e) ${name}: no deadlock or lock timeout; equals serial application in commit order`, async () => {
      const A = '2037-01-02T09:00:00.000Z';
      // Concurrent.
      const conc = await eFixture(A);
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await service(first);
        await first.query(`set local lock_timeout = '10s'`);
        await first.query(a.fn === 'paid' ? PAID : FAILED, conc.args(a));
        await service(second);
        await second.query(`set local lock_timeout = '10s'`);
        const pid2 = (await second.query('select pg_backend_pid() as p')).rows[0].p as number;
        const pending = second.query(b.fn === 'paid' ? PAID : FAILED, conc.args(b));
        await waitBlocked(pid2);
        await first.query('commit');
        await pending;
        await second.query('commit');
      } finally {
        await first.query('rollback').catch(() => undefined);
        await second.query('rollback').catch(() => undefined);
        first.release();
        second.release();
      }
      // Serial, on an identical fixture of another organisation (same dates).
      const ser = await eFixture(A);
      for (const op of [a, b]) {
        const r = await call(op.fn === 'paid' ? PAID : FAILED, ser.args(op));
        expect(r.e, JSON.stringify(op)).toBeUndefined();
      }
      expect(await projection(conc.f.s.org.orgId, conc.inv)).toEqual(await projection(ser.f.s.org.orgId, ser.inv));
    });
  }

  it('(d) informational: a 1,000-line invoice (full lookup workload), execution, lock hold and a concurrent wait', async () => {
    const f = await fixture('2037-03-02T09:00:00.000Z');
    const lines = Array.from({ length: 1000 }, (_, i) => ({
      price: `price_o1_load_${String(i).padStart(4, '0')}`,
      start: f.start,
      end: f.end,
      proration: false,
      amount: i % 3,
    }));
    const facts = { ...f.facts, total: lines.reduce((t, l) => t + l.amount, 0) };
    const other = await env.createUser();
    const RUNS = 30;
    const timed = async (args: unknown[], text = PAID) => {
      const c = await pool.connect();
      try {
        await service(c);
        const t0 = performance.now();
        const r = await c.query(text, args).catch((e) => e as Err);
        const t = performance.now() - t0;
        return { t, r };
      } finally {
        await c.query('rollback');
        c.release();
      }
    };
    const exec: number[] = [];
    const preLock: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const args = paidArgs(f, { inv: `in_o1_load_${i}`, lines: JSON.stringify(lines), facts: JSON.stringify(facts) });
      const ok = await timed(args);
      expect((ok.r as { rows?: { v: { class: string; reason: string } }[] }).rows?.[0].v).toMatchObject({
        class: 'non_standard',
        reason: 'multiple_or_missing_lines',
      });
      exec.push(ok.t);
      // The same work up to the organisation check, refused there: the time before the lock.
      const refused = await timed(
        paidArgs(f, {
          org: other.orgId,
          inv: `in_o1_load_${i}`,
          lines: JSON.stringify(lines),
          facts: JSON.stringify(facts),
        }),
      );
      expect((refused.r as Err).code).toBe('42501');
      preLock.push(refused.t);
    }
    // A concurrent operation of the same organisation started while the lock is held.
    const waits: number[] = [];
    for (let i = 0; i < 10; i++) {
      const holder = await pool.connect();
      const waiter = await pool.connect();
      try {
        await service(holder);
        await waiter.query('begin');
        const hp = (await holder.query('select pg_backend_pid() as p')).rows[0].p as number;
        const write = holder.query(
          PAID,
          paidArgs(f, { inv: `in_o1_wait_${i}`, lines: JSON.stringify(lines), facts: JSON.stringify(facts) }),
        );
        for (let k = 0; k < 500; k++) {
          const l = await env.sql(
            `select 1 from pg_locks l join pg_class c on c.oid = l.relation
              where l.pid = $1 and l.granted and c.relname = 'credit_balances' and l.mode = 'RowShareLock'`,
            [hp],
          );
          if (l.length) break;
          await new Promise((x) => setTimeout(x, 1));
        }
        const t0 = performance.now();
        const waited = waiter.query(`select app.lock_balance($1)`, [f.s.org.orgId]);
        await write;
        await holder.query('rollback');
        await waited;
        waits.push(performance.now() - t0);
      } finally {
        await holder.query('rollback').catch(() => undefined);
        await waiter.query('rollback').catch(() => undefined);
        holder.release();
        waiter.release();
      }
    }
    const q = (xs: number[], p: number) => {
      const s = [...xs].sort((x, y) => x - y);
      return Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] * 100) / 100;
    };
    const hold = exec.map((x, i) => Math.max(0, x - preLock[i]));
    const report = {
      lines: 1000,
      runs: RUNS,
      execution_ms: { p50: q(exec, 0.5), p95: q(exec, 0.95) },
      before_lock_ms: { p50: q(preLock, 0.5), p95: q(preLock, 0.95) },
      lock_hold_estimate_ms: { p50: q(hold, 0.5), p95: q(hold, 0.95) },
      concurrent_wait_ms: { runs: waits.length, p50: q(waits, 0.5), p95: q(waits, 0.95) },
      note: 'informational (O-T9 d); no threshold approved; D-R3-4 does not apply',
    };
    console.log(`O-T9(d) ${JSON.stringify(report)}`);
    expect(exec.length).toBe(RUNS);
  });
});

async function waitBlocked(pid: number) {
  for (let i = 0; i < 200; i++) {
    const r = await env.sql<{ w: string | null }>(`select wait_event_type as w from pg_stat_activity where pid = $1`, [
      pid,
    ]);
    if (r[0]?.w === 'Lock') return;
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error(`session ${pid} never waited on a lock`);
}
