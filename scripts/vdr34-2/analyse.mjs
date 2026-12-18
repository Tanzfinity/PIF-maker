#!/usr/bin/env node
/**
 * V-DR34-2 analysis (protocol docs/reviews/milestone-7-stage-4b-vdr34-2-protocol.md §6). Reads the
 * raw batch files written by tests/migration/perf-vdr34-2.test.ts and computes, deterministically:
 *
 *   - per round and pooled, per side, per operation and mode: n, p50, p95, p99, mean (ms);
 *   - the 22 decisive pooled D-R3-4 checks (Option 3-b-i): added p95 <= 5 ms AND relative p95
 *     slowdown <= 25 %, by the method of record of perf-rev3.test.ts `compare` (nearest-rank
 *     percentile; p95 values rounded to 0.01 ms before the difference and percentage are taken);
 *   - per-round checks by the same method: reported, NOT decisive;
 *   - bootstrap 95 % intervals (10,000 resamples, fixed seed, each side resampled independently
 *     with replacement; percentile method with the same nearest-rank rule) for the pooled p95
 *     difference and the pooled mean difference.
 *
 * Only batches with valid = true from the attempt of each round that completed are used. Invalid
 * batches are listed, never used. No sample is removed.
 *
 * Usage: node scripts/vdr34-2/analyse.mjs <evidence dir> [--out <file>]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0];
if (!dir) throw new Error('usage: analyse.mjs <evidence dir> [--out <file>]');
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : path.join(dir, 'analysis.json');

const SEED = 20261218;
const RESAMPLES = 10_000;
const LIMIT_MS = 5;
const LIMIT_PCT = 25;

/** Nearest-rank percentile, as perf-rev3.test.ts `pct`. */
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const r2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
function stats(xs) {
  const s = Float64Array.from(xs).sort();
  return { n: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), mean: mean(xs) };
}
/** perf-rev3.test.ts `compare` for one operation (rounded p95 values). */
function check(before, after) {
  const pb = r2(before.p95);
  const pa = r2(after.p95);
  const diff_ms = r2(pa - pb);
  const change_pct = r2(((pa - pb) / pb) * 100);
  const added_le_5ms = diff_ms <= LIMIT_MS;
  const relative_le_25pct = change_pct <= LIMIT_PCT;
  return {
    p95_before: pb,
    p95_after: pa,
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
const completed = JSON.parse(readFileSync(path.join(dir, 'COMPLETED.json'), 'utf8'));
const env = JSON.parse(readFileSync(path.join(dir, 'environment.json'), 'utf8'));
const ROUNDS = env.config.rounds;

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

const rand = rng(SEED);
const result = { decisive: [], per_round: {}, pooled_stats: {} };
let allPass = true;
for (const mode of MODES) {
  const ops = Object.keys(pooled[mode].twin).sort();
  for (const op of ops) {
    const sb = stats(pooled[mode].twin[op]);
    const sa = stats(pooled[mode].meas[op] ?? []);
    const c = check(sb, sa);
    const boot = bootstrap(pooled[mode].twin[op], pooled[mode].meas[op], rand);
    allPass &&= c.pass;
    result.decisive.push({ mode, op, twin: sb, meas: sa, ...c, mean_diff_ms: sa.mean - sb.mean, ...boot });
  }
  for (const [round, m] of Object.entries(perRound)) {
    const rows = [];
    for (const op of Object.keys(m[mode].twin).sort()) {
      const sb = stats(m[mode].twin[op]);
      const sa = stats(m[mode].meas[op] ?? []);
      rows.push({ op, twin: sb, meas: sa, ...check(sb, sa) });
    }
    (result.per_round[round] ??= {})[mode] = rows;
  }
}
const decisiveCount = result.decisive.length;
const passed = result.decisive.filter((d) => d.pass).length;
const summary = {
  label: env.label,
  commit: env.commit,
  config: env.config,
  seed: SEED,
  resamples: RESAMPLES,
  limits: { added_p95_ms: LIMIT_MS, relative_p95_pct: LIMIT_PCT },
  completed,
  batches_used: used.map((b) => b.file),
  batches_excluded: excluded.map((b) => ({ file: b.file, invalid: b.invalid ?? null })),
  decisive_checks: decisiveCount,
  decisive_passed: passed,
  verdict: decisiveCount === 22 && allPass ? 'PASS' : 'FAIL',
  verdict_note:
    decisiveCount === 22
      ? 'Decisive: the 22 pooled measurements, both limits each (FR-Q3, Option 3-b-i). Per-round results are reported, not decisive.'
      : `Expected 22 decisive measurements, found ${decisiveCount}: the run does not meet the protocol.`,
  per_round_failures: Object.entries(result.per_round).flatMap(([round, m]) =>
    MODES.flatMap((mode) => m[mode].filter((r) => !r.pass).map((r) => ({ round: Number(round), mode, op: r.op }))),
  ),
  ...result,
};
writeFileSync(out, JSON.stringify(summary, null, 2) + '\n');
console.log(
  `V-DR34-2 ${summary.label}: ${passed}/${decisiveCount} decisive checks pass -> ${summary.verdict}; per-round failures (not decisive): ${summary.per_round_failures.length}`,
);
for (const d of summary.decisive)
  console.log(
    `${d.mode.padEnd(10)} ${d.op.padEnd(17)} p95 ${d.p95_before.toFixed(2)} -> ${d.p95_after.toFixed(2)} ms  ${d.diff_ms >= 0 ? '+' : ''}${d.diff_ms.toFixed(2)} ms  ${d.change_pct >= 0 ? '+' : ''}${d.change_pct.toFixed(1)} %  ${d.pass ? 'pass' : 'FAIL'}  CI95(p95 diff) [${d.p95_diff_ci95_ms.map((x) => x.toFixed(2)).join(', ')}]`,
  );
