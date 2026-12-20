/**
 * N10-1 performance protocol revision 2: the analysis logic (scripts/n10-perf/analyse.mjs) and the pure
 * refusal checks (scripts/n10-perf/guard.mjs) on SYNTHETIC values only, and static properties of the
 * instrument and the test configuration. No database, no Auth, no network, no measurement. Nothing here is a
 * performance result.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as A from '../../scripts/n10-perf/analyse.mjs';
import * as G from '../../scripts/n10-perf/guard.mjs';

const PROTOCOL = readFileSync('docs/reviews/n10-1-performance-protocol.md', 'utf8');
const INSTRUMENT = readFileSync('tests/perf/n10-wrapper.test.ts', 'utf8');
const CONFIG = readFileSync('vitest.config.mts', 'utf8');
const ANALYSIS_SHA = A.sha256(readFileSync('scripts/n10-perf/analyse.mjs'));

type Row = {
  seq: number;
  t_start_ms: number;
  fn: string;
  series: string;
  mode: string;
  round: number;
  i: number;
  session: number;
  ms: number;
};
type Run = ReturnType<typeof syntheticRun>;

const pinnedState = () => ({
  latest_migration: G.MIGRATION,
  switches: { billing_fanout: true, credit_rollover: false, plan_changes: false, signup_credits: false },
  functions: Object.entries(G.PINNED_FUNCTIONS).map(([sig, md5]) => ({ sig, md5 })),
});

/**
 * A complete synthetic run, rows in the instrument's order: per round, functions in the round's order; per
 * function, single iterations (series in the §4 order), then concurrent steps (8 sessions per step), then the
 * REST block. `wrapperExtra(fn, mode, round)` adds milliseconds to the wrapper series.
 */
function syntheticRun(delta: number, wrapperExtra: (fn: string, mode: string, round: number) => number = () => 0) {
  const rand = A.rng(42);
  const raw: Row[] = [];
  const S = A.SIZES;
  let t = 0;
  const push = (r: Omit<Row, 'seq' | 't_start_ms'>) => raw.push({ seq: raw.length, t_start_ms: (t += 1), ...r });
  const orderOf = (i: number, round: number) => ((i + round) % 2 === 0 ? ['impl', 'wrapper'] : ['wrapper', 'impl']);
  const ms = (fn: string, series: string, mode: string, round: number) =>
    (1 + rand() * 2) * (mode === 'concurrent' ? 2 : 1) +
    (series === 'wrapper' ? delta + wrapperExtra(fn, mode, round) : 0);
  for (let round = 0; round < S.rounds; round++) {
    const fns = round % 2 === 0 ? [...A.FUNCTIONS] : [...A.FUNCTIONS].reverse();
    for (const fn of fns) {
      for (let i = 0; i < S.single; i++)
        for (const series of orderOf(i, round))
          push({ fn, series, mode: 'single', round, i, session: 0, ms: ms(fn, series, 'single', round) });
      for (let i = 0; i < S.concurrentSteps; i++)
        for (const series of orderOf(i, round))
          for (let k = 0; k < S.sessions; k++)
            push({ fn, series, mode: 'concurrent', round, i, session: k, ms: ms(fn, series, 'concurrent', round) });
    }
    for (const fn of fns)
      for (let i = 0; i < S.rest; i++)
        push({ fn, series: 'rest', mode: 'single', round, i, session: 0, ms: 5 + rand() });
  }
  const sha = A.sha256(PROTOCOL);
  const t0 = Date.parse('2026-12-20T10:00:00Z');
  const iso = (x: number) => new Date(x).toISOString();
  const env = {
    protocol_sha256: sha,
    approved_sha256: sha,
    frozen: A.frozenTable(PROTOCOL),
    sizes: { ...S },
    database: pinnedState(),
    database_at_end: pinnedState(),
    stack: {
      database_port: 55322,
      api_port: 55321,
      environment_checked: true,
      same_stack_checked: true,
      artefacts_checked: true,
    },
    rounds: Array.from({ length: S.rounds }, (_, r) => ({
      round: r + 1,
      verified_at: iso(t0 + r * 600_000),
      server_verified_at: iso(t0 + r * 600_000 - 500),
      measure_started_at: iso(t0 + r * 600_000 + 1_000),
      round_ended_at: iso(t0 + r * 600_000 + 300_000),
      last_adjust_at: iso(t0 + r * 600_000 + 299_000),
    })),
  };
  const files = { raw_sha256: 'r'.repeat(64), environment_sha256: 'e'.repeat(64), analysis_sha256: ANALYSIS_SHA };
  const completed = {
    completed_at: 'x',
    samples: raw.length,
    raw_sha256: files.raw_sha256,
    environment_sha256: files.environment_sha256,
  };
  return { env, raw, completed, invalid: null as unknown, protocolText: PROTOCOL, files, malformed: [] as string[] };
}

const BASE = syntheticRun(0.5);
const withRounds = (f: (r: Record<string, unknown>, k: number) => Record<string, unknown>) => ({
  ...BASE,
  env: { ...BASE.env, rounds: BASE.env.rounds.map((r, k) => f(r, k)) },
});
const withRaw = (raw: unknown, completed: Record<string, unknown> = BASE.completed) => ({
  ...BASE,
  raw,
  completed: { ...completed },
});
const omit = <T extends object>(o: T, k: keyof T) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
const failedChecks = (run: unknown) => {
  const r = A.analyseRun(run as Run);
  expect(r.verdict).toBe('NOT CONFORMING');
  expect(r).not.toHaveProperty('thresholds');
  return (r.failed ?? []).map((f: { check: string }) => f.check);
};

describe('N10 performance analysis: percentiles, decision rule and bootstrap (synthetic)', () => {
  it('uses the D-R3-4 nearest-rank percentile: index ceil(p/100 * n) - 1', () => {
    const a = Float64Array.from({ length: 100 }, (_, i) => i + 1);
    expect(A.pct(a, 95)).toBe(95);
    expect(A.pct(a, 50)).toBe(50);
    expect(A.pct(a, 99)).toBe(99);
    const b = Float64Array.from({ length: 1600 }, (_, i) => i + 1);
    expect(A.pct(b, 95)).toBe(1520);
    expect(A.pct(Float64Array.from([7]), 95)).toBe(7);
  });

  it('classifies by the owner rule on unrounded bounds; INCONCLUSIVE is never a pass', () => {
    expect(A.classify(1, 4.99)).toBe('PASS');
    expect(A.classify(4, 5)).toBe('PASS');
    expect(A.classify(5.0000001, 9)).toBe('FAIL');
    expect(A.classify(5, 6)).toBe('INCONCLUSIVE');
    expect(A.classify(4.9, 5.0000001)).toBe('INCONCLUSIVE');
    expect(A.classify(Number.NaN, 1)).toBe('INCONCLUSIVE');
  });

  it('single-session bootstrap is deterministic for a seed and brackets a clear difference', () => {
    const r = A.rng(7);
    const impl = Array.from({ length: 400 }, () => 1 + r());
    const wrapper = Array.from({ length: 400 }, () => 3 + r());
    const x = A.bootstrapAddedP95(impl, wrapper, 123, 2000);
    expect(x).toEqual(A.bootstrapAddedP95(impl, wrapper, 123, 2000));
    expect(x[0]).toBeGreaterThan(1.5);
    expect(x[1]).toBeLessThan(2.5);
    expect(A.classify(...(x as [number, number]))).toBe('PASS');
    const far = A.bootstrapAddedP95(
      impl,
      impl.map((v) => v + 9),
      1,
      2000,
    );
    expect(A.classify(...(far as [number, number]))).toBe('FAIL');
  });

  it('R2-01: a clustered resample is made of whole steps, unchanged, each from its own round', () => {
    // Every sample encodes its round, step and session: 100000*round + 100*step + session.
    const clusters = Array.from({ length: 4 }, (_, r) =>
      Array.from({ length: 50 }, (_, s) => Array.from({ length: 8 }, (_, k) => 100000 * r + 100 * s + k)),
    );
    const out = Array.from(A.resampleClustered(clusters, A.rng(99)));
    expect(out).toHaveLength(4 * 50 * 8);
    const stepsSeen = new Set<string>();
    for (let c = 0; c < out.length / 8; c++) {
      const chunk = out.slice(8 * c, 8 * c + 8);
      const round = Math.floor(chunk[0] / 100000);
      const step = Math.floor((chunk[0] % 100000) / 100);
      // The chunk is exactly one original step, all eight samples in session order.
      expect(chunk).toEqual(clusters[round][step]);
      // Rounds are never mixed: chunk c belongs to round floor(c / 50).
      expect(round).toBe(Math.floor(c / 50));
      stepsSeen.add(`${round}/${step}`);
    }
    // Resampling with replacement: some steps repeat, some are left out.
    expect(stepsSeen.size).toBeLessThan(200);
    expect(stepsSeen.size).toBeGreaterThan(100);
  });

  it('R2-01: with a shared per-step effect the step-clustered interval is wider than the sample-level one', () => {
    const rand = A.rng(5);
    const make = (extra: number) =>
      Array.from({ length: 4 }, () =>
        Array.from({ length: 50 }, () => {
          const shared = -Math.log(1 - rand()) * 1.5; // one effect shared by the step's eight samples
          return Array.from({ length: 8 }, () => 2 + rand() + shared + extra);
        }),
      );
    const impl = make(0);
    const wrapper = make(0.5);
    const clustered = A.bootstrapAddedP95Clustered(impl, wrapper, 11, 2000);
    expect(clustered).toEqual(A.bootstrapAddedP95Clustered(impl, wrapper, 11, 2000));
    const iid = A.bootstrapAddedP95(impl.flat(2), wrapper.flat(2), 11, 2000);
    expect(clustered[1] - clustered[0]).toBeGreaterThan(1.3 * (iid[1] - iid[0]));
  });

  it('R2-01: the analysis groups concurrent rows into steps of eight by round and index', () => {
    const cl = A.concurrentClusters(BASE.raw, 'cancel_job', 'wrapper');
    expect(cl).toHaveLength(4);
    for (const round of cl) {
      expect(round).toHaveLength(50);
      for (const step of round) expect(step).toHaveLength(8);
    }
    const r0s3 = BASE.raw.filter(
      (r) => r.fn === 'cancel_job' && r.series === 'wrapper' && r.mode === 'concurrent' && r.round === 0 && r.i === 3,
    );
    expect(cl[0][3]).toEqual(r0s3.sort((a, b) => a.session - b.session).map((r) => r.ms));
  });

  it('R2-02: the round-level t interval is informational with t(0.975, 3)', () => {
    const t = A.roundTInterval([1, 2, 3, 4]);
    expect(t.informational).toBe(true);
    expect(t.df).toBe(3);
    const half = 3.182446305284263 * (Math.sqrt(5 / 3) / 2);
    expect(t.ci95[0]).toBeCloseTo(2.5 - half, 12);
    expect(t.ci95[1]).toBeCloseTo(2.5 + half, 12);
  });
});

describe('N10 performance analysis: completion and conformance (synthetic)', () => {
  it('NOT COMPLETED without COMPLETED.json or with INVALID.json; never a classification', () => {
    expect(A.analyseRun({ ...BASE, completed: null }).verdict).toBe('NOT COMPLETED');
    expect(A.analyseRun({ ...BASE, invalid: { error: 'x' } }).verdict).toBe('NOT COMPLETED');
    expect(A.analyseRun({ ...BASE, invalid: { error: 'x' } }).thresholds).toBeUndefined();
  });

  it('R2-07: malformed input is NOT CONFORMING, never an exception', () => {
    const r0 = BASE.raw[0];
    const cases: unknown[] = [
      withRaw(null),
      withRaw('not an array'),
      withRaw({ 0: r0 }),
      withRaw([null, ...BASE.raw.slice(1)]),
      withRaw([42, ...BASE.raw.slice(1)]),
      withRaw(BASE.raw.map((r, k) => (k === 5 ? { ...r, ms: '1.0' } : r))),
      withRaw(BASE.raw.map((r, k) => (k === 6 ? { ...r, round: '0' } : r))),
      withRaw(BASE.raw.map((r, k) => (k === 7 ? omit(r, 'seq') : r))),
      withRaw(BASE.raw.map((r, k) => (k === 8 ? omit(r, 'session') : r))),
      { ...BASE, env: null },
      { ...BASE, env: { ...BASE.env, rounds: 'x' } },
      { ...BASE, env: { ...BASE.env, rounds: [null, ...BASE.env.rounds.slice(1)] } },
      { ...BASE, completed: [] },
      { ...BASE, malformed: ['raw.json'] },
      { ...BASE, protocolText: undefined },
    ];
    for (const c of cases) expect(() => A.analyseRun(c as Run)).not.toThrow();
    for (const c of cases) failedChecks(c);
    expect(A.analyseRun(undefined as unknown as Run).verdict).toBe('NOT COMPLETED');
  });

  it('M3: missing, extra, duplicate and unknown rows are NOT CONFORMING', () => {
    const last = BASE.raw.length - 1;
    expect(failedChecks(withRaw(BASE.raw.slice(0, last), { ...BASE.completed, samples: last }))).toContain(
      `exactly ${A.EXPECTED_SAMPLES} samples`,
    );
    const extra = [...BASE.raw, { ...BASE.raw[0], seq: BASE.raw.length, round: 7 }];
    expect(failedChecks(withRaw(extra, { ...BASE.completed, samples: extra.length }))).toContain(
      'every row is a known function, series, mode, round, index and session',
    );
    const dup = BASE.raw.map((r, k) => (k === 1 ? { ...BASE.raw[0], seq: 1 } : r));
    expect(failedChecks(withRaw(dup))).toContain('no duplicate sample');
    for (const bad of [
      { fn: 'requeue_job' },
      { series: 'other' },
      { mode: 'burst' },
      { session: 8, mode: 'concurrent' },
    ])
      failedChecks(withRaw(BASE.raw.map((r, k) => (k === 900 ? { ...r, ...bad } : r))));
    expect(failedChecks(withRaw(BASE.raw.map((r, k) => (k === 10 ? { ...r, ms: 0 } : r))))).toContain(
      'every sample is a positive finite duration',
    );
    expect(failedChecks({ ...BASE, completed: { ...BASE.completed, samples: 1 } })).toContain(
      'sample count equals the count the run completed',
    );
  });

  it('R2-12: sequence numbers must be unique, 0..n-1 in file order; series order as §4', () => {
    const seqCheck = 'sequence numbers are 0..n-1 in file order (unique and ordered)';
    expect(failedChecks(withRaw(BASE.raw.map((r, k) => (k === 3 ? { ...r, seq: 2 } : r))))).toContain(seqCheck);
    expect(failedChecks(withRaw(BASE.raw.map((r) => ({ ...r, seq: r.seq + 1 }))))).toContain(seqCheck);
    const swapped = [...BASE.raw];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    const checks = failedChecks(withRaw(swapped));
    expect(checks).toContain(seqCheck);
    // Same rows, renumbered after the swap: the impl/wrapper order of iteration 0 is now wrong.
    expect(failedChecks(withRaw(swapped.map((r, k) => ({ ...r, seq: k }))))).toEqual([
      'impl and wrapper alternate as protocol §4 (by sequence number)',
    ]);
    // A whole round moved before another.
    const r1 = BASE.raw.filter((r) => r.round === 1);
    const moved = [...r1, ...BASE.raw.filter((r) => r.round !== 1)].map((r, k) => ({ ...r, seq: k }));
    expect(failedChecks(withRaw(moved))).toContain('rounds appear in order');
  });

  it('R2-06: exactly four ordered round records with refreshed, timely server-side verification', () => {
    expect(
      failedChecks({
        ...BASE,
        env: { ...BASE.env, rounds: [...BASE.env.rounds, { ...BASE.env.rounds[3], round: 5 }] },
      }),
    ).toContain('exactly 4 round records numbered 1..4');
    expect(failedChecks({ ...BASE, env: { ...BASE.env, rounds: BASE.env.rounds.slice(0, 3) } })).toContain(
      'exactly 4 round records numbered 1..4',
    );
    expect(
      failedChecks(withRounds((r, k) => (k === 2 ? { ...r, round: 4 } : k === 3 ? { ...r, round: 3 } : r))),
    ).toContain('exactly 4 round records numbered 1..4');
    // Identical (never refreshed) verification time in every round.
    expect(
      failedChecks(withRounds((r) => ({ ...r, server_verified_at: BASE.env.rounds[0].server_verified_at }))),
    ).toContain('round 2: verification refreshed after round 1 ended');
    // Verification after the first timed call.
    expect(
      failedChecks(
        withRounds((r, k) =>
          k === 1
            ? { ...r, server_verified_at: new Date(Date.parse(r.measure_started_at as string) + 1).toISOString() }
            : r,
        ),
      ),
    ).toContain('round 2: verification before the first timed call, which is before the round end');
    // Stale: round end 15 min after verification.
    expect(
      failedChecks(
        withRounds((r, k) =>
          k === 2
            ? { ...r, round_ended_at: new Date(Date.parse(r.server_verified_at as string) + 15 * 60_000).toISOString() }
            : r,
        ),
      ),
    ).toContain('round 3: round end less than 15 min after the server-side verification');
    // Missing server-side time.
    expect(failedChecks(withRounds((r, k) => (k === 0 ? { ...r, server_verified_at: null } : r)))).toContain(
      'round 1: server-side verification, measurement start and round end recorded',
    );
  });

  it('R2-05, R2-04, R2-03: database state pinned at start and end; stack record checked', () => {
    const start = 'database state at the start: migration 3880, switches off, six pinned functions';
    const end = 'database state at the end: unchanged and still valid';
    const fns = BASE.env.database.functions;
    expect(
      failedChecks({
        ...BASE,
        env: {
          ...BASE.env,
          database: {
            ...BASE.env.database,
            functions: fns.map((f, k) => (k === 0 ? { ...f, md5: '0'.repeat(32) } : f)),
          },
        },
      }),
    ).toContain(start);
    expect(
      failedChecks({
        ...BASE,
        env: {
          ...BASE.env,
          database: {
            ...BASE.env.database,
            functions: [...fns, { sig: 'public.cancel_job(p_job_id uuid)', md5: 'x' }],
          },
        },
      }),
    ).toContain(start);
    expect(
      failedChecks({
        ...BASE,
        env: { ...BASE.env, database: { ...BASE.env.database, latest_migration: '20261218003860' } },
      }),
    ).toContain(start);
    expect(
      failedChecks({
        ...BASE,
        env: {
          ...BASE.env,
          database_at_end: {
            ...BASE.env.database_at_end,
            switches: { ...BASE.env.database_at_end.switches, plan_changes: true },
          },
        },
      }),
    ).toContain(end);
    expect(
      failedChecks({
        ...BASE,
        env: {
          ...BASE.env,
          database_at_end: {
            ...BASE.env.database_at_end,
            switches: { ...BASE.env.database_at_end.switches, billing_fanout: false },
          },
        },
      }),
    ).toContain(end);
    expect(failedChecks({ ...BASE, env: { ...BASE.env, database_at_end: undefined } })).toContain(end);
    const stack = `stack: database port 55322, API port 55321, environment, same-stack and artefact checks passed`;
    expect(
      failedChecks({ ...BASE, env: { ...BASE.env, stack: { ...BASE.env.stack, database_port: 54322 } } }),
    ).toContain(stack);
    expect(
      failedChecks({ ...BASE, env: { ...BASE.env, stack: { ...BASE.env.stack, same_stack_checked: false } } }),
    ).toContain(stack);
  });

  it('hashes: approval, frozen files, evidence files and the analysis script itself', () => {
    expect(failedChecks({ ...BASE, env: { ...BASE.env, approved_sha256: '0'.repeat(64) } })).toContain(
      'approved hash equals the protocol hash',
    );
    expect(
      failedChecks({
        ...BASE,
        env: { ...BASE.env, frozen: { ...BASE.env.frozen, 'scripts/n10-perf/guard.mjs': '1'.repeat(64) } },
      }),
    ).toContain('frozen file scripts/n10-perf/guard.mjs');
    expect(failedChecks({ ...BASE, files: { ...BASE.files, raw_sha256: '0'.repeat(64) } })).toContain(
      'raw.json is the file the run completed',
    );
    expect(failedChecks({ ...BASE, files: { ...BASE.files, environment_sha256: '0'.repeat(64) } })).toContain(
      'environment.json is the file the run completed',
    );
    expect(failedChecks({ ...BASE, files: { ...BASE.files, analysis_sha256: '0'.repeat(64) } })).toContain(
      'this analysis script is the frozen one',
    );
    // A changed threshold, with the hashes made consistent so that only the threshold check fails.
    const changed = BASE.protocolText.replace(/(\| PT-3 \|[^\n]*)≤ 5\.00 ms/, '$1≤ 6.00 ms');
    expect(changed).not.toBe(BASE.protocolText);
    const h = A.sha256(changed);
    expect(
      failedChecks({ ...BASE, protocolText: changed, env: { ...BASE.env, protocol_sha256: h, approved_sha256: h } }),
    ).toEqual(['PT-3 threshold reads 5.00 ms']);
  });

  it('a conforming synthetic run: four classifications, clustered concurrent bootstrap, rounds, warnings, PT-5 and REST', () => {
    const r = A.analyseRun(BASE);
    expect(r.verdict).toBe('ANALYSED');
    expect(r.thresholds!.map((t: { id: string }) => t.id)).toEqual(['PT-1', 'PT-2', 'PT-3', 'PT-4']);
    for (const t of r.thresholds!) {
      expect(t.rounds).toHaveLength(4);
      for (const rd of t.rounds) {
        expect(rd.impl.n).toBe(400);
        expect(rd.wrapper.n).toBe(400);
        expect(Object.keys(rd.impl)).toEqual(['n', 'p50', 'p95', 'p99', 'mean']);
        expect(rd.added_p95_ms).toBe(rd.wrapper.p95 - rd.impl.p95);
      }
      expect(t.pooled.impl.n).toBe(1600);
      expect(t.pooled.wrapper.n).toBe(1600);
      expect(t.ci95_added_p95_ms[0]).toBeLessThanOrEqual(t.ci95_added_p95_ms[1]);
      expect(t.classification).toBe('PASS');
      expect(t.round_warnings).toEqual([]);
      expect(t.round_level_t_interval_informational.informational).toBe(true);
      expect(t.bootstrap.unit).toBe(t.mode === 'concurrent' ? 'concurrent step (8 session samples)' : 'sample');
      expect(typeof t.pooled.relative_p95_pct_informational).toBe('number');
    }
    expect(r.pt5!.informational).toBe(true);
    expect(r.pt5!.historical.single.p95).toBe(2.04);
    expect(r.pt5!.measured_per_round.concurrent).toHaveLength(4);
    for (const fn of A.FUNCTIONS) {
      expect(r.rest_informational![fn].pooled.n).toBe(1600);
      expect(r.rest_informational![fn].rounds.map((x: { n: number }) => x.n)).toEqual([400, 400, 400, 400]);
    }
    expect(r).not.toHaveProperty('overall');
  }, 300_000);

  it('R2-02: one round above 5.00 ms gives a non-decisive warning, whatever the classification', () => {
    const run = syntheticRun(0.5, (fn, mode, round) =>
      fn === 'cancel_job' && mode === 'single' && round === 2 ? 9 : 0,
    );
    const r = A.analyseRun(run);
    expect(r.verdict).toBe('ANALYSED');
    const pt3 = r.thresholds!.find((t: { id: string }) => t.id === 'PT-3')!;
    expect(pt3.round_warnings).toHaveLength(1);
    expect(pt3.round_warnings[0]).toMatchObject({ round: 3, decisive: false });
    // The classification still follows the pooled interval only.
    expect(pt3.classification).toBe(A.classify(pt3.ci95_added_p95_ms[0], pt3.ci95_added_p95_ms[1]));
    for (const t of r.thresholds!.filter((x: { id: string }) => x.id !== 'PT-3')) expect(t.round_warnings).toEqual([]);
  }, 300_000);

  it('the sample count is 16,000 = 4 rounds x 2 functions x (2 x (400 + 8 x 50) + 400)', () => {
    expect(A.EXPECTED_SAMPLES).toBe(16_000);
    expect(BASE.raw).toHaveLength(16_000);
  });
});

/** A syntactically valid unsigned JWT with the given role (synthetic; not a key of any stack). */
const fakeJwt = (role: string) =>
  `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ role, iss: 'synthetic' })).toString('base64url')}.c2lnbmF0dXJl`;
const GOOD_ENV = {
  TEST_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:55321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeJwt('anon'),
  SUPABASE_SERVICE_ROLE_KEY: fakeJwt('service_role'),
};

describe('N10 performance refusals: pure checks (synthetic values)', () => {
  it('R2-03: the four variables must be set explicitly and point at the disposable stack', () => {
    expect(G.checkEnvironment(GOOD_ENV)).toEqual([]);
    expect(G.checkEnvironment({ ...GOOD_ENV, NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:55321/' })).toContain(
      'database and API hosts differ',
    );
    expect(
      G.checkEnvironment({
        ...GOOD_ENV,
        TEST_DATABASE_URL: 'postgresql://postgres:postgres@localhost:55322/postgres',
        NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:55321',
      }),
    ).toEqual([]);
    for (const k of G.REQUIRED_ENV) {
      const e: Record<string, string | undefined> = { ...GOOD_ENV };
      delete e[k];
      expect(G.checkEnvironment(e)).toEqual([`${k} is not set explicitly`]);
      expect(G.checkEnvironment({ ...GOOD_ENV, [k]: '' })).toEqual([`${k} is not set explicitly`]);
    }
    const bad: [Partial<typeof GOOD_ENV>, string][] = [
      [
        { TEST_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' },
        'a port of the existing local stack is used',
      ],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }, 'a port of the existing local stack is used'],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:55331' }, 'API port is not 55321'],
      [{ TEST_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/postgres' }, 'database port is not 55322'],
      [
        { TEST_DATABASE_URL: 'postgresql://postgres:postgres@db.example.com:55322/postgres' },
        'database host is not local',
      ],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co' }, 'NEXT_PUBLIC_SUPABASE_URL is not an http URL'],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://example.com:55321' }, 'API host is not local'],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:55321/rest' }, 'API URL has a path or query'],
      [{ TEST_DATABASE_URL: 'mysql://127.0.0.1:55322/x' }, 'TEST_DATABASE_URL is not a postgres URL'],
      [
        { TEST_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres?host=127.0.0.1&port=54322' },
        'database URL has a query or fragment',
      ],
      [
        {
          TEST_DATABASE_URL:
            'postgresql://postgres:postgres@127.0.0.1:55322/postgres?options=-c%20synchronous_commit%3Doff',
        },
        'database URL has a query or fragment',
      ],
      [
        { TEST_DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres#x' },
        'database URL has a query or fragment',
      ],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:55321/#x' }, 'API URL has a path or query'],
      [
        { TEST_DATABASE_URL: ' postgresql://postgres:postgres@127.0.0.1:55322/postgres ' },
        'TEST_DATABASE_URL contains whitespace',
      ],
      [{ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:55321\t' }, 'NEXT_PUBLIC_SUPABASE_URL contains whitespace'],
      [{ NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeJwt('service_role') }, 'NEXT_PUBLIC_SUPABASE_ANON_KEY is not an anon JWT'],
      [{ SUPABASE_SERVICE_ROLE_KEY: fakeJwt('anon') }, 'SUPABASE_SERVICE_ROLE_KEY is not a service_role JWT'],
      [{ SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_xxx' }, 'SUPABASE_SERVICE_ROLE_KEY is not a service_role JWT'],
    ];
    for (const [patch, problem] of bad) expect(G.checkEnvironment({ ...GOOD_ENV, ...patch })).toContain(problem);
    for (const k of ['PGOPTIONS', 'PGHOST', 'PGPORT', 'PGDATABASE', 'PGSSLMODE'])
      expect(G.checkEnvironment({ ...GOOD_ENV, [k]: 'x' })).toEqual([`${k} is set; no PG* variable is allowed`]);
  });

  it('R2-05: exactly the six pinned signatures and definitions; any difference is refused', () => {
    expect(G.checkDatabaseState(pinnedState())).toEqual([]);
    expect(Object.keys(G.PINNED_FUNCTIONS)).toHaveLength(6);
    const s = pinnedState();
    expect(G.checkDatabaseState({ ...s, latest_migration: '20261220003900' })).toContain(
      `latest migration is 20261220003900, not ${G.MIGRATION}`,
    );
    expect(G.checkDatabaseState({ ...s, switches: { ...s.switches, signup_credits: true } })).toContain(
      'switch signup_credits is not off',
    );
    const noSwitch = omit(s.switches, 'credit_rollover');
    expect(G.checkDatabaseState({ ...s, switches: noSwitch })).toContain('switch credit_rollover is not off');
    const sig = Object.keys(G.PINNED_FUNCTIONS)[2];
    expect(
      G.checkDatabaseState({
        ...s,
        functions: s.functions.map((f) => (f.sig === sig ? { ...f, md5: 'f'.repeat(32) } : f)),
      }),
    ).toEqual([`function definition differs: ${sig}`]);
    expect(G.checkDatabaseState({ ...s, functions: s.functions.filter((f) => f.sig !== sig) })).toEqual([
      `function missing: ${sig}`,
    ]);
    const overload = {
      sig: 'public.admin_adjust_credits(p_org uuid, p_quantity integer, p_reason text)',
      md5: 'a'.repeat(32),
    };
    expect(G.checkDatabaseState({ ...s, functions: [...s.functions, overload] })).toEqual([
      `unexpected function: ${overload.sig}`,
    ]);
    expect(G.checkDatabaseState({ ...s, functions: [...s.functions, s.functions[0]] })).toContain(
      'a measured function signature appears twice',
    );
    expect(G.checkDatabaseState(undefined)).not.toEqual([]);
  });

  it('R2-04: the end state must equal the start state exactly', () => {
    expect(G.sameState(pinnedState(), pinnedState())).toBe(true);
    const reordered = { ...pinnedState(), functions: [...pinnedState().functions].reverse() };
    expect(G.sameState(pinnedState(), reordered)).toBe(true);
    expect(
      G.sameState(pinnedState(), { ...pinnedState(), switches: { ...pinnedState().switches, billing_fanout: false } }),
    ).toBe(false);
    expect(G.sameState(pinnedState(), { ...pinnedState(), latest_migration: '20261220003900' })).toBe(false);
  });

  it('R2-08: earlier-run artefacts on this database are refused; unreadable counts are refused', () => {
    expect(G.checkArtefacts({ ledger_rows: 0, perf_users: 0, pin_changes: 0 })).toEqual([]);
    expect(G.checkArtefacts({ ledger_rows: 3, perf_users: 0, pin_changes: 0 })).toEqual([
      'earlier run artefacts present: ledger_rows = 3',
    ]);
    expect(G.checkArtefacts({ ledger_rows: 0, perf_users: 9, pin_changes: 1 })).toHaveLength(2);
    expect(G.checkArtefacts({ ledger_rows: '0', perf_users: 0, pin_changes: 0 })).toEqual([
      'artefact count ledger_rows unreadable',
    ]);
    expect(G.checkArtefacts(undefined)).toHaveLength(3);
    // The markers are the instrument's own.
    expect(G.ARTEFACT_SQL).toMatch(/idempotency_key like 'n10perf\\_%'/);
    expect(INSTRUMENT).toMatch(/const key = `n10perf_\$\{randomUUID\(\)\}`/);
    expect(G.ARTEFACT_SQL).toMatch(/email like 'n10-perf-%'/);
    expect(INSTRUMENT).toMatch(/s\.newUser\('perf-admin'\)/);
    expect(G.ARTEFACT_SQL).toMatch(/reason like 'N10 performance instrument%'/);
    expect(INSTRUMENT).toMatch(/'N10 performance instrument \(protocol revision 2\)'/);
  });

  describe('one stack, with Auth-readable users (R2-03, revised for legacy NULL-token users)', () => {
    const U = [
      { pick: 'oldest', id: '11111111-1111-4111-8111-111111111111', email: 'n10-a-1@example.test' },
      { pick: 'newest', id: '22222222-2222-4222-8222-222222222222', email: 'ok-2@example.test' },
      { pick: 'hash', id: '33333333-3333-4333-8333-333333333333', email: 'n10-l2-3@example.test' },
    ];
    const ok = () => ({
      health: 200,
      selected: U.map((u) => ({ ...u })),
      service: U.map((u) => ({ status: 200, body: { id: u.id, email: u.email, aud: 'authenticated' } as unknown })) as {
        status: number;
        body: unknown;
      }[],
      anon: U.map(() => ({
        status: 403,
        body: { code: 403, error_code: 'not_admin', msg: 'User not allowed' } as unknown,
      })) as { status: number; body?: unknown }[],
      confirmed: U.map(({ id, email }) => ({ id, email })),
      absent: { id: '44444444-4444-4444-8444-444444444444', dbCount: 0, status: 404 },
    });
    const at = <T>(xs: T[], k: number, v: T) => xs.map((x, i) => (i === k ? v : x));

    it('accepts three Auth-readable users whose database and Auth identities match', () => {
      expect(G.checkSameStack(ok())).toEqual([]);
    });
    it('refuses a mismatched user id or e-mail', () => {
      const s = ok();
      expect(
        G.checkSameStack({
          ...s,
          service: at(s.service, 1, { status: 200, body: { id: U[0].id, email: U[1].email } }),
        }),
      ).toContain("the newest user's id differs between database and Auth: not one stack");
      expect(
        G.checkSameStack({
          ...s,
          service: at(s.service, 2, { status: 200, body: { id: U[2].id, email: 'other@example.test' } }),
        }),
      ).toContain("the hash user's e-mail differs between database and Auth: not one stack");
      // Case is compared exactly.
      expect(
        G.checkSameStack({
          ...s,
          service: at(s.service, 0, { status: 200, body: { id: U[0].id, email: U[0].email.toUpperCase() } }),
        }),
      ).toContain("the oldest user's e-mail differs between database and Auth: not one stack");
    });
    it('refuses a missing, duplicated or changed database record on re-read', () => {
      const s = ok();
      expect(G.checkSameStack({ ...s, confirmed: s.confirmed.slice(1) })).toEqual(
        expect.arrayContaining([
          "the oldest user's database record is missing on re-read",
          'the database re-read returned unexpected records: ambiguous result',
        ]),
      );
      expect(G.checkSameStack({ ...s, confirmed: [...s.confirmed, s.confirmed[0]] })).toContain(
        "the oldest user's database record is ambiguous on re-read",
      );
      expect(
        G.checkSameStack({ ...s, confirmed: at(s.confirmed, 1, { id: U[1].id, email: 'x@example.test' }) }),
      ).toContain("the newest user's e-mail changed in the database on re-read");
      expect(
        G.checkSameStack({ ...s, selected: at(s.selected, 0, { ...U[0], email: null as unknown as string }) }),
      ).toContain('a selected database user record is malformed or missing');
    });
    it('refuses fewer than three usable users, or more, without looking further', () => {
      const s = ok();
      for (const n of [0, 1, 2]) {
        const problems = G.checkSameStack({
          ...s,
          selected: s.selected.slice(0, n),
          service: s.service.slice(0, n),
          anon: s.anon.slice(0, n),
          confirmed: s.confirmed.slice(0, n),
        });
        expect(problems).toContain(`fewer than 3 Auth-readable users selected (${n}): one stack cannot be shown`);
      }
      const extra = { pick: 'hash', id: '55555555-5555-4555-8555-555555555555', email: 'e@example.test' };
      expect(
        G.checkSameStack({
          ...s,
          selected: [...s.selected, extra],
          service: [...s.service, { status: 200, body: { id: extra.id, email: extra.email } }],
          anon: [...s.anon, s.anon[0]],
          confirmed: [...s.confirmed, { id: extra.id, email: extra.email }],
        }),
      ).toContain('more than 3 users selected (4): ambiguous selection');
    });
    it('refuses any service-key failure: an error is never skipped in favour of another user', () => {
      const s = ok();
      for (const status of [500, 404, 401, 403, 0])
        expect(G.checkSameStack({ ...s, service: at(s.service, 1, { status, body: null }) })).toContain(
          `service-key lookup of the newest user returned ${status}`,
        );
    });
    it('refuses the anon key succeeding, and any anon answer other than 403 not_admin (a forged or foreign anon key)', () => {
      const s = ok();
      expect(G.checkSameStack({ ...s, anon: at(s.anon, 0, { status: 200 }) })).toContain(
        'the anon key was accepted by Auth admin for the oldest user',
      );
      const invalid = (rest: string) =>
        `anon-key lookup of the hash user returned ${rest}, not 403 not_admin: the anon key is not a valid key of this stack`;
      expect(G.checkSameStack({ ...s, anon: at(s.anon, 2, { status: 500 }) })).toContain(invalid('500'));
      expect(
        G.checkSameStack({
          ...s,
          anon: at(s.anon, 2, { status: 403, body: { code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' } }),
        }),
      ).toContain(invalid('403 bad_jwt'));
      expect(
        G.checkSameStack({ ...s, anon: at(s.anon, 2, { status: 401, body: { error_code: 'no_authorization' } }) }),
      ).toContain(invalid('401 no_authorization'));
      expect(G.checkSameStack({ ...s, anon: at(s.anon, 2, { status: 403, body: null }) })).toContain(invalid('403'));
    });
    it('refuses malformed Auth responses and malformed input', () => {
      const s = ok();
      for (const body of [null, 'text', [], { id: U[0].id }, { email: U[0].email }, { id: 1, email: U[0].email }])
        expect(G.checkSameStack({ ...s, service: at(s.service, 0, { status: 200, body }) })).toContain(
          'service-key lookup of the oldest user returned a malformed body',
        );
      expect(
        G.checkSameStack({ ...s, service: at(s.service, 0, null as unknown as (typeof s.service)[number]) }),
      ).toContain('service-key lookup of the oldest user returned nothing');
      expect(G.checkSameStack(undefined)).toEqual(['same-stack input is malformed: not one stack can be shown']);
      expect(G.checkSameStack({ ...s, selected: 'x' })).toContain(
        'same-stack input is malformed: not one stack can be shown',
      );
      expect(G.checkSameStack({ ...s, selected: at(s.selected, 1, { ...U[1], id: 'not-a-uuid' }) })).toContain(
        'a selected database user record is malformed or missing',
      );
      expect(G.checkSameStack({ ...s, health: 503 })).toContain('Auth health returned 503');
    });
    it('refuses ambiguous or inconsistent stack identity', () => {
      const s = ok();
      expect(G.checkSameStack({ ...s, selected: at(s.selected, 2, { ...U[0] }), confirmed: s.confirmed })).toEqual(
        expect.arrayContaining(['a user was selected twice: ambiguous selection']),
      );
      expect(G.checkSameStack({ ...s, selected: [s.selected[1], s.selected[0], s.selected[2]] })).toContain(
        'selected users are not the oldest, newest and hash picks in order: ambiguous selection',
      );
      expect(G.checkSameStack({ ...s, service: s.service.slice(0, 2) })).toContain(
        'Auth lookups do not match the selected users one to one: ambiguous result',
      );
      expect(G.checkSameStack({ ...s, absent: { ...s.absent, status: 200 } })).toContain(
        'service-key lookup of an id absent from the database returned 200, not 404: not one stack',
      );
      expect(G.checkSameStack({ ...s, absent: { ...s.absent, status: 500 } })).toContain(
        'service-key lookup of an id absent from the database returned 500, not 404: not one stack',
      );
      expect(G.checkSameStack({ ...s, absent: { ...s.absent, dbCount: 1 } })).toContain(
        'absent-user probe id found in the database (1): ambiguous result',
      );
      expect(G.checkSameStack({ ...s, absent: { ...s.absent, id: U[1].id } })).toContain(
        'absent-user probe id was selected: ambiguous result',
      );
      expect(G.checkSameStack({ ...s, absent: { ...s.absent, id: 'x' } })).toContain('absent-user probe is malformed');
      expect(
        G.checkSameStack({
          ...s,
          selected: at(s.selected, 1, { ...U[1], email: 'n10-perf-admin@example.test' }),
          service: at(s.service, 1, { status: 200, body: { id: U[1].id, email: 'n10-perf-admin@example.test' } }),
          confirmed: at(s.confirmed, 1, { id: U[1].id, email: 'n10-perf-admin@example.test' }),
        }),
      ).toContain('a performance-instrument user was selected');
    });
    it('selects deterministically and read-only: legacy NULL-token, deleted and instrument users are never selected', () => {
      const sql = G.STACK_SELECT_SQL;
      for (const col of [
        'aud',
        'role',
        'confirmation_token',
        'recovery_token',
        'email_change_token_new',
        'email_change_token_current',
        'email_change',
        'phone_change',
        'phone_change_token',
        'reauthentication_token',
      ])
        expect(sql).toContain(`${col} is not null`);
      expect(sql).toMatch(/deleted_at is null/);
      expect(sql).toMatch(/email not like 'n10-perf-%'/);
      expect(sql).toMatch(/order by created_at asc, id asc limit 1/);
      expect(sql).toMatch(/order by created_at desc, id desc limit 1/);
      expect(sql).toMatch(/order by md5\(id::text\), id limit 1/);
      expect(G.STACK_SAMPLE).toBe(3);
      expect(G.STACK_PICKS).toEqual(['oldest', 'newest', 'hash']);
      // Every guard SQL statement is a plain read.
      for (const q of [sql, G.STACK_CONFIRM_SQL, G.ABSENT_SQL, G.ARTEFACT_SQL, ...Object.values(G.STATE_SQL)]) {
        expect(q.trim()).toMatch(/^(select|with)\b/i);
        expect(q).not.toMatch(
          /\b(insert|update|delete|truncate|alter|create|drop|grant|revoke|copy|call|do|set_config|nextval|pg_advisory)\b/i,
        );
      }
      // The old list-based lookups are gone (the list endpoint fails on legacy NULL-token rows).
      expect(Object.keys(G)).not.toEqual(expect.arrayContaining(['LATEST_USER_SQL']));
      expect(INSTRUMENT).not.toMatch(/admin\/users\?page=/);
    });
  });
});

describe('N10 performance instrument and configuration (static)', () => {
  it('fixes the protocol sizes and the evidence directory, and computes no verdict', () => {
    expect(INSTRUMENT).toMatch(
      /const SIZES = \{ rounds: 4, warmup: 10, single: 400, sessions: 8, concurrentSteps: 50, rest: 400 \} as const;/,
    );
    expect(A.SIZES).toEqual({ rounds: 4, warmup: 10, single: 400, sessions: 8, concurrentSteps: 50, rest: 400 });
    expect(INSTRUMENT).toMatch(/const OUT = 'docs\/reviews\/evidence\/n10-1-perf';/);
    expect(INSTRUMENT).not.toMatch(/p95|percentile|PASS|FAIL/);
  });

  it('refuses in the documented order before any database or Auth work', () => {
    const g = INSTRUMENT.slice(INSTRUMENT.indexOf('function guard()'), INSTRUMENT.indexOf('async function readState'));
    const at = (s: string) => g.indexOf(s);
    expect(at('process.env.CI')).toBeGreaterThan(-1);
    expect(at('G.checkEnvironment(process.env)')).toBeGreaterThan(at('process.env.CI'));
    expect(at('existsSync(OUT)')).toBeGreaterThan(at('G.checkEnvironment(process.env)'));
    expect(at('differs from the frozen hash')).toBeGreaterThan(at('existsSync(OUT)'));
    expect(at('TBD')).toBeGreaterThan(at('differs from the frozen hash'));
    expect(at('N10_PERF_APPROVED')).toBeGreaterThan(at('TBD'));
    const body = INSTRUMENT.slice(INSTRUMENT.indexOf("it('measures"));
    expect(body.indexOf('guard()')).toBeLessThan(body.indexOf("import('../integration/db/n10-support')"));
    expect(INSTRUMENT).not.toMatch(/^import .*(n10-support|helpers)/m);
    // The only static import of project code is the pure guard module.
    expect(INSTRUMENT.match(/^import .*'\.\.\/\.\.\/[^']+'/gm)).toEqual([
      "import * as G from '../../scripts/n10-perf/guard.mjs'",
    ]);
    expect(INSTRUMENT).not.toMatch(/apiUrl !== s\.url/); // R2-10: the ineffective re-check is gone
    // The environment is checked again after the support modules (and .env.local) load, before any connection.
    const again = body.indexOf('const envAfterImport = G.checkEnvironment(process.env)');
    expect(again).toBeGreaterThan(body.indexOf("import('../integration/db/helpers')"));
    expect(again).toBeLessThan(body.indexOf('new Client('));
  });

  it('runs every read-only pre-check before the evidence directory, and the state re-check before COMPLETED.json', () => {
    const body = INSTRUMENT.slice(INSTRUMENT.indexOf("it('measures"));
    const mk = body.indexOf('mkdirSync(OUT, { recursive: false })');
    for (const s of [
      'G.checkDatabaseState(stateAtStart)',
      'G.ARTEFACT_SQL',
      'G.checkArtefacts(',
      "'/auth/v1/health'",
      'G.checkSameStack(',
    ]) {
      expect(body.indexOf(s)).toBeGreaterThan(body.indexOf("import('../integration/db/n10-support')"));
      expect(body.indexOf(s)).toBeLessThan(mk);
    }
    // Read-only: one read-only transaction around every pre-check query; Auth requests are GETs only.
    const ro = body.indexOf("await check.query('begin transaction read only')");
    expect(ro).toBeGreaterThan(body.indexOf('await check.connect()'));
    expect(ro).toBeLessThan(body.indexOf('stateAtStart = await readState(check)'));
    expect(body.indexOf("await check.query('rollback')")).toBeGreaterThan(body.indexOf('G.checkSameStack('));
    expect(body.indexOf("await check.query('rollback')")).toBeLessThan(mk);
    expect(INSTRUMENT).not.toMatch(/method:\s*['"](POST|PUT|PATCH|DELETE)/i);
    // One stack: selection, both lookups per selected user, re-read after the lookups, then the decision.
    const sel = body.indexOf('G.STACK_SELECT_SQL');
    expect(sel).toBeGreaterThan(-1);
    expect(body.indexOf('G.STACK_CONFIRM_SQL')).toBeGreaterThan(body.indexOf('anon.push('));
    expect(body.indexOf('anon.push(')).toBeGreaterThan(sel);
    expect(body.indexOf('G.ABSENT_SQL')).toBeLessThan(body.indexOf('G.checkSameStack('));
    const endCheck = body.indexOf('G.sameState(stateAtStart, stateAtEnd)');
    expect(endCheck).toBeGreaterThan(mk);
    expect(endCheck).toBeLessThan(body.indexOf("path.join(OUT, 'COMPLETED.json')"));
    expect(body.indexOf('const stateAtEnd = await readState(')).toBeLessThan(endCheck);
  });

  it('runs the wrapper as PostgREST does, keeps the cancel path a no-op, numbers every sample', () => {
    expect(INSTRUMENT).toMatch(/begin; set local role authenticated; select set_config\('request\.jwt\.claims'/);
    expect(INSTRUMENT).toMatch(/cancel_job did not return false/);
    expect(INSTRUMENT).toMatch(/REST cancel_job did not return false/);
    expect(INSTRUMENT).toMatch(/duplicate !== false/);
    expect(INSTRUMENT).toMatch(/s\.reverify\(c, factor\)/);
    expect(INSTRUMENT).toMatch(/auth\.mfa_amr_claims/);
    expect(INSTRUMENT).toMatch(/raw\.push\(\{ seq: raw\.length, \.\.\.r \}\)/);
    expect((INSTRUMENT.match(/raw\.push\(/g) ?? []).length).toBe(1); // every sample goes through push()
    expect(INSTRUMENT).toMatch(/raw_sha256: sha256\(rawText\), environment_sha256: sha256\(envText\)/);
  });

  it('R2-04: with N10_PERF set, n10perf is the only vitest project, and it includes only the instrument', () => {
    expect(CONFIG).toMatch(/projects: process\.env\.N10_PERF \? \[n10perf\] : \[/);
    expect(CONFIG).toMatch(/name: 'n10perf',\s*include: \['tests\/perf\/n10-wrapper\.test\.ts'\]/);
    expect((CONFIG.match(/name: 'n10perf'/g) ?? []).length).toBe(1);
  });

  it('the protocol sets PT-1 to PT-4 at 5.00 ms, PT-5 informational, and freezes the guard and analysis', () => {
    for (const id of ['PT-1', 'PT-2', 'PT-3', 'PT-4'])
      expect(PROTOCOL).toMatch(new RegExp(`^\\| ${id} \\|[^\\n]*≤ 5\\.00 ms`, 'm'));
    expect(PROTOCOL).toMatch(/^\| PT-5 \|[^\n]*Informational only; no pass\/fail \|$/m);
    expect(PROTOCOL).not.toMatch(/^\| PT-\d \|[^\n]*TBD/m);
    const frozen = A.frozenTable(PROTOCOL);
    expect(Object.keys(frozen)).toEqual(
      expect.arrayContaining([
        'tests/perf/n10-wrapper.test.ts',
        'scripts/n10-perf/analyse.mjs',
        'scripts/n10-perf/guard.mjs',
        'tests/integration/db/n10-support.ts',
        'vitest.config.mts',
        'supabase/migrations/20261219003880_platform_admin_identity.sql',
      ]),
    );
    // Finding identifiers are unique (R2-09).
    // R2-09: the two former I5 findings are I5-a and I5-b; no bare I5 remains.
    expect(PROTOCOL).toMatch(/\bI5-a\b/);
    expect(PROTOCOL).toMatch(/\bI5-b\b/);
    const s11 = PROTOCOL.slice(PROTOCOL.indexOf('\n## 11.'), PROTOCOL.indexOf('\n## 12.'));
    expect(s11.length).toBeGreaterThan(0);
    const rows = s11.split('\n').filter((l) => l.startsWith('| I'));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).not.toMatch(/\bI5\b(?!-[ab])/);
  });
});
