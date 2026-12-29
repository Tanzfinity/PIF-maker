/**
 * Functional trials of the instrument for the WP3 replacement performance protocol. Tiny sizes and invented times:
 * nothing here measures 3930. One rehearsal has the full history, but not the size of a measurement (see below).
 * Usage: node scripts/wp3-perf-2/trial.mjs <empty folder outside the repository> [name...]
 * Needs the local stack and m7_base (scripts/m7-template.sh). One trial after the other: they share one server.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { connect } from './check.mjs';
import { MEASURE } from './core.mjs';
import { history, isOn, pending, read } from './maintenance.mjs';
import { ADMIN, ROOT, sums } from './host.mjs';

const hook = path.join(ROOT, 'scripts/wp3-perf-2/trial-faults.mjs');
const tiny = { orgs: 4, rounds: 1, history: 2, concurrent: { sessions: 2, blocks: 2, recorded: 1 } };
/**
 * Rehearsal with the full history, without the time of any call: its 1,000 organisations and all their totals, the
 * copies, the migrations, the warm-up and the spares have their full size. The recorded cycles, the blocks with several
 * sessions and the sizes of SP-2 stay small. So the last check of correctness covers fewer attempts than in a
 * measurement, and neither the growth inside the phases nor the duration of a measurement is shown. Times are invented
 * as in every trial, and no row is judged or stored.
 */
const { orgs, rounds, history: versions, warmup, lead, reserve, reserve_expiry, packs, prepared } = MEASURE;
const full = {
  ...{ orgs, rounds, history: versions, warmup, lead, reserve, reserve_expiry, packs, prepared },
  single: { sessions: 1, blocks: 10, recorded: 1 },
  concurrent: { sessions: 8, blocks: 2, recorded: 1 },
};
/** name -> what is expected: cases that must appear, files that must exist */
export const TRIALS = {
  'normal, real readings': {
    size: {},
    quiet: { wait: 300, sample: 2000, pause: 10_000 },
    only: { rounds: 1 },
    main: 'no FAIL or INVALID case',
    supplementary: true,
  },
  normal: {
    size: { orgs: 10, rounds: 2, concurrent: { sessions: 8, blocks: 2, recorded: 1 } },
    main: 'no FAIL or INVALID case',
    supplementary: true,
  },
  'rehearsal, full size without times': {
    size: full,
    timeout_ms: 15 * 60_000,
    limit_ms: 60 * 60_000,
    rehearsal: true, // only when it is named
    main: 'no FAIL or INVALID case',
    supplementary: true,
  },
  slow: { main: 'FAIL', cases: ['FC-16'], supplementary: true },
  // Stability of the computer and what is compared (§1 and §7).
  'not quiet before the start': { refused: true, start: { readings: 2, pause: 100, limit_ms: 1500 } },
  'other migration': { main: 'FAIL', cases: ['FC-10'], detail: /content of migration 3930/, unbuilt: true },
  'other baseline': { main: 'FAIL', cases: ['FC-10'], detail: /content of migration 3920/, unbuilt: true },
  'switch on': { main: 'FAIL', cases: ['FC-10'], detail: /switch plan_changes is true/, unbuilt: true },
  'switch missing': { main: 'FAIL', cases: ['FC-10'], detail: /switch job_lanes is missing/, unbuilt: true },
  swapping: { main: 'FAIL', cases: ['FC-7'] },
  'program ended for memory': { main: 'FAIL', cases: ['FC-8'] },
  'no memory reading': { main: 'FAIL', cases: ['FC-13'] },
  // Measured to the end, so that a row outside its limits is still found. No supplementary cases (§10).
  'program beside the blocks': { main: 'INVALID', cases: ['IV-1'] },
  'program beside the blocks and slow': { main: 'FAIL', cases: ['FC-16', 'IV-1'] },
  slowdown: { size: { ...tiny, rounds: 3 }, main: 'INVALID', cases: ['IV-3'], stability: [11, 0] },
  'slowdown, one side': {
    size: { ...tiny, rounds: 3 },
    main: 'no FAIL or INVALID case',
    supplementary: true,
    stability: [0, 11],
  },
  // A row outside its limits stays a FAIL, also on a slow computer.
  'slowdown and slow': {
    size: { ...tiny, rounds: 3 },
    main: 'FAIL',
    cases: ['FC-16', 'IV-3'],
    stability: [11, 0],
  },
  'own program beside the blocks': { main: 'FAIL', cases: ['FC-12'] },
  'missing block': { main: 'FAIL', cases: ['FC-15'] },
  'wrong answer': { main: 'FAIL', cases: ['FC-5', 'FC-1'] },
  'wrong decision': { main: 'FAIL', cases: ['FC-5', 'FC-2'] },
  'broken rules': { main: 'FAIL', cases: ['FC-3', 'FC-4'], rules: [1, 2, 3, 4, 5, 6, 7, 8] },
  'other request': { main: 'FAIL', cases: ['FC-3'], rules: [6] },
  'other PDF': { main: 'FAIL', cases: ['FC-3'], rules: [6] },
  'used credit missing': { main: 'FAIL', cases: ['FC-3'], rules: [7] },
  'credit without attempt': { main: 'FAIL', cases: ['FC-3'], rules: [8] },
  'check impossible': { main: 'FAIL', cases: ['FC-13'] },
  'lost connection': { main: 'FAIL', cases: ['FC-9'] },
  'database error': { main: 'FAIL', cases: ['FC-6'] },
  deadlock: { main: 'FAIL', cases: ['FC-6'] },
  balance: { main: 'FAIL', cases: ['FC-4'] },
  'double charge': { main: 'FAIL', cases: ['FC-1'] },
  'spare 10': { main: 'no FAIL or INVALID case', supplementary: true, spare: 10 },
  'spare 50': { main: 'no FAIL or INVALID case', supplementary: true, spare: 50 },
  'spare 100': { main: 'no FAIL or INVALID case', supplementary: true, spare: 100 },
  'spare none, before': { main: 'FAIL', cases: ['FC-15'], exhausted: 'before' },
  'spare none, after': { main: 'FAIL', cases: ['FC-15'], exhausted: 'after' },
  'plans, balance': { main: 'no FAIL or INVALID case', supplementary: true, plans: 'FC-4' },
  'plans, double charge': { main: 'no FAIL or INVALID case', supplementary: true, plans: 'FC-1' },
  'steal and balance': { main: 'FAIL', cases: ['FC-4', 'IV-2'] },
  'maintenance active': { main: 'no FAIL or INVALID case', supplementary: true, active: true },
  'copy, database error': { main: 'FAIL', cases: ['FC-6'], copy: 'instrument' },
  'copy, exception': { main: 'FAIL', cases: ['FC-10'], copy: 'instrument' },
  // The ended connection is found in the server log by the first check after the copies.
  'copy, lost connection': { main: 'FAIL', cases: ['FC-9'], copy: 'instrument', later: true },
  'copy, server crash': { main: 'FAIL', cases: ['FC-8'], copy: 'instrument' },
  'copy, SIGTERM': { main: 'FAIL', cases: ['FC-12'], copy: 'instrument' },
  'copy, SIGINT': { main: 'FAIL', cases: ['FC-12'], copy: 'instrument' },
  'copy, SIGKILL': { closure: ['FC-12'], copy: 'watchdog' },
  'copy, SIGKILL while copying': { closure: ['FC-12'], copy: 'watchdog' },
  'copy, hang': { timeout_ms: 6000, closure: ['FC-11'], watchdog: true, copy: 'watchdog' },
  'copy, other setting': { timeout_ms: 120_000, main: 'FAIL', cases: ['FC-10'], copy: 'nobody' },
  'restore late': { main: 'FAIL', cases: ['FC-10'], copy: 'instrument' },
  'restore never': { main: 'FAIL', cases: ['FC-10'], copy: 'nobody', off: true },
  'off before the first block': { main: 'FAIL', cases: ['FC-10'], timeout_ms: 120_000, left: true, none: true },
  'off after a part': { main: 'FAIL', cases: ['FC-10'], left: true },
  'off and on in a block': { main: 'FAIL', cases: ['FC-10'] },
  // Outside disturbances (§6.6): recorded, measured to the end, and all 49 rows assessed. A FAIL always wins.
  steal: { main: 'INVALID', cases: ['IV-2'], assessed: true, disturbances: 2 },
  'steal and slow': { main: 'FAIL', cases: ['FC-16', 'IV-2'], assessed: true, disturbances: 2 },
  'other user': { main: 'INVALID', cases: ['IV-1'], assessed: true, disturbances: 1 },
  'other user after a block': { main: 'INVALID', cases: ['IV-1'], assessed: true, disturbances: 1 },
  'other user, lasting': {
    quiet: { wait: 0, sample: 50, pause: 10 },
    main: 'INVALID',
    cases: ['IV-1'],
    assessed: true,
    disturbances: 'every block',
  },
  'other user and slow': { main: 'FAIL', cases: ['FC-16', 'IV-1'], assessed: true, disturbances: 1 },
  'other user and balance': { main: 'FAIL', cases: ['FC-4', 'IV-1'], assessed: false, disturbances: 1 },
  'other user and SIGKILL': { closure: ['FC-12'], disturbances: 1 },
  // A pass that hangs on a disturbance needs the owner (§9.1). It stays what it is, with every sample.
  'fragile, one round': {
    size: { ...tiny, rounds: 3 },
    main: 'no FAIL or INVALID case',
    supplementary: true,
    fragile: ['one round'],
  },
  'fragile, two rounds': {
    size: { ...tiny, rounds: 4 },
    main: 'no FAIL or INVALID case',
    supplementary: true,
    fragile: ['two rounds'],
  },
  'slowdown, before only': {
    size: { ...tiny, rounds: 3 },
    main: 'no FAIL or INVALID case',
    supplementary: true,
    stability: [0, 11],
    fragile: ['slow group'],
  },
  'listed program': { main: 'FAIL', cases: ['FC-12'] },
  'open query': { main: 'FAIL', cases: ['FC-7'] },
  'watchdog killed': { main: 'FAIL', cases: ['FC-10'] },
  'watchdog killed at the end': { main: 'FAIL', cases: ['FC-10'] },
  'signal at the end': { main: 'FAIL', cases: ['FC-12'] },
  'unexpected error': { main: 'FAIL', cases: ['FC-10'] },
  'changed checkout': { main: 'FAIL', cases: ['FC-14'] },
  'missing samples': { main: 'FAIL', cases: ['FC-15'] },
  'server crash': { main: 'FAIL', cases: ['FC-8'] },
  'killed at the end': { closure: ['FC-12'] },
  'killed after the result': { main: 'no FAIL or INVALID case', supplementary: false, ended: true },
  SIGHUP: { main: 'FAIL', cases: ['FC-12'] },
  SIGTERM: { main: 'FAIL', cases: ['FC-12'] },
  SIGINT: { main: 'FAIL', cases: ['FC-12'] },
  SIGKILL: { closure: ['FC-12'] },
  hang: { timeout_ms: 6000, closure: ['FC-11'], watchdog: true },
  'hang in the instrument': { timeout_ms: 6000, closure: ['FC-11'], watchdog: true },
  'supplementary balance': { main: 'no FAIL or INVALID case', supplementary: false },
  // §10: the part is finished, then these cases end. The main result stays as it is.
  'supplementary, other user': {
    main: 'no FAIL or INVALID case',
    supplementary: false,
    disturbances: 1,
    extra: 'IV-1',
  },
};

const [folder, ...names] = process.argv.slice(2);
if (!folder || !path.relative(ROOT, path.resolve(folder)).startsWith('..'))
  throw new Error('a folder outside the repository is needed');
const json = (dir, f) => (existsSync(path.join(dir, f)) ? JSON.parse(readFileSync(path.join(dir, f), 'utf8')) : null);

/** Removes only the databases of trials and of the rehearsal. */
async function clean() {
  const c = await connect(ADMIN('postgres'));
  for (const kind of ['trial', 'rehearsal'])
    for (const d of ['base', '3920', '3930'])
      await c.query(`drop database if exists "m7_wp3p2_${kind}_${d}" with (force)`);
  const left = (await c.query(`select datname from pg_database where datname ~ '^m7_wp3p2_(trial|rehearsal)_'`)).rows;
  await c.end();
  return left.length;
}

/** The configuration of the server, which every trial must leave as it was. */
async function configuration(reset) {
  const c = await connect(ADMIN('postgres'));
  try {
    if (reset) {
      for (const n of ['autovacuum', 'vacuum_cost_page_hit']) await c.query(`alter system reset ${n}`);
      await c.query('select pg_reload_conf()');
    }
    for (let i = 0; ; i++) {
      const s = await read(c);
      if (isOn(s) || i > 50) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    await c.end();
  }
}

mkdirSync(path.resolve(folder), { recursive: true });
let bad = 0;
for (const name of names.length ? names : Object.keys(TRIALS).filter((n) => !TRIALS[n].rehearsal)) {
  const t = TRIALS[name];
  const dir = path.join(path.resolve(folder), name.replace(/\W+/g, '-'));
  await clean();
  const original = await configuration();
  if (!isOn(original)) throw new Error('automatic maintenance is off before the trial');
  const env = {
    ...process.env,
    M7_MIGRATION: '1',
    WP3_PERF2: 'trial',
    WP3_PERF2_FAULT: name,
    WP3_PERF2_TRIAL: JSON.stringify({
      dir,
      size: { ...(t.size ?? tiny), ...t.only },
      quiet: t.quiet,
      start: t.start,
      timeout_ms: t.timeout_ms,
      hook,
    }),
  };
  const p = spawnSync('npx', ['vitest', 'run', '--project', 'migration', 'tests/migration/perf-3930-2.test.ts'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    detached: true,
    timeout: t.limit_ms ?? 600_000,
  });
  if (t.refused) {
    // No run: neither a start marker nor a folder, and the reason is named.
    const left = existsSync(dir) || existsSync(`${dir}.marker.json`);
    const ok = p.status !== 0 && !left && (p.stdout + p.stderr).includes('was not quiet for long enough');
    bad += ok ? 0 : 1;
    console.log(`${ok ? 'as expected' : 'NOT AS EXPECTED'}  ${name}: refused, nothing written`);
    if (!ok) console.log((p.stdout + p.stderr).slice(-1500));
    continue;
  }
  // After a kill the watchdog still works: wait until it has closed the folder.
  for (let i = 0; i < 300 && existsSync(dir) && !existsSync(path.join(dir, 'SHA256SUMS')); i++)
    await new Promise((r) => setTimeout(r, 100));
  const [result, closure, extra] = [
    json(dir, 'result.json'),
    json(dir, 'closure.json'),
    json(dir, 'supplementary.json'),
  ];
  const wrong = [];
  const cases = (x) => (x?.reasons ?? []).map((r) => r.case);
  if (t.main && result?.trial?.rules_would_say !== t.main)
    wrong.push(`outcome ${result?.trial?.rules_would_say ?? 'missing'}`);
  // The refusals of a measurement are calculated here too. Only reasons that belong to a trial may be among them.
  const refused = json(dir, 'started.json')?.a_measurement_would_be_refused_because ?? ['started.json is missing'];
  const own = /^(the approved |the checkout |listed file differs|changed or new file|needed file |setting not allowed)/;
  for (const r of refused) if (!own.test(r)) wrong.push(`a measurement would be refused: ${r}`);
  if (t.closure && (result || closure?.outcome !== 'FAIL')) wrong.push('no closure by the watchdog');
  for (const c of t.cases ?? []) if (!cases(result).includes(c)) wrong.push(`${c} missing`);
  if (t.detail && !(result?.reasons ?? []).some((r) => t.detail.test(r.detail ?? ''))) wrong.push('another reason');
  for (const c of t.closure ?? []) if (!cases(closure).includes(c)) wrong.push(`${c} missing`);
  if (t.supplementary !== undefined && extra?.complete !== t.supplementary)
    wrong.push(`supplementary ${extra?.complete}`);
  if (t.supplementary === undefined && extra) wrong.push('supplementary cases after a stop');
  const jsonl = (f) =>
    (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8').trim().split('\n') : []).map((l) =>
      JSON.parse(l),
    );
  if (t.spare) {
    // One round: each side has two blocks with two sessions, and each needs exactly this number.
    const x = result?.spare_cycles?.expiry;
    for (const side of ['before', 'after'])
      if (
        x?.allowed_per_session_and_block !== 100 ||
        x[side].largest_in_one_session !== t.spare ||
        x[side].total !== 2 * t.spare
      )
        wrong.push(`spare cycles ${side}: ${JSON.stringify(x)}`);
    const blocks = jsonl('blocks.jsonl').filter((b) => b.phase === 'expiry' && b.mode === 'concurrent' && b.block);
    if (
      blocks.length !== 4 ||
      blocks.some((b) => b.spare_cycles.allowed !== 100 || b.spare_cycles.used.join() !== `0,${t.spare}`)
    )
      wrong.push('spare cycles in blocks.jsonl');
    if (result?.samples !== 302 || result?.rows.length !== 49) wrong.push('the number of samples or rows has changed');
  }
  if (t.stability) {
    const s = result?.stability;
    if (s?.slow !== t.stability[0] || s?.one_side !== t.stability[1] || s?.groups.length !== 33)
      wrong.push(`stability: ${s?.slow}, ${s?.one_side} of ${s?.groups?.length}`);
    if (result?.rows.length !== 49) wrong.push('the 49 rows are not reported');
  }
  if (t.exhausted) {
    const r = (result?.reasons ?? []).find((y) => y.case === 'FC-15');
    if (r?.side !== t.exhausted || r.spare_cycles_allowed !== 100 || r.spare_cycles_used !== 100)
      wrong.push(`exhausted: ${JSON.stringify(r)}`);
    if (result?.rows.length) wrong.push('rows were judged');
  }
  // §6.7: a run is either assessed completely or not at all, and says so.
  const [a, n] = [(result ?? closure)?.assessment, result?.rows.length ?? 0];
  if (!a || ![0, 49].includes(n) || a.complete !== (n === 49) || a.rows_assessed + a.rows_not_assessed !== 49)
    wrong.push(`assessment: ${JSON.stringify(a)} with ${n} rows`);
  if (t.assessed !== undefined && a?.complete !== t.assessed) wrong.push('assessed or not');
  if (result?.trial.rules_would_say === 'INVALID' && !a?.complete) wrong.push('INVALID without all rows');
  if (result && !readFileSync(path.join(dir, 'result.md'), 'utf8').includes(a?.text))
    wrong.push('result.md: assessment');
  const outside = jsonl('disturbances.jsonl');
  const all = jsonl('blocks.jsonl');
  if (t.extra && (cases(extra).join() !== t.extra || extra.blocks_acceptance_of_3930 !== true))
    wrong.push('reasons in supplementary.json');
  if (outside.some((d) => d.part !== (t.extra ? 'supplementary' : 'main'))) wrong.push('part of a disturbance');
  if (result && result.complete !== result.assessment?.complete) wrong.push('two statements about completeness');
  const expected = t.disturbances === 'every block' ? all.length : t.disturbances;
  if (expected !== undefined && outside.length !== expected) wrong.push(`${outside.length} disturbances stored`);
  if (closure && closure.outside_disturbances_recorded !== outside.length) wrong.push('disturbances in closure.json');
  if (t.disturbances === 'every block' && all.some((b) => b.began_quiet)) wrong.push('a block says it began quiet');
  // §9.1: without a FAIL or INVALID case the owner must accept, and the signs of a fragile result are named.
  const review = result?.owner_review;
  const passed = result?.trial.rules_would_say === 'no FAIL or INVALID case';
  if (passed !== (review?.required === true && review.accepted === false)) wrong.push('owner review');
  const signs = [...new Set((review?.findings ?? []).map((f) => f.sign))].join();
  if (signs !== (t.fragile ?? []).join() || Boolean(review?.fragile) !== Boolean(t.fragile))
    wrong.push(`signs of a fragile result: ${signs}`);
  const plans = json(dir, 'plans.json');
  if (t.supplementary && plans?.blocks_acceptance_of_3930 !== Boolean(t.plans)) wrong.push('plans.json');
  if (t.plans) {
    if (!cases(plans).includes(t.plans)) wrong.push(`${t.plans} missing in plans.json`);
    if (!readFileSync(path.join(dir, 'result.md'), 'utf8').includes('This blocks the acceptance'))
      wrong.push('result.md does not block');
  }
  // Automatic maintenance (§8.1): the same steps for each copy, and nothing timed before the confirmation.
  const kept = history(path.join(dir, 'maintenance.jsonl'));
  const steps = (copy) => kept.filter((l) => l.copy === copy).map((l) => l.step);
  const after = await configuration();
  const same = isOn(after) && JSON.stringify(after.settings) === JSON.stringify(original.settings);
  if (t.left) {
    if (after.autovacuum !== 'off') wrong.push('the trial should have left it off');
    if (t.none && existsSync(path.join(dir, 'raw.jsonl'))) wrong.push('a sample without confirmation');
  } else if (t.copy === 'nobody' ? same || !pending(kept) : !same || pending(kept))
    wrong.push('state of automatic maintenance');
  if (t.off && after.autovacuum !== 'off') wrong.push('automatic maintenance should be off');
  const progress = jsonl('progress.jsonl').map((l) => l.step);
  const [ok, block] = [progress.indexOf('automatic maintenance confirmed'), progress.indexOf('block prepared')];
  if (t.copy) {
    if (block >= 0 || (ok >= 0 && !t.later) || existsSync(path.join(dir, 'raw.jsonl')))
      wrong.push('a block after a failed copy');
    if (t.copy !== 'nobody' && kept.at(-1).by !== t.copy) wrong.push(`restored by ${kept.at(-1).by}`);
  } else {
    for (const copy of t.unbuilt ? ['base'] : ['base', 'before', 'after'])
      if (steps(copy).join() !== 'pause begins,paused,restored') wrong.push(`steps of ${copy}: ${steps(copy)}`);
    if ((ok < 0 && !t.none && !t.unbuilt) || (block >= 0 && block < ok)) wrong.push('a block before the confirmation');
    if ((result?.reasons ?? []).some((r) => /autovacuum/.test(r.line ?? ''))) wrong.push('maintenance was ended');
  }
  if (t.active)
    for (const copy of ['before', 'after'])
      if (!(kept.find((l) => l.copy === copy && l.step === 'paused')?.most_workers_seen > 0))
        wrong.push(`no worker was seen at ${copy}`);
  if (t.copy === 'nobody' || t.left) await configuration(true);
  if (t.rules)
    for (const n of t.rules)
      if (!(result?.reasons ?? []).some((r) => r.case === 'FC-3' && r.what === `INV-${n}`))
        wrong.push(`INV-${n} not found`);
  if (t.rehearsal) {
    if (result?.rows.length !== 49 || /p95|added_|"pass"/.test(JSON.stringify([result.rows, extra?.rows])))
      wrong.push('the rehearsal judged a row');
    if (!(result?.history.databases.totals?.length > 20)) wrong.push('the totals of the history are missing');
  }
  if (t.watchdog && !json(dir, 'watchdog.json')) wrong.push('watchdog.json missing');
  if (JSON.stringify(result ?? {}).includes('"PASS"')) wrong.push('a trial says PASS');
  for (const f of [
    'started.json',
    'environment.json',
    'progress.jsonl',
    'checks.json',
    'calls.jsonl',
    'maintenance.jsonl',
    'server.log',
    'SHA256SUMS',
  ])
    if (!existsSync(path.join(dir, f))) wrong.push(`${f} missing`);
  if (existsSync(path.join(dir, 'SHA256SUMS')) && sums(dir) !== readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'))
    wrong.push('SHA256SUMS does not match');
  if (p.error) wrong.push(`the test runner: ${p.error.message}`);
  if (p.status !== 0 && !t.closure && !t.ended) wrong.push(`the test runner ended with ${p.status ?? p.signal}`);
  rmSync(path.join(ROOT, 'wp3-perf-2-trial.tmp'), { force: true });
  spawnSync('pkill', ['-f', '^invented tsc 25$']); // the harmless program of one trial
  const left = await clean();
  rmSync(`${dir}.marker.json`, { force: true });
  if (left) wrong.push('databases left');
  bad += wrong.length ? 1 : 0;
  const books = (json(dir, 'checks.json') ?? []).filter((c) => c.kind === 'books');
  console.log(
    `${wrong.length ? 'NOT AS EXPECTED' : 'as expected'}  ${name}: ${[...new Set([...cases(result), ...cases(closure)])].join(', ') || 'no case'}; ${result?.samples ?? '-'} samples, ${books.length} checks${wrong.length ? ` -- ${wrong.join('; ')}` : ''}`,
  );
  if (wrong.length) console.log((p.stdout + p.stderr).slice(-1500));
}
process.exit(bad ? 1 : 0);
