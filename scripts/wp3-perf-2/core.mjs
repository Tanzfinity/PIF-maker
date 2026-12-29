/**
 * WP3 replacement performance protocol (docs/reviews/wp3-performance-protocol-2.md): the pure rules of the instrument.
 * No file, database, process or clock access here: every function takes values and returns a decision, so that all of
 * them can be tested with invented numbers (tests/unit/wp3-perf-2.test.ts).
 */
import { createHash } from 'node:crypto';

/** What run 3 compares (protocol §1): level 3920, and the 3930 with options A and B. Any other content is refused. */
export const PINNED = Object.freeze({
  baseline: Object.freeze({
    file: 'supabase/migrations/20261223003920_job_recovery_isolation.sql',
    sha: 'a5ac3d7cfb56b07e7482b01f3ddb9437f604fb6bb97ae19a4d67ce010b148e94',
  }),
  migration: Object.freeze({
    file: 'supabase/migrations/20261225003930_generation_charging.sql',
    sha: 'db5a03eafe1a609f0cbbf5419c21aca49424e27f09f20f64d27b6ae74d02be08',
  }),
  rollback: Object.freeze({
    file: 'supabase/rollback/20261225003930_generation_charging.down.sql',
    sha: 'e479907cbce6f83b1ac3538e251d47015e19270559f29d15ac9d0ee5b353c927',
  }),
});
/** SHA-256 of the SHA256SUMS of the earlier official runs (§15). Their folders must be exactly these. */
export const EARLIER = Object.freeze({
  1: '38fdda1ec66538efc3c1b4a38b372b109c99ac3e8ae627269a9779f03e17589a',
  2: 'e9ce06ac45108cf764320dd4ef52c4b37a2c89231379898c154820a2d1ad10a8',
});
/** The versions of protocol §8.2. A measurement with others is refused. */
export const VERSIONS = Object.freeze({
  database_image: 'sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7',
  postgresql: '17.12',
  supabase_tool: '3.6.0',
  node: 'v22.23.5',
  npm: '10.9.9',
  vitest: '5.1.2',
  pg: '8.23.1',
  docker: '29.9.3',
});
/** Every switch of a measured database (§1). Final generation is on only there; the others are as the migrations leave them. */
export const SWITCHES = Object.freeze({
  pdf_generation: true,
  storage_object_guard: true,
  strict_claim_filter: true,
  inline_reap: true,
  billing_fanout: true,
  job_lanes: true,
  credit_rollover: false,
  signup_credits: false,
  plan_changes: false,
});

/** Limits of D-R3-4 (protocol §9). The look-up of a request key has the 5 ms limit only. */
export const LIMIT = Object.freeze({ ms: 5, pct: 25 });
export const LOOKUP = 'request_key_lookup';

/** Sizes of a measurement (protocol §2 and §4). Trials never reach the numbers of recorded samples. */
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

/**
 * Months of the history for which a subscription really gets an allowance (protocol §6.3). The first invoice pays at
 * month 0, a monthly plan again every month and an annual plan every 12 months. A month that is paid when it begins
 * gives one allowance. In the history only the first invoice is ever disputed, in month 0. A LOST dispute ends the
 * paid time at once: the allowance of month 0 stays as a (voided) row, and nothing follows until the next paid invoice.
 * An open or won dispute ends no paid time.
 */
export function allowanceMonths({ interval, months, invoiceDispute = null }) {
  const paid = { month: 1, year: 12 }[interval];
  if (!paid) throw new Error(`unknown interval: ${interval}`);
  if (![null, 'needs_response', 'won', 'lost'].includes(invoiceDispute))
    throw new Error(`unknown end of a dispute: ${invoiceDispute}`);
  const out = [];
  let paidUntil = 0;
  for (let k = 0; k < months; k++) {
    if (k % paid === 0) paidUntil = k + paid;
    if (k < paidUntil) out.push(k);
    if (k === 0 && invoiceDispute === 'lost') paidUntil = 0;
  }
  return out;
}

/**
 * The subscriptions and invoice disputes that scale.ts decides for `n` organisations, from the same fixed random
 * sequence, WITHOUT the database and without the counts of scale.ts. Every draw of scale.ts is repeated in its order.
 * If scale.ts or its seed ever changes, the figures no longer agree and the run is a FAIL.
 */
export function historyPlan(n, seed = 20261216) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const MONTHS = 24;
  const profiles = {};
  const invoiceDisputes = { needs_response: 0, won: 0, lost: 0 };
  let packs = 0;
  const orgs = [];
  for (let i = 0; i < n; i++) {
    const r = rnd();
    const profile = r < 0.15 ? 'none' : r < 0.3 ? 'packs' : r < 0.65 ? 'monthly' : 'annual';
    profiles[profile] = (profiles[profile] ?? 0) + 1;
    const org = { index: i, profile, interval: null, start: 0, months: 0, invoiceDispute: null };
    if (profile === 'monthly' || profile === 'annual') {
      const full = rnd() < 0.03;
      org.interval = profile === 'monthly' ? 'month' : 'year';
      org.start = full ? 0 : Math.floor(rnd() * MONTHS);
      org.months = full ? MONTHS : 1 + Math.floor(rnd() * (MONTHS - org.start));
      if (profile === 'annual') org.months = Math.min(12 * Math.ceil(org.months / 12), MONTHS - org.start);
    }
    orgs.push(org);
  }
  for (let m = 0; m < MONTHS; m++)
    for (const o of orgs) {
      const active = o.interval !== null && m >= o.start && m < o.start + o.months;
      if ((o.profile === 'packs' && (m === 0 || rnd() < 0.08)) || (active && rnd() < 0.04)) packs++;
      pick([1, 5, 10, 25]); // size of the pack
      if (active)
        pick([0, 1, 1, 2, 3]); // uses
      else if (o.profile === 'packs') pick([0, 0, 1, 2]);
      rnd(); // a failed generation
      rnd(); // a refund
      rnd(); // a dispute about a pack
      const end = pick(['needs_response', 'won', 'lost']);
      // scale.ts draws this for every active month, but disputes only the first invoice.
      if (active && rnd() < 0.004 && m === o.start) {
        o.invoiceDispute = end;
        invoiceDisputes[end]++;
      }
      if (o.profile !== 'none' && rnd() < 0.01) pick([2, 1, -1]); // an adjustment
      if (m === MONTHS - 1 && o.profile !== 'none') rnd(); // a credit held at the end
    }
  const subscriptions = orgs.filter((o) => o.interval).map((o) => ({ ...o, allowances: allowanceMonths(o).length }));
  const sum = (f) => subscriptions.reduce((x, s) => x + f(s), 0);
  return {
    profiles,
    packs,
    invoiceDisputes,
    subscriptions,
    planned: sum((s) => s.months),
    allowances: sum((s) => s.allowances),
  };
}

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
      const all = (s, skip = []) =>
        row.sides.includes(s) ? row.blocks[s].filter((b) => !skip.includes(b.round)).flatMap((b) => b.values) : null;
      const main = judge(all('before'), all('after'));
      const rounds = [...new Set(plan.map((b) => b.round))];
      const without =
        rounds.length < 2 ? [] : rounds.map((r) => ({ round: r, ...judge(all('before', [r]), all('after', [r])) }));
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
          // §9.1: the signs of a fragile pass. Both sides are left out, so that it is the same comparison with less data.
          fails_without_rounds: main.pass
            ? [...rounds.map((r) => [r]), ...rounds.flatMap((a) => rounds.filter((b) => b > a).map((b) => [a, b]))]
                .filter((skip) => skip.length < rounds.length)
                .filter((skip) => !judge(all('before', skip), all('after', skip)).pass)
            : [],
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
  } else if (!reasons.length) add('FC-15', 'the planned samples are not complete');
  if (!reasons.length && checks.length !== plannedChecks)
    add('FC-13', `${checks.length} of ${plannedChecks} checks of correctness`);
  // INVALID only for a complete run: all rows assessed and inside their limits, all checks made and without a difference.
  if (reasons.length) return { outcome: 'FAIL', reasons: [...reasons, ...invalids] };
  if (invalids.length) return { outcome: 'INVALID', reasons: invalids };
  return { outcome: 'PASS', reasons: [] };
}

/** §6.7: were the 49 rows assessed? `analysis`: null if the planned samples do not exist. */
export function assessment(analysis) {
  const assessed = analysis && !analysis.errors.length ? analysis.rows.length : 0;
  const complete = assessed === 49;
  return {
    complete,
    rows_assessed: assessed,
    rows_not_assessed: 49 - assessed,
    text: complete
      ? 'Complete: all 49 official rows were measured and assessed.'
      : `INCOMPLETE MEASUREMENT, NOT AN ASSESSMENT: ${49 - assessed} of 49 official rows were not assessed. None of them passed.`,
  };
}

/** Equal lines once, with their number: a lasting disturbance is recorded at every block. */
export function counted(lines) {
  const n = new Map();
  for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
  return [...n].map(([l, k]) => (k > 1 ? `${l} (${k} times)` : l));
}

/**
 * §9.1: every PASS needs the owner's explicit acceptance. `findings` names the signs that it may hang on a disturbance.
 * It never changes the outcome, and no sample is left out of the result.
 */
export function ownerReview(outcome, analysis, stability) {
  if (outcome !== 'PASS') return null;
  const findings = [];
  for (const r of analysis.rows) {
    const name = `${r.op} (${r.mode}): passes, but not without`;
    const row = { mode: r.mode, op: r.op };
    const [one, two] = [1, 2].map((k) => r.info.fails_without_rounds.filter((x) => x.length === k));
    if (one.length)
      findings.push({ sign: 'one round', ...row, rounds: one, text: `${name} round ${one.flat().join(' or ')}` });
    else if (two.length)
      findings.push({
        sign: 'two rounds',
        ...row,
        rounds: two,
        text: `${name} rounds ${two.map((x) => x.join(' and ')).join(', or ')}`,
      });
  }
  for (const g of stability?.groups ?? [])
    if (g.one_side === 'before')
      findings.push({
        sign: 'slow group',
        ...{ round: g.round, mode: g.mode, phase: g.phase, blocks: g.blocks },
        text: `only “before” was slow in round ${g.round}, ${g.mode}, ${g.phase}, blocks ${g.blocks.join(' to ')}: this makes a pass easier`,
      });
  return { required: true, accepted: false, fragile: findings.length > 0, findings };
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

// ---------------------------------------------------------------------------
// Stability of the computer (§7.1 to §7.4). None of these rules knows a row, a limit or which side is the new one.
// ---------------------------------------------------------------------------
export const STABLE = Object.freeze({
  /** §7.1: so many quiet readings in a row before the start, within this time, and at most so many attempts. */
  start: Object.freeze({ readings: 30, limit_ms: 60 * 60_000, attempts: 3 }),
  /** §7.2: share of the processor time of all blocks of a part that other programs may use. */
  others: 0.05,
  /** §7.4: a group is slow from this ratio on, and so many slow groups in a row are a sustained slowdown. */
  slow: 1.25,
  in_a_row: 3,
});

/**
 * §7.1: may the run start, must it go on waiting, or is the time over? `quiet`: one true or false per reading.
 * @param {boolean[]} quiet
 * @param {number} waited_ms
 * @param {{ readings: number, limit_ms: number }} rule
 */
export function steady(quiet, waited_ms, rule = STABLE.start) {
  let n = 0;
  while (n < quiet.length && quiet[quiet.length - 1 - n] === true) n++;
  return n >= rule.readings ? 'start' : waited_ms >= rule.limit_ms ? 'refuse' : 'wait';
}

/** §7.2: other programs used too much of the blocks of a part. Kernel work and ended programs are not "other". */
export const othersTookTime = (other, total) => total > 0 && other / total > STABLE.others;

/** §7.3: what may not have grown since the start of the run. A missing counter is a missing reading (FC-13). */
export function memoryFindings(start, now) {
  const out = [];
  const grown = (k) => {
    if (!Number.isFinite(start?.[k]) || !Number.isFinite(now?.[k])) throw new Error(`no reading of ${k}`);
    return now[k] - start[k];
  };
  if (grown('oom_kills') !== 0) out.push({ case: 'FC-8', detail: 'the computer ended a program for lack of memory' });
  const [written, read] = [grown('pages_swapped_out'), grown('pages_swapped_in')];
  if (written !== 0 || read !== 0)
    out.push({ case: 'FC-7', detail: 'memory was swapped to disk or back', pages: { written, read } });
  return out;
}

/**
 * §7.4: a sustained slowdown (IV-3), from blocks.jsonl. A group is four blocks in a row of one phase: two of each side.
 * Its value per side is the time per cycle. It is compared with the lower quartile of the same side, phase and number of
 * sessions over all rounds. A group is slow only if BOTH sides are: a slowdown of one side belongs to its version and
 * never makes a run invalid. Blocks are never left out, and nothing here reads a sample or a limit.
 */
export function slowdown(blocks, size) {
  const errors = [];
  const key = (b) => [b.round, b.mode, b.phase, b.block, b.side].join('|');
  const measured = blocks.filter((b) => b.block > 0);
  const planned = blockPlan(size);
  if (measured.length !== planned.length || planned.some((p, i) => key(p) !== key(measured[i])))
    errors.push(`the blocks differ from the plan (${measured.length} of ${planned.length})`);
  const bad = measured.find((b) => !(b.duration_ms > 0) || !(b.cycles > 0) || !Number.isFinite(b.duration_ms));
  if (bad) errors.push(`no duration: ${key(bad)}`);
  if (errors.length) return { errors, groups: [], slow: 0, one_side: 0, longest: 0, breach: false };
  const groups = [];
  for (let i = 0; i < measured.length; i += 4) {
    const four = measured.slice(i, i + 4);
    const { round, mode, phase, block } = four[0];
    const value = Object.fromEntries(
      SIDES.map((s) => {
        const mine = four.filter((b) => b.side === s);
        return [s, mine.reduce((x, b) => x + b.duration_ms / b.cycles, 0) / mine.length];
      }),
    );
    groups.push({ round, mode, phase, blocks: [block, four[3].block], value });
  }
  let longest = 0;
  let row = 0;
  for (const g of groups) {
    const same = groups.filter((x) => x.mode === g.mode && x.phase === g.phase);
    g.ratio = Object.fromEntries(
      SIDES.map((s) => {
        const usual = percentile(
          same.map((x) => x.value[s]),
          25,
        );
        return [s, g.value[s] / usual];
      }),
    );
    const slow = SIDES.filter((s) => g.ratio[s] >= STABLE.slow);
    g.slow = slow.length === 2;
    g.one_side = slow.length === 1 ? slow[0] : null;
    row = g.slow ? row + 1 : 0;
    longest = Math.max(longest, row);
  }
  return {
    errors,
    groups,
    slow: groups.filter((g) => g.slow).length,
    one_side: groups.filter((g) => g.one_side).length,
    longest,
    breach: longest >= STABLE.in_a_row,
  };
}

/** Migrations as they are applied: every file up to 3920 before, the same and 3930 after. Content is compared again. */
export function pinnedContent(files) {
  const names = Object.keys(files);
  const base = (p) => p.file.split('/').at(-1);
  const [b, m] = [base(PINNED.baseline), base(PINNED.migration)];
  if (names.at(-1) !== m || names.at(-2) !== b) return 'the last two migrations are not 3920 and 3930';
  if (sha256(files[b]) !== PINNED.baseline.sha) return 'the content of migration 3920 is not the approved one';
  if (sha256(files[m]) !== PINNED.migration.sha) return 'the content of migration 3930 is not the approved one';
  return null;
}
/** Were exactly these statements stored when the file was applied? Between them only comments, blanks and semicolons. */
export function sameStatements(text, statements) {
  let at = 0;
  let rest = '';
  for (const s of statements ?? []) {
    const i = text.indexOf(s, at);
    if (i < 0) return false;
    rest += text.slice(at, i);
    at = i + s.length;
  }
  return (rest + text.slice(at)).replace(/--[^\n]*|\/\*[\s\S]*?\*\/|[\s;]/g, '') === '';
}
/** What a migrated database must say about itself: its last migration and every switch. Null: as it must be. */
export function sideWrong(side, { version, switches }) {
  const expected = PINNED[side === 'before' ? 'baseline' : 'migration'].file.split('/').at(-1).slice(0, 14);
  if (version !== expected) return `the last migration is ${version} and not ${expected}`;
  for (const k of new Set([...Object.keys(SWITCHES), ...Object.keys(switches)]))
    if (switches[k] !== SWITCHES[k]) return `switch ${k} is ${switches[k] ?? 'missing'}`;
  return null;
}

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
  'tests/migration/wp3-perf-2-history.test.ts',
  'tests/migration/harness.ts',
  'tests/migration/scale.ts',
  'scripts/m7-template.sh',
  'package-lock.json',
  'vitest.config.mts',
  'supabase/config.jsonc',
  'supabase/seed.sql',
  PINNED.rollback.file,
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
  for (const p of Object.values(PINNED)) if (f.actual[p.file] !== p.sha) no.push(`not the approved content: ${p.file}`);
  if (f.migrations.at(-2) !== PINNED.baseline.file || f.migrations.at(-1) !== PINNED.migration.file)
    no.push('the last two migrations are not 3920 and 3930');
  for (const [k, v] of Object.entries(VERSIONS))
    if (f.versions?.[k] !== v) no.push(`version of ${k}: ${f.versions?.[k] ?? 'missing'} and not ${v}`);
  if (f.attempts >= STABLE.start.attempts) no.push(`the computer was not quiet in ${f.attempts} attempts to start`);
  for (const s of f.status) if (!s.path.startsWith(`${EVIDENCE}/`)) no.push(`changed or new file: ${s.path}`);
  for (const file of f.untracked) no.push(`needed file is not in the approved commit: ${file}`);
  for (const m of f.markers) if (m >= run) no.push(`a start marker for run ${m} exists`);
  if (f.folders.some((x) => x.run >= run)) no.push('the folder of this or a later run exists');
  for (let n = 1; n < run; n++) {
    const x = f.folders.find((y) => y.run === n);
    if (!x) no.push(`the folder of run ${n} is missing`);
    else {
      if (!['PASS', 'FAIL', 'INVALID'].includes(x.outcome)) no.push(`run ${n} has no stored outcome`);
      if (!x.intact || (EARLIER[n] && x.sums !== EARLIER[n])) no.push(`the folder of run ${n} was changed`);
    }
  }
  if (f.folders.filter((x) => x.outcome === 'INVALID').length >= 2 && !f.approval.review)
    no.push('two runs were INVALID and the approval names no completed review of the method');
  if (f.listedPrograms.length) no.push(`a program of the list is running: ${f.listedPrograms[0].command.slice(0, 80)}`);
  if (f.strangers.length) no.push(`another program in the same process group: ${f.strangers[0].command.slice(0, 80)}`);
  for (const k of ['fsync', 'synchronous_commit', 'autovacuum'])
    if (f.settings?.[k] !== 'on') no.push(`${k} is not on`);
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
