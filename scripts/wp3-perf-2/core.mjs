/**
 * WP3 replacement performance protocol (docs/reviews/wp3-performance-protocol-2.md): the pure rules of the instrument.
 * No file, database, process or clock access here: every function takes values and returns a decision, so that all of
 * them can be tested with invented numbers (tests/unit/wp3-perf-2.test.ts).
 */
import { createHash } from 'node:crypto';

/** Limits of D-R3-4 (protocol §9). The look-up of a request key has the 5 ms limit only. */
export const LIMIT = Object.freeze({ ms: 5, pct: 25 });
export const LOOKUP = 'request_key_lookup';

/** Sizes of a measurement (protocol §2 and §4). Trials use tiny sizes and can never reach these. */
export const MEASURE = Object.freeze({
  orgs: 1000,
  rounds: 4,
  history: 20,
  warmup: 10,
  lead: 2,
  reserve: 20, // spare cycles per session and block, phases 2 and 4 and SP-2
  reserve_expiry: 100, // the same for phase 6
  packs: Object.freeze({ single: 17, concurrent: 3, shared: 16 }),
  prepared: 50,
  single: Object.freeze({ sessions: 1, blocks: 10, recorded: 39 }),
  concurrent: Object.freeze({ sessions: 8, blocks: 4, recorded: 10 }),
  large: Object.freeze({
    chars: Object.freeze([14_000, 130_000]),
    single: Object.freeze({ blocks: 2, recorded: 25 }),
    concurrent: Object.freeze({ blocks: 2, recorded: 4 }),
  }),
});

/** Timed calls of one cycle of each phase: name -> how often. */
export const PHASES = Object.freeze({
  purchased: {
    grant: 1,
    admin_adjustment: 1,
    purchased_hold: 2,
    commit: 1,
    release: 1,
    dispute_hold: 1,
    dispute_release: 1,
    refund: 1,
  },
  generation: {
    'preview, first version': 1,
    'request, one credit': 1,
    'request, joins the active attempt': 1,
    'request, same key again': 1,
    [LOOKUP]: 1,
    'commit, one credit': 1,
    'request, content already generated': 1,
    'request, free revision': 1,
    'commit, free revision': 1,
    'request, new copy': 1,
    'failure, new copy': 1,
  },
  history: { 'preview, long history': 1, 'request, long history': 1 },
  shared: { 'request, one organisation': 1 },
  subscription: { allocation: 1, subscription_hold: 1 },
  expiry: { expiry: 1 },
});
const PHASE_ORDER = ['purchased', 'generation', 'history', 'shared', 'subscription', 'expiry'];
const GROUP = {
  purchased: 'A',
  subscription: 'A',
  expiry: 'A',
  generation: 'B',
  history: 'B',
  shared: 'C',
};
/**
 * The most spare cycles that a session may add in one block of a phase (§4), or null where no data has to be prepared.
 * It has no side: both migrations always have the same allowance.
 */
export const spareOf = (size, phase) =>
  phase === 'expiry' ? size.reserve_expiry : ['generation', 'shared'].includes(phase) ? size.reserve : null;
/**
 * Subscriptions per session when phase 6 begins: every planned cycle and one full allowance. Spares that a block does
 * not use stay for the next block; what a block used is made again before the next one. So each block can use the whole
 * allowance, and the database does not grow by spares that nobody uses.
 */
export const subscriptionsFor = (size, mode) =>
  size.warmup + size[mode].blocks * (size.lead + size[mode].recorded) + size.reserve_expiry;
export const phasesOf = (mode) => PHASE_ORDER.filter((p) => p !== 'shared' || mode === 'concurrent');
export const SIDES = ['before', 'after'];
export const MODES = ['single', 'concurrent'];

/** Rounds 1 and 4 start with "before", rounds 2 and 3 with "after"; then ABBA, repeated (§4). */
export function sideOrder(round, blocksPerSide) {
  if (blocksPerSide % 2) throw new Error('blocks per side must be even');
  const [a, b] = round % 4 === 1 || round % 4 === 0 ? ['before', 'after'] : ['after', 'before'];
  return Array.from({ length: blocksPerSide / 2 }, () => [a, b, b, a]).flat();
}

/** Every block of a run in its order. `block` counts within the phase, over both sides, from 1. */
export function blockPlan(size) {
  const out = [];
  for (let round = 1; round <= size.rounds; round++)
    for (const mode of MODES)
      for (const phase of phasesOf(mode))
        sideOrder(round, size[mode].blocks).forEach((side, i) => out.push({ round, mode, phase, block: i + 1, side }));
  return out;
}

/** The named rows (§3): 49 with the phases above. */
export function expectedRows() {
  return MODES.flatMap((mode) =>
    phasesOf(mode).flatMap((phase) =>
      Object.entries(PHASES[phase]).map(([op, perCycle]) => ({
        group: op === LOOKUP ? 'D' : GROUP[phase],
        mode,
        phase,
        op,
        perCycle,
        sides: op === LOOKUP ? ['after'] : SIDES,
      })),
    ),
  );
}

/** Nearest-rank percentile. The rank is computed from whole numbers, so it is never off by one. */
export function percentile(values, p) {
  if (!values.length) throw new Error('no values');
  const a = Float64Array.from(values).sort();
  return a[Math.ceil((p * a.length) / 100) - 1];
}

/** Added time and share of one row, and whether it is within the limits. Nothing is rounded before the comparison. */
export function judge(before, after, limits = LIMIT) {
  const p95 = [before ? percentile(before, 95) : null, percentile(after, 95)];
  const added = p95[1] - (p95[0] ?? 0);
  const share = p95[0] === null ? null : (added / p95[0]) * 100;
  return {
    p95,
    added_ms: added,
    added_pct: share,
    pass: added <= limits.ms && (share === null || share <= limits.pct),
  };
}

const id = (b) => [b.round, b.mode, b.phase, b.block, b.side].join('|');

/**
 * The complete analysis (§9) from the stored lines of raw.jsonl. One line holds the samples of one call name, session
 * and block, in their order. Any missing, additional or wrongly ordered block, session, call or sample is an error (FC-15).
 */
export function analyse(lines, size, plan = blockPlan(size), rows = expectedRows()) {
  const errors = [];
  const seen = [];
  const data = new Map();
  for (const l of lines) {
    const key = id(l);
    if (seen.at(-1) !== key) {
      if (seen.includes(key)) errors.push(`block appears twice: ${key}`);
      seen.push(key);
    }
    const k = `${key}|${l.session}|${l.op}`;
    if (data.has(k)) errors.push(`samples appear twice: ${k}`);
    data.set(k, l.ms);
  }
  const planned = plan.map(id);
  if (planned.length !== seen.length || planned.some((p, i) => p !== seen[i]))
    errors.push(`the order of the blocks differs from the plan (${seen.length} of ${planned.length} blocks)`);
  const used = new Set();
  const out = rows.map((row) => {
    const side = Object.fromEntries(row.sides.map((s) => [s, []]));
    for (const b of plan.filter((x) => x.mode === row.mode && x.phase === row.phase && row.sides.includes(x.side))) {
      const { sessions, recorded } = size[row.mode];
      const values = [];
      for (let s = 0; s < sessions; s++) {
        const k = `${id(b)}|${s}|${row.op}`;
        used.add(k);
        const ms = data.get(k);
        if (!Array.isArray(ms) || ms.length !== recorded * row.perCycle)
          errors.push(`${k}: ${ms?.length ?? 0} samples instead of ${recorded * row.perCycle}`);
        else if (ms.some((x) => typeof x !== 'number' || !Number.isFinite(x) || x < 0)) errors.push(`${k}: not a time`);
        else values.push(...ms);
      }
      side[b.side].push({ round: b.round, values });
    }
    return { ...row, blocks: side };
  });
  for (const k of data.keys()) if (!used.has(k)) errors.push(`unplanned samples: ${k}`);
  if (errors.length) return { errors: errors.slice(0, 50), error_count: errors.length, rows: [] };
  return {
    errors: [],
    error_count: 0,
    rows: out.map((row) => {
      const all = (s, skip) =>
        row.sides.includes(s) ? row.blocks[s].filter((b) => b.round !== skip).flatMap((b) => b.values) : null;
      const main = judge(all('before'), all('after'));
      const rounds = [...new Set(plan.map((b) => b.round))];
      const without =
        rounds.length < 2 ? [] : rounds.map((r) => ({ round: r, ...judge(all('before', r), all('after', r)) }));
      return {
        group: row.group,
        mode: row.mode,
        op: row.op,
        samples: SIDES.map((s) => all(s)?.length ?? 0),
        ...main,
        // For information only, never for the decision:
        info: {
          p50: SIDES.map((s) => (all(s) ? percentile(all(s), 50) : null)),
          p99: SIDES.map((s) => (all(s) ? percentile(all(s), 99) : null)),
          rounds: rounds.map((r) => {
            const only = (s) =>
              row.sides.includes(s) ? row.blocks[s].filter((b) => b.round === r).flatMap((b) => b.values) : null;
            return { round: r, ...judge(only('before'), only('after')) };
          }),
          without_one_round: without,
          passes_but_not_without_a_round: main.pass && without.some((w) => !w.pass),
          interval_95: interval(row.blocks),
        },
      };
    }),
  };
}

/** Deterministic random numbers (mulberry32). */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95 % interval of added time and share: random selections of whole blocks within each round and side (§9). */
export function interval(blocks, selections = 10_000, seed = 20261226) {
  const rnd = prng(seed);
  const ready = SIDES.filter((s) => blocks[s]).map((s) => {
    const list = blocks[s];
    const sorted = list.flatMap((b, i) => b.values.map((v) => [v, i])).sort((x, y) => x[0] - y[0]);
    const byRound = new Map();
    list.forEach((b, i) => byRound.set(b.round, [...(byRound.get(b.round) ?? []), i]));
    return {
      side: s,
      list,
      values: sorted.map((x) => x[0]),
      block: sorted.map((x) => x[1]),
      rounds: [...byRound.values()],
    };
  });
  const p95 = (r) => {
    const weight = new Uint16Array(r.list.length);
    let n = 0;
    for (const group of r.rounds)
      for (let i = 0; i < group.length; i++) {
        const b = group[Math.floor(rnd() * group.length)];
        weight[b]++;
        n += r.list[b].values.length;
      }
    // The value at the nearest rank, counted from the largest one down.
    let above = n - Math.ceil((95 * n) / 100);
    for (let i = r.values.length - 1; i >= 0; i--) {
      above -= weight[r.block[i]];
      if (above < 0) return r.values[i];
    }
    return r.values[0];
  };
  const added = [];
  const share = [];
  for (let i = 0; i < selections; i++) {
    const v = Object.fromEntries(ready.map((r) => [r.side, p95(r)]));
    added.push(v.after - (v.before ?? 0));
    if (v.before !== undefined) share.push(((v.after - v.before) / v.before) * 100);
  }
  const range = (xs) => (xs.length ? [percentile(xs, 2.5), percentile(xs, 97.5)] : null);
  return { added_ms: range(added), added_pct: range(share) };
}

/**
 * The outcome of a run (§6 and §9). The only place that can say PASS. FAIL always wins over INVALID.
 *   fails     [{ case: 'FC-n', ... }]    invalids  [{ case: 'IV-n', ... }]
 *   analysis  result of analyse() when all planned samples exist, otherwise null
 *   checks    every check of correctness of the run, [{ ok }]; planned = how many a complete run has
 */
export function decide({ fails, invalids, analysis, checks, plannedChecks }) {
  const reasons = [...fails];
  const add = (c, detail) => reasons.push({ case: c, detail });
  for (const c of checks) {
    if (c.complete !== true) add('FC-13', `the check of correctness "${c.at}" (${c.side}) was not completed`);
    else if (c.ok !== true) add('FC-4', `the check of correctness "${c.at}" (${c.side}) found a difference`);
  }
  if (!SIDES.every((s) => checks.some((c) => c.side === s && c.final === true)))
    add('FC-13', 'the last check of correctness is missing');
  if (analysis) {
    if (analysis.errors.length) add('FC-15', analysis.errors[0]);
    else {
      const names = (xs) => xs.map((r) => `${r.mode}|${r.op}`).join('\n');
      if (analysis.rows.length !== 49 || names(analysis.rows) !== names(expectedRows()))
        add('FC-15', 'not the 49 named rows');
      for (const r of analysis.rows)
        if (r.pass !== true) reasons.push({ case: 'FC-16', mode: r.mode, op: r.op, detail: 'outside the limits' });
    }
  } else if (!invalids.length && !reasons.length) add('FC-15', 'the planned samples are not complete');
  if (reasons.length) return { outcome: 'FAIL', reasons: [...reasons, ...invalids] };
  if (invalids.length) return { outcome: 'INVALID', reasons: invalids };
  if (checks.length !== plannedChecks)
    return {
      outcome: 'FAIL',
      reasons: [{ case: 'FC-13', detail: `${checks.length} of ${plannedChecks} checks of correctness` }],
    };
  return { outcome: 'PASS', reasons: [] };
}

/** Which case a failed database call is (§6.2). `server` says whether the server was restarted or crashed. */
export function errorCase(e) {
  if (e?.fault) return e.fault;
  const m = String(e?.message ?? e);
  const code = e?.code;
  if (['57P01', '57P02', '57P03', '08000', '08003', '08006', '08001', '08004'].includes(code)) return 'FC-9';
  if (
    /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|Connection terminated|Client has encountered a connection error|not queryable/.test(
      `${code} ${m}`,
    )
  )
    return 'FC-9';
  if (code === 'PL001' || /LOT_DRIFT|CHARGE_INVARIANT|ATTEMPT_IDENTITY/.test(m)) return 'FC-3';
  if (
    code === '23505' &&
    /one_active_version_attempt|details_paid_once|content_generated_once|one_live_per_version/.test(m)
  )
    return 'FC-3';
  if (code === '23503' && /version_record_fkey/.test(m)) return 'FC-3';
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return 'FC-6';
  return 'FC-10';
}

/** Lines of the server log that a normal run never writes (§6.2). `dbs` are the databases of this run. */
export function logFindings(text, dbs) {
  const out = [];
  for (const line of text.split('\n')) {
    // Further lines of a logged statement (the migrations) start with a tab; they are not messages of the server.
    // Messages of the server's own processes start with a space, because they have no client address.
    if (/^\t/.test(line) || /LOG:\s+(execute|statement|AUDIT|duration)/.test(line)) continue;
    let c = null;
    if (
      /PANIC:|was terminated by signal|server process .* (exited|was terminated)|all server processes terminated|database system (was interrupted|was not properly shut down|is shut down|is starting up)|out of memory|Out of memory|received (fast|smart|immediate) shutdown/.test(
        line,
      )
    )
      c = 'FC-8';
    else if (/FATAL:|terminating connection|connection to client lost|could not (receive|send) data/.test(line))
      c = 'FC-9';
    else if (/deadlock detected|canceling statement|lock timeout|statement timeout/.test(line)) c = 'FC-6';
    else if (/ERROR:/.test(line) && dbs.some((d) => line.includes(`@${d} `))) c = 'FC-6';
    if (c) out.push({ case: c, line: line.slice(0, 400) });
  }
  return out;
}

/** The program list of the first instrument (§7). */
export const LISTED = /(vitest|next (dev|build|start)|\btsc\b|eslint|chrom(e|ium)|supabase (db|start))/;
export const isListed = (args) => LISTED.test(args) && !/playwright.?mcp/.test(args);

/**
 * One reading of the computer (§7).
 *   busy_pct, total and ticks { database, instrument, other, unclear }   processor use over two seconds
 *   listed     programs of the list          open   database queries of connections that are not the instrument's own
 *   working    session connections of the instrument that still work
 *   maintenance  automatic maintenance or a checkpoint is running
 */
export function readQuiet(r, measured) {
  if (r.working.length)
    return { quiet: false, fault: { case: 'FC-10', detail: 'a session is still working between two blocks' } };
  const inside = r.open.filter((q) => measured.includes(q.datname));
  if (inside.length)
    return {
      quiet: false,
      fault: { case: 'FC-7', detail: 'another connection has an open query in a measured database', open: inside },
    };
  if (r.busy_pct <= 15 && !r.listed.length && !r.open.length) return { quiet: true };
  const withoutDatabase = r.total ? ((r.ticks.instrument + r.ticks.other + r.ticks.unclear) / r.total) * 100 : 100;
  return { quiet: false, waiting: r.maintenance && !r.listed.length && !r.open.length && withoutDatabase <= 15 };
}

/** The last of six readings was not quiet, or a listed program was found after a block: FAIL or IV-1 (§6.6). */
export function disturbance(r, starter) {
  if (r.open.length)
    return { case: 'FC-7', detail: 'an open query of a connection that the instrument did not open', open: r.open };
  const used = r.ticks.database + r.ticks.instrument + r.ticks.other + r.ticks.unclear;
  const byOthers = used > 0 && r.ticks.other > used / 2;
  if (!r.listed.length && !byOthers)
    return { case: 'FC-7', detail: 'not quiet because of the database or the instrument, or for an unclear reason' };
  const programs = byOthers ? [...r.listed, ...r.others] : r.listed;
  if (!programs.length) return { case: 'FC-7', detail: 'the other program could not be named' };
  const own = programs.filter(
    (p) =>
      p.uid === null ||
      p.uid === undefined ||
      p.sid === null ||
      p.sid === undefined ||
      !p.command ||
      !p.started ||
      p.container ||
      p.uid === starter.uid ||
      p.sid === starter.sid,
  );
  if (own.length)
    return {
      case: 'FC-12',
      detail: 'another program of the same user account or session, or of unknown origin',
      programs,
    };
  return { case: 'IV-1', detail: 'another program used the computer', programs };
}

/** IV-2: more than 5 % of the processor time of a whole part was taken by the host. */
export const hostTookTime = (steal, total) => total > 0 && steal / total > 0.05;

export const sha256 = (x) => createHash('sha256').update(x).digest('hex');
/** Files listed with their SHA-256 in the protocol. */
export const listedFiles = (text) =>
  [...text.matchAll(/^\| `([^`]+)` \| `([0-9a-f]{64})` \|$/gm)].map(([, file, sha]) => ({ file, sha }));

export const PROTOCOL = 'docs/reviews/wp3-performance-protocol-2.md';
export const EVIDENCE = 'docs/reviews/evidence/wp3-perf-2';
/** What the frozen list must name besides every migration (§13, step 4). */
export const MUST_BE_LISTED = [
  'tests/migration/perf-3930-2.test.ts',
  'scripts/wp3-perf-2/core.mjs',
  'scripts/wp3-perf-2/check.mjs',
  'scripts/wp3-perf-2/host.mjs',
  'scripts/wp3-perf-2/maintenance.mjs',
  'scripts/wp3-perf-2/watchdog.mjs',
  'scripts/wp3-perf-2/trial.mjs',
  'scripts/wp3-perf-2/trial-faults.mjs',
  'tests/unit/wp3-perf-2.test.ts',
  'tests/migration/harness.ts',
  'tests/migration/scale.ts',
  'scripts/m7-template.sh',
  'package-lock.json',
  'vitest.config.mts',
  'supabase/config.jsonc',
  'supabase/seed.sql',
  'docs/reviews/wp3-performance-protocol.md',
  'tests/migration/perf-3930.test.ts',
  'docs/reviews/evidence/wp3-perf/started.json',
  'docs/reviews/evidence/wp3-perf/raw.json',
  'docs/reviews/evidence/wp3-perf/result.json',
];
export const markerName = (run) => `wp3-perf-2-run-${run}.json`;

/** Every reason why a measurement may not start (§8). Empty: it may start. */
export function refusals(f) {
  const no = [];
  const run = Number(f.approval.run);
  if (!/^[1-9]\d*$/.test(f.approval.run ?? '')) no.push('the approved run number is missing');
  if (!/^[0-9a-f]{64}$/.test(f.approval.protocol ?? '') || f.approval.protocol !== f.protocolSha)
    no.push('the approved SHA-256 is not the one of the protocol');
  if (!/^[0-9a-f]{40}$/.test(f.approval.commit ?? '') || f.approval.commit !== f.commit)
    no.push('the checkout is not at the approved commit');
  if (!f.approval.gitDir || f.approval.gitDir !== f.gitDir)
    no.push('the checkout does not belong to the approved project repository');
  for (const { file, sha } of f.listed) if (f.actual[file] !== sha) no.push(`listed file differs: ${file}`);
  for (const file of [...MUST_BE_LISTED, ...f.migrations])
    if (!f.listed.some((l) => l.file === file)) no.push(`not in the frozen list: ${file}`);
  for (const s of f.status) if (!s.path.startsWith(`${EVIDENCE}/`)) no.push(`changed or new file: ${s.path}`);
  for (const file of f.untracked) no.push(`needed file is not in the approved commit: ${file}`);
  for (const m of f.markers) if (m >= run) no.push(`a start marker for run ${m} exists`);
  if (f.folders.some((x) => x.run >= run)) no.push('the folder of this or a later run exists');
  for (let n = 1; n < run; n++) {
    const x = f.folders.find((y) => y.run === n);
    if (!x) no.push(`the folder of run ${n} is missing`);
    else {
      if (!['PASS', 'FAIL', 'INVALID'].includes(x.outcome)) no.push(`run ${n} has no stored outcome`);
      if (!x.intact) no.push(`the folder of run ${n} was changed`);
    }
  }
  if (f.folders.filter((x) => x.outcome === 'INVALID').length >= 2 && !f.approval.review)
    no.push('two runs were INVALID and the approval names no completed review of the method');
  if (f.listedPrograms.length) no.push(`a program of the list is running: ${f.listedPrograms[0].command.slice(0, 80)}`);
  if (f.strangers.length) no.push(`another program in the same process group: ${f.strangers[0].command.slice(0, 80)}`);
  for (const [k, v] of Object.entries(f.settings)) if (v !== 'on') no.push(`${k} is not on`);
  for (const e of f.environment) no.push(`setting not allowed in a measurement: ${e}`);
  for (const d of f.databases) no.push(`a database of an earlier run exists: ${d}`);
  if (!f.template) no.push('the template database m7_base is missing or at another version');
  if (!f.container) no.push('the database is not the container of the local stack');
  return no;
}

/** Differences between start and end (FC-14). Only new files in the folder of this run are allowed. */
export function changedSince(start, end, folder) {
  const out = [];
  if (start.commit !== end.commit) out.push('commit');
  if (start.protocolSha !== end.protocolSha) out.push(PROTOCOL);
  for (const f of new Set([...Object.keys(start.actual), ...Object.keys(end.actual)]))
    if (start.actual[f] !== end.actual[f]) out.push(f);
  if (JSON.stringify(start.earlier) !== JSON.stringify(end.earlier)) out.push('the folder of an earlier run');
  const line = (s) => `${s.code} ${s.path}`;
  const before = new Set(start.status.map(line));
  const after = new Set(end.status.map(line));
  for (const s of end.status)
    if (!before.has(line(s)) && !(folder && s.code === '??' && s.path.startsWith(`${folder}/`))) out.push(line(s));
  for (const s of start.status) if (!after.has(line(s))) out.push(`${line(s)} (gone)`);
  return out;
}
