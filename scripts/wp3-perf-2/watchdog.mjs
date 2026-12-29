/**
 * WP3 replacement performance protocol §6.5: the watchdog, a separate process outside the instrument's process group.
 *   - 15 minutes without a new line in progress.jsonl: FAIL (FC-11). It stores what the databases wait for, ends the
 *     calls, attempts the check of correctness and stops the instrument.
 *   - the instrument disappears without a final result: FAIL (FC-12). It attempts the check and writes closure.json.
 * It never repeats, starts or changes a measurement.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkSide, connect, readNotes } from './check.mjs';
import { assessment, SIDES } from './core.mjs';
import { ADMIN, OWNER, processStat, serverLog, sums, writeWhole } from './host.mjs';
import * as maintenance from './maintenance.mjs';

/** { dir, marker, pid, start, group, databases: {before, after}, timeout_ms } */
const cfg = JSON.parse(process.argv[2]);
const file = (f) => path.join(cfg.dir, f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => (cfg.trial ? null : new Date().toISOString());
let done = false;
let lines = 0;
let last = Date.now();

const alive = () => {
  const p = processStat(cfg.pid);
  return Boolean(p) && p.start === cfg.start && p.state !== 'Z';
};
const text = (f) => (existsSync(file(f)) ? readFileSync(file(f), 'utf8') : '');
/** Only a new complete line of progress.jsonl is progress. */
function look() {
  const n = text('progress.jsonl').split('\n').length - 1;
  if (n > lines) {
    lines = n;
    last = Date.now();
  }
}
const lastStep = () => text('progress.jsonl').trim().split('\n').at(-1) || null;

process.on('message', (m) => {
  if (m?.done) done = true;
  if (m?.ping !== undefined) {
    look();
    process.send({ pong: m.ping, lines });
  }
});
process.on('disconnect', () => {});

/** The check of correctness on new connections, added to checks.json. */
async function check(at) {
  const { books, complete, broken } = readNotes(text('calls.jsonl'));
  const results = [];
  for (const side of SIDES)
    results.push({
      ...(await checkSide({ url: OWNER(cfg.databases[side]), side, books: books[side], at })),
      kind: 'books',
      by: 'watchdog',
      notes_complete: complete,
      ...(broken ? { notes_unreadable: broken } : {}),
    });
  let all = [];
  try {
    all = JSON.parse(text('checks.json') || '[]');
  } catch (e) {
    results.push({ at, by: 'watchdog', complete: false, ok: false, error: `checks.json: ${e.message}` });
  }
  writeWhole(file('checks.json'), [...all, ...results]);
  return results;
}

const limited = (promise, ms, what) =>
  Promise.race([promise, sleep(ms).then(() => Promise.reject(new Error(`${what}: no answer in ${ms / 1000} s`)))]);

/** Closes the folder. `main`: the main result was stored before the reason arose, so it is final (§10). */
async function close(reasons, main) {
  mkdirSync(cfg.dir, { recursive: true });
  // First the outcome, so that it exists even if the databases do not answer. Then again with the check.
  const store = (check_of_correctness) => {
    if (main) {
      const x = { complete: false, blocks_acceptance_of_3930: true, reasons, check_of_correctness };
      writeWhole(file('supplementary-closure.json'), x);
      if (!existsSync(file('supplementary.json'))) writeWhole(file('supplementary.json'), x);
    } else
      writeWhole(file('closure.json'), {
        outcome: 'FAIL',
        ...(cfg.trial ? { trial: 'a trial of the instrument, not a result about 3930' } : {}),
        at: now(),
        reasons,
        check_of_correctness,
        last_step: lastStep(),
        assessment: assessment(null),
        outside_disturbances_recorded: text('disturbances.jsonl').split('\n').length - 1,
        blocks_finished: text('progress.jsonl').split('"block finished"').length - 1,
        note: 'No p95 is calculated for a run without a complete set of samples.',
      });
  };
  store('not finished yet');
  // The instrument was ended during a copy: automatic maintenance is put back here (§8.1).
  try {
    const original = maintenance.pending(maintenance.history(file(maintenance.FILE)));
    if (original)
      await limited(
        maintenance.restore(maintenance.recorder(file(maintenance.FILE), now, 'watchdog'), original, {
          copy: 'after the end of the instrument',
          wait: 60_000,
        }),
        3 * 60_000,
        'automatic maintenance',
      );
  } catch (e) {
    reasons.push({ case: 'FC-10', detail: String(e.message).slice(0, 300) });
  }
  try {
    const at = main ? 'supplementary part ended early' : 'run ended early';
    for (const c of await limited(check(at), 10 * 60_000, 'check of correctness'))
      if (!c.complete) reasons.push({ case: 'FC-13', detail: `check of correctness (${c.side}): ${c.error}` });
      else
        for (const f of c.findings)
          reasons.push({
            case: f.case,
            detail: `${c.side}: ${f.what}${c.notes_complete ? '' : ' (the last notes of the instrument may be missing)'}`,
          });
  } catch (e) {
    reasons.push({ case: 'FC-13', detail: String(e.message).slice(0, 300) });
  }
  const log = main ? 'server-supplementary.log' : 'server.log';
  if (!existsSync(file(log)))
    try {
      writeFileSync(file(log), serverLog(JSON.parse(readFileSync(cfg.marker, 'utf8')).at));
    } catch (e) {
      reasons.push({ case: 'FC-13', detail: `server log: ${String(e.message).slice(0, 200)}` });
    }
  store('attempted, see checks.json');
  if (main && JSON.parse(text('supplementary.json')).check_of_correctness)
    writeWhole(file('supplementary.json'), JSON.parse(text('supplementary-closure.json')));
  if (main && existsSync(file('result.md')))
    appendFileSync(
      file('result.md'),
      '\n**Supplementary cases or plans (never part of the 49 rows): ended early. This blocks the acceptance of migration 3930.**\n',
    );
  writeFileSync(file('SHA256SUMS'), sums(cfg.dir));
}

/** What waits for what, in both databases; then their calls are ended. */
async function endCalls() {
  const c = await connect(ADMIN('postgres'));
  try {
    const { rows } = await c.query(
      `select a.pid, a.datname, a.state, a.wait_event_type, a.wait_event, pg_blocking_pids(a.pid) as blocked_by,
              (now() - a.query_start)::text as since, left(a.query, 300) as query
         from pg_stat_activity a where a.datname = any ($1) and a.backend_type = 'client backend' order by a.query_start`,
      [Object.values(cfg.databases)],
    );
    const locks = await c.query(
      `select l.pid, d.datname, l.locktype, l.relation, l.transactionid::text, l.mode, l.granted
         from pg_locks l left join pg_database d on d.oid = l.database
        where not l.granted or l.pid in (select unnest(pg_blocking_pids(w.pid)) from pg_locks w where not w.granted)`,
    );
    await c.query(
      `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = any ($1) and backend_type = 'client backend' and pid <> pg_backend_pid()`,
      [Object.values(cfg.databases)],
    );
    return { queries: rows, locks: locks.rows };
  } finally {
    await c.end().catch(() => {});
  }
}

const kill = () => {
  // The whole process group, so that the test runner cannot go on without its worker.
  for (const target of [-cfg.group, cfg.pid])
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      /* it has ended */
    }
};

let began = false;
for (;;) {
  if (!began && existsSync(cfg.marker)) {
    began = true;
    last = Date.now();
  }
  if (done) process.exit(0);
  look();
  if (!alive()) {
    await sleep(200);
    if (!done && existsSync(cfg.marker) && !existsSync(file('SHA256SUMS')))
      await close(
        [
          ...(existsSync(file('watchdog.json')) ? [{ case: 'FC-11', detail: 'no recorded progress' }] : []),
          { case: 'FC-12', detail: 'the instrument ended without a final result' },
        ],
        existsSync(file('result.json')) && !existsSync(file('watchdog.json')),
      );
    process.exit(0);
  }
  if (began && Date.now() - last > cfg.timeout_ms) {
    // Before anything else: a main result that is stored after the time limit does not count.
    const main = existsSync(file('result.json'));
    const record = { case: 'FC-11', at: now(), last_step: lastStep(), limit_minutes: cfg.timeout_ms / 60_000 };
    writeWhole(file('watchdog.json'), record);
    try {
      Object.assign(record, await limited(endCalls(), 60_000, 'state of the database'));
    } catch (e) {
      record.waiting = `not readable: ${e.message}`;
    }
    writeWhole(file('watchdog.json'), record);
    // The instrument now stores the calls it still knows; it does nothing else once watchdog.json exists.
    for (let i = 0; i < 100 && alive() && !readNotes(text('calls.jsonl')).complete; i++) await sleep(100);
    kill();
    await sleep(500);
    await close([{ case: 'FC-11', detail: `no recorded progress for ${cfg.timeout_ms / 60_000} minutes` }], main);
    process.exit(0);
  }
  await sleep(cfg.trial ? 100 : 1000);
}
