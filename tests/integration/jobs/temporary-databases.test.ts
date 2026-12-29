/**
 * The life of the temporary databases of the other tests (tests/support/temporary-databases.ts): each belongs to the
 * test that made it, and is deleted when that test ends, however it ends. Empty local databases only.
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { query, throwaway, url } from '@/tests/support/databases';
import { temporaryDatabases } from '@/tests/support/temporary-databases';

const EMPTY = 'template0';
const exists = async (db: string) =>
  (await query(`postgres`, `select 1 from pg_database where datname = '${db}'`)).length === 1;
/** The log lines of `fn`; they are still printed. */
async function logged(fn: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(console, 'log');
  try {
    await fn();
    return spy.mock.calls.map((c) => String(c[0]));
  } finally {
    spy.mockRestore();
  }
}
const create = (db: string) => query('postgres', `create database ${db} template ${EMPTY}`, 'supabase_admin');

describe('a database that a test made', () => {
  const own = throwaway('t');
  const made: Record<string, string> = {};
  let shared: string;
  beforeAll(async () => {
    shared = await own.copy(EMPTY, 'shared');
  });
  afterAll(async () => {
    await own.drop();
    expect(await exists(shared)).toBe(false);
  });
  // After every test: the shared one is still there, and still works.
  afterEach(async () => {
    expect(await query(shared, 'select 1 as x')).toEqual([{ x: 1 }]);
  });

  it('exists during a test that passes', async () => {
    made.passed = await own.copy(EMPTY);
    expect(await exists(made.passed)).toBe(true);
  });
  it.fails('exists during a test that throws', async () => {
    made.thrown = await own.copy(EMPTY);
    throw new Error('deliberate');
  });
  it.fails('exists during a test with a failed expectation', async () => {
    made.failed = await own.copy(EMPTY);
    expect(await exists(made.failed)).toBe(false);
  });
  it.fails('exists during a test with a rejected promise', async () => {
    made.rejected = await own.copy(EMPTY);
    await Promise.reject(new Error('deliberate'));
  });
  it.fails(
    'exists during a test that takes too long',
    async () => {
      made.late = await own.copy(EMPTY);
      await new Promise((done) => setTimeout(done, 20_000));
    },
    2_000,
  );
  it('is gone after each of them', async () => {
    expect(Object.keys(made)).toEqual(['passed', 'thrown', 'failed', 'rejected', 'late']);
    for (const [how, db] of Object.entries(made)) expect(await exists(db), how).toBe(false);
  });

  it('can be deleted earlier, once, also when asked twice at the same time', async () => {
    const db = await own.copy(EMPTY);
    const lines = await logged(async () => {
      expect(await Promise.all([own.remove(db), own.remove(db)])).toEqual([true, true]);
      expect(await own.remove(db)).toBe(true);
    });
    expect(await exists(db)).toBe(false);
    expect(lines.filter((l) => l.includes(`${db}: deleted in `))).toHaveLength(1);
  });

  it('is deleted after its sessions have closed; one that stays open is reported and ended', async () => {
    const [closing, staying] = [await own.copy(EMPTY), await own.copy(EMPTY)];
    const clients = [closing, staying].map((db) => new Client({ connectionString: url(db) }));
    const errors: string[] = [];
    for (const c of clients) {
      c.on('error', (e) => errors.push(e.message));
      await c.connect();
    }
    await clients[1].query(`select 'a private text'`);
    const lines = await logged(async () => {
      const removed = own.remove(closing);
      setTimeout(() => void clients[0].end(), 300);
      expect(await removed).toBe(true);
      expect(errors).toEqual([]); // the first one was not ended by force
      expect(await own.remove(staying)).toBe(true);
    });
    expect(errors.length).toBeGreaterThan(0);
    const report = lines.filter((l) => l.includes('by force'));
    expect(report).toHaveLength(1);
    expect(report[0]).toContain(staying);
    expect(report[0]).toMatch(/"state":"idle"/);
    expect(lines.join()).not.toMatch(/private text|postgresql:|password|127\.0\.0\.1/);
  });
});

describe('the last cleanup of a file', () => {
  it('deletes what no test owns, and reports the times and that nothing remains', async () => {
    const run = `wp3_t_${randomUUID().slice(0, 8)}`;
    const own = temporaryDatabases(run);
    const orphan = `${run}_orphan`;
    await create(orphan); // nobody told `own`
    const lines = await logged(() => own.drop());
    expect(await exists(orphan)).toBe(false);
    expect(lines[0]).toContain(`${run}: final cleanup of 1 (0 deleted when their tests ended)`);
    expect(lines[1]).toMatch(new RegExp(`${orphan}: deleted in \\d+ ms`));
    expect(lines[2]).toMatch(/final cleanup took \d+ ms, 0 remaining; 1 deletions in all, \d+ ms together/);
  });

  it('a deletion that fails is reported, does not hide the test result, and is tried again; what remains is an error', async () => {
    const run = `wp3_t_${randomUUID().slice(0, 8)}`;
    const own = temporaryDatabases(run);
    const db = own.name('kept');
    const template = (on: boolean) => query('postgres', `alter database ${db} is_template ${on}`, 'supabase_admin'); // cannot be dropped while on
    await create(db);
    await template(true);
    try {
      const lines = await logged(async () => {
        expect(await own.remove(db)).toBe(false);
        await expect(own.drop()).rejects.toThrow(`temporary databases remain: ${db}`);
      });
      expect(lines.filter((l) => l.includes(`${db}: NOT deleted after `))).toHaveLength(2);
      expect(lines.join()).toMatch(/open sessions: \[\]/);
      expect(lines.at(-1)).toContain('1 remaining');
      expect(await exists(db)).toBe(true);
    } finally {
      await template(false);
    }
    await own.drop();
    expect(await exists(db)).toBe(false);
  });

  it('does not touch the databases of another file', async () => {
    const [a, b] = ['a', 'b'].map((x) => temporaryDatabases(`wp3_t_${x}_${randomUUID().slice(0, 8)}`));
    const [mine, other] = [a.name(), b.name()];
    await create(mine);
    await create(other);
    await a.drop();
    expect([await exists(mine), await exists(other)]).toEqual([false, true]);
  });
});
