/**
 * WP3 replacement performance protocol §8.1: automatic maintenance (autovacuum) is paused while a database is copied.
 * PostgreSQL ends a maintenance worker that is connected to the database it copies, and the instrument would rightly
 * report the FATAL line of that worker (FC-9). `autovacuum` is a setting of the whole server, not of one database: this
 * is possible only because the server is the disposable container of the local stack. No worker is ever ended here.
 * Used by the instrument and, if the instrument was killed during a copy, by the watchdog.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { connect } from './check.mjs';
import { sha256 } from './core.mjs';
import { ADMIN } from './host.mjs';

export const FILE = 'maintenance.jsonl';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The lines of postgresql.auto.conf that set something; the order means nothing. */
const entries = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .sort();

/** The complete configuration, the launcher and the workers of automatic maintenance on the whole server. */
export async function read(c) {
  const one = async (sql) => (await c.query(sql)).rows;
  const settings = Object.fromEntries(
    (await one('select name, setting, source from pg_settings order by name')).map((r) => [
      r.name,
      sha256(JSON.stringify([r.setting, r.source])),
    ]),
  );
  const [a] = await one(`select setting, source from pg_settings where name = 'autovacuum'`);
  const auto = entries((await one(`select pg_read_file('postgresql.auto.conf') as t`))[0].t);
  const [p] = await one(`select count(*) filter (where backend_type = 'autovacuum launcher')::int as launcher,
      count(*) filter (where backend_type = 'autovacuum worker')::int as workers from pg_stat_activity`);
  return {
    autovacuum: a.setting,
    source: a.source,
    // null: postgresql.auto.conf does not name it, so that "reset" is the way back
    override: auto.find((l) => /^autovacuum\s*=/.test(l))?.replace(/^autovacuum\s*=\s*'?([^']*)'?$/, '$1') ?? null,
    auto_conf_sha256: sha256(auto.join('\n')),
    settings,
    launcher: p.launcher,
    workers: p.workers,
  };
}

/** What differs from the original configuration: names only. Empty: everything is as it was. */
export function differences(original, now) {
  const names = [...new Set([...Object.keys(original.settings), ...Object.keys(now.settings)])];
  const out = names.filter((n) => original.settings[n] !== now.settings[n]);
  if (original.auto_conf_sha256 !== now.auto_conf_sha256) out.push('postgresql.auto.conf');
  return out;
}
export const isOn = (s) => s.autovacuum === 'on' && s.launcher > 0;
const short = ({ settings, ...s }) => ({ ...s, settings: Object.keys(settings).length });

/** All stored lines. A line that was cut off, by a kill or a full disk, counts as missing. */
export function history(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        return l ? [JSON.parse(l)] : [];
      } catch {
        return [];
      }
    });
}
/** The original configuration, if a pause was begun and its restoration is not confirmed. */
export function pending(lines) {
  let open = null;
  for (const l of lines) {
    if (l.step === 'pause begins') open = l.original;
    if (l.step === 'restored') open = null;
  }
  return open;
}

export const recorder =
  (file, at, by) =>
  (step, more = {}) =>
    appendFileSync(
      file,
      // never glued to a line that was cut off
      `${existsSync(file) && !readFileSync(file, 'utf8').endsWith('\n') ? '\n' : ''}${JSON.stringify({ at: at(), by, step, ...more })}\n`,
    );

/** A new connection; after a crash the server needs some seconds until it answers. */
async function admin(ms) {
  for (const end = Date.now() + ms; ; await sleep(500))
    try {
      return await connect(ADMIN('postgres'));
    } catch (e) {
      if (Date.now() > end) throw e;
    }
}

/**
 * Stores the original configuration, switches automatic maintenance off and waits until the launcher and every worker
 * have ended by themselves. No time limit of its own: the watchdog has one. `stopped` ends the wait after a stop.
 */
export async function pause(record, copy, stopped) {
  const c = await admin(0);
  try {
    const original = await read(c);
    if (original.autovacuum !== 'on')
      throw new Error('automatic maintenance was not on before the copy: nothing was changed');
    record('pause begins', { copy, original }); // before the first change, so that the watchdog can undo it
    await c.query('alter system set autovacuum = off');
    await c.query('select pg_reload_conf()');
    // A worker that the launcher has just asked for can still appear: several quiet readings in a row are needed.
    let [quiet, readings, most] = [0, 0, original.workers];
    while (quiet < 5) {
      if (stopped()) return false;
      await sleep(200);
      const s = await read(c);
      readings++;
      most = Math.max(most, s.workers);
      quiet = s.autovacuum === 'off' && !s.launcher && !s.workers ? quiet + 1 : 0;
    }
    record('paused', { copy, most_workers_seen: most, readings });
    return true;
  } finally {
    await c.end().catch(() => {});
  }
}

/**
 * Puts the original configuration back and compares everything with it. Throws if that cannot be confirmed.
 * @param {(step: string, more?: object) => void} record
 * @param {any} original
 * @param {{ copy?: string, wait?: number, change?: boolean }} [options] `change: false` is for trials only
 */
export async function restore(record, original, { copy, wait = 30_000, change = true } = {}) {
  let left = ['not read'];
  try {
    const c = await admin(wait);
    try {
      if (change) {
        await c.query(
          original.override === null
            ? 'alter system reset autovacuum'
            : `alter system set autovacuum = ${c.escapeLiteral(original.override)}`,
        );
        await c.query('select pg_reload_conf()');
      }
      for (const end = Date.now() + wait; ; await sleep(200)) {
        const s = await read(c);
        left = differences(original, s);
        if (!s.launcher) left.push('no launcher');
        if (isOn(s) && !left.length)
          return record('restored', { copy, verified: true, differences: left, now: short(s) });
        if (Date.now() > end) throw new Error(`differs from the original: ${left.join(', ')}`);
      }
    } finally {
      await c.end().catch(() => {});
    }
  } catch (e) {
    record('restoration not confirmed', { copy, verified: false, differences: left, error: e.message });
    throw new Error(`the restoration of automatic maintenance is not confirmed: ${e.message}`);
  }
}

/** When the server last read its configuration: a new time means that a setting may have been changed since. */
export const loaded = async (c) => (await c.query('select pg_conf_load_time()::text as t')).rows[0].t;

/**
 * The last look before the first timed block: on, with its launcher, and everything as before the first copy.
 * Gives the time of the last reading of the configuration, which must stay the same until the end.
 */
export async function confirm(record, lines, copies) {
  const first = lines.find((l) => l.step === 'pause begins')?.original;
  const restored = lines.filter((l) => l.step === 'restored' && l.verified).map((l) => l.copy);
  if (!first || pending(lines) || restored.join() !== copies.join())
    throw new Error('automatic maintenance: not every pause has a confirmed restoration');
  const c = await admin(0);
  try {
    for (const end = Date.now() + 30_000; ; await sleep(200)) {
      const time = await loaded(c); // before the settings, so that no change after them is missed
      const s = await read(c);
      const left = differences(first, s);
      if (isOn(s) && !left.length) {
        record('confirmed before the first block', { differences: left, now: short(s) });
        return time;
      }
      if (Date.now() > end)
        throw new Error(`automatic maintenance is not as before the first copy: ${left.join(', ')}`);
    }
  } finally {
    await c.end().catch(() => {});
  }
}
