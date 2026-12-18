#!/usr/bin/env node
/**
 * V-DR34-2 analysis (protocol docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md §9). Reads the
 * raw batch files written by tests/migration/perf-vdr34-2.test.ts and computes, deterministically:
 *
 *   - per round and pooled, per side, per operation and mode: n, p50, p95, p99, mean (ms);
 *   - the 22 decisive pooled D-R3-4 checks (Option 3-b-i): added p95 <= 5 ms AND relative p95
 *     slowdown <= 25 %, by the method of record of perf-rev3.test.ts `compare` (nearest-rank
 *     percentile; difference and percentage computed from the UNROUNDED p95 values, each then
 *     rounded to 0.01; the rounded p95 values are for display only);
 *   - per-round checks by the same method: reported, NOT decisive;
 *   - bootstrap 95 % intervals (10,000 resamples, fixed seed, each side resampled independently
 *     with replacement; percentile method with the same nearest-rank rule) for the pooled p95
 *     difference and the pooled mean difference.
 *
 *   - per side and mode, a summary of the server function statistics of the used batches
 *     (calls, total and self time per function): diagnostic only.
 *
 * Only batches with valid = true from the attempt of each round that completed are used. Invalid
 * batches are listed, never used. No sample is removed.
 *
 * Outcome (protocol §10): NOT COMPLETED (no COMPLETED.json, or STOPPED.json present), NOT CONFORMING
 * (any conformance check of §9 fails: sizes, label, clean worktree, file hashes against the frozen
 * commit, database versions, switches, operation set, sample counts), else PASS (22/22) or FAIL.
 * NOT COMPLETED and NOT CONFORMING are never a pass or a fail.
 *
 * Usage: node scripts/vdr34-2/analyse.mjs <evidence dir> --frozen <commit> [--out <file>]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0];
if (!dir) throw new Error('usage: analyse.mjs <evidence dir> [--out <file>]');
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : path.join(dir, 'analysis.json');
const frozenIdx = args.indexOf('--frozen');
const FROZEN = frozenIdx >= 0 ? args[frozenIdx + 1] : null;

const SEED = 20261218;
const RESAMPLES = 10_000;
const LIMIT_MS = 5;
const LIMIT_PCT = 25;
/** Protocol §3 and §2: the only conforming configuration. */
const EXPECTED = {
  label: 'V-DR34-2',
  config: { rounds: 4, cycles_single: 400, warmup_cycles: 10, sessions_concurrent: 8, cycles_per_session: 50 },
  order: [
    ['twin', 'meas'],
    ['meas', 'twin'],
    ['meas', 'twin'],
    ['twin', 'meas'],
  ],
  // Pooled n per operation: 4 rounds x 390 (single) or 4 x 8 x 40 (concurrent) recorded cycles.
  // purchased_hold is timed twice per cycle (success and fatal paths, as in perf-rev3), so twice that.
  n: { single: 4 * (400 - 10), concurrent: 4 * 8 * (50 - 10) },
  perCycle: { purchased_hold: 2 },
  poolMax: 8,
  files: [
    'tests/migration/perf-vdr34-2.test.ts',
    'tests/migration/harness.ts',
    'scripts/vdr34-2/analyse.mjs',
    'docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md',
    'supabase/migrations/20261216003100_credit_lots.sql',
    'supabase/migrations/20261216003200_credit_rollover_signup_enums.sql',
    'supabase/migrations/20261216003300_credit_rollover_signup.sql',
    'supabase/migrations/20261217003400_catalogue_offered.sql',
    'supabase/migrations/20261217003500_catalogue_tiers.sql',
    'supabase/migrations/20261217003600_price_link_guard.sql',
    'supabase/migrations/20261217003700_subscription_change_safety.sql',
    'supabase/migrations/20261217003800_plan_changes.sql',
    'supabase/migrations/20261218003850_invoice_read_context.sql',
    'supabase/migrations/20261218003860_invoice_write_classification.sql',
  ],
  latest: { twin: '20261217003700', meas: '20261218003860' },
  switchesOff: ['plan_changes', 'credit_rollover', 'signup_credits'],
  ops: [
    'admin_adjustment',
    'allocation',
    'commit',
    'dispute_hold',
    'dispute_release',
    'expiry',
    'grant',
    'purchased_hold',
    'refund',
    'release',
    'subscription_hold',
  ],
};

/** Nearest-rank percentile, as perf-rev3.test.ts `pct`. */
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const r2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
function stats(xs) {
  const s = Float64Array.from(xs).sort();
  return { n: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), mean: mean(xs) };
}
/**
 * perf-rev3.test.ts `compare` for one operation, exactly: diff_ms = r2(pa - pb) and
 * change_pct = r2(((pa - pb) / pb) * 100) from the UNROUNDED nearest-rank p95 values; the rounded
 * p95 values are reported for display only. A missing or NaN value fails closed.
 */
function check(before, after) {
  const pb = before.p95;
  const pa = after.p95;
  const diff_ms = r2(pa - pb);
  const change_pct = r2(((pa - pb) / pb) * 100);
  const added_le_5ms = diff_ms <= LIMIT_MS;
  const relative_le_25pct = change_pct <= LIMIT_PCT;
  return {
    p95_before: r2(pb),
    p95_after: r2(pa),
    diff_ms,
    change_pct,
    added_le_5ms,
    relative_le_25pct,
    pass: added_le_5ms && relative_le_25pct,
  };
}
/** mulberry32: a small, fixed, documented PRNG. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function bootstrap(before, after, rand) {
  if (!before?.length || !after?.length) return { p95_diff_ci95_ms: null, mean_diff_ci95_ms: null };
  const b = Float64Array.from(before);
  const a = Float64Array.from(after);
  const rb = new Float64Array(b.length);
  const ra = new Float64Array(a.length);
  const dP95 = new Float64Array(RESAMPLES);
  const dMean = new Float64Array(RESAMPLES);
  for (let k = 0; k < RESAMPLES; k++) {
    let sb = 0;
    let sa = 0;
    for (let i = 0; i < b.length; i++) sb += rb[i] = b[Math.floor(rand() * b.length)];
    for (let i = 0; i < a.length; i++) sa += ra[i] = a[Math.floor(rand() * a.length)];
    rb.sort();
    ra.sort();
    dP95[k] = pct(ra, 95) - pct(rb, 95);
    dMean[k] = sa / a.length - sb / b.length;
  }
  dP95.sort();
  dMean.sort();
  return {
    p95_diff_ci95_ms: [pct(dP95, 2.5), pct(dP95, 97.5)],
    mean_diff_ci95_ms: [pct(dMean, 2.5), pct(dMean, 97.5)],
  };
}

// ---------------------------------------------------------------------------------------------
const files = readdirSync(dir)
  .filter((f) => /^batch-\d+-.*\.json$/.test(f))
  .sort();
const batches = files.map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
const env = JSON.parse(readFileSync(path.join(dir, 'environment.json'), 'utf8'));
const completedFile = path.join(dir, 'COMPLETED.json');
const stoppedFile = path.join(dir, 'STOPPED.json');
const completed = existsSync(completedFile) ? JSON.parse(readFileSync(completedFile, 'utf8')) : null;
const stopped = existsSync(stoppedFile) ? JSON.parse(readFileSync(stoppedFile, 'utf8')) : null;
if (!completed || stopped) {
  const summary = { label: env.label, commit: env.commit, verdict: 'NOT COMPLETED', completed, stopped };
  writeFileSync(out, JSON.stringify(summary, null, 2) + '\n');
  console.log(`V-DR34-2 ${env.label}: NOT COMPLETED (never a pass or a fail; protocol §8, §10)`);
  process.exit(0);
}
const ROUNDS = env.config.rounds;
const ANALYSIS_COMMIT = (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();
const dbsInfo = JSON.parse(readFileSync(path.join(dir, 'databases.json'), 'utf8'));

/** Conformance checks (protocol §9). Each failure is listed; any failure means NOT CONFORMING. */
const conformance = [];
const conform = (name, ok, detail) => conformance.push({ check: name, ok: Boolean(ok), detail });
conform('label', env.label === EXPECTED.label, env.label);
for (const [k, v] of Object.entries(EXPECTED.config)) conform(`config.${k}`, env.config[k] === v, env.config[k]);
conform('config.order', JSON.stringify(env.config.order) === JSON.stringify(EXPECTED.order), env.config.order);
conform('worktree_clean', env.worktree_clean === true, env.worktree_clean);
conform('pool_max', env.pool_max === EXPECTED.poolMax, env.pool_max);
conform('keep_databases false', env.keep_databases === false, env.keep_databases);
conform(
  'hashed file set is exactly the frozen set',
  JSON.stringify(Object.keys(env.file_sha256 ?? {}).sort()) === JSON.stringify([...EXPECTED.files].sort()),
  Object.keys(env.file_sha256 ?? {}),
);
if (!FROZEN) conform('frozen commit given (--frozen)', false, null);
else {
  let frozenFull = null;
  try {
    frozenFull = execFileSync('git', ['rev-parse', FROZEN], { encoding: 'utf8' }).trim();
  } catch {
    frozenFull = null;
  }
  conform('run commit equals the frozen commit', frozenFull !== null && env.commit === frozenFull, {
    run: env.commit,
    frozen: frozenFull,
  });
  // The analysis script itself, as run now, must be the frozen one.
  const self = createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .digest('hex');
  conform('analysis script equals the frozen one', self === env.file_sha256?.['scripts/vdr34-2/analyse.mjs'], self);
}
if (FROZEN)
  for (const [f, h] of Object.entries(env.file_sha256 ?? {})) {
    let atFrozen = null;
    try {
      atFrozen = createHash('sha256')
        .update(execFileSync('git', ['show', `${FROZEN}:${f}`], { maxBuffer: 64 * 2 ** 20 }))
        .digest('hex');
    } catch {
      atFrozen = 'missing at frozen commit';
    }
    conform(`sha256 ${f} equals frozen ${FROZEN}`, atFrozen === h, { run: h, frozen: atFrozen });
  }
for (const side of ['twin', 'meas']) {
  const d = dbsInfo[side];
  const latest = d?.migrations?.at(-1);
  conform(`${side} latest migration`, latest === EXPECTED.latest[side], latest);
  for (const key of EXPECTED.switchesOff) {
    const row = (d?.switches ?? []).find((x) => x.key === key);
    // Absent (e.g. plan_changes on the twin: 3800 creates it) or present and off.
    conform(`${side} switch ${key} off or absent`, row === undefined || row.enabled === false, row ?? 'absent');
  }
}

// The attempt of each round whose four batches are all valid (the last attempt of the round).
const used = [];
const excluded = [];
for (let r = 1; r <= ROUNDS; r++) {
  const inRound = batches.filter((b) => b.round === r);
  const attempts = [...new Set(inRound.map((b) => b.attempt))].sort();
  const good = attempts.filter((a) => {
    const bs = inRound.filter((b) => b.attempt === a);
    return bs.length === 4 && bs.every((b) => b.valid === true);
  });
  if (good.length !== 1)
    throw new Error(`round ${r}: expected exactly one complete valid attempt, found ${good.length}`);
  for (const b of inRound) (b.attempt === good[0] ? used : excluded).push(b);
}

const MODES = ['single', 'concurrent'];
const pooled = { single: { twin: {}, meas: {} }, concurrent: { twin: {}, meas: {} } };
const perRound = {};
for (const b of used) {
  const into = pooled[b.mode][b.side];
  for (const [op, xs] of Object.entries(b.samples)) (into[op] ??= []).push(...xs);
  ((perRound[b.round] ??= {})[b.mode] ??= {})[b.side] = b.samples;
}

for (const mode of MODES)
  for (const side of ['twin', 'meas']) {
    const ops = Object.keys(pooled[mode][side]).sort();
    conform(`${mode} ${side} operation set`, JSON.stringify(ops) === JSON.stringify(EXPECTED.ops), ops);
    for (const op of EXPECTED.ops) {
      const n = pooled[mode][side][op]?.length ?? 0;
      const want = EXPECTED.n[mode] * (EXPECTED.perCycle[op] ?? 1);
      conform(`${mode} ${side} ${op} pooled n = ${want}`, n === want, n);
    }
  }

// Own-process root (protocol §5): a launcher started for this run, never a long-lived parent.
const LAUNCHER = /^(timeout|npm|npx|node|sh)$/;
for (const b of used)
  for (const [i, p] of (b.prechecks ?? []).entries()) {
    const args = p.own_root?.args ?? '';
    const prog = (args.split(/\s+/)[0] ?? '').split('/').pop();
    conform(
      `${b.file} pre-check ${i + 1} own root is the run's launcher`,
      LAUNCHER.test(prog) && /\bvitest run\b/.test(args) && /perf-vdr34-2\.test\.ts/.test(args),
      args.slice(0, 160),
    );
  }

/** Server function statistics of the used batches, summed per side, mode and function (diagnostic). */
const functionStats = {};
for (const b of used)
  for (const f of b.function_stats ?? []) {
    const k = `${f.schemaname}.${f.funcname}`;
    const into = (((functionStats[b.mode] ??= {})[b.side] ??= {})[k] ??= { calls: 0, total_ms: 0, self_ms: 0 });
    into.calls += Number(f.calls);
    into.total_ms = r2(into.total_ms + Number(f.total_ms));
    into.self_ms = r2(into.self_ms + Number(f.self_ms));
  }

const rand = rng(SEED);
const result = { decisive: [], per_round: {}, function_stats: functionStats };
let allPass = true;
for (const mode of MODES) {
  // The union of both sides' operations: an operation missing on either side fails closed (NaN).
  const ops = [...new Set([...Object.keys(pooled[mode].twin), ...Object.keys(pooled[mode].meas)])].sort();
  for (const op of ops) {
    const sb = stats(pooled[mode].twin[op] ?? []);
    const sa = stats(pooled[mode].meas[op] ?? []);
    const c = check(sb, sa);
    const boot = bootstrap(pooled[mode].twin[op], pooled[mode].meas[op], rand);
    allPass &&= c.pass;
    result.decisive.push({ mode, op, twin: sb, meas: sa, ...c, mean_diff_ms: sa.mean - sb.mean, ...boot });
  }
  for (const [round, m] of Object.entries(perRound)) {
    const rows = [];
    const rops = [...new Set([...Object.keys(m[mode]?.twin ?? {}), ...Object.keys(m[mode]?.meas ?? {})])].sort();
    for (const op of rops) {
      const sb = stats(m[mode]?.twin?.[op] ?? []);
      const sa = stats(m[mode]?.meas?.[op] ?? []);
      rows.push({ op, twin: sb, meas: sa, ...check(sb, sa) });
    }
    (result.per_round[round] ??= {})[mode] = rows;
  }
}
const decisiveCount = result.decisive.length;
const passed = result.decisive.filter((d) => d.pass).length;
const nonConforming = conformance.filter((c) => !c.ok);
conform('22 decisive measurements', decisiveCount === 22, decisiveCount);
const summary = {
  label: env.label,
  commit: env.commit,
  frozen: FROZEN,
  analysis_commit: ANALYSIS_COMMIT,
  config: env.config,
  seed: SEED,
  resamples: RESAMPLES,
  limits: { added_p95_ms: LIMIT_MS, relative_p95_pct: LIMIT_PCT },
  completed,
  batches_used: used.map((b) => b.file),
  batches_excluded: excluded.map((b) => ({ file: b.file, invalid: b.invalid ?? null })),
  decisive_checks: decisiveCount,
  decisive_passed: passed,
  verdict: nonConforming.length > 0 || decisiveCount !== 22 ? 'NOT CONFORMING' : allPass ? 'PASS' : 'FAIL',
  verdict_note:
    nonConforming.length > 0 || decisiveCount !== 22
      ? 'The run does not conform to the protocol (see non_conforming): never a pass or a fail (protocol §10).'
      : 'Decisive: the 22 pooled measurements, both limits each (FR-Q3, Option 3-b-i). Per-round results are reported, not decisive.',
  non_conforming: conformance.filter((c) => !c.ok),
  conformance,
  per_round_failures: Object.entries(result.per_round).flatMap(([round, m]) =>
    MODES.flatMap((mode) => m[mode].filter((r) => !r.pass).map((r) => ({ round: Number(round), mode, op: r.op }))),
  ),
  ...result,
};
writeFileSync(out, JSON.stringify(summary, null, 2) + '\n');
console.log(
  `V-DR34-2 ${summary.label}: ${passed}/${decisiveCount} decisive checks pass -> ${summary.verdict}; non-conforming checks: ${summary.non_conforming.length}; per-round failures (not decisive): ${summary.per_round_failures.length}`,
);
for (const d of summary.decisive)
  console.log(
    `${d.mode.padEnd(10)} ${d.op.padEnd(17)} p95 ${d.p95_before.toFixed(2)} -> ${d.p95_after.toFixed(2)} ms  ${d.diff_ms >= 0 ? '+' : ''}${d.diff_ms.toFixed(2)} ms  ${d.change_pct >= 0 ? '+' : ''}${d.change_pct.toFixed(1)} %  ${d.pass ? 'pass' : 'FAIL'}  CI95(p95 diff) [${(d.p95_diff_ci95_ms ?? []).map((x) => x.toFixed(2)).join(', ')}]`,
  );
