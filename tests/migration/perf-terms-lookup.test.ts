/**
 * Stage 7.4b follow-up verification (docs/reviews/milestone-7-stage-4b-follow-up-verification.md §4–§6):
 * latency of `subscription_terms_for_invoice` on the production-equivalent first-sight path versus
 * the defensive fallback path (no `subscription_terms` row at all).
 *
 * Methodology: the same as the Stage 7.4b P-1 run of tests/migration/perf-rev3.test.ts
 * (M7_PERF_74B), measured on one database with migrations up to 3800:
 *   - 3 rounds; 400 single-session cycles and 8 sessions x 50 concurrent cycles; 10 warm-up cycles
 *     per session, not recorded;
 *   - each batch runs the purchased cycles first, then the subscription cycles (create the
 *     subscription, allocation, lookup, generation hold) for every session in parallel, then
 *     expiry, as in perf-rev3's runBatch;
 *   - path `first_sight`: the subscription is created by `observe_subscription` (first sight), as
 *     the webhook does; path `fallback`: by `sync_subscription` directly, as the original harness
 *     did. The two paths run in separate batches, in alternating order per round.
 * Before each lookup (untimed) the test asserts the number of terms rows: exactly one `initial` row
 * on the first-sight path, none on the fallback path.
 *
 * Local only (M7_MIGRATION=1 project); not run in CI. Changes nothing outside its own throwaway
 * database. M7_TERMS_CYCLES / M7_TERMS_CONC_CYCLES override the cycle counts.
 */
import { randomUUID } from 'node:crypto';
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
const CYCLES = Number(process.env.M7_TERMS_CYCLES ?? 400);
const CONC = 8;
const CONC_CYCLES = Number(process.env.M7_TERMS_CONC_CYCLES ?? 50);
const WARMUP = 10;
const T0 = '2027-01-10T12:00:00Z';
type Path = 'first_sight' | 'fallback';
type Samples = Record<string, number[]>;
const report: Record<string, unknown> = {};

async function timed<T>(s: Samples, op: string, record: boolean, f: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const v = await f();
  if (record) (s[op] ??= []).push(performance.now() - t);
  return v;
}

/** perf-rev3's purchased cycle, untimed here (it only reproduces the same data volume and load). */
async function purchasedCycle(db: Db) {
  const u = await db.createUser('M7 terms perf purchased');
  const g = await db.svc<{ payment_id: string }>('grant_purchased_credits', [
    u.orgId,
    'credits_10',
    `cs_m7_terms_${randomUUID()}`,
    db.paymentJson(1290),
  ]);
  await db.svc('link_payment_charge', [g.payment_id, `pi_m7_${randomUUID()}`, `ch_m7_${randomUUID()}`]);
  await db.svc('admin_adjust_credits', [u.orgId, await db.platformAdmin(), 1, 'M7 perf', `adj_m7_${randomUUID()}`]);
}

async function subscriptionCycle(db: Db, s: Samples, record: boolean, path: Path, price: string) {
  const u = await db.createUser('M7 terms perf subscription');
  const sub = `sub_m7_${randomUUID()}`;
  const end = addMonths(T0, 1);
  if (path === 'first_sight')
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
  else await db.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', T0, T0, end, false, null]);
  await db.svc('record_invoice_paid', [u.orgId, sub, `in_m7_${randomUUID()}`, T0, end, db.paymentJson(200)]);
  // Untimed precondition: the intended terms rows exist (first sight) or do not (fallback).
  const rows = await db.sql<{ source: string; effective_from: Date }>(
    `select t.source, t.effective_from from public.subscription_terms t
       join public.subscriptions s on s.id = t.subscription_id where s.stripe_subscription_id = $1`,
    [sub],
  );
  if (path === 'first_sight') {
    expect(rows.length).toBe(1);
    expect(rows[0].source).toBe('initial');
    expect(rows[0].effective_from.getTime()).toBeLessThanOrEqual(new Date(T0).getTime());
  } else expect(rows.length).toBe(0);
  const t = await timed(s, `terms_lookup_${path}`, record, () =>
    db.svc<{ product_key: string; source: string }>('subscription_terms_for_invoice', [u.orgId, sub, T0]),
  );
  expect(t.product_key).toBe('plan_monthly');
  const args = [...(await db.prepareGeneration(u)), `gen_m7_terms_${randomUUID()}`];
  await db.svc('request_generation', args);
  return { u, sub };
}

async function runBatch(db: Db, cycles: number, sessions: number, path: Path, price: string) {
  const s: Samples = {};
  await db.setClock(null);
  await Promise.all(
    Array.from({ length: sessions }, async () => {
      for (let i = 0; i < cycles; i++) await purchasedCycle(db);
    }),
  );
  await db.setClock(T0);
  const subs = await Promise.all(
    Array.from({ length: sessions }, async () => {
      const out: { orgId: string }[] = [];
      for (let i = 0; i < cycles; i++) out.push((await subscriptionCycle(db, s, i >= WARMUP, path, price)).u);
      return out;
    }),
  );
  await db.setClock(addMonths(T0, 1).replace('T12', 'T13'));
  await Promise.all(
    subs.map(async (list) => {
      for (const u of list) await db.svc('ensure_current_allowance', [u.orgId]);
    }),
  );
  await db.setClock(null);
  return s;
}

const pct = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const summary = (xs: number[]) => ({
  samples: xs.length,
  p50: r2(pct(xs, 50)),
  p95: r2(pct(xs, 95)),
  p99: r2(pct(xs, 99)),
  added_le_5ms: pct(xs, 95) <= 5,
});

/** Index use of the lookup's statements: pg_stat counters around 200 lookups in one transaction. */
async function indexEvidence(db: Db, subs: string[], orgs: string[]) {
  const stats = () =>
    db.sql<{ relname: string; indexrelname: string | null; idx_scan: string; seq_scan: string | null }>(
      `select i.relname, i.indexrelname, i.idx_scan::text, t.seq_scan::text
         from pg_stat_user_indexes i join pg_stat_user_tables t on t.relid = i.relid
        where i.relname in ('subscription_terms', 'subscriptions', 'credit_products')
        order by 1, 2`,
    );
  // Let every other backend flush its pending counters (minimum flush interval 1 s) first.
  await new Promise((done) => setTimeout(done, 2500));
  const before = await stats();
  await db.asService(async (c) => {
    for (let i = 0; i < subs.length; i++)
      await c.query(`select public.subscription_terms_for_invoice($1, $2, $3)`, [orgs[i], subs[i], T0]);
    await c.query(`select pg_stat_force_next_flush()`);
  });
  await new Promise((done) => setTimeout(done, 2500));
  const after = await stats();
  const delta = after.map((a) => {
    const b = before.find((x) => x.indexrelname === a.indexrelname);
    return {
      table: a.relname,
      index: a.indexrelname,
      idx_scan_delta: Number(a.idx_scan) - Number(b?.idx_scan ?? 0),
      table_seq_scan_delta: Number(a.seq_scan) - Number(b?.seq_scan ?? 0),
    };
  });
  return { lookups: subs.length, delta };
}

async function explain(db: Db, sub: string) {
  const { id } = await db.one<{ id: string }>(`select id from public.subscriptions where stripe_subscription_id = $1`, [
    sub,
  ]);
  const plan = async (q: string, p: unknown[]) =>
    (await db.sql<{ 'QUERY PLAN': string }>(`explain (analyze, costs off, timing off, summary off) ${q}`, p)).map(
      (r) => r['QUERY PLAN'],
    );
  return {
    counts: await db.one(
      `select (select count(*) from public.subscriptions)::int as subscriptions,
              (select count(*) from public.subscription_terms)::int as terms_rows`,
    ),
    subscription_by_stripe_id: await plan(`select * from public.subscriptions where stripe_subscription_id = $1`, [
      sub,
    ]),
    terms_in_force: await plan(
      `select * from public.subscription_terms where subscription_id = $1 and effective_from <= $2
        order by effective_from desc limit 1`,
      [id, T0],
    ),
    terms_first_row_fallback: await plan(
      `select * from public.subscription_terms where subscription_id = $1 order by effective_from limit 1`,
      [id],
    ),
  };
}

describe('Stage 7.4b follow-up: subscription_terms_for_invoice latency by path', () => {
  let db: Db;
  afterAll(async () => {
    await saveEvidence('perf-7.4b-terms-lookup-by-path', report);
    if (db && process.env.M7_KEEP !== '1') await dropDb(db);
    await closeHarness();
  });

  it('measures the first-sight path and the fallback path, single-session and 8 sessions', async () => {
    db = await createDb('perf_terms');
    await db.setGenerationEnabled(true);
    const files = await stage72Files();
    for (const f of FILES) files[f] = await readRepo(`supabase/migrations/${f}`);
    expect((await applyWithCli(db, files)).code).toBe(0);
    expect(await db.one(`select enabled from app.feature_flags where key = 'plan_changes'`)).toEqual({
      enabled: false,
    });
    const { price } = await db.one<{ price: string | null }>(
      `select stripe_price_id as price from public.credit_products where key = 'plan_monthly'`,
    );
    const priceId = price ?? 'price_m7_terms_monthly';

    const merged: Record<'single' | 'concurrent', Samples> = { single: {}, concurrent: {} };
    const add = (into: Samples, from: Samples) => {
      for (const [k, v] of Object.entries(from)) (into[k] ??= []).push(...v);
    };
    const order: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const paths: Path[] = round % 2 === 0 ? ['first_sight', 'fallback'] : ['fallback', 'first_sight'];
      for (const p of paths) {
        add(merged.single, await runBatch(db, CYCLES, 1, p, priceId));
        order.push(`round ${round + 1} single ${p}`);
      }
      for (const p of paths) {
        add(merged.concurrent, await runBatch(db, CONC_CYCLES, CONC, p, priceId));
        order.push(`round ${round + 1} concurrent ${p}`);
      }
    }

    const firstSight = await db.sql<{ sub: string; org: string }>(
      `select s.stripe_subscription_id as sub, s.organisation_id::text as org from public.subscriptions s
        where exists (select 1 from public.subscription_terms t where t.subscription_id = s.id) limit 200`,
    );
    const fallback = await db.sql<{ sub: string; org: string }>(
      `select s.stripe_subscription_id as sub, s.organisation_id::text as org from public.subscriptions s
        where not exists (select 1 from public.subscription_terms t where t.subscription_id = s.id) limit 200`,
    );
    Object.assign(report, {
      config: {
        rounds: ROUNDS,
        cycles_single: CYCLES,
        warmup_cycles: WARMUP,
        sessions_concurrent: CONC,
        cycles_per_session: CONC_CYCLES,
      },
      order,
      results: Object.fromEntries(
        (['single', 'concurrent'] as const).map((m) => [
          m,
          {
            first_sight: summary(merged[m].terms_lookup_first_sight ?? []),
            fallback: summary(merged[m].terms_lookup_fallback ?? []),
          },
        ]),
      ),
      index_use: {
        first_sight: await indexEvidence(
          db,
          firstSight.map((r) => r.sub),
          firstSight.map((r) => r.org),
        ),
        fallback: await indexEvidence(
          db,
          fallback.map((r) => r.sub),
          fallback.map((r) => r.org),
        ),
      },
      plans: { first_sight: await explain(db, firstSight[0].sub), fallback: await explain(db, fallback[0].sub) },
      plan_changes_switch: await db.one(`select enabled from app.feature_flags where key = 'plan_changes'`),
    });
    console.log(`TERMS ${JSON.stringify(report, null, 1)}`);
    expect(firstSight.length).toBe(200);
    expect(fallback.length).toBe(200);
  }, 3_600_000);
});
