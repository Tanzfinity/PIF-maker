/**
 * The life of the temporary LOCAL databases of one test file: who owns each one, and when it is deleted.
 *
 * - A database that is created inside a test belongs to that test. It is deleted when the test ends, however it ends.
 * - A database that is created in `beforeAll` is shared by the tests of the file, and stays until `drop()`.
 * - `drop()`, called in `afterAll`, deletes the shared ones and anything that was left over.
 *
 * Databases are deleted one at a time. The log lines contain generated names, times and the state of sessions; never
 * a statement, an address or a credential.
 */
import { Client } from 'pg';
import { onTestFinished, TestRunner } from 'vitest';

const ADMIN = 'postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres';
/** Sessions get this long to close by themselves before they are ended. */
const CLOSE_MS = 5_000;
/** A deletion that takes longer than this reports the open sessions while it is still waiting. */
const SLOW_MS = 10_000;

async function admin<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: ADMIN });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}
const log = (text: string) => console.log(`[temporary databases] ${text}`);
const since = (start: number) => Math.round(performance.now() - start);

const open = async (db: string) =>
  (
    await admin<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = $1 and backend_type = 'client backend'`,
      [db],
    )
  )[0].n;
/** The sessions of a database, without what they execute or who they are. */
async function sessions(db: string): Promise<string> {
  try {
    const list = await admin(
      `select pid, backend_type as type, state, wait_event_type as waits_for, wait_event as event,
              extract(epoch from now() - state_change)::int as seconds
         from pg_stat_activity where datname = $1 order by pid`,
      [db],
    );
    return `open sessions: ${JSON.stringify(list)}`;
  } catch {
    return 'open sessions: could not be read';
  }
}

export function temporaryDatabases(run: string) {
  if (!/^[a-z0-9_]+$/.test(run)) throw new Error('not a name for temporary databases');
  /** Every database that may exist and has not been deleted, in the order of creation. */
  const existing = new Set<string>();
  /** Deletions wait for each other here, so that there is never more than one. */
  let last: Promise<unknown> = Promise.resolve();
  let made = 0;
  const times: number[] = [];

  async function removeNow(db: string): Promise<boolean> {
    if (!existing.has(db)) return true; // deleted already
    const start = performance.now();
    const slow = setTimeout(
      () => void sessions(db).then((s) => log(`${db}: still not deleted after ${since(start)} ms; ${s}`)),
      SLOW_MS,
    );
    try {
      // A pool reports its end before its connections are closed; dropping the database would end them with an error.
      while ((await open(db)) && since(start) < CLOSE_MS) await new Promise((done) => setTimeout(done, 50));
      const waited = since(start);
      if (await open(db)) log(`${db}: sessions are ended by force; ${await sessions(db)}`);
      await admin(`drop database if exists ${db} with (force)`);
      existing.delete(db);
      times.push(since(start));
      log(`${db}: deleted in ${since(start)} ms (${waited} ms for its sessions to close)`);
      return true;
    } catch (e) {
      const { code, message } = e as Error & { code?: string };
      log(`${db}: NOT deleted after ${since(start)} ms: ${code ?? ''} ${message}; ${await sessions(db)}`);
      return false;
    } finally {
      clearTimeout(slow);
    }
  }
  /**
   * Deletes one database, after any other deletion; a second call does nothing. False when it failed: the failure is
   * in the log, the result of the test stays what it was, and `drop()` tries again.
   */
  function remove(db: string): Promise<boolean> {
    const mine = last.then(() => removeNow(db));
    last = mine;
    return mine;
  }

  return {
    remove,
    /** A name for a new database. Within a test, the database is deleted when this test ends. */
    name(suffix = String(made)) {
      const db = `${run}_${suffix}`;
      if (existing.has(db)) throw new Error(`${db} exists already`);
      made++;
      existing.add(db); // before it is created: a half-made one is deleted too
      if (TestRunner.getCurrentTest()) onTestFinished(async () => void (await remove(db)));
      return db;
    },
    /** The last cleanup of the file. Throws when a database remains. */
    async drop() {
      await last;
      const start = performance.now();
      const during = times.length;
      const known = [...existing].reverse(); // copies before what they were copied from
      const found = (
        await admin<{ datname: string }>(`select datname from pg_database where starts_with(datname, $1)`, [`${run}_`])
      ).map((r) => r.datname);
      for (const db of found) existing.add(db);
      const all = [...known, ...found.filter((db) => !known.includes(db))];
      log(`${run}: final cleanup of ${all.length} (${during} deleted when their tests ended)`);
      for (const db of all) await remove(db);
      const remaining = (
        await admin<{ datname: string }>(`select datname from pg_database where starts_with(datname, $1)`, [`${run}_`])
      ).map((r) => r.datname);
      const total = Math.round(times.reduce((a, b) => a + b, 0));
      log(
        `${run}: final cleanup took ${since(start)} ms, ${remaining.length} remaining; ${times.length} deletions in all, ` +
          `${total} ms together, ${Math.max(0, ...times)} ms the longest`,
      );
      if (remaining.length) throw new Error(`temporary databases remain: ${remaining.join(', ')}`);
    },
  };
}
