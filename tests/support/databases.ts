/**
 * Throwaway LOCAL databases for the tests of migration 3930 (WP3): each file copies the schema and settings of the
 * local test database into databases of its own and drops them afterwards. Final PDF generation (D37) is switched on
 * only inside these copies. Nothing here can reach a hosted project.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from 'pg';
import { expect, vi } from 'vitest';
import { FROZEN, FROZEN_SHA, REFERENCE, REFERENCE_SHA } from './reference-3930';

const HOST = '127.0.0.1:54322';
const CONTAINER = 'supabase_db_pif-studio';
export const MIGRATION = 'supabase/migrations/20261225003930_generation_charging.sql';
export const ROLLBACK = 'supabase/rollback/20261225003930_generation_charging.down.sql';
export const ALLOW = `set pif.allow_pre_3930_rollback = 'development'`;
const source = new URL(process.env.TEST_DATABASE_URL ?? `postgresql://x@${HOST}/postgres`).pathname.slice(1);
export const url = (db: string, role = 'postgres') => `postgresql://${role}:postgres@${HOST}/${db}`;

/** A reference migration; refused when a byte of either file of the copy changed. */
function reference(folder: string, sums: Record<string, string>): string {
  for (const [f, sha] of Object.entries(sums)) {
    if (!existsSync(`${folder}/${f}`)) throw new Error(`the reference copy ${f} is missing`);
    const found = createHash('sha256')
      .update(readFileSync(`${folder}/${f}`))
      .digest('hex');
    if (found !== sha) throw new Error(`the reference copy ${f} changed: ${found}`);
  }
  return readFileSync(`${folder}/20261225003930_generation_charging.sql.txt`, 'utf8');
}
/** 3930 before revision 6. */
export const referenceMigration = () => reference(REFERENCE, REFERENCE_SHA);
/** 3930 as it was frozen for the official performance runs, before options A and B. */
export const frozenMigration = () => reference(FROZEN, FROZEN_SHA);
/** The text of one `create function` statement of a migration. */
export function definition(text: string, name: string): string {
  const found = [
    ...text.matchAll(
      new RegExp(`create (?:or replace )?function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\n\\$\\$;`, 'g'),
    ),
  ];
  if (found.length !== 1) throw new Error(`${name}: ${found.length} definitions`);
  return found[0][0];
}

const env = { ...process.env, PSQLRC: '/dev/null', PGOPTIONS: '' };
export function program(command: string, args: string[], input?: string) {
  const r = spawnSync(command, args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, output: r.stdout + r.stderr };
}
export const psql = (db: string, ...args: string[]) => program('psql', [url(db), ...args]);
const TOOL = ['-v', 'ON_ERROR_STOP=1', '-1', '-f'];
/** One transaction and stop at the first error, as the Supabase tool applies a file. */
export const apply = (db: string, text?: string) =>
  text === undefined ? psql(db, ...TOOL, MIGRATION) : program('psql', [url(db), ...TOOL, '-'], text);
export const rollBack = (db: string) => psql(db, '-v', 'ON_ERROR_STOP=1', '-c', ALLOW, '-f', ROLLBACK);

export async function query<T = Record<string, unknown>>(db: string, text: string, role?: string): Promise<T[]> {
  const c = new Client({ connectionString: url(db, role) });
  await c.connect();
  try {
    const r = await c.query(text);
    return (Array.isArray(r) ? r.at(-1) : r).rows as T[];
  } finally {
    await c.end();
  }
}
export function dump(db: string, ...options: string[]) {
  const r = program('docker', ['exec', CONTAINER, 'pg_dump', '-U', 'supabase_admin', ...options, db]);
  if (r.code !== 0) throw new Error(`pg_dump failed: ${r.output.slice(0, 500)}`);
  return r.stdout.replace(/^\\(?:un)?restrict .*\n/gm, ''); // a random key per dump
}

/** Test files of the database project, run against one of these databases. */
export function suite(db: string, files: string[], filter?: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'pif-suite-')), 'result.json');
  const args = [
    'vitest',
    'run',
    '--project',
    'db',
    ...files,
    ...(filter ? ['-t', filter] : []),
    '--reporter=json',
    `--outputFile=${file}`,
  ];
  return new Promise<{ passed: number; failed: string[] }>((resolve, reject) => {
    // Without the variables of this run, the inner run is an ordinary one.
    const own = { ...env, TEST_DATABASE_URL: url(db) } as NodeJS.ProcessEnv;
    for (const k of Object.keys(own)) if (/^VITEST|^TEST$|^VITE_/.test(k)) delete own[k];
    const child = spawn('npx', args, { env: own });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', () => {
      try {
        const r = JSON.parse(readFileSync(file, 'utf8')) as {
          numPassedTests: number;
          testResults: {
            status: string;
            name: string;
            message: string;
            assertionResults: { status: string; fullName: string; failureMessages: string[] }[];
          }[];
        };
        resolve({
          passed: r.numPassedTests,
          failed: r.testResults.flatMap((f) => {
            const tests = f.assertionResults
              .filter((t) => t.status === 'failed')
              .map((t) => `${t.fullName}: ${t.failureMessages[0]?.split('\n')[0]}`);
            return tests.length || f.status === 'passed' ? tests : [`${f.name}: ${f.message}`];
          }),
        });
      } catch {
        reject(new Error(`the inner run gave no result: ${(out + err).slice(-2000)}`));
      } finally {
        rmSync(dirname(file), { recursive: true, force: true });
      }
    });
  });
}

/** Databases of one test file, all with the same random name. */
export function throwaway(label: string) {
  const run = `wp3_${label}_${randomUUID().slice(0, 8)}`;
  const databases: string[] = [];
  const own = (name: string) => {
    databases.push(`${run}_${name}`);
    return `${run}_${name}`;
  };
  return {
    /** A copy of `from`, which must not be in use. */
    async copy(from: string, name = String(databases.length)) {
      const db = own(name);
      await query('postgres', `create database ${db} template ${from} owner postgres`, 'supabase_admin');
      return db;
    },
    /** The schema of the local test database without its rows, with generation switched on. */
    async base() {
      const db = own('base');
      await query('postgres', `create database ${db} owner postgres`, 'supabase_admin');
      const restore = (text: string) => {
        const r = program(
          'docker',
          ['exec', '-i', CONTAINER, 'psql', '-U', 'supabase_admin', '-d', db, '-q', '-v', 'ON_ERROR_STOP=1'],
          text,
        );
        if (r.code !== 0) throw new Error(`copying the schema failed: ${r.output.slice(0, 500)}`);
      };
      const schemas = ['extensions', 'vault', 'auth', 'storage', 'app', 'public'].flatMap((s) => ['-n', s]);
      restore(dump(source, '-s', ...schemas).replace(/^CREATE SCHEMA public;$/m, ''));
      restore('create extension pgcrypto schema extensions'); // not part of a dump of schemas
      const settings = ['app.feature_flags', 'public.regulatory_profiles', 'public.regulatory_rules'];
      const catalogue = ['public.credit_products', 'public.retention_policies'];
      restore(dump(source, '-a', '--disable-triggers', ...[...settings, ...catalogue].flatMap((t) => ['-t', t])));
      await query(db, `update app.feature_flags set enabled = true where key = 'pdf_generation'`, 'supabase_admin');
      return db;
    },
    async drop() {
      // A pool reports its end before its connections are closed; dropping the database would end them with an error.
      for (let i = 0; i < 100; i++) {
        const [{ n }] = await query<{ n: number }>(
          'postgres',
          `select count(*)::int as n from pg_stat_activity where datname = any (array[${databases.map((d) => `'${d}'`)}]::text[])`,
          'supabase_admin',
        );
        if (!n) break;
        await new Promise((done) => setTimeout(done, 50));
      }
      for (const db of databases.reverse())
        await query('postgres', `drop database if exists ${db} with (force)`, 'supabase_admin');
    },
  };
}

export type Tools = { h: typeof import('../integration/db/helpers'); s: typeof import('./charging') };
/** The ordinary test helpers, connected to one of these databases. The caller ends `h.pool`. */
export async function connect(db: string): Promise<Tools> {
  vi.resetModules();
  vi.stubEnv('TEST_DATABASE_URL', url(db));
  const h = await import('../integration/db/helpers');
  const s = await import('./charging');
  vi.unstubAllEnvs();
  expect(await h.one(`select current_database()::text as db`)).toEqual({ db });
  return { h, s };
}
export async function connected<T>(db: string, fn: (t: Tools) => Promise<T>): Promise<T> {
  const t = await connect(db);
  try {
    return await fn(t);
  } finally {
    await t.h.pool.end();
  }
}
