#!/usr/bin/env node
/**
 * Stage 7.4b Option O-1, step 9 runner (frozen protocol:
 * docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md). Local stack, local disposable
 * databases and fake Stripe only. Runs the measure phase of tests/migration/perf-invoice-e2e.test.ts
 * for two sides in the approved order:
 *
 *   round 1: single a, single b, concurrent a, concurrent b
 *   round 2: single b, single a, concurrent b, concurrent a
 *   round 3: single a, single b, concurrent a, concurrent b
 *
 * Before every batch the competing-workload check runs and is recorded (O-4 §3.1). The runner
 * stops at the first invalid batch (check failed, non-zero exit: a timed call that is not
 * 200 `processed`, or a harness crash) and records the cause; it never re-runs anything itself.
 * Repeating a round (once, O-4 §3.2) is a separate, explicit invocation with --rounds <r> --attempt 2.
 *
 * Usage:
 *   node scripts/o1-step9/run-pairs.mjs --run <name> --out <dir> --rounds 1,2,3 [--attempt 1] [--trace]
 *        --a label=74a,db=m7_e2e_74a,cwd=<dir>,port=54411[,config=<vitest config>][,side=R]
 *        --b label=74b,db=m7_e2e_74b,cwd=<dir>,port=54412[,...]
 *        [--modes single,concurrent]
 *
 * The service-role key of the LOCAL stack is read from .env.local of this repository and passed
 * to the child through its environment only; it is never printed or written. PostgREST containers
 * are started by start-rest.mjs, not here.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const REPO = path.resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i < 0 ? d : args[i + 1];
};
const flag = (k) => args.includes(`--${k}`);
const side = (s) =>
  Object.fromEntries(
    s.split(',').map((kv) => {
      const i = kv.indexOf('=');
      return [kv.slice(0, i), kv.slice(i + 1)];
    }),
  );

const RUN = opt('run');
const OUT = path.resolve(opt('out'));
const ROUNDS = opt('rounds', '1,2,3').split(',').map(Number);
const ATTEMPT = Number(opt('attempt', '1'));
const MODES = opt('modes', 'single,concurrent').split(',');
const A = side(opt('a'));
const B = side(opt('b'));
const TRACE = flag('trace');
if (!RUN || !opt('out') || !A.db || !B.db) throw new Error('missing --run, --out, --a or --b');

const dir = path.join(OUT, `attempt-${ATTEMPT}`);
mkdirSync(dir, { recursive: true });
const log = path.join(dir, `${RUN}.runner.jsonl`);
const note = (o) => appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n');

function serviceKey() {
  const env = readFileSync(path.join(REPO, '.env.local'), 'utf8');
  const line = env.split('\n').find((l) => l.startsWith('SUPABASE_SERVICE_ROLE_KEY='));
  if (!line) throw new Error('.env.local has no SUPABASE_SERVICE_ROLE_KEY');
  return line.slice('SUPABASE_SERVICE_ROLE_KEY='.length).trim();
}

const sh = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** CPU busy share of the whole host over `ms`, from /proc/stat. */
async function cpuBusy(ms) {
  const read = () => {
    const f = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    return { idle: f[3] + (f[4] ?? 0), total: f.reduce((x, y) => x + y, 0) };
  };
  const a = read();
  await new Promise((r) => setTimeout(r, ms));
  const b = read();
  return Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 1000) / 10;
}

const COMPETING =
  /(vitest|next (dev|build|start)|\btsc\b|eslint|prettier|playwright|chrom(e|ium)|npm (run|ci|install|test|exec)|webpack|verapdf|pg_dump|pg_restore|supabase (db|start|stop))/;
/** The session's own idle tool server (started with the container, not by this work): recorded, not counted. */
const SESSION_TOOL = /(@playwright\/mcp|playwright-mcp)/;
/** Host CPU busy share over 2 s before a batch above which another workload is assumed (idle stack: about 3 %). */
const IDLE_CPU_LIMIT_PCT = 15;
const EXPECTED_CONTAINER = /^(supabase_[a-z]+_pif-studio|pif-stripe-mock|pif-clamav|pif-o1s9-[a-z0-9]+-rest)$/;

/** O-4 §3.1 concurrency control: no other test, build or Docker workload. Recorded every time. */
async function precheck() {
  // Correction after the freeze (protocol §7): a defunct (state Z) process holds no CPU or memory and
  // is not a workload; it is recorded under `zombies` and not counted.
  const all = sh('ps', ['-eo', 'pid=,stat=,args='])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [pid, stat] = l.split(/\s+/);
      return { pid: Number(pid), stat, args: l.replace(/^\d+\s+\S+\s+/, '') };
    })
    .filter((p) => p.pid !== process.pid && COMPETING.test(p.args));
  const zombies = all.filter((p) => p.stat.startsWith('Z'));
  const procs = all.filter((p) => !p.stat.startsWith('Z'));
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
  const top = sh('top', ['-b', '-n', '2', '-d', '1', '-o', '%CPU', '-w', '200'])
    .split('\n\n')
    .slice(-1)[0]
    .split('\n')
    .slice(0, 12);
  const competing =
    competingProcs.length > 0 || unexpected.length > 0 || active.length > 0 || busy > IDLE_CPU_LIMIT_PCT;
  return {
    competing,
    procs: competingProcs,
    ignored_session_tools: ignored,
    zombies,
    idle_cpu_limit_pct: IDLE_CPU_LIMIT_PCT,
    unexpected_containers: unexpected,
    active_backends: active,
    cpu_busy_pct_2s: busy,
    loadavg: os.loadavg(),
    top,
  };
}

function runBatch(s, mode, round, key) {
  const env = {
    ...process.env,
    M7_MIGRATION: '1',
    M7_E2E_PHASE: 'measure',
    M7_E2E_DB: s.db,
    M7_E2E_REST_URL: `http://127.0.0.1:${s.port}`,
    M7_E2E_LABEL: s.label,
    M7_E2E_MODE: mode,
    M7_E2E_ROUND: String(round),
    M7_E2E_OUT: dir,
    SUPABASE_SERVICE_ROLE_KEY: key,
    ...(TRACE ? { M7_E2E_TRACE: '1' } : {}),
    ...(s.side
      ? { O1_DIFF_SIDE: s.side, O1_DIFF_FILES: 'tests/migration/perf-invoice-e2e.test.ts', O1_DIFF_NOSETUP: '1' }
      : {}),
  };
  const vargs = [
    'vitest',
    'run',
    ...(s.config ? ['-c', s.config] : ['--project', 'migration']),
    'tests/migration/perf-invoice-e2e.test.ts',
  ];
  const shown = `cd ${s.cwd} && ${Object.entries(env)
    .filter(([k]) => /^(M7_|O1_DIFF_)/.test(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(' ')} SUPABASE_SERVICE_ROLE_KEY=<local stack key, not recorded> npx ${vargs.join(' ')}`;
  const out = path.join(dir, `${s.label}.${mode}.r${round}.log`);
  return new Promise((resolve) => {
    const t = Date.now();
    const p = spawn('npx', vargs, { cwd: s.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => chunks.push(d));
    p.on('close', (code) => {
      writeFileSync(out, Buffer.concat(chunks).toString('utf8').replaceAll(key, '<redacted>'));
      resolve({ code, command: shown, wall_ms: Date.now() - t, log: path.basename(out) });
    });
  });
}

if (flag('precheck-only')) {
  const check = await precheck();
  note({ event: 'precheck', standalone: true, ...check });
  console.log(JSON.stringify(check, null, 1));
  process.exit(check.competing ? 2 : 0);
}
const key = serviceKey();
note({
  event: 'start',
  run: RUN,
  rounds: ROUNDS,
  attempt: ATTEMPT,
  modes: MODES,
  a: A,
  b: B,
  trace: TRACE,
  node: process.version,
  host: { cpus: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30) },
});
for (const round of ROUNDS) {
  const order = round % 2 === 1 ? [A, B] : [B, A];
  for (const mode of MODES) {
    for (const s of order) {
      const check = await precheck();
      note({ event: 'precheck', round, mode, label: s.label, ...check });
      if (check.competing) {
        note({
          event: 'invalid',
          round,
          mode,
          label: s.label,
          cause: 'concurrent workload found by the pre-batch check',
        });
        console.log(`INVALID round ${round} ${mode} ${s.label}: concurrent workload (see ${log})`);
        process.exit(2);
      }
      console.log(`round ${round} ${mode} ${s.label} ...`);
      const r = await runBatch(s, mode, round, key);
      note({ event: 'batch', round, mode, label: s.label, ...r });
      if (r.code !== 0) {
        note({
          event: 'invalid',
          round,
          mode,
          label: s.label,
          cause: `vitest exit ${r.code} (non-processed timed call, failed check or crash; see ${r.log})`,
        });
        console.log(`FAILED round ${round} ${mode} ${s.label}: exit ${r.code} (see ${path.join(dir, r.log)})`);
        process.exit(3);
      }
      console.log(`  ok in ${Math.round(r.wall_ms / 1000)} s`);
    }
  }
}
note({ event: 'end', run: RUN });
console.log('done');
