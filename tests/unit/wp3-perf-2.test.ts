/**
 * The rules of the second WP3 performance instrument, with invented numbers only
 * (docs/reviews/wp3-performance-protocol-2.md; scripts/wp3-perf-2/core.mjs). Nothing here measures anything.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Books, different, EFFECT, FIELDS, historyTotals, readNotes } from '../../scripts/wp3-perf-2/check.mjs';
import * as core from '../../scripts/wp3-perf-2/core.mjs';
import { addAttempt, attempts, fixedWork, machine } from '../../scripts/wp3-perf-2/host.mjs';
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
    expect(core.decide({ ...base(), invalids: iv, analysis: slow }).outcome).toBe('FAIL');
    expect(core.decide({ ...base(), invalids: iv, analysis: good })).toEqual({ outcome: 'INVALID', reasons: iv });
    const bad = [...okChecks(), { at: 'x', side: 'after', complete: true, ok: false }];
    expect(cases(core.decide({ ...base(), invalids: iv, analysis: null, checks: bad }))).toContain('FC-4');
    const open = [...okChecks(), { at: 'x', side: 'after', complete: false, ok: false }];
    expect(core.decide({ ...base(), invalids: iv, analysis: null, checks: open }).outcome).toBe('FAIL');
  });
});

describe('measured to the end after an outside disturbance (§6.6, §6.7)', () => {
  const all = (ms: number) => analysed(samples((l) => (l.op === core.LOOKUP ? 1 : l.side === 'after' ? ms : 100)));
  const [inside, outside] = [all(101), all(106)];
  const both = [{ case: 'IV-1' }, { case: 'IV-2' }, { case: 'IV-3' }];
  it('INVALID needs a complete run: an incomplete one is a FAIL, whatever disturbed it', () => {
    for (const iv of both) {
      expect(cases(core.decide({ ...base(), invalids: [iv], analysis: null }))).toEqual(['FC-15', iv.case]);
      expect(core.decide({ ...base(), invalids: [iv], analysis: inside }).outcome).toBe('INVALID');
    }
  });
  it('every row is judged, and one row outside its limits makes the disturbed run a FAIL', () => {
    const d = core.decide({ ...base(), invalids: both, analysis: outside });
    expect(d.outcome).toBe('FAIL');
    expect((d.reasons as { case: string }[]).filter((r) => r.case === 'FC-16').length).toBe(47); // all but the two look-ups
    const one = { ...inside, rows: inside.rows.map((r: Row, i: number) => (i === 7 ? { ...r, pass: false } : r)) };
    expect(cases(core.decide({ ...base(), invalids: both, analysis: one }))).toEqual(['FC-16', 'IV-1', 'IV-2', 'IV-3']);
  });
  it('a missing or failed check of correctness is a FAIL, not INVALID', () => {
    for (const checks of [
      okChecks().slice(2), // one planned check was not made
      okChecks().slice(0, -1), // the last one is missing on one side
      okChecks().map((c, i) => (i === 3 ? { ...c, ok: false } : c)),
      okChecks().map((c, i) => (i === 3 ? { ...c, complete: false } : c)),
    ])
      for (const iv of both)
        expect(core.decide({ ...base(), invalids: [iv], analysis: inside, checks }).outcome).toBe('FAIL');
  });
  it('no FAIL case can become INVALID or PASS by a disturbance', () => {
    for (let n = 1; n <= 16; n++)
      for (const analysis of [inside, outside, null])
        expect(core.decide({ ...base(), fails: [{ case: `FC-${n}` }], invalids: both, analysis }).outcome).toBe('FAIL');
  });
  it('says whether the rows were assessed; a row that was not never counts as passed', () => {
    expect(core.assessment(inside)).toMatchObject({ complete: true, rows_assessed: 49, rows_not_assessed: 0 });
    expect(core.assessment(outside).complete).toBe(true);
    for (const a of [null, { errors: ['x'], rows: [] }]) {
      expect(core.assessment(a)).toMatchObject({ complete: false, rows_assessed: 0, rows_not_assessed: 49 });
      expect(core.assessment(a).text).toContain('None of them passed');
    }
  });
  it('names a lasting disturbance once, with its number', () =>
    expect(core.counted(['a', 'b', 'a', 'a'])).toEqual(['a (3 times)', 'b']));
});

describe('the review of a PASS by the owner (§9.1)', () => {
  type Finding = { sign: string; op: string; text: string; rounds: number[][] };
  /** One row that is outside its limits, except in the rounds in which “before” was very slow. */
  const hidden = (rounds: number[]) =>
    analysed(
      samples((l) =>
        l.op === core.LOOKUP
          ? 1
          : l.op !== 'request, one organisation'
            ? 100
            : l.side === 'after'
              ? 106
              : rounds.includes(l.round)
                ? 200
                : 100,
      ),
    );
  const review = (a: ReturnType<typeof analysed>, s: object | null = null) =>
    core.ownerReview(core.decide({ ...base(), analysis: a }).outcome, a, s)!;
  it('every PASS needs the explicit acceptance, also one without a sign', () =>
    expect(review(analysed(samples((l) => (l.op === core.LOOKUP ? 1 : 100))))).toEqual({
      ...{ required: true, accepted: false },
      ...{ fragile: false, findings: [] },
    }));
  it('names a row that passes only because of one round, or only because of two', () => {
    const [one, two] = [review(hidden([2])), review(hidden([1, 4]))];
    for (const [r, sign, rounds] of [
      [one, 'one round', [[2]]],
      [two, 'two rounds', [[1, 4]]],
    ] as const) {
      expect([r.required, r.accepted, r.fragile]).toEqual([true, false, true]);
      expect((r.findings as Finding[]).map((f) => [f.sign, f.op, f.rounds])).toEqual([
        [sign, 'request, one organisation', rounds],
      ]);
    }
    expect((two.findings as Finding[])[0].text).toContain('rounds 1 and 4');
  });
  it('sees the example of §7.4: two neighbouring blocks of “before” that were 20 % slower', () => {
    const a = analysed(
      samples((l, i) =>
        l.op === core.LOOKUP
          ? 1
          : l.op === 'request, one organisation' && l.mode === 'concurrent'
            ? (l.side === 'after' ? 33.5 : l.round === 4 && [4, 5].includes(l.block) ? 32.4 : 27) - (i % 5) / 10
            : 100,
      ),
    );
    expect((review(a).findings as Finding[]).map((f) => f.sign)).toEqual(['one round']);
  });
  it('names groups in which only “before” was slow, and not those of “after”', () => {
    const g = { round: 1, mode: 'single', phase: 'generation', blocks: [1, 4] };
    const good = analysed(samples((l) => (l.op === core.LOOKUP ? 1 : 100)));
    const s = { groups: ['before', 'after', null].map((one_side) => ({ ...g, one_side })) };
    expect((review(good, s).findings as Finding[]).map((f) => f.sign)).toEqual(['slow group']);
  });
  it('exists only for a PASS and changes no outcome', () => {
    const a = hidden([2]);
    const before = JSON.stringify(a);
    expect(core.ownerReview('FAIL', a, null)).toBeNull();
    expect(core.ownerReview('INVALID', a, null)).toBeNull();
    review(a);
    expect(JSON.stringify(a)).toBe(before);
    expect((a.rows as Row[]).every((r) => r.pass)).toBe(true);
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
  const { baseline, migration, rollback } = core.PINNED;
  const migrations = ['supabase/migrations/1.sql', baseline.file, migration.file];
  const pinned = Object.fromEntries(Object.values(core.PINNED).map((p) => [p.file, p.sha]));
  const listed = [...core.MUST_BE_LISTED, ...migrations].map((file) => ({ file, sha: pinned[file] ?? sha }));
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
    versions: { ...core.VERSIONS },
    attempts: 0,
    environment: [],
    databases: [],
    template: true,
    container: true,
    ...x,
  });
  const approval = (x: object) => ({ approval: { ...facts().approval, ...x } });
  const invalid = (run: number) => ({
    run,
    outcome: 'INVALID',
    intact: true,
    sums: (core.EARLIER as Record<number, string>)[run],
  });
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
    ['an unlisted migration', { migrations: ['supabase/migrations/0.sql', ...migrations] }],
    // Also when the protocol lists the wrong content, so that the list and the file agree.
    ...Object.values(core.PINNED).map(
      (p) =>
        [
          `other content, listed: ${p.file}`,
          {
            listed: listed.map((l) => (l.file === p.file ? { ...l, sha } : l)),
            actual: { ...facts().actual, [p.file]: sha },
          },
        ] as [string, object],
    ),
    ['no 3930', { migrations: migrations.slice(0, -1) }],
    [
      'a migration after 3930',
      {
        migrations: [...migrations, 'supabase/migrations/9.sql'],
        listed: [...listed, { file: 'supabase/migrations/9.sql', sha }],
        actual: { ...facts().actual, 'supabase/migrations/9.sql': sha },
      },
    ],
    ['another baseline: no 3920', { migrations: migrations.filter((m) => m !== baseline.file) }],
    ['the rollback is not listed', { listed: listed.filter((l) => l.file !== rollback.file) }],
    ...Object.keys(core.VERSIONS).flatMap(
      (k) =>
        [
          [`another version: ${k}`, { versions: { ...core.VERSIONS, [k]: '0' } }],
          [`a version that cannot be read: ${k}`, { versions: { ...core.VERSIONS, [k]: undefined } }],
        ] as [string, object][],
    ),
    ['no versions', { versions: undefined }],
    ['a setting that cannot be read', { settings: { fsync: 'on', synchronous_commit: 'on' } }],
    ['no settings', { settings: undefined }],
    ['three attempts without a quiet computer', { attempts: 3 }],
    ['an empty list', { listed: [] }],
    ['a changed file', { status: [{ code: ' M', path: 'lib/x.ts' }] }],
    ['a file that is not committed', { untracked: ['tests/migration/perf-3930-2.test.ts'] }],
    ['a start marker of this run', { markers: [1] }],
    ['a start marker of a later run', { markers: [2] }],
    ['a folder of this run', { folders: [invalid(1)] }],
    ['a missing earlier folder', approval({ run: '2' })],
    [
      'an earlier run without an outcome',
      { ...approval({ run: '2' }), markers: [1], folders: [{ ...invalid(1), outcome: null }] },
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
    ['no safe writing', { settings: { fsync: 'off', synchronous_commit: 'on', autovacuum: 'on' } }],
    [
      'an earlier folder with new checksums for changed files',
      { ...approval({ run: '2' }), markers: [1], folders: [{ ...invalid(1), sums: sha }] },
    ],
    ['a trial setting', { environment: ['WP3_PERF2_TRIAL'] }],
    ['databases of an earlier run', { databases: ['m7_wp3p2_r1_3920'] }],
    ['no template', { template: false }],
    ['another server', { container: false }],
  ])('refuses: %s', (_, x) => expect(core.refusals(facts(x)).length).toBeGreaterThan(0));
  it('names the reason, and only this one', () => {
    const only = (x: object, reason: RegExp) => {
      const no = core.refusals(facts(x)) as string[];
      expect(no).toHaveLength(1);
      expect(no[0]).toMatch(reason);
    };
    const other = (p: { file: string }) => ({
      listed: listed.map((l) => (l.file === p.file ? { ...l, sha } : l)),
      actual: { ...facts().actual, [p.file]: sha },
    });
    for (const p of Object.values(core.PINNED)) only(other(p), new RegExp(`^not the approved content: ${p.file}$`));
    for (const k of Object.keys(core.VERSIONS))
      only({ versions: { ...core.VERSIONS, [k]: '0' } }, new RegExp(`^version of ${k}`));
    const on = { fsync: 'on', synchronous_commit: 'on', autovacuum: 'on' };
    for (const k of Object.keys(on))
      for (const v of ['off', undefined]) only({ settings: { ...on, [k]: v } }, new RegExp(`^${k} is not on$`));
    only({ attempts: 3 }, /3 attempts to start/);
    only({ databases: ['m7_wp3p2_r1_3920'] }, /earlier run exists/);
    only(
      { ...approval({ run: '2' }), markers: [1], folders: [{ ...invalid(1), sums: sha }] },
      /folder of run 1 was changed/,
    );
    only({ ...approval({ run: '2' }), markers: [1] }, /folder of run 1 is missing/);
    only({ markers: [1] }, /start marker for run 1/);
  });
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

describe('what run 3 compares (§1)', () => {
  const { baseline, migration } = core.PINNED;
  const name = (p: { file: string }) => p.file.split('/').at(-1)!;
  const text = (p: { file: string }) => readFileSync(p.file, 'utf8');
  const files = () => ({ '1.sql': 'x', [name(baseline)]: text(baseline), [name(migration)]: text(migration) });
  it('has the approved checksums, and the files of this checkout are these', () => {
    expect(migration.sha).toBe('db5a03eafe1a609f0cbbf5419c21aca49424e27f09f20f64d27b6ae74d02be08');
    expect(core.PINNED.rollback.sha).toBe('e479907cbce6f83b1ac3538e251d47015e19270559f29d15ac9d0ee5b353c927');
    for (const p of Object.values(core.PINNED)) expect(core.sha256(text(p))).toBe(p.sha);
  });
  it('compares the content that is applied', () => {
    expect(core.pinnedContent(files())).toBeNull();
    expect(core.pinnedContent({ ...files(), [name(migration)]: `${text(migration)} ` })).toMatch(/3930/);
    expect(core.pinnedContent({ ...files(), [name(baseline)]: `${text(baseline)} ` })).toMatch(/3920/);
    expect(core.pinnedContent({ ...files(), '9.sql': 'x' })).toMatch(/last two/);
    expect(core.pinnedContent({ '1.sql': 'x', [name(migration)]: text(migration) })).toMatch(/last two/);
    expect(core.pinnedContent({})).toMatch(/last two/);
  });
  it('refuses the frozen 3930 of run 2', () => {
    const old = readFileSync(
      'docs/reviews/evidence/wp3-reference-frozen/20261225003930_generation_charging.sql.txt',
      'utf8',
    );
    expect(core.sha256(old)).toBe('adbfef3feabcf2277dde256a50df47483101a80151445b3e294e894ad0f48086');
    expect(core.pinnedContent({ ...files(), [name(migration)]: old })).toMatch(/3930/);
  });
  it('compares a migration in the template with its file, statement by statement', () => {
    const file = '-- a; b\nselect 1;\n\n/* c */\nselect 2;\n';
    expect(core.sameStatements(file, ['-- a; b\nselect 1', '/* c */\nselect 2'])).toBe(true);
    expect(core.sameStatements(file, ['select 1', 'select 2'])).toBe(true);
    for (const wrong of [
      ['select 1'],
      ['select 2', 'select 1'],
      ['select 1', 'select 3'],
      ['select', 'select 2'],
      [],
      null,
    ])
      expect(core.sameStatements(file, wrong)).toBe(false);
  });
  it('checks the last migration and every switch of a side', () => {
    const ok = { version: '20261223003920', switches: { ...core.SWITCHES } as Record<string, boolean> };
    expect(core.sideWrong('before', ok)).toBeNull();
    expect(core.sideWrong('after', { ...ok, version: '20261225003930' })).toBeNull();
    expect(core.sideWrong('after', ok)).toMatch(/last migration/);
    expect(core.sideWrong('before', { ...ok, version: '20261225003930' })).toMatch(/last migration/);
    for (const k of Object.keys(core.SWITCHES)) {
      expect(core.sideWrong('before', { ...ok, switches: { ...ok.switches, [k]: !ok.switches[k] } })).toMatch(k);
      const rest = Object.fromEntries(Object.entries(ok.switches).filter(([x]) => x !== k));
      expect(core.sideWrong('before', { ...ok, switches: rest })).toMatch(/missing/);
    }
    expect(core.sideWrong('before', { ...ok, switches: { ...ok.switches, other: true } })).toMatch(/other/);
  });
  it('the protocol names the same files, versions and thresholds', () => {
    const protocol = readFileSync(core.PROTOCOL, 'utf8');
    const listed = core.listedFiles(protocol) as { file: string; sha: string }[];
    for (const p of Object.values(core.PINNED)) expect(listed).toContainEqual({ file: p.file, sha: p.sha });
    const versions = protocol.slice(protocol.indexOf('**Versions:**'), protocol.indexOf('## 9.'));
    for (const v of Object.values(core.VERSIONS)) expect(versions).toContain(v);
  });
});

describe('stability of the computer (§7.1 to §7.4)', () => {
  type Block = Step & { duration_ms: number; cycles: number };
  /** Every planned block with an invented time per cycle. */
  const blocks = (per: (b: Step, group: number) => number = () => 1): Block[] =>
    (core.blockPlan(core.MEASURE) as Step[]).map((b, i) => ({
      ...b,
      cycles: 41,
      duration_ms: 41 * per(b, Math.floor(i / 4)),
    }));
  const slowdown = (b: Block[]) => core.slowdown(b, core.MEASURE);

  it('starts only after enough quiet readings in a row, and refuses after the time limit', () => {
    const q = (n: number) => Array.from({ length: n }, () => true);
    expect(core.STABLE.start).toEqual({ readings: 30, limit_ms: 3_600_000, attempts: 3 });
    expect(core.steady(q(29), 0)).toBe('wait');
    expect(core.steady(q(30), 0)).toBe('start');
    expect(core.steady([...q(29), false], 0)).toBe('wait');
    expect(core.steady([...q(29), false, ...q(29)], 0)).toBe('wait');
    expect(core.steady([...q(100), false], 3_600_000)).toBe('refuse');
    expect(core.steady([], 3_600_000)).toBe('refuse');
    expect(core.steady([false, ...q(30)], 3_600_000)).toBe('start');
  });
  it('counts every attempt that did not become a run, however it ended', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'attempts-'));
    const note = (run: number, attempt: string, ...steps: string[]) =>
      steps.forEach((step) => addAttempt(dir, { run, attempt, step }));
    try {
      expect(attempts(dir, 3)).toBe(0);
      note(3, 'a', 'waiting begins', 'not quiet in time');
      note(3, 'b', 'waiting begins'); // ended by hand, or refused after the waiting
      note(3, 'c', 'waiting begins', 'started');
      note(4, 'd', 'waiting begins');
      expect([attempts(dir, 3), attempts(dir, 4)]).toEqual([2, 1]);
      expect(attempts(dir, 3, 'b')).toBe(1); // the present attempt does not count against itself
      appendFileSync(path.join(dir, 'wp3-perf-2-attempts.jsonl'), '{"run":\n');
      expect(attempts(dir, 3)).toBe(3);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
  it('other programs: more than 5 % of the blocks of a part', () => {
    expect(core.othersTookTime(50, 1000)).toBe(false);
    expect(core.othersTookTime(51, 1000)).toBe(true);
  });
  it('memory: any swapping and any program ended for memory is a FAIL, and so is a missing reading', () => {
    const m = { oom_kills: 3, pages_swapped_in: 5, pages_swapped_out: 7 };
    expect(core.memoryFindings(m, m)).toEqual([]);
    const found = (x: object) => core.memoryFindings(m, { ...m, ...x }).map((f: { case: string }) => f.case);
    expect(found({ oom_kills: 4 })).toEqual(['FC-8']);
    expect(found({ pages_swapped_in: 6 })).toEqual(['FC-7']);
    expect(found({ pages_swapped_out: 8 })).toEqual(['FC-7']);
    expect(found({ oom_kills: 0 })).toEqual(['FC-8']); // a counter that went back: the computer was started again
    for (const k of Object.keys(m)) expect(() => found({ [k]: null })).toThrow(/no reading/);
  });
  it('reads the counters that these rules need', () => {
    const m = machine() as Record<string, unknown>;
    for (const k of ['oom_kills', 'pages_swapped_in', 'pages_swapped_out', 'memory_available_kb'])
      expect(typeof m[k]).toBe('number');
  });
  it('the fixed work always does the same', () => expect(fixedWork().check).toBe(fixedWork().check));

  it('has 148 groups of two blocks of each side, whatever the round begins with', () => {
    const s = slowdown(blocks());
    expect(s).toMatchObject({ errors: [], slow: 0, one_side: 0, longest: 0, breach: false });
    expect(s.groups).toHaveLength(148);
  });
  it('is a breach from three groups in a row on, slow on both sides, exactly from 1.25 on', () => {
    const from = (n: number, ratio = 1.25) => slowdown(blocks((_, g) => (g >= 60 && g < 60 + n ? ratio : 1)));
    expect(from(2)).toMatchObject({ slow: 2, longest: 2, breach: false });
    expect(from(3)).toMatchObject({ slow: 3, longest: 3, breach: true });
    expect(from(3, 1.249)).toMatchObject({ slow: 0, breach: false });
    // Three slow groups that are not in a row.
    expect(slowdown(blocks((_, g) => ([10, 12, 14].includes(g) ? 2 : 1)))).toMatchObject({ slow: 3, breach: false });
  });
  it('a slowdown of one side only never makes a run invalid, whichever side it is', () => {
    for (const side of ['before', 'after'] as const) {
      const s = slowdown(blocks((b, g) => (b.side === side && g >= 60 ? 5 : 1)));
      expect(s).toMatchObject({ slow: 0, breach: false });
      expect(s.one_side).toBeGreaterThan(0);
    }
  });
  it('a side that is always slower by the same share changes nothing', () => {
    const noise = (b: Step, g: number) => 1 + ((g * 7 + b.block * 3) % 10) / 20 + (g > 100 ? 0.4 : 0);
    const a = slowdown(blocks((b, g) => noise(b, g) * (b.side === 'after' ? 1.3 : 1)));
    const b = slowdown(blocks(noise));
    expect([a.slow, a.longest, a.breach]).toEqual([b.slow, b.longest, b.breach]);
  });
  it('sees a slowdown of up to three quarters of a run, and says nothing about a longer one', () => {
    // 148 groups: rounds of 37.
    expect(slowdown(blocks((b) => (b.round > 1 ? 1.5 : 1))).breach).toBe(true);
    expect(slowdown(blocks(() => 1.5)).breach).toBe(false);
  });
  it('a missing, doubled or moved block, or one without a duration, is an error and no decision', () => {
    const broken = (f: (b: Block[]) => void) => {
      const b = blocks();
      f(b);
      const s = slowdown(b);
      expect(s.errors.length).toBeGreaterThan(0);
      expect(s.breach).toBe(false);
    };
    broken((b) => void b.splice(5, 1));
    broken((b) => void b.splice(5, 0, b[5]));
    broken((b) => void ([b[4], b[5]] = [b[5], b[4]]));
    for (const x of [0, -1, NaN, Infinity]) broken((b) => void (b[5].duration_ms = x));
    broken((b) => void (b[5].cycles = 0));
    broken((b) => void delete (b[5] as Partial<Block>).duration_ms);
  });
  it('a breach takes a PASS away, and never a FAIL', { timeout: 120_000 }, () => {
    const slow = { invalids: [{ case: 'IV-3' }] };
    const all = (after: number) =>
      analysed(samples((l) => (l.op === core.LOOKUP ? 1 : l.side === 'after' ? after : 100)));
    const inside = all(100);
    const d = (x: object) => core.decide({ ...base(), analysis: inside, ...x });
    expect(d({}).outcome).toBe('PASS');
    expect(d(slow).outcome).toBe('INVALID');
    const outside = { analysis: all(106) };
    expect(d({ ...outside, ...slow }).outcome).toBe('FAIL');
    expect(cases(d({ ...outside, ...slow }))).toEqual(['FC-16', 'IV-3']);
    for (const c of ['FC-1', 'FC-4', 'FC-6', 'FC-9', 'FC-13'])
      expect(d({ ...slow, fails: [{ case: c }] }).outcome).toBe('FAIL');
  });
  it(
    'the row “request, one organisation” alone decides, with the 5 ms and the 25 % limit',
    { timeout: 120_000 },
    () => {
      const one = (ms: number, before: number) =>
        core.decide({
          ...base(),
          analysis: analysed(
            samples((l) =>
              l.op === core.LOOKUP ? 1 : l.op !== 'request, one organisation' ? 100 : l.side === 'after' ? ms : before,
            ),
          ),
        });
      expect(one(32, 27).outcome).toBe('PASS'); // 5 ms, 18.5 %
      expect(one(32.001, 27).outcome).toBe('FAIL');
      expect(one(12.5, 10).outcome).toBe('PASS'); // 25 %
      expect(one(12.501, 10).outcome).toBe('FAIL');
      expect(one(33.545, 27.043).reasons).toMatchObject([
        { case: 'FC-16', mode: 'concurrent', op: 'request, one organisation' },
      ]); // the values of run 2
    },
  );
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

describe('expected totals of the history (protocol §6.3 and §6.4)', () => {
  type Sub = { index: number; interval: 'month' | 'year'; months: number; invoiceDispute: string | null };
  type Plan = ReturnType<typeof core.historyPlan>;
  const n = (interval: string, months: number, invoiceDispute: string | null = null) =>
    core.allowanceMonths({ interval, months, invoiceDispute } as never).length;

  it('annual plan, first invoice lost: nothing until the next yearly payment', () => {
    expect(core.allowanceMonths({ interval: 'year', months: 24, invoiceDispute: 'lost' } as never)).toEqual([
      0, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
    ]);
    expect(n('year', 12, 'lost')).toBe(1);
    expect(n('year', 1, 'lost')).toBe(1); // nothing left to lose
  });
  it('two annual plans lose different numbers of months', () => {
    expect(24 - n('year', 24, 'lost')).toBe(11);
    expect(11 - n('year', 11, 'lost')).toBe(10);
  });
  it('monthly plan, first invoice lost: the next month is paid again', () => {
    for (const months of [1, 2, 8, 24]) expect(n('month', months, 'lost')).toBe(months);
  });
  it('no lost dispute: every planned month', () => {
    for (const interval of ['month', 'year'])
      for (const dispute of [null, 'won', 'needs_response'])
        for (let months = 1; months <= 24; months++) expect(n(interval, months, dispute)).toBe(months);
  });
  it('refuses what it does not know', () => {
    expect(() => n('week', 3)).toThrow('unknown interval');
    expect(() => n('year', 3, 'other')).toThrow('unknown end');
  });

  it('full size: 6,452 planned months, 21 taken away by two lost annual disputes', () => {
    const p = core.historyPlan(core.MEASURE.orgs);
    // The decisions, as the first run of 25 December 2026 reported them.
    expect(p.profiles).toEqual({ monthly: 364, annual: 357, packs: 127, none: 152 });
    expect(p.packs).toBe(672);
    expect(p.invoiceDisputes).toEqual({ needs_response: 0, won: 1, lost: 3 });
    expect(p.planned).toBe(6452);
    const lost = (p.subscriptions as unknown as Sub[]).filter((s) => s.invoiceDispute === 'lost');
    expect(lost.map((s) => [s.index, s.interval, s.months, s.months - n(s.interval, s.months, 'lost')])).toEqual([
      [319, 'month', 8, 0],
      [881, 'year', 24, 11],
      [905, 'year', 11, 10],
    ]);
    expect(p.allowances).toBe(6452 - 11 - 10);
    expect(core.historyPlan(core.MEASURE.orgs)).toEqual(p); // deterministic
    expect(core.historyPlan(core.MEASURE.orgs, 1).allowances).not.toBe(p.allowances); // and not a constant
  });

  /** A database that holds exactly what the plan says, unless `rows` or `counts` changes it. */
  const check = (
    change: {
      rows?: (r: { name: string; interval: string; n: number }[]) => void;
      scale?: object;
      months?: (name: string, m: number[]) => number[] | undefined;
    } = {},
  ) => {
    const p: Plan = core.historyPlan(1000);
    const scale = {
      ...{ organisations: 1000, profiles: p.profiles, allowances: p.planned, packs: p.packs },
      invoiceDisputes: p.invoiceDisputes,
      ...{
        orgsWithPurchasedLedger: 7,
        reservations: { consumed: 7, released: 7, held: 7 },
        refunds: 7,
        adjustments: 7,
      },
      disputes: { needs_response: 7, won: 7, lost: 7 },
      ...change.scale,
    };
    const rows = p.subscriptions.map((s) => ({ name: `M7 scale ${s.index}`, interval: s.interval!, n: s.allowances }));
    change.rows?.(rows);
    const query = async (sql: string) => {
      if (/select o\.name/.test(sql))
        return {
          rows: rows.map((r) => {
            const s = p.subscriptions.find((x) => `M7 scale ${x.index}` === r.name)!;
            const months = core.allowanceMonths(s as never);
            const all = [...months, ...Array.from({ length: 30 }, (_, i) => 30 + i)];
            return { ...r, months: (change.months?.(r.name, months) ?? all.slice(0, r.n)).join() };
          }),
        };
      const count = () => {
        if (/public\.organisations /.test(sql)) return 1001;
        if (/public\.subscriptions /.test(sql)) return rows.length;
        if (/status = 'voided'/.test(sql)) return p.invoiceDisputes.lost;
        if (/public\.subscription_allowances /.test(sql)) return rows.reduce((x, r) => x + r.n, 0);
        if (/kind = 'credit_pack'$/.test(sql)) return p.packs;
        if (/subscription_invoice.*'open'/.test(sql)) return p.invoiceDisputes.needs_response;
        if (/subscription_invoice.*'won'/.test(sql)) return p.invoiceDisputes.won;
        if (/subscription_invoice.*'lost'/.test(sql)) return p.invoiceDisputes.lost;
        return 7;
      };
      return { rows: [{ n: String(count()) }] };
    };
    return historyTotals({ query } as never, scale as never).then((t) =>
      different(t).map((x: { what: string }) => x.what),
    );
  };
  it('finds no difference in a correct history', async () => expect(await check()).toEqual([]));
  it('finds a wrong total, one too many or one missing', async () => {
    for (const d of [1, -1])
      expect(await check({ rows: (r) => void (r[5].n += d) })).toEqual([
        'subscriptions_with_other_allowances',
        'allowances',
      ]);
  });
  it('finds the planned months in place of the earned ones: the error of run 1 the other way round', async () => {
    const all = (r: { name: string; n: number }[]) => void (r.find((x) => x.name === 'M7 scale 881')!.n = 24);
    expect(await check({ rows: all as never })).toContain('allowances');
  });
  it('finds two errors that cancel each other out in the total', async () => {
    expect(await check({ rows: (r) => void (r[5].n++, r[6].n--) })).toEqual(['subscriptions_with_other_allowances']);
  });
  it('finds the right number of allowances for the wrong months', async () => {
    const months = (name: string, m: number[]) => (name === 'M7 scale 881' ? m.map((_, i) => i) : undefined);
    expect(await check({ months })).toEqual(['subscriptions_with_other_allowances']);
  });
  it('finds a missing subscription and a changed plan', async () => {
    expect(await check({ rows: (r) => void r.pop() })).toContain('subscriptions');
    expect(await check({ rows: (r) => void (r[5].interval = r[5].interval === 'year' ? 'month' : 'year') })).toEqual([
      'subscriptions_with_other_allowances',
    ]);
  });
  it('finds a generator that no longer decides what the replay says', async () => {
    expect(await check({ scale: { allowances: 6431 } })).toEqual(['replay_planned_months']);
    expect(await check({ scale: { invoiceDisputes: { needs_response: 0, won: 2, lost: 2 } } })).toContain(
      'replay_invoice_disputes',
    );
    expect(await check({ scale: { profiles: { monthly: 1000 } } })).toEqual(['replay_profiles']);
  });
});
