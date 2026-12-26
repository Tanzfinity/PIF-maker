/**
 * The rules of the second WP3 performance instrument, with invented numbers only
 * (docs/reviews/wp3-performance-protocol-2.md; scripts/wp3-perf-2/core.mjs). Nothing here measures anything.
 */
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Books, EFFECT, FIELDS, readNotes } from '../../scripts/wp3-perf-2/check.mjs';
import * as core from '../../scripts/wp3-perf-2/core.mjs';
import { differences, history, isOn, pending, recorder } from '../../scripts/wp3-perf-2/maintenance.mjs';

type Row = { mode: string; op: string; pass: boolean; samples: number[]; p95: (number | null)[]; added_ms: number };
type Step = { round: number; mode: 'single' | 'concurrent'; phase: string; block: number; side: 'before' | 'after' };
type Line = Step & { session: number; op: string; ms: number[] };
const PHASES = core.PHASES as unknown as Record<string, Record<string, number>>;

/** A complete set of samples at the real sizes; `ms` gives each invented time. */
function samples(ms: (l: Omit<Line, 'ms'>, i: number) => number, size = core.MEASURE): Line[] {
  const out: Line[] = [];
  for (const b of core.blockPlan(size) as Step[])
    for (let session = 0; session < size[b.mode].sessions; session++)
      for (const [op, times] of Object.entries(PHASES[b.phase])) {
        if (op === core.LOOKUP && b.side === 'before') continue;
        const l = { ...b, session, op };
        out.push({ ...l, ms: Array.from({ length: size[b.mode].recorded * times }, (_, i) => ms(l, i)) });
      }
  return out;
}
const flat = (after = 100, before = 100) => samples((l) => (l.side === 'after' ? after : before));
const okChecks = () =>
  Array.from({ length: 10 }, (_, i) =>
    ['before', 'after'].map((side) => ({ at: `${i}`, side, complete: true, ok: true, final: i === 9 })),
  ).flat();
const base = () => ({
  fails: [] as object[],
  invalids: [] as object[],
  checks: okChecks() as object[],
  plannedChecks: 20,
});
const analysed = (lines: Line[]) => core.analyse(lines, core.MEASURE);
const cases = (d: { reasons: { case: string }[] }) => [...new Set(d.reasons.map((r) => r.case))];

describe('plan and rows', () => {
  it('has the 49 rows, two of them after 3930 only and one with several sessions only', () => {
    const rows = core.expectedRows() as { group: string; mode: string; op: string; sides: string[] }[];
    expect(rows).toHaveLength(49);
    expect(rows.filter((r) => r.sides.length === 1).map((r) => r.op)).toEqual([core.LOOKUP, core.LOOKUP]);
    expect(rows.filter((r) => r.op === 'request, one organisation').map((r) => r.mode)).toEqual(['concurrent']);
    expect(Object.fromEntries(['A', 'B', 'C', 'D'].map((g) => [g, rows.filter((r) => r.group === g).length]))).toEqual({
      A: 22,
      B: 24,
      C: 1,
      D: 2,
    });
  });
  it('alternates ABBA and starts with the other side in rounds 2 and 3', () => {
    const start = (r: number) => core.sideOrder(r, 4).join(' ');
    expect(start(1)).toBe('before after after before before after after before');
    expect(start(2)).toBe('after before before after after before before after');
    expect(start(3)).toBe(start(2));
    expect(start(4)).toBe(start(1));
    for (const r of [1, 2, 3, 4]) expect(core.sideOrder(r, 10).filter((s: string) => s === 'after')).toHaveLength(10);
  });
  it('gives the approved number of samples', () => {
    const a = analysed(flat());
    expect(a.errors).toEqual([]);
    const of = (mode: string, op: string) => (a.rows as Row[]).find((r) => r.mode === mode && r.op === op)!.samples;
    expect(of('single', 'grant')).toEqual([1560, 1560]);
    expect(of('concurrent', 'grant')).toEqual([1280, 1280]);
    expect(of('single', 'purchased_hold')).toEqual([3120, 3120]);
    expect(of('concurrent', 'purchased_hold')).toEqual([2560, 2560]);
    expect(of('single', core.LOOKUP)).toEqual([0, 1560]);
  });
});

describe('p95', () => {
  it('is the nearest rank', () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => n - i);
    expect(core.percentile(upTo(100), 95)).toBe(95);
    expect(core.percentile(upTo(20), 95)).toBe(19);
    expect(core.percentile(upTo(21), 95)).toBe(20);
    expect(core.percentile([7], 95)).toBe(7);
    for (const [n, rank] of [
      [1560, 1482],
      [1280, 1216],
      [3120, 2964],
      [2560, 2432],
      [200, 190],
      [256, 244],
    ])
      expect(core.percentile(upTo(n), 95)).toBe(rank);
    expect(() => core.percentile([], 95)).toThrow();
  });
  it('sorts numbers, not texts', () => expect(core.percentile([9, 10, 100, 2], 50)).toBe(9));
});

describe('limits', () => {
  it('needs both: 5 ms and 25 %, exactly on the limit is within it', () => {
    const j = (b: number, a: number) => core.judge([b], [a]).pass;
    expect(j(100, 105)).toBe(true);
    expect(j(100, 105.0000001)).toBe(false);
    expect(j(4, 5)).toBe(true);
    expect(j(4, 5.0000001)).toBe(false);
    expect(j(100, 104)).toBe(true);
    expect(j(1, 3)).toBe(false); // 2 ms, but 200 %
    expect(j(100, 120)).toBe(false); // 20 %, but 20 ms
    expect(j(100, 50)).toBe(true);
  });
  it('uses 5 ms alone for the look-up', () => {
    expect(core.judge(null, [5])).toMatchObject({ pass: true, added_ms: 5, added_pct: null });
    expect(core.judge(null, [5.001]).pass).toBe(false);
  });
  it('allows 100 spare cycles for the expiry and 20 elsewhere, without a difference between the sides', () => {
    expect(core.PHASES).toHaveProperty('expiry');
    const all = Object.fromEntries(Object.keys(core.PHASES).map((p) => [p, core.spareOf(core.MEASURE, p)]));
    expect(all).toEqual({
      purchased: null,
      generation: 20,
      history: null,
      shared: 20,
      subscription: null,
      expiry: 100,
    });
    expect(core.spareOf).toHaveLength(2); // sizes and phase: a side cannot be given
  });
  it('prepares enough subscriptions for the whole allowance in the last block, without more data for unused spares', () => {
    for (const mode of ['single', 'concurrent'] as const) {
      const { warmup, lead, reserve_expiry } = core.MEASURE;
      const { blocks, recorded } = core.MEASURE[mode];
      const before = core.subscriptionsFor(core.MEASURE, mode) - warmup - (blocks - 1) * (lead + recorded);
      expect(before).toBe(lead + recorded + reserve_expiry);
    }
    // Per side and round: 1,784 instead of 1,724 with the earlier 20 per block.
    expect(core.subscriptionsFor(core.MEASURE, 'single') + 8 * core.subscriptionsFor(core.MEASURE, 'concurrent')).toBe(
      1784,
    );
  });
  it('keeps the numbers of recorded samples', () => {
    const { rounds, single, concurrent, orgs } = core.MEASURE;
    expect([orgs, rounds]).toEqual([1000, 4]);
    expect(rounds * single.blocks * single.recorded).toBe(1560);
    expect(rounds * concurrent.sessions * concurrent.blocks * concurrent.recorded).toBe(1280);
    expect(core.LIMIT).toEqual({ ms: 5, pct: 25 });
  });
  it('fails each of the 49 rows on its own', { timeout: 120_000 }, () => {
    // One row at a time, at a small size: the real sizes are covered above.
    const size = {
      ...core.MEASURE,
      rounds: 1,
      single: { sessions: 1, blocks: 2, recorded: 1 },
      concurrent: { sessions: 2, blocks: 2, recorded: 1 },
    };
    const good = (l: { op: string; side: string }) => (l.op === core.LOOKUP ? 1 : 100);
    for (const row of core.expectedRows() as { mode: string; op: string }[]) {
      const lines = samples(
        (l) => good(l) + (l.side === 'after' && l.mode === row.mode && l.op === row.op ? 5.01 : 0),
        size as typeof core.MEASURE,
      );
      const a = core.analyse(lines, size);
      const d = core.decide({ ...base(), analysis: a });
      expect(d.outcome).toBe('FAIL');
      expect(d.reasons).toEqual([expect.objectContaining({ case: 'FC-16', mode: row.mode, op: row.op })]);
    }
  });
  it('pools the samples of all rounds, never the p95 of rounds', () => {
    // One bad round in four: 25 % of the samples are slow, so the pooled p95 is slow.
    const a = analysed(
      samples((l) => (l.op === core.LOOKUP ? 1 : l.side === 'after' && l.round === 3 && l.op === 'refund' ? 200 : 100)),
    );
    expect((a.rows as Row[]).filter((r) => !r.pass).map((r) => r.op)).toEqual(['refund', 'refund']);
  });
});

describe('completeness of the samples (FC-15)', () => {
  const lines = () => samples((l) => (l.op === core.LOOKUP ? 1 : 100));
  const broken = (change: (l: Line[]) => Line[] | void) => {
    const x = lines();
    const a = analysed(change(x) ?? x);
    expect(a.error_count).toBeGreaterThan(0);
    expect(a.rows).toEqual([]);
    const d = core.decide({ ...base(), analysis: a });
    expect([d.outcome, cases(d)]).toEqual(['FAIL', ['FC-15']]);
  };
  it('accepts the complete set', () =>
    expect(core.decide({ ...base(), analysis: analysed(lines()) })).toEqual({ outcome: 'PASS', reasons: [] }));
  it('one sample missing', () => broken((l) => void l[5].ms.pop()));
  it('one sample too many', () => broken((l) => void l[5].ms.push(1)));
  it('one line missing', () => broken((l) => void l.splice(7, 1)));
  it('one line twice', () => broken((l) => void l.splice(7, 0, l[7])));
  it('one block missing', () =>
    broken((l) => l.filter((x) => !(x.round === 2 && x.phase === 'expiry' && x.block === 3))));
  it('two blocks in the wrong order', () =>
    broken((l) => [
      ...l.filter((x) => x.block !== 1 || x.round !== 1),
      ...l.filter((x) => x.block === 1 && x.round === 1),
    ]));
  it('the sides exchanged', () =>
    broken((l) => void l.forEach((x) => (x.side = x.side === 'before' ? 'after' : 'before'))));
  it('an unknown call', () => broken((l) => void l.push({ ...l.at(-1)!, op: 'other' })));
  it('a sample that is not a time', () => {
    broken((l) => void (l[0].ms[0] = NaN));
    broken((l) => void (l[0].ms[0] = -1));
    broken((l) => void ((l[0].ms as unknown[])[0] = null));
  });
});

describe('outcome: FAIL before INVALID before PASS', () => {
  const good = analysed(samples((l) => (l.op === core.LOOKUP ? 1 : 100)));
  const slow = analysed(samples((l) => (l.op === core.LOOKUP ? 6 : 100)));
  const iv = [{ case: 'IV-1' }];
  it('can only pass when nothing at all is missing', () => {
    expect(core.decide({ ...base(), analysis: good }).outcome).toBe('PASS');
    expect(core.decide({ ...base(), analysis: null }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), analysis: slow }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), analysis: good, checks: [] }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), analysis: good, checks: okChecks().slice(2) }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), analysis: { ...good, rows: good.rows.slice(1) } }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), analysis: { ...good, rows: [...good.rows.slice(1), good.rows[1]] } }).outcome).toBe(
      'FAIL',
    );
  });
  it('every FC case fails, alone and together with INVALID', () => {
    for (let n = 1; n <= 16; n++) {
      const fails = [{ case: `FC-${n}` }];
      expect(core.decide({ ...base(), fails, analysis: good }).outcome).toBe('FAIL');
      expect(core.decide({ ...base(), fails, invalids: iv, analysis: null }).outcome).toBe('FAIL');
    }
  });
  it('is INVALID only without any FAIL case', () => {
    expect(core.decide({ ...base(), invalids: iv, analysis: null })).toEqual({ outcome: 'INVALID', reasons: iv });
    expect(core.decide({ ...base(), invalids: iv, analysis: slow }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), invalids: iv, analysis: good }).outcome).toBe('INVALID');
    const bad = [...okChecks(), { at: 'x', side: 'after', complete: true, ok: false }];
    expect(cases(core.decide({ ...base(), invalids: iv, analysis: null, checks: bad }))).toContain('FC-4');
    const open = [...okChecks(), { at: 'x', side: 'after', complete: false, ok: false }];
    expect(core.decide({ ...base(), invalids: iv, analysis: null, checks: open }).outcome).toBe('FAIL');
  });
});

describe('information beside the decision', () => {
  it('says when a row passes only thanks to one round, without changing the outcome', () => {
    // Slow in 10 % of round 1 on both sides: the limits are met, but not without that round.
    const a = analysed(
      samples((l, i) =>
        l.op === core.LOOKUP
          ? 1
          : l.op === 'grant' && l.side === 'before' && l.round === 1 && i % 3 === 0
            ? 200
            : l.op === 'grant' && l.side === 'after'
              ? 104 + (l.round > 1 ? 2 : 0)
              : 100,
      ),
    );
    const g = (a.rows as (Row & { info: { passes_but_not_without_a_round: boolean } })[]).find(
      (r) => r.op === 'grant' && r.mode === 'single',
    )!;
    expect([g.pass, g.info.passes_but_not_without_a_round]).toEqual([true, true]);
  });
  it('gives the same interval every time, by whole blocks', () => {
    const blocks = (shift: number) =>
      Array.from({ length: 8 }, (_, i) => ({
        round: 1 + (i % 4),
        values: Array.from({ length: 40 }, (_, j) => 100 + shift + ((i * 7 + j) % 13)),
      }));
    const x = { before: blocks(0), after: blocks(3) };
    expect(core.interval(x, 2000)).toEqual(core.interval(x, 2000));
    const [lo, hi] = core.interval(x, 2000).added_ms as number[];
    expect(lo).toBeLessThanOrEqual(3);
    expect(hi).toBeGreaterThanOrEqual(3);
    const same = { before: [{ round: 1, values: [1, 2, 3] }], after: [{ round: 1, values: [2, 3, 4] }] };
    expect(core.interval(same, 100).added_ms).toEqual([1, 1]);
  });
});

describe('errors and the server log', () => {
  const c = (code: string | undefined, message = '') =>
    core.errorCase(Object.assign(new Error(message), code ? { code } : {}));
  it('gives each error its case', () => {
    for (const code of ['40P01', '55P03', '57014', '22012', '42501']) expect(c(code)).toBe('FC-6');
    for (const code of ['57P01', '57P02', '57P03', '08006', 'ECONNRESET', 'ECONNREFUSED']) expect(c(code)).toBe('FC-9');
    expect(c(undefined, 'Connection terminated unexpectedly')).toBe('FC-9');
    expect(c('PL001', 'LOT_DRIFT')).toBe('FC-3');
    expect(c('P0001', 'CHARGE_INVARIANT: x')).toBe('FC-3');
    expect(
      c('23505', 'duplicate key value violates unique constraint "generation_jobs_one_active_version_attempt"'),
    ).toBe('FC-3');
    expect(c('23505', 'duplicate key value violates unique constraint "users_pkey"')).toBe('FC-6');
    expect(c(undefined, 'x is not a function')).toBe('FC-10');
    expect(core.errorCase({ fault: 'FC-5' })).toBe('FC-5');
  });
  it('finds restarts, lost connections and errors of this run only', () => {
    const find = (l: string) => core.logFindings(l, ['m7_x']).map((f: { case: string }) => f.case);
    expect(find('127.0.0.1 2026 UTC [1] postgres@m7_x ERROR:  boom')).toEqual(['FC-6']);
    expect(find('127.0.0.1 2026 UTC [1] postgres@m7_other ERROR:  boom')).toEqual([]);
    expect(find(' 2026 UTC [1] LOG:  database system was not properly shut down')).toEqual(['FC-8']);
    expect(find(' 2026 UTC [1] LOG:  server process (PID 9) was terminated by signal 9: Killed')).toEqual(['FC-8']);
    expect(find(' 2026 UTC [1] postgres@m7_x FATAL:  terminating connection due to administrator command')).toEqual([
      'FC-9',
    ]);
    expect(find(" 2026 UTC [1] postgres@m7_x LOG:  statement: raise 'ERROR: deadlock detected'")).toEqual([]);
    expect(find(' 2026 UTC [1] LOG:  checkpoint complete')).toEqual([]);
  });
});

describe('a quiet computer (§7) and who disturbed it (§6.6)', () => {
  const r = (x: object = {}) => ({
    busy_pct: 5,
    total: 800,
    ticks: { database: 0, instrument: 0, other: 0, unclear: 0 },
    others: [],
    listed: [],
    open: [],
    working: [],
    maintenance: false,
    ...x,
  });
  const me = { uid: 0, sid: 7 };
  const them = { pid: 5, command: 'tsc', started: '9', uid: 1000, sid: 50, container: false };
  it('quiet, waiting, or not quiet', () => {
    expect(core.readQuiet(r(), ['m7_x'])).toEqual({ quiet: true });
    expect(core.readQuiet(r({ busy_pct: 15 }), []).quiet).toBe(true);
    expect(core.readQuiet(r({ busy_pct: 15.1 }), []).quiet).toBe(false);
    expect(core.readQuiet(r({ listed: [them] }), []).quiet).toBe(false);
    expect(core.readQuiet(r({ open: [{ datname: 'postgres' }] }), ['m7_x'])).toMatchObject({ quiet: false });
    expect(core.readQuiet(r({ open: [{ datname: 'm7_x' }] }), ['m7_x']).fault?.case).toBe('FC-7');
    expect(core.readQuiet(r({ working: [{}] }), []).fault?.case).toBe('FC-10');
  });
  it('goes on waiting only for maintenance or a checkpoint alone', () => {
    const busy = { busy_pct: 40, maintenance: true, ticks: { database: 300, instrument: 0, other: 0, unclear: 0 } };
    expect(core.readQuiet(r(busy), []).waiting).toBe(true);
    expect(core.readQuiet(r({ ...busy, maintenance: false }), []).waiting).toBe(false);
    expect(core.readQuiet(r({ ...busy, listed: [them] }), []).waiting).toBe(false);
    expect(core.readQuiet(r({ ...busy, ticks: { ...busy.ticks, other: 200 } }), []).waiting).toBe(false);
  });
  it('is INVALID only for a named program of somebody else', () => {
    const other = { ticks: { database: 10, instrument: 5, other: 100, unclear: 5 } };
    expect(core.disturbance(r({ listed: [them] }), me).case).toBe('IV-1');
    expect(core.disturbance(r({ ...other, others: [them] }), me).case).toBe('IV-1');
    for (const x of [{ uid: 0 }, { sid: 7 }, { uid: null }, { sid: null }, { command: '' }, { container: true }])
      expect(core.disturbance(r({ listed: [{ ...them, ...x }] }), me).case).toBe('FC-12');
    expect(core.disturbance(r({ listed: [them, { ...them, uid: 0 }] }), me).case).toBe('FC-12');
    expect(core.disturbance(r({ ...other, others: [] }), me).case).toBe('FC-7');
    expect(
      core.disturbance(r({ ticks: { database: 100, instrument: 0, other: 90, unclear: 0 }, others: [them] }), me).case,
    ).toBe('FC-7');
    expect(
      core.disturbance(r({ ticks: { database: 0, instrument: 0, other: 50, unclear: 50 }, others: [them] }), me).case,
    ).toBe('FC-7');
    expect(core.disturbance(r({ listed: [them], open: [{ datname: 'postgres' }] }), me).case).toBe('FC-7');
  });
  it('counts host time only above 5 %', () => {
    expect(core.hostTookTime(50, 1000)).toBe(false);
    expect(core.hostTookTime(51, 1000)).toBe(true);
  });
});

describe('refusals (§8)', () => {
  const sha = 'a'.repeat(64);
  const migrations = ['supabase/migrations/1.sql'];
  const listed = [...core.MUST_BE_LISTED, ...migrations].map((file) => ({ file, sha }));
  const facts = (x: object = {}) => ({
    approval: { run: '1', protocol: 'b'.repeat(64), commit: 'c'.repeat(40), gitDir: '/g', review: null },
    protocolSha: 'b'.repeat(64),
    commit: 'c'.repeat(40),
    gitDir: '/g',
    listed,
    actual: Object.fromEntries(listed.map((l) => [l.file, l.sha])),
    migrations,
    status: [] as { code: string; path: string }[],
    untracked: [],
    markers: [] as number[],
    folders: [] as object[],
    listedPrograms: [],
    strangers: [] as object[],
    settings: { fsync: 'on', synchronous_commit: 'on', autovacuum: 'on' },
    environment: [],
    databases: [],
    template: true,
    container: true,
    ...x,
  });
  const approval = (x: object) => ({ approval: { ...facts().approval, ...x } });
  const invalid = (run: number) => ({ run, outcome: 'INVALID', intact: true });
  it('starts when every condition is met', () => expect(core.refusals(facts())).toEqual([]));
  it.each([
    ['another protocol', approval({ protocol: 'd'.repeat(64) })],
    ['no protocol checksum', approval({ protocol: undefined })],
    ['another commit', approval({ commit: 'd'.repeat(40) })],
    ['a short commit', { ...approval({ commit: 'c'.repeat(7) }), commit: 'c'.repeat(7) }],
    ['another repository', approval({ gitDir: '/h' })],
    ['no repository', { ...approval({ gitDir: null }), gitDir: null }],
    ['no run number', approval({ run: undefined })],
    ['a run number that is not one', approval({ run: '1e0' })],
    ['a changed listed file', { actual: { ...facts().actual, [core.MUST_BE_LISTED[0]]: 'e'.repeat(64) } }],
    ['an unlisted migration', { migrations: [...migrations, 'supabase/migrations/2.sql'] }],
    ['an empty list', { listed: [] }],
    ['a changed file', { status: [{ code: ' M', path: 'lib/x.ts' }] }],
    ['a file that is not committed', { untracked: ['tests/migration/perf-3930-2.test.ts'] }],
    ['a start marker of this run', { markers: [1] }],
    ['a start marker of a later run', { markers: [2] }],
    ['a folder of this run', { folders: [invalid(1)] }],
    ['a missing earlier folder', approval({ run: '2' })],
    [
      'an earlier run without an outcome',
      { ...approval({ run: '2' }), markers: [1], folders: [{ run: 1, outcome: null, intact: true }] },
    ],
    [
      'a changed earlier folder',
      { ...approval({ run: '2' }), markers: [1], folders: [{ ...invalid(1), intact: false }] },
    ],
    [
      'a third run after two INVALID',
      { ...approval({ run: '3' }), markers: [1, 2], folders: [invalid(1), invalid(2)] },
    ],
    ['a listed program', { listedPrograms: [{ command: 'tsc' }] }],
    ['a stranger in the process group', { strangers: [{ command: 'sleep' }] }],
    ['automatic maintenance left off', { settings: { fsync: 'on', synchronous_commit: 'on', autovacuum: 'off' } }],
    ['no safe writing', { settings: { fsync: 'off', synchronous_commit: 'on' } }],
    ['a trial setting', { environment: ['WP3_PERF2_TRIAL'] }],
    ['databases of an earlier run', { databases: ['m7_wp3p2_r1_3920'] }],
    ['no template', { template: false }],
    ['another server', { container: false }],
  ])('refuses: %s', (_, x) => expect(core.refusals(facts(x)).length).toBeGreaterThan(0));
  it('allows the next number after a closed run, and a third only with a review', () => {
    expect(core.refusals(facts({ ...approval({ run: '2' }), markers: [1], folders: [invalid(1)] }))).toEqual([]);
    const third = { markers: [1, 2], folders: [invalid(1), invalid(2)] };
    expect(core.refusals(facts({ ...approval({ run: '3', review: 'docs/reviews/x.md' }), ...third }))).toEqual([]);
  });
  it('sees every change between start and end (FC-14)', () => {
    const at = (x: object = {}) => ({
      commit: 'c',
      protocolSha: 'p',
      actual: { a: '1' },
      status: [] as { code: string; path: string }[],
      ...x,
    });
    const folder = 'docs/reviews/evidence/wp3-perf-2/run-1';
    const change = (x: object) => core.changedSince(at(), at(x), folder);
    expect(change({ status: [{ code: '??', path: `${folder}/raw.jsonl` }] })).toEqual([]);
    expect(change({ commit: 'd' })).toHaveLength(1);
    expect(change({ protocolSha: 'q' })).toHaveLength(1);
    expect(change({ actual: { a: '2' } })).toHaveLength(1);
    expect(change({ status: [{ code: ' M', path: 'x' }] })).toHaveLength(1);
    expect(change({ status: [{ code: '??', path: `${folder}0/raw.jsonl` }] })).toHaveLength(1);
    expect(core.changedSince(at({ status: [{ code: ' M', path: 'x' }] }), at(), folder)).toHaveLength(1);
  });
});

describe('the books (§6.4)', () => {
  it('every effect uses known fields only and keeps the balance rule of its credits', () => {
    for (const [name, f] of Object.entries(EFFECT as Record<string, (n: number) => Record<string, number>>)) {
      const e = f(10);
      for (const k of Object.keys(e)) expect(FIELDS, name).toContain(k);
      const ledger =
        (e.l_buy_sum ?? 0) +
        (e.l_adjust_sum ?? 0) +
        (e.l_refund_sum ?? 0) +
        (e.l_hold_sum ?? 0) +
        (e.l_free_sum ?? 0) +
        (e.l_alloc_sum ?? 0) +
        (e.l_expiry_sum ?? 0) +
        (e.l_release ?? 0) -
        (e.l_reserve ?? 0);
      expect(ledger, name).toBe((e.avail ?? 0) + (e.al_avail ?? 0));
    }
  });
  it('adds up one cycle of purchased credits', () => {
    const b = new Books();
    for (const [e, n] of [
      ['organisation'],
      ['pack', 10],
      ['adjust', 1],
      ['pif'],
      ['hold_new'],
      ['used'],
      ['pif'],
      ['hold_new'],
      ['returned'],
      ['dispute', 10],
      ['dispute_won', 10],
      ['refund', 1],
    ] as [string, number?][])
      b.add({ s: 'after', o: 'x', e, n });
    expect(b.organisations.get('x')).toMatchObject({
      avail: 9,
      held: 0,
      restricted: 0,
      r_used: 1,
      r_returned: 1,
      versions: 2,
      generated: 1,
      pdfs: 1,
      open: 0,
      dead: 1,
      clawed: 1,
    });
  });
  it('reports half-written notes instead of guessing', () => {
    const note = JSON.stringify({ s: 'after', o: 'x', e: 'organisation' });
    expect(readNotes(`${note}\n{"end":true}\n`)).toMatchObject({ complete: true, broken: 0 });
    expect(readNotes(`${note}\n`)).toMatchObject({ complete: false });
    expect(readNotes(`${note}\n{"s":"aft`)).toMatchObject({ complete: false, broken: 1 });
  });
});

describe('automatic maintenance during a copy (protocol §8.1)', () => {
  const original = { settings: { autovacuum: 'a', fsync: 'b' }, auto_conf_sha256: 'c', autovacuum: 'on', launcher: 1 };
  it('stays open until a restoration is confirmed, and gives back the original', () => {
    const begins = { step: 'pause begins', copy: 'base', original };
    expect(pending([])).toBeNull();
    expect(pending([begins])).toBe(original);
    expect(pending([begins, { step: 'paused' }, { step: 'restoration not confirmed' }])).toBe(original);
    expect(pending([begins, { step: 'paused' }, { step: 'restored' }])).toBeNull();
    expect(pending([begins, { step: 'restored' }, begins])).toBe(original);
  });
  it('finds every setting that is not as before', () => {
    expect(differences(original, original)).toEqual([]);
    expect(differences(original, { ...original, settings: { autovacuum: 'x', fsync: 'b' } })).toEqual(['autovacuum']);
    expect(differences(original, { ...original, settings: { ...original.settings, extra: 'x' } })).toEqual(['extra']);
    expect(differences(original, { ...original, auto_conf_sha256: 'x' })).toEqual(['postgresql.auto.conf']);
  });
  it('can be read and continued after a line that was cut off', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wp3-maintenance-'));
    try {
      const file = path.join(dir, 'maintenance.jsonl');
      const record = recorder(file, () => null, 'x');
      expect(history(file)).toEqual([]);
      record('pause begins', { original });
      appendFileSync(file, '{"step":"pau');
      expect(pending(history(file))).toEqual(original);
      record('restored');
      expect(history(file).map((l) => l.step)).toEqual(['pause begins', 'restored']);
      expect(pending(history(file))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
  it('counts as on only with its launcher', () => {
    expect([isOn(original), isOn({ ...original, launcher: 0 }), isOn({ ...original, autovacuum: 'off' })]).toEqual([
      true,
      false,
      false,
    ]);
  });
});
