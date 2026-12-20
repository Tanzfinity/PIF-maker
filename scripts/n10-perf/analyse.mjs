#!/usr/bin/env node
/**
 * N10-1 performance analysis (protocol docs/reviews/n10-1-performance-protocol.md, revision 2, §8).
 * Reads the evidence directory written by tests/perf/n10-wrapper.test.ts and computes, deterministically,
 * from the raw samples only:
 *
 *   - per round and pooled, per function, series and mode: n, p50, p95, p99, mean (ms);
 *   - PT-1 to PT-4: added p95 = p95(wrapper) - p95(impl) from the UNROUNDED nearest-rank p95 values,
 *     pooled over the four rounds, with a fixed-seed bootstrap 95 % interval, classified as
 *       PASS          upper bound <= 5.00 ms
 *       FAIL          lower bound >  5.00 ms
 *       INCONCLUSIVE  otherwise (the interval crosses 5.00 ms; never reported as a pass);
 *     single-session series are resampled sample by sample; concurrent series are resampled by whole
 *     concurrent step (the eight session samples of one step stay together), within each round (R2-01);
 *     the relative change is reported for information only (no percentage gate);
 *   - the four per-round results, a non-decisive warning for every round whose added p95 exceeds
 *     5.00 ms, and an informational round-level t interval (R2-02);
 *   - PT-5: impl statistics beside the historical V-DR34-2 values (informational, no verdict);
 *   - the REST series (informational, no verdict).
 *
 * Percentiles: nearest rank, index ceil(p/100 * n) - 1, as perf-rev3.test.ts `pct` and
 * scripts/vdr34-2/analyse.mjs (D-R3-4 method of record). No sample is removed.
 *
 * Outcome: NOT COMPLETED (no COMPLETED.json, or INVALID.json present), NOT CONFORMING (malformed input
 * or any check of protocol §8.1 fails), else ANALYSED with the four classifications. NOT COMPLETED and
 * NOT CONFORMING are never a pass, a fail or an inconclusive result. The analysis does not combine the
 * four classifications into an acceptance decision; that is the owner's.
 *
 * Usage: node scripts/n10-perf/analyse.mjs <evidence dir> --protocol <protocol file> [--out <file>]
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DISPOSABLE, checkDatabaseState, sameState } from './guard.mjs';

export const LIMIT_MS = 5;
export const RESAMPLES = 10_000;
export const SEED = 20261220;
export const SIZES = { rounds: 4, warmup: 10, single: 400, sessions: 8, concurrentSteps: 50, rest: 400 };
export const FUNCTIONS = ['admin_adjust_credits', 'cancel_job'];
export const DECISIVE = [
  { id: 'PT-1', fn: 'admin_adjust_credits', mode: 'single' },
  { id: 'PT-2', fn: 'admin_adjust_credits', mode: 'concurrent' },
  { id: 'PT-3', fn: 'cancel_job', mode: 'single' },
  { id: 'PT-4', fn: 'cancel_job', mode: 'concurrent' },
];
/** V-DR34-2 measured side (3860), `admin_adjustment`, pooled (docs/reviews/milestone-7-stage-4b-vdr34-2-report.md §5). */
export const HISTORICAL_PT5 = {
  source: 'V-DR34-2, measured side (3100-3860), pooled; not like-for-like (protocol §6, PT-5)',
  single: { p50: 1.55, p95: 2.04, p99: 2.65, mean: 1.6 },
  concurrent: { p50: 3.88, p95: 6.98, p99: 8.36, mean: 4.14 },
};
export const FRESHNESS_MS = 15 * 60 * 1000;
/** Two-sided 95 % Student t quantile with 3 degrees of freedom (four rounds). */
export const T_975_DF3 = 3.182446305284263;
export const EXPECTED_SAMPLES =
  SIZES.rounds * FUNCTIONS.length * (2 * (SIZES.single + SIZES.sessions * SIZES.concurrentSteps) + SIZES.rest);
const ANALYSIS_FILE = 'scripts/n10-perf/analyse.mjs';

/** Nearest-rank percentile on a sorted array, as perf-rev3.test.ts `pct`. */
export const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
export const r2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function stats(xs) {
  const s = Float64Array.from(xs).sort();
  return { n: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), mean: mean(xs) };
}

/** mulberry32: a small, fixed, documented PRNG (as scripts/vdr34-2/analyse.mjs). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Single-session bootstrap (unchanged from revision 1): 95 % interval of p95(wrapper) - p95(impl), each
 * series resampled independently with replacement, sample by sample, RESAMPLES times; interval = the
 * nearest-rank 2.5th and 97.5th percentiles of the sorted differences. Deterministic for a given seed.
 */
export function bootstrapAddedP95(impl, wrapper, seed, resamples = RESAMPLES) {
  const rand = rng(seed);
  const b = Float64Array.from(impl);
  const a = Float64Array.from(wrapper);
  const rb = new Float64Array(b.length);
  const ra = new Float64Array(a.length);
  const d = new Float64Array(resamples);
  for (let k = 0; k < resamples; k++) {
    for (let i = 0; i < b.length; i++) rb[i] = b[Math.floor(rand() * b.length)];
    for (let i = 0; i < a.length; i++) ra[i] = a[Math.floor(rand() * a.length)];
    rb.sort();
    ra.sort();
    d[k] = pct(ra, 95) - pct(rb, 95);
  }
  d.sort();
  return [pct(d, 2.5), pct(d, 97.5)];
}

/**
 * One step-clustered resample (R2-01). `clusters[r][s]` is the array of the eight session samples of
 * concurrent step s in round r. Within each round, as many steps as the round has are drawn uniformly
 * with replacement, and every drawn step contributes ALL its samples, unchanged and together. Rounds are
 * never mixed: a round's resample contains only that round's steps.
 */
export function resampleClustered(clusters, rand) {
  const out = [];
  for (const steps of clusters) for (let k = 0; k < steps.length; k++) out.push(...steps[Math.floor(rand() * steps.length)]);
  return Float64Array.from(out);
}

/** Concurrent bootstrap (R2-01): as bootstrapAddedP95, with each series resampled by resampleClustered. */
export function bootstrapAddedP95Clustered(implClusters, wrapperClusters, seed, resamples = RESAMPLES) {
  const rand = rng(seed);
  const d = new Float64Array(resamples);
  for (let k = 0; k < resamples; k++) {
    const rb = resampleClustered(implClusters, rand).sort();
    const ra = resampleClustered(wrapperClusters, rand).sort();
    d[k] = pct(ra, 95) - pct(rb, 95);
  }
  d.sort();
  return [pct(d, 2.5), pct(d, 97.5)];
}

/** Owner decision rule (revision 1 authorisation B). Unrounded bounds. */
export function classify(lower, upper, limit = LIMIT_MS) {
  if (!Number.isFinite(lower) || !Number.isFinite(upper)) return 'INCONCLUSIVE';
  if (upper <= limit) return 'PASS';
  if (lower > limit) return 'FAIL';
  return 'INCONCLUSIVE';
}

/** Informational round-level t interval of the four per-round added p95 values (R2-02). Never decisive. */
export function roundTInterval(values) {
  const n = values.length;
  const m = mean(values);
  const sd = Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1));
  const half = T_975_DF3 * (sd / Math.sqrt(n));
  return {
    informational: true,
    mean_added_p95_ms: m,
    ci95: [m - half, m + half],
    df: n - 1,
    assumptions:
      'the four per-round added p95 values are independent and roughly normal; with three degrees of freedom the interval is wide and only indicative',
  };
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** The frozen-file table of the protocol (§9): `| path | sha256 |` rows. */
export function frozenTable(protocolText) {
  const out = {};
  for (const m of protocolText.matchAll(/^\| `([^`]+)` \| `([0-9a-f]{64})` \|$/gm)) out[m[1]] = m[2];
  return out;
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isInt = (x) => Number.isInteger(x);

/** Structural validation before any processing (R2-07). Returns a list of problems. */
export function validateStructure({ env, raw, completed, protocolText }) {
  const p = [];
  if (typeof protocolText !== 'string') p.push('protocol text is not a string');
  if (!isObj(env)) p.push('environment.json is not an object');
  if (!isObj(completed)) p.push('COMPLETED.json is not an object');
  if (!Array.isArray(raw)) {
    p.push('raw.json is not an array');
    return p;
  }
  const bad = raw.findIndex(
    (r) =>
      !isObj(r) ||
      !isInt(r.seq) ||
      typeof r.t_start_ms !== 'number' ||
      !Number.isFinite(r.t_start_ms) ||
      r.t_start_ms < 0 ||
      typeof r.fn !== 'string' ||
      typeof r.series !== 'string' ||
      typeof r.mode !== 'string' ||
      !isInt(r.round) ||
      !isInt(r.i) ||
      !isInt(r.session) ||
      typeof r.ms !== 'number',
  );
  if (bad >= 0) p.push(`raw.json record ${bad} is malformed or incomplete`);
  if (isObj(env) && !Array.isArray(env.rounds)) p.push('environment.json has no rounds array');
  if (isObj(env) && Array.isArray(env.rounds) && env.rounds.some((r) => !isObj(r))) p.push('environment.json has a malformed round record');
  return p;
}

const series = (raw, fn, s, mode, round) =>
  raw.filter((r) => r.fn === fn && r.series === s && r.mode === mode && (round === undefined || r.round === round)).map((r) => r.ms);

/** clusters[r][i] = the session samples of concurrent step i in round r, ordered by session. */
export function concurrentClusters(raw, fn, s) {
  return Array.from({ length: SIZES.rounds }, (_, round) =>
    Array.from({ length: SIZES.concurrentSteps }, (_, i) =>
      raw
        .filter((r) => r.fn === fn && r.series === s && r.mode === 'concurrent' && r.round === round && r.i === i)
        .sort((a, b) => a.session - b.session)
        .map((r) => r.ms),
    ),
  );
}

/**
 * Conformance checks (protocol §8.1). Returns a list of { check, ok, detail }. Assumes validateStructure
 * passed. `files` holds the SHA-256 of raw.json and environment.json as read, and of this analysis script.
 */
export function conformance(env, raw, protocolText, completed = {}, files = {}) {
  const c = [];
  const add = (check, ok, detail = '') => c.push({ check, ok: !!ok, detail });
  const protoSha = sha256(protocolText);
  add('protocol hash equals the recorded run hash', env.protocol_sha256 === protoSha, `${env.protocol_sha256} vs ${protoSha}`);
  add('approved hash equals the protocol hash', env.approved_sha256 === protoSha);
  const frozen = frozenTable(protocolText);
  add('protocol lists frozen files', Object.keys(frozen).length > 0);
  for (const [f, h] of Object.entries(frozen)) add(`frozen file ${f}`, env.frozen?.[f] === h, `${env.frozen?.[f]} vs ${h}`);
  add('this analysis script is the frozen one', !!frozen[ANALYSIS_FILE] && files.analysis_sha256 === frozen[ANALYSIS_FILE], `${files.analysis_sha256}`);
  add('raw.json is the file the run completed', !!completed.raw_sha256 && files.raw_sha256 === completed.raw_sha256);
  add('environment.json is the file the run completed', !!completed.environment_sha256 && files.environment_sha256 === completed.environment_sha256);
  add('sample count equals the count the run completed', completed.samples === raw.length, `${completed.samples} vs ${raw.length}`);
  // Database state at the start and at the end (M2, R2-04, R2-05).
  const startProblems = checkDatabaseState(env.database);
  add('database state at the start: migration 3880, switches off, six pinned functions', startProblems.length === 0, startProblems.join('; '));
  const endProblems = checkDatabaseState(env.database_at_end);
  add('database state at the end: unchanged and still valid', endProblems.length === 0 && sameState(env.database, env.database_at_end), endProblems.join('; '));
  // Disposable stack (R2-03).
  add(
    `stack: database port ${DISPOSABLE.dbPort}, API port ${DISPOSABLE.apiPort}, environment, same-stack and artefact checks passed`,
    env.stack?.database_port === DISPOSABLE.dbPort &&
      env.stack?.api_port === DISPOSABLE.apiPort &&
      env.stack?.environment_checked === true &&
      env.stack?.same_stack_checked === true &&
      env.stack?.artefacts_checked === true,
  );
  for (const id of DECISIVE.map((d) => d.id))
    add(`${id} threshold reads 5.00 ms`, new RegExp(`^\\| ${id} \\|[^\\n]*≤ 5\\.00 ms`, 'm').test(protocolText));
  for (const [k, v] of Object.entries(SIZES)) add(`size ${k} = ${v}`, env.sizes?.[k] === v, String(env.sizes?.[k]));
  add('every sample is a positive finite duration', raw.length > 0 && raw.every((r) => Number.isFinite(r.ms) && r.ms > 0));
  // Structure: every row is one expected cell, and every cell appears exactly once (M3).
  const known = new Set(['impl', 'wrapper', 'rest']);
  const wellFormed = (r) =>
    FUNCTIONS.includes(r.fn) &&
    known.has(r.series) &&
    (r.mode === 'single' || (r.mode === 'concurrent' && r.series !== 'rest')) &&
    r.round >= 0 &&
    r.round < SIZES.rounds &&
    r.i >= 0 &&
    r.i < (r.mode === 'concurrent' ? SIZES.concurrentSteps : r.series === 'rest' ? SIZES.rest : SIZES.single) &&
    r.session >= 0 &&
    (r.mode === 'concurrent' ? r.session < SIZES.sessions : r.session === 0);
  add('every row is a known function, series, mode, round, index and session', raw.every(wellFormed));
  const keys = new Set(raw.map((r) => `${r.fn}|${r.series}|${r.mode}|${r.round}|${r.i}|${r.session}`));
  add('no duplicate sample', keys.size === raw.length, `${raw.length - keys.size} duplicates`);
  add(`exactly ${EXPECTED_SAMPLES} samples`, raw.length === EXPECTED_SAMPLES, String(raw.length));
  // Sequence numbers (R2-12): unique, 0..n-1, in file order; rounds in order; series order as §4.
  add('sequence numbers are 0..n-1 in file order (unique and ordered)', raw.every((r, k) => r.seq === k));
  let roundsOrdered = true;
  for (let k = 1; k < raw.length; k++) if (raw[k].round < raw[k - 1].round) roundsOrdered = false;
  add('rounds appear in order', roundsOrdered);
  const firstOf = (i, round) => ((i + round) % 2 === 0 ? 'impl' : 'wrapper');
  const groups = new Map();
  for (const r of raw) {
    if (r.series === 'rest') continue;
    const g = `${r.fn}|${r.mode}|${r.round}|${r.i}`;
    if (!groups.has(g)) groups.set(g, { impl: [], wrapper: [], i: r.i, round: r.round });
    groups.get(g)[r.series]?.push(r.seq);
  }
  let orderOk = true;
  for (const g of groups.values()) {
    const first = firstOf(g.i, g.round);
    const second = first === 'impl' ? 'wrapper' : 'impl';
    if (!g[first].length || !g[second].length || Math.max(...g[first]) > Math.min(...g[second])) orderOk = false;
  }
  add('impl and wrapper alternate as protocol §4 (by sequence number)', orderOk);
  for (let round = 0; round < SIZES.rounds; round++) {
    for (const fn of FUNCTIONS) {
      for (const s of ['impl', 'wrapper']) {
        add(`${fn}/${s}/single round ${round + 1}: ${SIZES.single}`, series(raw, fn, s, 'single', round).length === SIZES.single);
        const conc = raw.filter((r) => r.fn === fn && r.series === s && r.mode === 'concurrent' && r.round === round);
        add(`${fn}/${s}/concurrent round ${round + 1}: ${SIZES.sessions * SIZES.concurrentSteps}`, conc.length === SIZES.sessions * SIZES.concurrentSteps);
        for (let k = 0; k < SIZES.sessions; k++)
          add(`${fn}/${s}/concurrent round ${round + 1} session ${k}: ${SIZES.concurrentSteps}`, conc.filter((r) => r.session === k).length === SIZES.concurrentSteps);
      }
      add(`${fn}/rest/single round ${round + 1}: ${SIZES.rest}`, series(raw, fn, 'rest', 'single', round).length === SIZES.rest);
    }
  }
  // Rounds and TOTP (R2-06): exactly four records, numbered 1..4, all times on the database server clock.
  const rds = env.rounds;
  add(`exactly ${SIZES.rounds} round records numbered 1..${SIZES.rounds}`, rds.length === SIZES.rounds && rds.every((r, k) => r.round === k + 1));
  const T = (x) => (typeof x === 'string' ? Date.parse(x) : NaN);
  for (let k = 0; k < Math.min(rds.length, SIZES.rounds); k++) {
    const rd = rds[k];
    const v = T(rd.server_verified_at);
    const s0 = T(rd.measure_started_at);
    const e = T(rd.round_ended_at);
    add(`round ${k + 1}: server-side verification, measurement start and round end recorded`, [v, s0, e].every(Number.isFinite));
    add(`round ${k + 1}: verification before the first timed call, which is before the round end`, v <= s0 && s0 <= e);
    add(`round ${k + 1}: round end less than 15 min after the server-side verification`, e - v >= 0 && e - v < FRESHNESS_MS, String(e - v));
    if (k > 0) add(`round ${k + 1}: verification refreshed after round ${k} ended`, v > T(rds[k - 1].round_ended_at));
  }
  return c;
}

function compare(impl, wrapper) {
  const si = stats(impl);
  const sw = stats(wrapper);
  const added = sw.p95 - si.p95;
  return { impl: si, wrapper: sw, added_p95_ms: added, relative_p95_pct_informational: (added / si.p95) * 100 };
}

function analyseUnsafe({ env, raw, completed, invalid, protocolText, files = {}, malformed = [] }) {
  if (!completed || invalid) return { verdict: 'NOT COMPLETED', completed: completed ?? null, invalid: invalid ?? null };
  const structural = [...malformed.map((f) => `${f} is not valid JSON`), ...validateStructure({ env, raw, completed, protocolText })];
  if (structural.length) return { verdict: 'NOT CONFORMING', failed: structural.map((check) => ({ check, ok: false, detail: 'malformed input' })), checks: structural.length };
  const checks = conformance(env, raw, protocolText, completed, files);
  const failed = checks.filter((x) => !x.ok);
  if (failed.length) return { verdict: 'NOT CONFORMING', failed, checks: checks.length };
  const thresholds = DECISIVE.map((d, idx) => {
    const impl = series(raw, d.fn, 'impl', d.mode);
    const wrapper = series(raw, d.fn, 'wrapper', d.mode);
    const pooled = compare(impl, wrapper);
    const seed = SEED + idx;
    const [lower, upper] =
      d.mode === 'concurrent'
        ? bootstrapAddedP95Clustered(concurrentClusters(raw, d.fn, 'impl'), concurrentClusters(raw, d.fn, 'wrapper'), seed)
        : bootstrapAddedP95(impl, wrapper, seed);
    const rounds = Array.from({ length: SIZES.rounds }, (_, round) => {
      const r = compare(series(raw, d.fn, 'impl', d.mode, round), series(raw, d.fn, 'wrapper', d.mode, round));
      return { round: round + 1, impl: r.impl, wrapper: r.wrapper, added_p95_ms: r.added_p95_ms, relative_p95_pct_informational: r.relative_p95_pct_informational };
    });
    return {
      id: d.id,
      fn: d.fn,
      mode: d.mode,
      limit_ms: LIMIT_MS,
      pooled,
      ci95_added_p95_ms: [lower, upper],
      bootstrap:
        d.mode === 'concurrent'
          ? {
              method: 'step-clustered: within each round, the 50 concurrent steps are resampled with replacement and each drawn step contributes all eight session samples; impl and wrapper resampled independently; nearest-rank percentiles',
              unit: 'concurrent step (8 session samples)',
              resamples: RESAMPLES,
              seed,
            }
          : { method: 'independent resampling of single-session samples with replacement; nearest-rank percentiles', unit: 'sample', resamples: RESAMPLES, seed },
      classification: classify(lower, upper),
      rounds,
      round_warnings: rounds
        .filter((r) => r.added_p95_ms > LIMIT_MS)
        .map((r) => ({ round: r.round, added_p95_ms: r.added_p95_ms, decisive: false, warning: `round ${r.round} added p95 exceeds ${LIMIT_MS.toFixed(2)} ms` })),
      round_level_t_interval_informational: roundTInterval(rounds.map((r) => r.added_p95_ms)),
    };
  });
  const pt5 = {
    id: 'PT-5',
    informational: true,
    measured: Object.fromEntries(['single', 'concurrent'].map((m) => [m, stats(series(raw, 'admin_adjust_credits', 'impl', m))])),
    measured_per_round: Object.fromEntries(
      ['single', 'concurrent'].map((m) => [m, Array.from({ length: SIZES.rounds }, (_, r) => ({ round: r + 1, ...stats(series(raw, 'admin_adjust_credits', 'impl', m, r)) }))]),
    ),
    historical: HISTORICAL_PT5,
  };
  const rest = Object.fromEntries(
    FUNCTIONS.map((fn) => [
      fn,
      { pooled: stats(series(raw, fn, 'rest', 'single')), rounds: Array.from({ length: SIZES.rounds }, (_, r) => ({ round: r + 1, ...stats(series(raw, fn, 'rest', 'single', r)) })) },
    ]),
  );
  return { verdict: 'ANALYSED', conformance_checks: checks.length, thresholds, pt5, rest_informational: rest };
}

/** The full analysis of a loaded run. Pure: no file access. Never throws (R2-07). */
export function analyseRun(input) {
  try {
    return analyseUnsafe(input ?? {});
  } catch (e) {
    return { verdict: 'NOT CONFORMING', failed: [{ check: 'input could be analysed', ok: false, detail: String(e?.message ?? e) }], checks: 1 };
  }
}

function load(dir, protocolFile) {
  const p = (f) => path.join(dir, f);
  const has = (f) => existsSync(p(f));
  const malformed = [];
  const read = (f, fallback) => {
    if (!has(f)) return fallback;
    try {
      return JSON.parse(readFileSync(p(f), 'utf8'));
    } catch {
      malformed.push(f);
      return f === 'INVALID.json' ? { malformed: true } : {};
    }
  };
  const hash = (f) => (has(f) ? sha256(readFileSync(p(f))) : null);
  const env = read('environment.json', {});
  const raw = read('raw.json', []);
  const completed = read('COMPLETED.json', null);
  const invalid = read('INVALID.json', null);
  return {
    files: { raw_sha256: hash('raw.json'), environment_sha256: hash('environment.json'), analysis_sha256: sha256(readFileSync(new URL(import.meta.url))) },
    env,
    raw,
    completed,
    invalid,
    malformed,
    protocolText: readFileSync(protocolFile, 'utf8'),
  };
}

function main(argv) {
  const dir = argv[0];
  const flag = (k) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
  const protocolFile = flag('--protocol');
  if (!dir || !protocolFile) throw new Error('usage: analyse.mjs <evidence dir> --protocol <file> [--out <file>]');
  const out = flag('--out') ?? path.join(dir, 'analysis.json');
  const result = { analysis_sha256: sha256(readFileSync(new URL(import.meta.url))), ...analyseRun(load(dir, protocolFile)) };
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  if (result.verdict !== 'ANALYSED') {
    console.log(`N10-1 performance: ${result.verdict} (never a pass, a fail or inconclusive; protocol §8)`);
    return;
  }
  for (const t of result.thresholds) {
    const [lo, hi] = t.ci95_added_p95_ms;
    const warn = t.round_warnings.length ? `; non-decisive warning: rounds ${t.round_warnings.map((w) => w.round).join(', ')} above ${LIMIT_MS.toFixed(2)} ms` : '';
    console.log(
      `${t.id} ${t.fn} ${t.mode}: added p95 ${r2(t.pooled.added_p95_ms)} ms, 95 % CI [${r2(lo)}, ${r2(hi)}] -> ${t.classification}; ` +
        `rounds ${t.rounds.map((r) => r2(r.added_p95_ms)).join(' / ')} ms${warn}`,
    );
  }
  console.log('PT-5: informational (see analysis.json)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
