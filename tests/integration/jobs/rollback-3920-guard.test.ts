/**
 * The guard of the development-only rollback of migration 3920, run with the real psql program.
 *
 * `psql -f` continues with the next statement after an error, so a refusal must leave nothing to continue
 * with. Every case runs in its own temporary local database: a copy of the local schema, with synthetic rows.
 * The byte comparison with a database built at 3910: tests/migration/rollback-3920.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HOST = '127.0.0.1:54322';
const CONTAINER = 'supabase_db_pif-studio';
const FILE = 'supabase/rollback/20261223003920_job_recovery_isolation.down.sql';
const ALLOW = `set pif.allow_pre_3920_rollback = 'development'`;
const url = (db: string, role = 'postgres') => `postgresql://${role}:postgres@${HOST}/${db}`;
const run = `r1_guard_${randomUUID().slice(0, 8)}`;
const template = `${run}_template`;
const databases: string[] = [];

function program(command: string, args: string[], input?: string) {
  // No psqlrc and no inherited psql settings: the ordinary defaults.
  const r = spawnSync(command, args, {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PSQLRC: '/dev/null', PGOPTIONS: '' },
  });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, output: r.stdout + r.stderr };
}
const psql = (db: string, ...args: string[]) => program('psql', [url(db), ...args]);

async function query<T = Record<string, unknown>>(db: string, text: string, role?: string): Promise<T[]> {
  const c = new Client({ connectionString: url(db, role) });
  await c.connect();
  try {
    return (await c.query(text)).rows as T[];
  } finally {
    await c.end();
  }
}

function schema(db: string, schemas = ['public', 'app']) {
  const r = program('docker', [
    ...['exec', CONTAINER, 'pg_dump', '-U', 'supabase_admin', '-s', ...schemas.flatMap((s) => ['-n', s]), db],
  ]);
  if (r.code !== 0) throw new Error(`pg_dump failed: ${r.output.slice(0, 500)}`);
  return r.stdout.replace(/^\\(?:un)?restrict .*\n/gm, ''); // a random key per dump
}

/** Everything the rollback could change: the schema, the rows of the failure table, and the jobs. */
const state = async (db: string) => ({
  schema: schema(db),
  failures: await query(db, `select * from app.job_recovery_failures`),
  jobs: await query(db, `select * from public.jobs`),
});

async function database(from = template) {
  const db = `${run}_${databases.length}`;
  databases.push(db);
  await query('postgres', `create database ${db} template ${from} owner postgres`, 'supabase_admin');
  return db;
}

beforeAll(async () => {
  databases.push(template);
  await query('postgres', `create database ${template} owner postgres`, 'supabase_admin');
  const all = schema('postgres', ['extensions', 'vault', 'auth', 'storage', 'app', 'public']);
  const restored = program(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'supabase_admin', '-d', template, '-q', '-v', 'ON_ERROR_STOP=1'],
    all.replace(/^CREATE SCHEMA public;$/m, ''),
  );
  if (restored.code !== 0) throw new Error(`copying the schema failed: ${restored.output.slice(0, 500)}`);
  await query(
    template,
    `insert into public.jobs (kind, payload, idempotency_key) values ('noop', '{}', 'r1-guard');
     insert into app.job_recovery_failures (subject_type, subject_id, stage, sqlstate)
     select 'job', id, 'lease_recovery', '22P02' from public.jobs;`,
  );
}, 60_000);
afterAll(async () => {
  for (const db of databases.reverse())
    await query('postgres', `drop database if exists ${db} with (force)`, 'supabase_admin');
});

describe('the rollback of migration 3920, run with psql', { timeout: 60_000 }, () => {
  const refusals: [string, string[]][] = [
    ['ordinary psql -f', ['-f', FILE]],
    ['psql -f in one transaction', ['-1', '-f', FILE]],
    ['psql -f with ON_ERROR_STOP', ['-v', 'ON_ERROR_STOP=1', '-f', FILE]],
    ['another value of the setting', ['-c', `set pif.allow_pre_3920_rollback = 'production'`, '-f', FILE]],
    ['the setting of another rollback', ['-c', `set pif.allow_pre_n10_rollback = 'development'`, '-f', FILE]],
    // set_config(..., true) ends with its own statement when there is no open transaction.
    [
      'a transaction-local setting outside the transaction',
      ['-c', `select set_config('pif.allow_pre_3920_rollback', 'development', true)`, '-f', FILE],
    ],
  ];
  for (const [label, args] of refusals)
    it(`${label}: refused, and nothing is executed after the refusal`, async () => {
      const db = await database();
      const before = await state(db);
      const r = psql(db, '-a', ...args); // -a prints every statement that psql sends
      expect(r.output).toContain('M3920_ROLLBACK_REFUSED');
      expect(r.output.match(/ERROR: /g)).toHaveLength(1);
      expect(r.output).not.toMatch(/^(?:CREATE FUNCTION|DROP FUNCTION|DROP TABLE|DO)$/m);
      expect(await state(db)).toEqual(before);
    });

  it('the check sees the original fault: the same guard in a statement of its own does not stop psql -f', async () => {
    const db = await database();
    const split = readFileSync(FILE, 'utf8')
      .replace(/(in this transaction\.';\n {2}end if;\n)/, '$1end $$rollback$$;\n')
      .replace(/\nend \$rollback\$;\n$/, '\n');
    const r = program('psql', [url(db), '-f', '-'], split);
    expect(r.output).toContain('M3920_ROLLBACK_REFUSED');
    expect(r.output).toMatch(/^DROP TABLE$/m);
    expect(schema(db)).not.toContain('job_recovery_failures');
  });

  for (const [label, args] of [
    ['a session setting', ['-c', ALLOW, '-f', FILE]],
    ['one transaction', ['-1', '-c', ALLOW, '-f', FILE]],
  ] as const)
    it(`authorised with ${label}: the rollback runs, and migration 3920 can be applied again`, async () => {
      const db = await database();
      const before = await state(db);
      const r = psql(db, '-v', 'ON_ERROR_STOP=1', ...args);
      expect(r.code, r.output).toBe(0);
      const after = schema(db);
      expect(after).not.toMatch(/job_recovery_failures|recover_expired_job|dead_letter_unrecoverable|recovery_/);
      expect(await query(db, `select * from public.jobs`)).toEqual(before.jobs);

      // Not applied any more: a second run is refused for that reason.
      expect(psql(db, '-c', ALLOW, '-f', FILE).output).toContain('migration 20261223003920 is not applied');
      expect(schema(db)).toBe(after);

      const again = psql(
        db,
        ...['-v', 'ON_ERROR_STOP=1', '-1', '-f', 'supabase/migrations/20261223003920_job_recovery_isolation.sql'],
      );
      expect(again.code, again.output).toBe(0);
      expect(schema(db)).toBe(before.schema);
    });

  it('an authorised rollback that fails at its last step changes nothing', async () => {
    const db = await database();
    await query(db, `create view app.r1_guard_dependent as select subject_id from app.job_recovery_failures`);
    const before = await state(db);
    expect(psql(db, '-c', ALLOW, '-f', FILE).output).toMatch(/cannot drop table app\.job_recovery_failures/);
    expect(await state(db)).toEqual(before);
  });
});
