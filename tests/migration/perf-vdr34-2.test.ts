/**
 * V-DR34-2: the supplementary, separately frozen D-R3-4 verification authorised by the owner on
 * 2026-12-18 (FR-Q3, Option 3-b-i; docs/reviews/milestone-7-stage-4b-fresh-review-owner-decision-pack.md
 * §8; protocol docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md). LOCAL stack, local disposable
 * databases and synthetic data only. Never run on shared CI runners.
 *
 * Sides: `twin` = 3100–3700 (accepted Stage 7.4a schema), `meas` = 3100–3860 (Stage 7.4b with O-1).
 * Both are cloned from `m7_base`; the twin is created first, as in step 9 (fixed order, recorded; protocol
 * §3). Switches plan_changes, credit_rollover and signup_credits stay off in both.
 *
 * Workload: copied verbatim from tests/migration/perf-rev3.test.ts (step 9's instrument, which is
 * NOT modified), with one change required by FR-Q3 "symmetric workloads": the measured-only
 * `terms_lookup` probe is not run, so both sides execute exactly the same phases and calls. The
 * 22 measurements are the 11 operation types × {single, concurrent}.
 *
 * Sizes are REQUIRED and explicit (no defaults): M7_VDR_CYCLES, M7_VDR_CONC_CYCLES, M7_VDR_SESSIONS,
 * M7_VDR_WARMUP, M7_VDR_ROUNDS. Output directory: M7_VDR_OUT (required). M7_VDR_LABEL names the
 * run (`validation` runs are never results).
 *
 * Order: 4 rounds in ABBA order (twin→meas, meas→twin, meas→twin, twin→meas); in each round both
 * single batches in pair order, then both concurrent batches in pair order: 16 batches.
 *
 * Around every batch (both sides, identically): the pre-check (§5 of the protocol; up to 6 attempts
 * 10 s apart before the batch starts); fresh connection pools and pg_stat_reset() before; pools
 * closed after (which flushes function statistics), pg_stat_user_functions captured, and both
 * databases reconciled. Every raw sample of every batch, valid or not, is written to M7_VDR_OUT.
 *
 * Invalid batch (pre-defined, protocol §8): the batch threw (harness crash or failed assertion,
 * including any timed call that failed); no pre-check attempt passed; reconciliation of either
 * database non-zero afterwards. The first invalid batch: its whole round is repeated once, in the
 * same order. A second invalid batch anywhere: the run stops (owner review). No sample is removed.
 *
 * The verdict is NOT computed here: scripts/vdr34-2/analyse.mjs computes it from the raw samples.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  createDb,
  dropDb,
  MIGRATION_3100,
  MIGRATION_3200,
  MIGRATION_3300,
  readRepo,
  stage72Files,
  ROOT,
  type Db,
} from './harness';

// ---------------------------------------------------------------------------------------------
// Configuration: explicit, no defaults
// ---------------------------------------------------------------------------------------------
function required(name: string): number {
  const v = process.env[name];
  if (v === undefined || v === '' || !/^\d+$/.test(v)) throw new Error(`V-DR34-2: ${name} must be set explicitly`);
  return Number(v);
}
const CYCLES = required('M7_VDR_CYCLES');
const CONC_CYCLES = required('M7_VDR_CONC_CYCLES');
const CONC = required('M7_VDR_SESSIONS');
const WARMUP = required('M7_VDR_WARMUP');
const ROUNDS = required('M7_VDR_ROUNDS');
if (CYCLES < 1 || CONC_CYCLES < 1 || CONC < 1 || ROUNDS < 1 || ROUNDS > 4 || WARMUP >= Math.min(CYCLES, CONC_CYCLES))
  throw new Error('V-DR34-2: sizes out of range (cycles, sessions >= 1; rounds 1-4; warm-up below the cycle counts)');
const OUT = process.env.M7_VDR_OUT ?? '';
if (!OUT) throw new Error('V-DR34-2: M7_VDR_OUT must be set explicitly');
const LABEL = process.env.M7_VDR_LABEL ?? 'unlabelled';
const keep = process.env.M7_KEEP === '1';

const T0 = '2027-01-10T12:00:00Z';
const STAGE_73C = [
  '20261217003400_catalogue_offered.sql',
  '20261217003500_catalogue_tiers.sql',
  '20261217003600_price_link_guard.sql',
];
const M3700 = '20261217003700_subscription_change_safety.sql';
const M3800 = '20261217003800_plan_changes.sql';
const O1_FILES = ['20261218003850_invoice_read_context.sql', '20261218003860_invoice_write_classification.sql'];
/** ABBA: the first side of each round's pair. */
const ABBA: ('twin' | 'meas')[][] = [
  ['twin', 'meas'],
  ['meas', 'twin'],
  ['meas', 'twin'],
  ['twin', 'meas'],
];
const PRECHECK_ATTEMPTS = 6;
const PRECHECK_WAIT_MS = 10_000;
const IDLE_CPU_LIMIT_PCT = 15;

type Samples = Record<string, number[]>;
type Side = 'twin' | 'meas';

// ---------------------------------------------------------------------------------------------
// Workload: verbatim from perf-rev3.test.ts, without the measured-only terms_lookup probe
// ---------------------------------------------------------------------------------------------
async function timed<T>(s: Samples, op: string, record: boolean, f: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const v = await f();
  if (record) (s[op] ??= []).push(performance.now() - t);
  return v;
}

/** Purchased paths for one fresh organisation. */
async function purchasedCycle(db: Db, s: Samples, record: boolean) {
  const u = await db.createUser('M7 perf purchased');
  const g = await timed(s, 'grant', record, () =>
    db.svc<{ payment_id: string }>('grant_purchased_credits', [
      u.orgId,
      'credits_10',
      `cs_m7_perf_${randomUUID()}`,
      db.paymentJson(1290),
    ]),
  );
  const pi = `pi_m7_${randomUUID()}`;
  const ch = `ch_m7_${randomUUID()}`;
  await db.svc('link_payment_charge', [g.payment_id, pi, ch]);
  const adminUser = await db.platformAdmin();
  await timed(s, 'admin_adjustment', record, () =>
    db.svc('admin_adjust_credits', [u.orgId, adminUser, 1, 'M7 perf', `adj_m7_${randomUUID()}`]),
  );
  for (const outcome of ['success', 'fatal'] as const) {
    const args = [...(await db.prepareGeneration(u)), `gen_m7_perf_${randomUUID()}`];
    const h = await timed(s, 'purchased_hold', record, () =>
      db.svc<{ generation_job_id: string }>('request_generation', args),
    );
    const { job_id } = await db.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      h.generation_job_id,
    ]);
    const job = await claim(db, job_id);
    if (outcome === 'success')
      await timed(s, 'commit', record, () =>
        db.svc('commit_generation', [
          h.generation_job_id,
          job.lease_token,
          `org/${randomUUID()}.pdf`,
          'a'.repeat(64),
          1234,
          JSON.stringify({ template: 'm7', pages: 1 }),
        ]),
      );
    else
      await timed(s, 'release', record, () =>
        db.svc('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'M7 perf failure', false]),
      );
  }
  const d = `dp_m7_${randomUUID()}`;
  await timed(s, 'dispute_hold', record, () => db.svc('record_dispute', [pi, ch, d, 'needs_response']));
  await timed(s, 'dispute_release', record, () => db.svc('record_dispute', [pi, ch, d, 'won']));
  await timed(s, 'refund', record, () =>
    db.svc('refund_purchase', [g.payment_id, 1, 129, 'M7 perf refund', `refund_m7_${randomUUID()}`]),
  );
}

/** Claims one specific job (untimed), serialised per database (verbatim). */
const claimLocks = new Map<string, Promise<unknown>>();
async function claim(db: Db, jobId: string) {
  const prev = claimLocks.get(db.name) ?? Promise.resolve();
  const next = prev.then(async () => {
    await db.sql(
      `update public.jobs set run_after = (select least(min(run_after), '2000-01-01') - interval '1 second'
                                             from public.jobs where status in ('queued','retry_scheduled'))
        where id = $1 and status in ('queued','retry_scheduled')`,
      [jobId],
    );
    const rows = await db.asService(
      async (c) => (await c.query(`select * from public.claim_jobs('m7-perf', 1, null)`)).rows,
    );
    const job = rows.find((x: { id: string }) => x.id === jobId) as { id: string; lease_token: string } | undefined;
    if (!job) throw new Error(`job was not claimed: ${JSON.stringify(rows.map((r: { id: string }) => r.id))}`);
    return job;
  });
  claimLocks.set(
    db.name,
    next.catch(() => {}),
  );
  return next;
}

/** Subscription allocation and hold at T0 for one fresh organisation (no terms_lookup probe). */
async function subscriptionCycle(db: Db, s: Samples, record: boolean) {
  const u = await db.createUser('M7 perf subscription');
  const sub = `sub_m7_${randomUUID()}`;
  const end = addMonths(T0, 1);
  await db.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', T0, T0, end, false, null]);
  await timed(s, 'allocation', record, () =>
    db.svc('record_invoice_paid', [u.orgId, sub, `in_m7_${randomUUID()}`, T0, end, db.paymentJson(200)]),
  );
  const args = [...(await db.prepareGeneration(u)), `gen_m7_perf_${randomUUID()}`];
  await timed(s, 'subscription_hold', record, () => db.svc('request_generation', args));
  return u;
}

/**
 * Like Promise.all, but on failure waits for every session to settle before rethrowing the first error, so
 * that no orphan session keeps running into the next batch (protocol §4 item 2: failure path only; the workload calls
 * are unchanged).
 */
async function all<T>(ps: Promise<T>[]): Promise<T[]> {
  const r = await Promise.allSettled(ps);
  const bad = r.find((x): x is PromiseRejectedResult => x.status === 'rejected');
  if (bad) throw bad.reason;
  return r.map((x) => (x as PromiseFulfilledResult<T>).value);
}

/** `s` is supplied by the caller so that the samples of a batch that fails are still preserved. */
async function runBatch(db: Db, cycles: number, sessions: number, s: Samples): Promise<Samples> {
  await db.setClock(null);
  await all(
    Array.from({ length: sessions }, async () => {
      for (let i = 0; i < cycles; i++) await purchasedCycle(db, s, i >= WARMUP);
    }),
  );
  await db.setClock(T0);
  const subs: { u: { orgId: string }; record: boolean }[][] = await all(
    Array.from({ length: sessions }, async () => {
      const out: { u: { orgId: string }; record: boolean }[] = [];
      for (let i = 0; i < cycles; i++)
        out.push({ u: await subscriptionCycle(db, s, i >= WARMUP), record: i >= WARMUP });
      return out;
    }),
  );
  await db.setClock(addMonths(T0, 1).replace('T12', 'T13'));
  await all(
    subs.map(async (list) => {
      for (const { u, record } of list)
        await timed(s, 'expiry', record, () => db.svc('ensure_current_allowance', [u.orgId]));
    }),
  );
  await db.setClock(null);
  return s;
}

// ---------------------------------------------------------------------------------------------
// Pre-check (protocol §5): the step 9 checks, in-process, excluding this run's own process tree
// ---------------------------------------------------------------------------------------------
const sh = (cmd: string, a: string[]) =>
  execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) as string;

async function cpuBusy(ms: number) {
  const read = () => {
    const f = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    return { idle: f[3] + (f[4] ?? 0), total: f.reduce((x, y) => x + y, 0) };
  };
  const a = read();
  await new Promise((r) => setTimeout(r, ms));
  const b = read();
  return Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 1000) / 10;
}

/** Identical to step 9's run-pairs.mjs. */
const COMPETING =
  /(vitest|next (dev|build|start)|\btsc\b|eslint|prettier|playwright|chrom(e|ium)|npm (run|ci|install|test|exec)|webpack|verapdf|pg_dump|pg_restore|supabase (db|start|stop))/;
const SESSION_TOOL = /(@playwright\/mcp|playwright-mcp)/;
const EXPECTED_CONTAINER = /^(supabase_[a-z]+_pif-studio|pif-stripe-mock|pif-clamav)$/;

type Proc = { pid: number; ppid: number; stat: string; args: string };
function processes(): Proc[] {
  return sh('ps', ['-eo', 'pid=,ppid=,stat=,args='])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [pid, ppid, stat] = l.split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), stat, args: l.replace(/^\d+\s+\d+\s+\S+\s+/, '') };
    });
}
/**
 * This run's own processes (protocol §5): (a) every ancestor of this process (launchers waiting on the run,
 * e.g. the shell, `timeout`, `npm exec`), and (b) every descendant of the topmost wrapper of the run, found
 * by climbing only through node/npm/npx/vitest/sh/timeout programs (judged by the program name, not by text
 * anywhere in the command line). Other children of an ancestor (siblings of the launcher) are NOT own.
 */
function ownTree(all: Proc[]): { own: Set<number>; root: number } {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const prog = (p: Proc | undefined) => (p?.args.split(/\s+/)[0] ?? '').split('/').pop() ?? '';
  const ancestors = new Set<number>();
  for (let p = byPid.get(process.pid); p && p.ppid > 0; p = byPid.get(p.ppid)) ancestors.add(p.ppid);
  let root = process.pid;
  for (let p = byPid.get(process.pid); p && p.ppid > 1; p = byPid.get(p.ppid)) {
    const parent = byPid.get(p.ppid);
    if (!parent || !/^(node|npm|npx|vitest|sh|timeout)$/.test(prog(parent))) break;
    root = parent.pid;
  }
  const own = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of all)
      if (!own.has(p.pid) && own.has(p.ppid)) {
        own.add(p.pid);
        grew = true;
      }
  }
  for (const a of ancestors) own.add(a);
  return { own, root };
}

async function precheck() {
  const all = processes();
  const { own, root } = ownTree(all);
  const matched = all.filter((p) => !own.has(p.pid) && COMPETING.test(p.args));
  const zombies = matched.filter((p) => p.stat.startsWith('Z')); // ratified rule (FR-Q2): recorded, not counted
  const procs = matched.filter((p) => !p.stat.startsWith('Z'));
  const ignored = procs.filter((p) => SESSION_TOOL.test(p.args));
  const competingProcs = procs.filter((p) => !SESSION_TOOL.test(p.args));
  const containers = sh('docker', ['ps', '--format', '{{.Names}}']).split('\n').filter(Boolean);
  const unexpected = containers.filter((c) => !EXPECTED_CONTAINER.test(c));
  const active = sh('docker', [
    'exec',
    'supabase_db_pif-studio',
    'psql',
    '-U',
    'postgres',
    '-At',
    '-c',
    `select coalesce(string_agg(datname || ':' || coalesce(application_name, '') || ':' || left(query, 60), ' | '), '')
       from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() and backend_type = 'client backend'`,
  ]).trim();
  const busy = await cpuBusy(2000);
  const competing =
    competingProcs.length > 0 || unexpected.length > 0 || active.length > 0 || busy > IDLE_CPU_LIMIT_PCT;
  return {
    at: new Date().toISOString(),
    competing,
    procs: competingProcs,
    own_root: all.find((p) => p.pid === root) ?? { pid: root },
    own_process_tree: all
      .filter((p) => own.has(p.pid))
      .map((p) => ({ pid: p.pid, ppid: p.ppid, args: p.args.slice(0, 200) })),
    ignored_session_tools: ignored,
    zombies,
    idle_cpu_limit_pct: IDLE_CPU_LIMIT_PCT,
    unexpected_containers: unexpected,
    containers,
    active_backends: active,
    cpu_busy_pct_2s: busy,
    loadavg: os.loadavg(),
  };
}

// ---------------------------------------------------------------------------------------------
// Batch bracket: identical on both sides
// ---------------------------------------------------------------------------------------------
async function reconcile(db: Db) {
  return db.asService(async (c) => ({
    balances: (await c.query(`select * from public.reconcile_balances()`)).rows,
    lots: (await c.query(`select * from public.reconcile_lots()`)).rows,
  }));
}
async function functionStats(db: Db) {
  return db.sql(
    `select schemaname, funcname, calls::int, round(total_time::numeric, 3) as total_ms,
            round(self_time::numeric, 3) as self_ms
       from pg_stat_user_functions order by schemaname, funcname`,
  );
}

class InvalidBatch extends Error {
  constructor(
    message: string,
    readonly cause_kind: 'precheck' | 'crash' | 'reconciliation',
  ) {
    super(message);
  }
}

const write = (name: string, data: unknown) => writeFileSync(path.join(OUT, name), JSON.stringify(data) + '\n');
const log: unknown[] = [];
const note = (o: Record<string, unknown>) => {
  log.push({ at: new Date().toISOString(), ...o });
  write('run-log.json', log);
};

let batchSeq = 0;
/**
 * One batch. Any error raised anywhere inside it (pre-check commands, pool handling, the workload, statistics
 * capture, reconciliation) makes it an invalid batch of kind `crash` (protocol §8); the record is written first.
 */
async function batch(db: Db, side: Side, mode: 'single' | 'concurrent', round: number, attempt: number, dbs: Db[]) {
  const seq = ++batchSeq;
  const file = `batch-${String(seq).padStart(2, '0')}-r${round}a${attempt}-${mode}-${side}.json`;
  const record: Record<string, unknown> = { seq, round, attempt, mode, side, db: db.name, file };
  try {
    return await batchBody(db, mode, dbs, seq, file, record);
  } catch (e) {
    if (e instanceof InvalidBatch) throw e;
    record.valid = false;
    record.invalid = 'crash';
    record.error = String(e instanceof Error ? (e.stack ?? e.message) : e);
    write(file, record);
    throw new InvalidBatch(`batch ${seq} threw: ${String(e)}`, 'crash');
  }
}

async function batchBody(
  db: Db,
  mode: 'single' | 'concurrent',
  dbs: Db[],
  seq: number,
  file: string,
  record: Record<string, unknown>,
) {
  const prechecks: unknown[] = [];
  let ok = false;
  for (let i = 0; i < PRECHECK_ATTEMPTS && !ok; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, PRECHECK_WAIT_MS));
    const p = await precheck();
    prechecks.push(p);
    ok = !p.competing;
  }
  record.prechecks = prechecks;
  if (!ok) {
    record.valid = false;
    record.invalid = 'precheck';
    write(file, record);
    throw new InvalidBatch(`pre-check failed ${PRECHECK_ATTEMPTS} times before batch ${seq}`, 'precheck');
  }
  // Fresh pools and reset statistics (both sides identically).
  for (const d of dbs) {
    await d.close();
    d.reopen();
  }
  await db.asAdmin(['select pg_stat_reset()']);
  const started = new Date().toISOString();
  const samples: Samples = {};
  record.samples = samples; // kept even if the batch fails (written by the crash path)
  await runBatch(db, mode === 'single' ? CYCLES : CONC_CYCLES, mode === 'single' ? 1 : CONC, samples);
  record.started_at = started;
  record.finished_at = new Date().toISOString();
  // Close the pools: backend exit flushes their function statistics.
  await db.close();
  await new Promise((r) => setTimeout(r, 1000));
  db.reopen();
  record.function_stats = await functionStats(db);
  const recon: Record<string, unknown> = {};
  for (const d of dbs) recon[d.name] = await reconcile(d);
  record.reconciliation = recon;
  record.samples = samples;
  record.sample_counts = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, v.length]));
  const bad = Object.values(recon).some(
    (r) =>
      (r as { balances: unknown[]; lots: unknown[] }).balances.length > 0 || (r as { lots: unknown[] }).lots.length > 0,
  );
  record.valid = !bad;
  if (bad) {
    record.invalid = 'reconciliation';
    write(file, record);
    throw new InvalidBatch(`reconciliation non-zero after batch ${seq}`, 'reconciliation');
  }
  write(file, record);
  return { seq, file };
}

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

describe('V-DR34-2 supplementary D-R3-4 verification', () => {
  const dbs: Partial<Record<Side, Db>> = {};

  afterAll(async () => {
    if (!keep) {
      for (const d of Object.values(dbs)) if (d) await dropDb(d);
    }
    await closeHarness();
  });

  it('runs 4 ABBA rounds of single and concurrent batches on both sides and keeps every raw sample', async () => {
    mkdirSync(OUT, { recursive: true });
    const harnessFiles = [
      'tests/migration/perf-vdr34-2.test.ts',
      'tests/migration/harness.ts',
      'scripts/vdr34-2/analyse.mjs',
      'docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md',
      ...[MIGRATION_3100, MIGRATION_3200, MIGRATION_3300].map((f) => `supabase/migrations/${f}`),
      ...STAGE_73C.map((f) => `supabase/migrations/${f}`),
      `supabase/migrations/${M3700}`,
      `supabase/migrations/${M3800}`,
      ...O1_FILES.map((f) => `supabase/migrations/${f}`),
    ];
    const environment = {
      label: LABEL,
      config: {
        rounds: ROUNDS,
        order: ABBA.slice(0, ROUNDS),
        cycles_single: CYCLES,
        warmup_cycles: WARMUP,
        sessions_concurrent: CONC,
        cycles_per_session: CONC_CYCLES,
        precheck_attempts: PRECHECK_ATTEMPTS,
        precheck_wait_ms: PRECHECK_WAIT_MS,
        idle_cpu_limit_pct: IDLE_CPU_LIMIT_PCT,
      },
      commit: sh('git', ['-C', ROOT, 'rev-parse', 'HEAD']).trim(),
      worktree_clean: sh('git', ['-C', ROOT, 'status', '--porcelain']).trim() === '',
      file_sha256: Object.fromEntries(harnessFiles.map((f) => [f, sha256(readFileSync(path.join(ROOT, f)))])),
      host: { cpus: os.cpus().length, cpu_model: os.cpus()[0]?.model, mem_gb: Math.round(os.totalmem() / 2 ** 30) },
      node: process.version,
      // Recorded so that the analysis can check them (protocol §7, §9).
      pool_max: Number(process.env.M7_POOL_MAX ?? 8),
      keep_databases: keep,
      containers: sh('docker', ['ps', '--format', '{{.Names}} {{.Image}}']).split('\n').filter(Boolean),
      started_at: new Date().toISOString(),
    };
    write('environment.json', environment);

    // Creation order (protocol §3): twin first, measured second, as in step 9.
    dbs.twin = await createDb('vdr_twin');
    note({ event: 'created', side: 'twin', db: dbs.twin.name });
    dbs.meas = await createDb('vdr_meas');
    note({ event: 'created', side: 'meas', db: dbs.meas.name });
    const twin = dbs.twin;
    const meas = dbs.meas;
    const t = await applyWithCli(twin, {
      ...(await stage73cFiles()),
      [M3700]: await readRepo(`supabase/migrations/${M3700}`),
    });
    expect(t.code).toBe(0);
    const m = await applyWithCli(meas, {
      ...(await stage73cFiles()),
      [M3700]: await readRepo(`supabase/migrations/${M3700}`),
      [M3800]: await readRepo(`supabase/migrations/${M3800}`),
      ...Object.fromEntries(
        await Promise.all(O1_FILES.map(async (f) => [f, await readRepo(`supabase/migrations/${f}`)])),
      ),
    });
    expect(m.code).toBe(0);
    for (const d of [twin, meas]) {
      await d.setGenerationEnabled(true);
      // Server-side function timing on both databases (superuser setting; new sessions pick it up).
      await d.asAdmin([`alter database ${d.name} set track_functions = 'pl'`]);
    }
    const versions: Record<string, unknown> = {};
    for (const [k, d] of Object.entries({ twin, meas })) {
      versions[k] = {
        db: d.name,
        migrations: (
          await d.sql<{ v: string }>(`select version as v from supabase_migrations.schema_migrations order by 1`)
        ).map((r) => r.v),
        switches: await d.sql(`select key, enabled from app.feature_flags order by key`),
        pg: (await d.one<{ v: string }>(`select version() as v`)).v,
      };
    }
    write('databases.json', versions);

    const sides: Record<Side, Db> = { twin, meas };
    let invalid = 0;
    for (let round = 1; round <= ROUNDS; round++) {
      const pair = ABBA[round - 1];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          for (const mode of ['single', 'concurrent'] as const)
            for (const side of pair) {
              const b = await batch(sides[side], side, mode, round, attempt, [twin, meas]);
              note({ event: 'batch', round, attempt, mode, side, ...b });
            }
          note({ event: 'round_valid', round, attempt });
          break;
        } catch (e) {
          if (!(e instanceof InvalidBatch)) throw e;
          invalid++;
          note({
            event: 'invalid_batch',
            round,
            attempt,
            kind: e.cause_kind,
            message: e.message,
            invalid_count: invalid,
          });
          if (invalid >= 2 || attempt === 2) {
            note({ event: 'stopped', reason: 'second invalid batch: owner review required' });
            write('STOPPED.json', { reason: 'second invalid batch', round, attempt, message: e.message });
            throw new Error(`V-DR34-2 stopped: ${e.message}`);
          }
          note({ event: 'round_repeat', round, next_attempt: attempt + 1 });
        }
      }
    }
    note({ event: 'finished' });
    write('COMPLETED.json', { finished_at: new Date().toISOString(), invalid_batches: invalid });
  }, 14_400_000);
});

async function stage73cFiles(): Promise<Record<string, string>> {
  const files = await stage72Files();
  for (const f of STAGE_73C) files[f] = await readRepo(`supabase/migrations/${f}`);
  return files;
}
