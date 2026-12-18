/**
 * Stage 7.4b terms lookup performance diagnosis
 * (docs/reviews/milestone-7-stage-4b-terms-performance-diagnosis.md). Diagnostic only: it measures,
 * it changes no application code, SQL, migration or switch. Local only (M7_MIGRATION=1); not in CI.
 *
 * Same database build and workload as tests/migration/perf-terms-lookup.test.ts (f84d180): one
 * throwaway database with migrations up to 3800; 8 sessions; purchased cycles, then subscription
 * cycles created by `observe_subscription` (first sight, one initial terms row), then expiry.
 * In every subscription cycle, after the allocation, a set of probes runs on that cycle's
 * subscription, in an order that rotates each cycle:
 *   W_lookup  the harness's five-statement service-role transaction around the lookup (as P-1),
 *             with each round trip timed separately (connect, begin, role, claims, call, commit);
 *   W_noop    the same transaction around `select 1`;
 *   S_lookup  the lookup as one autocommit statement (connection acquisition included);
 *   S_noop    `select 1` as one autocommit statement;
 *   E_lookup  EXPLAIN ANALYZE of the lookup call: server planning and execution time;
 *   E_q1..q3  EXPLAIN ANALYZE of each statement the lookup executes, with this cycle's values.
 * Two modes: `workload` (the probes inside the credit cycle, as P-1) and `probe_only` (the same
 * probes on the same kind of subscriptions, with no other work). Each mode single-session and 8
 * sessions, 3 rounds. During concurrent batches: pg_stat_activity sampled every 10 ms (wait
 * events, active backends), Node event-loop delay, and pg_stat_statements (track = all, set on the
 * throwaway database only) for the lookup's nested statements.
 */
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { loadavg } from 'node:os';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { addMonths, applyWithCli, closeHarness, createDb, dropDb, readRepo, stage72Files, type Db } from './harness';
import { saveEvidence } from './checks';

const FILES = [
  '20261217003400_catalogue_offered.sql',
  '20261217003500_catalogue_tiers.sql',
  '20261217003600_price_link_guard.sql',
  '20261217003700_subscription_change_safety.sql',
  '20261217003800_plan_changes.sql',
];
const ROUNDS = 3;
const WL_SINGLE = Number(process.env.M7_DIAG_WL_SINGLE ?? 200);
const PO_SINGLE = Number(process.env.M7_DIAG_PO_SINGLE ?? 400);
const CONC = 8;
const CONC_CYCLES = Number(process.env.M7_DIAG_CONC_CYCLES ?? 50);
const WARMUP = 10;
const T0 = '2027-01-10T12:00:00Z';
type Samples = Record<string, number[]>;
type Mode = 'workload' | 'probe_only';
const report: Record<string, unknown> = {};

const now = () => performance.now();
const push = (s: Samples, k: string, v: number, rec: boolean) => {
  if (rec) (s[k] ??= []).push(v);
};

// The three statements of subscription_terms_for_invoice / app.subscription_terms_at (migration 3800).
const Q1 = `select * from public.subscriptions where stripe_subscription_id = $1`;
const Q2 = `select * from public.subscription_terms where subscription_id = $1 and effective_from <= $2
             order by effective_from desc limit 1`;
const Q3 = `select * from public.credit_products where id = $1`;

async function explainMs(c: pg.PoolClient, q: string, p: unknown[]) {
  const r = await c.query(`explain (analyze, format json) ${q}`, p);
  const plan = r.rows[0]['QUERY PLAN'][0] as { 'Planning Time': number; 'Execution Time': number };
  return { plan: plan['Planning Time'], exec: plan['Execution Time'] };
}

type Ctx = { orgId: string; sub: string; subId: string; productId: string };

const PROBES: Record<string, (db: Db, x: Ctx, s: Samples, rec: boolean) => Promise<void>> = {
  async W_lookup(db, x, s, rec) {
    const t0 = now();
    const c = await db.pool.connect();
    const t1 = now();
    try {
      await c.query('begin');
      const t2 = now();
      await c.query(`select set_config('role', 'service_role', true)`);
      const t3 = now();
      await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      const t4 = now();
      const r = await c.query(`select public.subscription_terms_for_invoice($1, $2, $3) as v`, [x.orgId, x.sub, T0]);
      const t5 = now();
      await c.query('commit');
      const t6 = now();
      expect((r.rows[0].v as { source: string }).source).toBe('initial');
      push(s, 'W_lookup', t6 - t0, rec);
      push(s, 'W_lookup.connect', t1 - t0, rec);
      push(s, 'W_lookup.begin', t2 - t1, rec);
      push(s, 'W_lookup.role', t3 - t2, rec);
      push(s, 'W_lookup.claims', t4 - t3, rec);
      push(s, 'W_lookup.call', t5 - t4, rec);
      push(s, 'W_lookup.commit', t6 - t5, rec);
    } finally {
      c.release();
    }
  },
  async W_noop(db, _x, s, rec) {
    const t0 = now();
    const c = await db.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('role', 'service_role', true)`);
      await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      await c.query(`select 1 as v`);
      await c.query('commit');
      push(s, 'W_noop', now() - t0, rec);
    } finally {
      c.release();
    }
  },
  async S_lookup(db, x, s, rec) {
    const t0 = now();
    await db.pool.query(`select public.subscription_terms_for_invoice($1, $2, $3) as v`, [x.orgId, x.sub, T0]);
    push(s, 'S_lookup', now() - t0, rec);
  },
  async S_noop(db, _x, s, rec) {
    const t0 = now();
    await db.pool.query(`select 1 as v`);
    push(s, 'S_noop', now() - t0, rec);
  },
  async E(db, x, s, rec) {
    const c = await db.pool.connect();
    try {
      const f = await explainMs(c, `select public.subscription_terms_for_invoice($1, $2, $3)`, [x.orgId, x.sub, T0]);
      push(s, 'E_lookup.exec', f.exec, rec);
      push(s, 'E_lookup.plan', f.plan, rec);
      const q1 = await explainMs(c, Q1, [x.sub]);
      const q2 = await explainMs(c, Q2, [x.subId, T0]);
      const q3 = await explainMs(c, Q3, [x.productId]);
      push(s, 'E_q1_subscription.exec', q1.exec, rec);
      push(s, 'E_q2_terms_in_force.exec', q2.exec, rec);
      push(s, 'E_q3_product.exec', q3.exec, rec);
      push(s, 'E_q1_subscription.plan', q1.plan, rec);
      push(s, 'E_q2_terms_in_force.plan', q2.plan, rec);
    } finally {
      c.release();
    }
  },
};
const NAMES = Object.keys(PROBES);

async function runProbes(db: Db, x: Ctx, s: Samples, rec: boolean, i: number) {
  for (let k = 0; k < NAMES.length; k++) {
    const name = NAMES[(i + k) % NAMES.length];
    await PROBES[name](db, x, s, rec);
  }
}

async function newSubscription(db: Db, price: string): Promise<Ctx & { u: Awaited<ReturnType<Db['createUser']>> }> {
  const u = await db.createUser('M7 diag subscription');
  const sub = `sub_m7_${randomUUID()}`;
  const end = addMonths(T0, 1);
  await db.svc('observe_subscription', [
    u.orgId,
    sub,
    price,
    'plan_monthly',
    'active',
    T0,
    T0,
    end,
    false,
    null,
    'webhook',
    `evt_m7_${randomUUID()}`,
    null,
  ]);
  await db.svc('record_invoice_paid', [u.orgId, sub, `in_m7_${randomUUID()}`, T0, end, db.paymentJson(200)]);
  const row = await db.one<{ id: string; credit_product_id: string; n: number }>(
    `select s.id, s.credit_product_id,
            (select count(*)::int from public.subscription_terms t where t.subscription_id = s.id) as n
       from public.subscriptions s where s.stripe_subscription_id = $1`,
    [sub],
  );
  expect(row.n).toBe(1);
  return { u, orgId: u.orgId, sub, subId: row.id, productId: row.credit_product_id };
}

async function purchasedCycle(db: Db) {
  const u = await db.createUser('M7 diag purchased');
  const g = await db.svc<{ payment_id: string }>('grant_purchased_credits', [
    u.orgId,
    'credits_10',
    `cs_m7_diag_${randomUUID()}`,
    db.paymentJson(1290),
  ]);
  await db.svc('link_payment_charge', [g.payment_id, `pi_m7_${randomUUID()}`, `ch_m7_${randomUUID()}`]);
  await db.svc('admin_adjust_credits', [u.orgId, await db.platformAdmin(), 1, 'M7 diag', `adj_m7_${randomUUID()}`]);
}

/** pg_stat_activity sampler: wait events of backends running the lookup and of all active backends. */
function startSampler(url: string) {
  const client = new pg.Client({ connectionString: url });
  const counts: Record<string, number> = {};
  const active: number[] = [];
  let stop = false;
  const done = (async () => {
    await client.connect();
    while (!stop) {
      const r = await client.query<{ q: string; w: string; state: string }>(
        `select case when query like '%subscription_terms_for_invoice%' then 'lookup' else 'other' end as q,
                coalesce(wait_event_type || ':' || wait_event, 'CPU (no wait event)') as w, state
           from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'
            and state = 'active'`,
      );
      active.push(r.rows.length);
      for (const x of r.rows) counts[`${x.q} | ${x.w}`] = (counts[`${x.q} | ${x.w}`] ?? 0) + 1;
      await new Promise((d) => setTimeout(d, 10));
    }
    await client.end();
  })();
  return async () => {
    stop = true;
    await done;
    const a = [...active].sort((x, y) => x - y);
    return {
      samples: active.length,
      active_backends: { p50: a[Math.floor(a.length / 2)] ?? 0, max: a[a.length - 1] ?? 0 },
      states: counts,
    };
  };
}

async function runBatch(db: Db, mode: Mode, cycles: number, sessions: number, price: string, label: string) {
  const s: Samples = {};
  const extra: Record<string, unknown> = {};
  let pre: Ctx[][] = [];
  if (mode === 'probe_only') {
    await db.setClock(T0);
    pre = await Promise.all(
      Array.from({ length: sessions }, async () => {
        const out: Ctx[] = [];
        for (let i = 0; i < cycles; i++) out.push(await newSubscription(db, price));
        return out;
      }),
    );
  } else {
    await db.setClock(null);
    await Promise.all(
      Array.from({ length: sessions }, async () => {
        for (let i = 0; i < cycles; i++) await purchasedCycle(db);
      }),
    );
    await db.setClock(T0);
  }
  const loop = monitorEventLoopDelay({ resolution: 1 });
  const sampler = sessions > 1 ? startSampler(db.url) : null;
  const load0 = loadavg()[0];
  loop.enable();
  const subs = await Promise.all(
    Array.from({ length: sessions }, async (_, sess) => {
      const out: string[] = [];
      for (let i = 0; i < cycles; i++) {
        const rec = i >= WARMUP;
        if (mode === 'probe_only') {
          await runProbes(db, pre[sess][i], s, rec, i);
        } else {
          const x = await newSubscription(db, price);
          await runProbes(db, x, s, rec, i);
          const args = [...(await db.prepareGeneration(x.u)), `gen_m7_diag_${randomUUID()}`];
          await db.svc('request_generation', args);
          out.push(x.orgId);
        }
      }
      return out;
    }),
  );
  loop.disable();
  extra.event_loop_delay_ms = {
    p50: r2(loop.percentile(50) / 1e6),
    p95: r2(loop.percentile(95) / 1e6),
    p99: r2(loop.percentile(99) / 1e6),
    max: r2(loop.max / 1e6),
  };
  extra.loadavg_1m = { before: r2(load0), after: r2(loadavg()[0]) };
  if (sampler) extra.pg_stat_activity = await sampler();
  if (mode === 'workload') {
    await db.setClock(addMonths(T0, 1).replace('T12', 'T13'));
    await Promise.all(
      subs.map(async (list) => {
        for (const org of list) await db.svc('ensure_current_allowance', [org]);
      }),
    );
  }
  await db.setClock(null);
  return { label, s, extra };
}

const pct = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const summarise = (s: Samples) =>
  Object.fromEntries(
    Object.keys(s)
      .sort()
      .map((k) => [
        k,
        {
          n: s[k].length,
          p50: r3(pct(s[k], 50)),
          p95: r3(pct(s[k], 95)),
          p99: r3(pct(s[k], 99)),
          max: r3(pct(s[k], 100)),
        },
      ]),
  );

describe('Stage 7.4b terms lookup performance diagnosis', () => {
  let db: Db;
  afterAll(async () => {
    await saveEvidence('perf-7.4b-terms-diagnosis', report);
    if (db && process.env.M7_KEEP !== '1') await dropDb(db);
    await closeHarness();
  });

  it('isolates function, statement, wrapper, workload and contention costs', async () => {
    db = await createDb('perf_terms_diag');
    await db.setGenerationEnabled(true);
    const files = await stage72Files();
    for (const f of FILES) files[f] = await readRepo(`supabase/migrations/${f}`);
    expect((await applyWithCli(db, files)).code).toBe(0);
    expect(await db.one(`select enabled from app.feature_flags where key = 'plan_changes'`)).toEqual({
      enabled: false,
    });
    // Measurement settings on this throwaway database only (new connections pick them up).
    await db.asAdmin([
      `create extension if not exists pg_stat_statements with schema extensions`,
      `alter database ${db.name} set pg_stat_statements.track = 'all'`,
      `alter database ${db.name} set track_functions = 'all'`,
    ]);
    await db.close();
    db.reopen();
    const { price } = await db.one<{ price: string | null }>(
      `select stripe_price_id as price from public.credit_products where key = 'plan_monthly'`,
    );
    const priceId = price ?? 'price_m7_diag_monthly';

    const merged: Record<string, Samples> = {};
    const extras: Record<string, unknown[]> = {};
    const order: string[] = [];
    const statements: unknown[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const modes: Mode[] = round % 2 === 0 ? ['workload', 'probe_only'] : ['probe_only', 'workload'];
      for (const sessions of [1, CONC]) {
        for (const mode of modes) {
          const cycles = sessions === 1 ? (mode === 'workload' ? WL_SINGLE : PO_SINGLE) : CONC_CYCLES;
          const label = `${mode}.${sessions === 1 ? 'single' : 'concurrent'}`;
          if (sessions > 1) await db.asAdmin([`select extensions.pg_stat_statements_reset()`]).catch(() => undefined);
          const b = await runBatch(db, mode, cycles, sessions, priceId, label);
          merged[label] ??= {};
          for (const [k, v] of Object.entries(b.s)) (merged[label][k] ??= []).push(...v);
          (extras[label] ??= []).push(b.extra);
          order.push(`round ${round + 1} ${label}`);
          if (sessions > 1)
            statements.push({
              batch: `round ${round + 1} ${label}`,
              rows: await db.sql(
                `select toplevel, calls::int, round(mean_exec_time::numeric, 4) as mean_exec_ms,
                        round(max_exec_time::numeric, 4) as max_exec_ms,
                        round(stddev_exec_time::numeric, 4) as stddev_exec_ms,
                        round(mean_plan_time::numeric, 4) as mean_plan_ms, plans::int,
                        shared_blks_hit::int, shared_blks_read::int, left(regexp_replace(query, '\\s+', ' ', 'g'), 120) as query
                   from extensions.pg_stat_statements
                  where dbid = (select oid from pg_database where datname = current_database())
                    and (query ilike '%subscription_terms%' or query ilike 'select * from public.subscriptions where stripe_subscription_id%'
                         or query ilike 'select * into p from public.credit_products%' or query ilike '%from public.credit_products where id%')
                  order by calls desc limit 15`,
              ),
            });
        }
      }
    }
    const fnStats = await db.sql(
      `select funcname, calls::int, round(self_time::numeric, 2) as self_ms, round(total_time::numeric, 2) as total_ms
         from pg_stat_user_functions where funcname in ('subscription_terms_for_invoice', 'subscription_terms_at')`,
    );
    Object.assign(report, {
      config: {
        rounds: ROUNDS,
        workload_single_cycles: WL_SINGLE,
        probe_only_single_cycles: PO_SINGLE,
        sessions_concurrent: CONC,
        cycles_per_session: CONC_CYCLES,
        warmup_cycles: WARMUP,
        probes: NAMES,
        pool_max: db.pool.options.max,
      },
      order,
      results: Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, summarise(v)])),
      batch_extras: extras,
      pg_stat_statements: statements,
      pg_stat_user_functions: fnStats,
      plan_changes_switch: await db.one(`select enabled from app.feature_flags where key = 'plan_changes'`),
    });
    console.log(`DIAG ${JSON.stringify(report.results, null, 1)}`);
  }, 3_600_000);
});
