/**
 * R5 (spec §10.4, C-7): scale, locks, concurrency and timeouts.
 *
 * M7_R5_N organisations (5,000 by default; 25,000 for the informational headroom run, with
 * M7_R5_PROBES=0) with mixed histories (scale.ts) at 3000. On a copy: pg_stat_statements is reset
 * (track = all for that database), 20 load sessions loop on request_generation,
 * grant_purchased_credits and refund_purchase, a lock observer samples pg_locks ⋈
 * pg_stat_activity every 100 ms, and 3100 is applied with the CLI. Probes on fresh copies: (i) a
 * session holding a credit_balances row FOR UPDATE makes the apply fail with 55P03 after about
 * 5 s; (ii) a dry-run copy with statement_timeout 50ms fails with 57014. Both leave the database
 * unchanged (R3 criteria) and a later plain apply succeeds. Synthetic data, local only.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  cloneDb,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  evidence,
  leftovers,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  migrationVersions,
  type Db,
} from './harness';
import { buildScale, type ScaleExpect } from './scale';
import { historyPlan } from '../../scripts/wp3-perf-2/core.mjs';
import { firingChecks, postconditionsHold, saveEvidence } from './checks';

const N = Number(process.env.M7_R5_N ?? 5000);
const PROBES = process.env.M7_R5_PROBES !== '0';
const SESSIONS = 20;
const HOST = process.env.M7_DB_HOST ?? '127.0.0.1:54322';
const url = (user: string, db: string) => `postgresql://${user}:postgres@${HOST}/${db}`;
const TABLES = [
  'public.credit_balances',
  'public.payments',
  'public.subscription_allowances',
  'public.credit_reservations',
  'public.credit_transactions',
];
const NO_LOTS = { grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 };

let base: Db;
let ex: ScaleExpect;
const report: Record<string, unknown> = { organisations: N };
type LoadPrep = { gen: unknown[][]; grantOrgs: string[]; refund: { paymentId: string; left: number }[] };
let prep: LoadPrep;

beforeAll(async () => {
  base = await createDb(`r5_base_${N}`);
  ex = await buildScale(base, N);
  report.generator = ex;
  console.log(`R5 generator: ${JSON.stringify(ex)}`);

  // Load inputs, prepared at 3000 before any copy is taken (synthetic organisations of their own).
  const t = performance.now();
  const genOrgs = [];
  for (let i = 0; i < 40; i++) {
    const u = await base.createUser(`M7 load gen ${i}`);
    for (let k = 0; k < 4; k++) await base.buyPack(u.orgId, 25);
    genOrgs.push(u);
  }
  const gen: unknown[][] = [];
  await Promise.all(
    genOrgs.map(async (u) => {
      for (let k = 0; k < 60; k++) gen.push(await base.prepareGeneration(u));
    }),
  );
  const refund: LoadPrep['refund'] = [];
  for (let i = 0; i < 40; i++) {
    const u = await base.createUser(`M7 load refund ${i}`);
    refund.push({ paymentId: (await base.buyPack(u.orgId, 25)).paymentId, left: 25 });
  }
  const grantOrgs = (await base.sql<{ id: string }>(`select id from public.organisations order by id limit 400`)).map(
    (r) => r.id,
  );
  prep = { gen, grantOrgs, refund };
  report.load_prep_s = (performance.now() - t) / 1000;

  // Reconciliation before: P1-P6 and reconcile_balances() (v1) report nothing.
  const firing = await firingChecks(base);
  const v1 = await base.asService(async (c) => (await c.query(`select * from public.reconcile_balances()`)).rows);
  report.before = { preconditions_firing: firing, reconcile_balances_v1: v1.length };
  expect(firing, 'P1-P6 before').toEqual({});
  expect(v1, 'reconcile_balances v1 before').toEqual([]);
}, 7_200_000);

afterAll(async () => {
  await saveEvidence(`r5-${N}`, report);
  if (process.env.M7_KEEP !== '1' && base) await dropDb(base);
  await closeHarness();
});

async function counts(db: Db) {
  const one = async (q: string) => (await db.one<{ n: number }>(q)).n;
  return {
    organisations: await one(`select count(*)::int as n from public.organisations`),
    balances: await one(`select count(*)::int as n from public.credit_balances`),
    allowances: await one(`select count(*)::int as n from public.subscription_allowances`),
    allowances_by_status: await db.sql(
      `select status::text, count(*)::int as n from public.subscription_allowances group by 1 order by 1`,
    ),
    orgs_with_purchased_ledger: await one(
      `select count(distinct organisation_id)::int as n from public.credit_transactions where source = 'purchased'`,
    ),
    reservations: await db.sql<{ source: string; status: string; n: number }>(
      `select source::text, status::text, count(*)::int as n from public.credit_reservations group by 1, 2 order by 1, 2`,
    ),
    ledger_rows: await one(`select count(*)::int as n from public.credit_transactions`),
    payments: await one(`select count(*)::int as n from public.payments`),
    disputes: await db.sql(
      `select dispute_status::text as status, count(*)::int as n from public.payments where dispute_status is not null group by 1 order by 1`,
    ),
  };
}

/** pg_stat_statements rows of the migration, attributed to the steps of §5.2. */
async function statementsByStep(admin: pg.Client, dbName: string, sql: string) {
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const file = squash(sql);
  const steps = [...file.matchAll(/-- Steps? (\d+(?:-\d+)?):/g)].map((m) => ({ step: m[1], at: m.index! }));
  const rows = (
    await admin.query(
      `select toplevel, calls::int, total_exec_time, max_exec_time, rows::bigint::text as rows, query
         from extensions.pg_stat_statements
        where dbid = (select oid from pg_database where datname = $1)`,
      [dbName],
    )
  ).rows as {
    toplevel: boolean;
    calls: number;
    total_exec_time: number;
    max_exec_time: number;
    rows: string;
    query: string;
  }[];
  const per: Record<string, { statements: number; calls: number; total_ms: number; max_ms: number; rows: number }> = {};
  const matched: { step: string; ms: number; max_ms: number; rows: string; query: string }[] = [];
  for (const r of rows.filter((x) => x.toplevel)) {
    // The statement's own beginning (utility statements are stored verbatim; normalised ones up to
    // their first placeholder), so a text repeated inside an earlier function body cannot match.
    const fragment = squash(r.query).split(/\$\d+/)[0].slice(0, 160);
    if (fragment.length < 25) continue;
    const at = file.indexOf(fragment);
    if (at < 0) continue;
    // A statement that starts with a step header belongs to that step (its text includes the header).
    const own = /^(?:-- -+ )?-- Steps? (\d+(?:-\d+)?):/.exec(squash(r.query))?.[1];
    const step = own ?? [...steps].reverse().find((s) => s.at <= at)?.step ?? 'header';
    per[step] ??= { statements: 0, calls: 0, total_ms: 0, max_ms: 0, rows: 0 };
    per[step].statements++;
    per[step].calls += r.calls;
    per[step].total_ms += r.total_exec_time;
    per[step].max_ms = Math.max(per[step].max_ms, r.max_exec_time);
    per[step].rows += Number(r.rows);
    matched.push({
      step,
      ms: r.total_exec_time,
      max_ms: r.max_exec_time,
      rows: r.rows,
      query: squash(r.query).slice(0, 120),
    });
  }
  matched.sort((a, b) => b.max_ms - a.max_ms);
  return {
    per_step: per,
    top: matched.slice(0, 15),
    matched: matched.length,
    toplevel_rows: rows.filter((x) => x.toplevel).length,
  };
}

type Op = { kind: string; start: number; end: number; ms: number; ok: boolean; code?: string; message?: string };

function startLoad(db: Db, t0: number) {
  let stop = false;
  const ops: Op[] = [];
  const pids: number[] = [];
  const gen = [...prep.gen];
  const run = async (i: number) => {
    const c = new pg.Client({ connectionString: url('postgres', db.name), application_name: `m7-load-${i}` });
    c.on('error', () => {});
    await c.connect();
    pids.push((await c.query('select pg_backend_pid() as p')).rows[0].p);
    let r = (i + 1) * 7919;
    const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
    while (!stop) {
      const x = rnd();
      let kind: string;
      let q: string;
      let args: unknown[];
      const refund = prep.refund.find((p) => p.left > 0 && rnd() < 0.2);
      if (x < 0.4 && gen.length) {
        kind = 'request_generation';
        args = [...gen.pop()!, `gen_m7_load_${randomUUID()}`];
        q = `select public.request_generation(${args.map((_, k) => `$${k + 1}`).join(', ')}) as v`;
      } else if (x < 0.7 || !refund) {
        kind = 'grant_purchased_credits';
        args = [
          prep.grantOrgs[Math.floor(rnd() * prep.grantOrgs.length)],
          'credits_1',
          `cs_m7_load_${randomUUID()}`,
          db.paymentJson(129),
        ];
        q = `select public.grant_purchased_credits($1, $2, $3, $4) as v`;
      } else {
        kind = 'refund_purchase';
        refund.left--;
        args = [refund.paymentId, 1, 0, 'M7 load refund', `refund_m7_load_${randomUUID()}`];
        q = `select public.refund_purchase($1, $2, $3, $4, $5) as v`;
      }
      const start = performance.now() - t0;
      try {
        await c.query('begin');
        await c.query(`select set_config('role', 'service_role', true)`);
        await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        const v = (await c.query(q, args)).rows[0].v;
        await c.query('commit');
        const end = performance.now() - t0;
        const refused = kind === 'request_generation' && !v?.generation_job_id;
        ops.push({ kind, start, end, ms: end - start, ok: !refused, message: refused ? JSON.stringify(v) : undefined });
      } catch (e) {
        await c.query('rollback').catch(() => {});
        const end = performance.now() - t0;
        const err = e as { code?: string; message: string };
        ops.push({ kind, start, end, ms: end - start, ok: false, code: err.code, message: err.message });
      }
      await new Promise((res) => setTimeout(res, 5));
    }
    await c.end();
  };
  const all = Promise.all(Array.from({ length: SESSIONS }, (_, i) => run(i)));
  return {
    ops,
    pids,
    async stop() {
      stop = true;
      await all;
    },
  };
}

function startObserver(dbName: string, t0: number) {
  // Relation names resolve only in the database that owns them, so the observer connects there.
  const samples: {
    t: number;
    rows: { pid: number; app: string; rel: string; mode: string; granted: boolean; q: string }[];
  }[] = [];
  let stop = false;
  const admin = new pg.Client({ connectionString: url('supabase_admin', dbName), application_name: 'm7-observer' });
  admin.on('error', () => {});
  const done = (async () => {
    await admin.connect();
    while (!stop) {
      const t = performance.now() - t0;
      const rows = (
        await admin.query(
          `select a.pid, a.application_name as app, n.nspname || '.' || c.relname as rel, l.mode, l.granted,
                  left(a.query, 60) as q
             from pg_locks l join pg_stat_activity a on a.pid = l.pid
             join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
            where a.datname = $1 and l.locktype = 'relation' and l.database = (select oid from pg_database where datname = $1)
              and n.nspname || '.' || c.relname = any($2)`,
          [dbName, TABLES],
        )
      ).rows;
      samples.push({ t, rows });
      await new Promise((r) => setTimeout(r, 100));
    }
    await admin.end();
  })();
  return {
    samples,
    async stop() {
      stop = true;
      await done;
    },
  };
}

describe(`R5: 3100 at ${N} organisations`, () => {
  it('applies under load: counts, durations, locks, waits and reconciliation', async () => {
    const db = await cloneDb(base, `r5_main_${N}`);
    try {
      const sql = await migration3100();
      const pre = await counts(db);
      const fpBefore = await dataFingerprints(db);
      report.counts_before = pre;

      // Expected numbers against the database before the apply. scale.ts reports the months it PLANS. A lost
      // dispute about a yearly invoice ends the paid time (docs/billing/stripe.md, D8), so fewer allowances exist.
      // historyPlan() repeats the same decisions without the database and applies that rule.
      const history = historyPlan(N);
      expect(
        [history.planned, history.profiles, history.packs, history.invoiceDisputes],
        'the same decisions as the generator',
      ).toEqual([ex.allowances, ex.profiles, ex.packs, ex.invoiceDisputes]);
      const allowances = history.allowances;
      expect(pre.allowances, 'allowances = expected history').toBe(allowances);
      const resv = (status: string) => pre.reservations.filter((r) => r.status === status).reduce((a, r) => a + r.n, 0);
      expect(resv('consumed'), 'consumed reservations').toBe(ex.reservations.consumed);
      expect(resv('released'), 'released reservations').toBe(ex.reservations.released);
      expect(resv('held'), 'held reservations').toBe(ex.reservations.held);

      const admin = new pg.Client({ connectionString: url('supabase_admin', db.name) });
      await admin.connect();
      await admin.query(`alter database ${db.name} set pg_stat_statements.track = 'all'`);
      await admin.query(`select extensions.pg_stat_statements_reset()`);

      const t0 = performance.now();
      const observer = startObserver(db.name, t0);
      const load = startLoad(db, t0);
      await new Promise((r) => setTimeout(r, 3000));
      const applyStart = performance.now() - t0;
      const r = await applyWithCli(db, { [MIGRATION_3100]: sql });
      const applyEnd = performance.now() - t0;
      await new Promise((r2) => setTimeout(r2, 3000));
      await load.stop();
      await observer.stop();
      console.log(`R5 apply: exit ${r.code} in ${r.ms} ms`);
      if (r.code !== 0) console.log(r.output);

      const stats = await statementsByStep(admin, db.name, sql);
      await admin.query(`alter database ${db.name} reset pg_stat_statements.track`);
      await admin.end();

      // Locks: the migration backend is the one asking for ExclusiveLock on these tables (step 1).
      const migPid = observer.samples
        .flatMap((s) => s.rows)
        .find((x) => x.mode === 'ExclusiveLock' && !load.pids.includes(x.pid))?.pid;
      const mig = observer.samples
        .map((s) => ({ t: s.t, rows: s.rows.filter((x) => x.pid === migPid) }))
        .filter((s) => s.rows.length);
      const allHeld = mig.find((s) =>
        TABLES.every((tb) => s.rows.some((x) => x.rel === tb && x.mode === 'ExclusiveLock' && x.granted)),
      );
      const waiting = mig.filter((s) => s.rows.some((x) => !x.granted));
      const loadWaitSamples = observer.samples.filter((s) =>
        s.rows.some((x) => load.pids.includes(x.pid) && !x.granted),
      ).length;
      const ops = load.ops;
      const during = ops.filter((o) => o.start < applyEnd && o.end > applyStart);
      const before = ops.filter((o) => o.end < applyStart);
      const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * q)] ?? 0;
      const failures = ops.filter((o) => !o.ok);
      const lockFailures = failures.filter((o) => ['55P03', '57014', '40P01', '40001'].includes(o.code ?? ''));
      const blocked = during.filter(
        (o) =>
          o.ms >
          Math.max(
            250,
            p(
              before.map((b) => b.ms),
              0.99,
            ) * 3,
          ),
      );
      const locks = {
        migration_pid_seen: migPid ?? null,
        first_seen_ms_after_cli_start: mig[0] ? mig[0].t - applyStart : null,
        all_five_held_ms_after_cli_start: allHeld ? allHeld.t - applyStart : null,
        samples_migration_waiting: waiting.length,
        migration_wait_ms_approx: waiting.length * 100,
        samples_with_a_load_session_waiting: loadWaitSamples,
        observer_samples: observer.samples.length,
      };
      const loadReport = {
        sessions: SESSIONS,
        operations: ops.length,
        by_kind: Object.fromEntries(
          ['request_generation', 'grant_purchased_credits', 'refund_purchase'].map((k) => [
            k,
            {
              ok: ops.filter((o) => o.kind === k && o.ok).length,
              failed: ops.filter((o) => o.kind === k && !o.ok).length,
            },
          ]),
        ),
        baseline_ms: {
          p50: p(
            before.map((o) => o.ms),
            0.5,
          ),
          p99: p(
            before.map((o) => o.ms),
            0.99,
          ),
        },
        overlapping_apply: during.length,
        blocked_by_apply: blocked.length,
        longest_wait_ms: Math.max(0, ...ops.map((o) => o.ms)),
        completed_after_commit: blocked.filter((o) => o.end >= applyEnd - 50).length,
        failures: failures.slice(0, 20),
        failures_total: failures.length,
        lock_or_deadlock_failures: lockFailures.length,
        retries: 0,
      };
      report.apply = {
        exit: r.code,
        cli_ms: r.ms,
        apply_window_ms: [applyStart, applyEnd],
        statements: stats,
      };
      report.locks = locks;
      report.load = loadReport;
      console.log(`R5 locks: ${JSON.stringify(locks)}`);
      console.log(`R5 load: ${JSON.stringify({ ...loadReport, failures: loadReport.failures.slice(0, 5) })}`);
      console.log(`R5 steps: ${JSON.stringify(stats.per_step)}`);

      expect(r.code, 'apply exit').toBe(0);
      expect((await migrationVersions(db)).at(-1)).toBe('20261216003100');

      // Counts processed by the migration (lots created in its transaction share one created_at).
      const lotCounts = await db.one<{ sub: number; pool: number }>(
        `select count(*) filter (where source = 'subscription')::int as sub,
                  count(*) filter (where source = 'purchased_pool')::int as pool
             from public.credit_grants
            where created_at = (select min(created_at) from public.credit_grants)`,
      );
      report.counts_processed = {
        subscription_lots: lotCounts.sub,
        pool_lots: lotCounts.pool,
        expected_subscription_lots: allowances,
        purchased_orgs_before_load: pre.orgs_with_purchased_ledger,
        generator_orgs_with_purchased_ledger: ex.orgsWithPurchasedLedger,
        reservations_backfilled: pre.reservations,
        ledger_rows_fingerprinted: pre.ledger_rows,
        organisations_snapshotted: pre.balances,
      };
      expect(lotCounts.sub, 'subscription lots').toBe(allowances);
      // The generator's purchased organisations plus the load-preparation organisations.
      // Pool lots: every organisation with purchased history when 3100 ran. The load sessions start
      // 3 s before the apply, and their pack grants reach organisations with no history yet.
      const atApply = await db.one<{ n: number }>(
        `select count(distinct organisation_id)::int as n from public.credit_transactions
            where source = 'purchased' and created_at < (select min(created_at) from public.credit_grants)`,
      );
      (report.counts_processed as Record<string, unknown>).orgs_with_purchased_ledger_at_apply = atApply.n;
      expect(lotCounts.pool, 'pool lots').toBe(atApply.n);
      // Before any load: the generator's organisations plus the 80 load-preparation organisations.
      expect(pre.orgs_with_purchased_ledger, 'purchased organisations before load').toBe(
        ex.orgsWithPurchasedLedger + 80,
      );

      // Load: only waits, never fails because of the migration.
      expect(lockFailures, 'load failures from locks or timeouts').toEqual([]);
      expect(failures, 'load failures').toEqual([]);

      // Reconciliation after (Q1-Q8, Q6b ran inside the apply): v2, lots, one billing_ledger_check.
      await postconditionsHold(db);
      const fpAfter = await dataFingerprints(db);
      report.after = { reconcile_balances_v2: 0, reconcile_lots: 0, billing_ledger_check: 0 };
      // Statement threshold: no migration statement over 30 s.
      const slowest = Math.max(0, ...Object.values(stats.per_step).map((s) => s.max_ms));
      report.slowest_statement_ms = slowest;
      expect(slowest, 'slowest migration statement (ms)').toBeLessThan(30_000);
      expect((fpAfter.columns as string[]).filter((c) => !(fpBefore.columns as string[]).includes(c))).toEqual([
        'grant_id',
      ]);
    } finally {
      if (process.env.M7_KEEP !== '1') await dropDb(db);
    }
  }, 3_600_000);

  it.runIf(PROBES)(
    'probe (i): a held credit_balances row lock makes the apply fail with 55P03 after about 5 s',
    async () => {
      const db = await cloneDb(base, `r5_p1_${N}`);
      const holder = new pg.Client({ connectionString: url('postgres', db.name), application_name: 'm7-holder' });
      try {
        const before = await evidence(db);
        await holder.connect();
        await holder.query('begin');
        await holder.query(
          `select organisation_id from public.credit_balances order by organisation_id limit 1 for update`,
        );
        const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
        await holder.query('rollback');
        await holder.end();
        const line = r.output.split('\n').find((l) => /55P03|lock timeout/i.test(l)) ?? null;
        const after = await evidence(db);
        const out = {
          exit: r.code,
          ms: r.ms,
          error: line,
          identical: JSON.stringify(after) === JSON.stringify(before),
        };
        console.log(`R5 probe (i): ${JSON.stringify(out)}`);
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(/55P03/);
        expect(r.ms).toBeGreaterThanOrEqual(5000);
        expect(r.ms).toBeLessThan(15000);
        expect(after).toEqual(before);
        expect(await lotObjects(db)).toEqual(NO_LOTS);
        expect(await leftovers(db)).toEqual([]);
        const retry = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
        expect(retry.code, 'later plain apply').toBe(0);
        await postconditionsHold(db);
        report.probe_i = { ...out, retry: { exit: retry.code, ms: retry.ms } };
      } finally {
        await holder.end().catch(() => {});
        if (process.env.M7_KEEP !== '1') await dropDb(db);
      }
    },
    1_800_000,
  );

  it.runIf(PROBES)(
    'probe (ii): statement_timeout 50ms fails with 57014 and changes nothing',
    async () => {
      const db = await cloneDb(base, `r5_p2_${N}`);
      try {
        const sql = await migration3100();
        const marker = `set_config('statement_timeout', '120s', true)`;
        expect(sql.split(marker).length, 'one statement_timeout setting').toBe(2);
        const before = await evidence(db);
        const r = await applyWithCli(db, {
          [MIGRATION_3100]: sql.replace(marker, `set_config('statement_timeout', '50ms', true)`),
        });
        const line = r.output.split('\n').find((l) => /57014|statement timeout/i.test(l)) ?? null;
        const after = await evidence(db);
        const out = {
          exit: r.code,
          ms: r.ms,
          error: line,
          identical: JSON.stringify(after) === JSON.stringify(before),
        };
        console.log(`R5 probe (ii): ${JSON.stringify(out)}`);
        if (r.code === 0 || !/57014/.test(r.output)) console.log(r.output.slice(0, 4000));
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(/57014/);
        expect(after).toEqual(before);
        expect(await lotObjects(db)).toEqual(NO_LOTS);
        expect(await leftovers(db)).toEqual([]);
        const retry = await applyWithCli(db, { [MIGRATION_3100]: sql });
        expect(retry.code, 'later plain apply').toBe(0);
        await postconditionsHold(db);
        report.probe_ii = { ...out, retry: { exit: retry.code, ms: retry.ms } };
      } finally {
        if (process.env.M7_KEEP !== '1') await dropDb(db);
      }
    },
    1_800_000,
  );
});
