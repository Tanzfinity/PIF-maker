/**
 * Migration 20261224003925 on a new project WITHOUT automatic table grants, the starting state of the staging project.
 * A separate, disposable LOCAL stack is started from a temporary copy of the settings with
 * `api.auto_expose_new_tables = false`, on ports of its own, and removed at the end; the ordinary local stack is not
 * touched. The Supabase tool applies the real files. Manual: M7_MIGRATION=1, not part of CI.
 *
 * 1. the starting default privileges are the expected ones, before any migration;
 * 2. the 44 accepted migrations alone leave the export table unreadable for the server;
 * 3. 3925 restores exactly that read, on top of the 44 and in one run of the 45 staging files (3930 excluded);
 * 4. a failing check leaves the database, and the list of applied migrations, as they were.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  AFTER,
  CLOSED,
  EXPORTS,
  FIVE,
  NAME,
  REST,
  SERVICE_RIGHTS,
  STAGING_BEFORE,
} from '../support/service-role-reads';
import type { Db } from './harness';

const PORT = 55322;
vi.hoisted(() => {
  process.env.M7_DB_HOST = '127.0.0.1:55322';
});
const { applyWithCli, closeHarness, createDb, dropDb, filesAfterBase, migrationVersions, ROOT } =
  await import('./harness');

const PROJECT = 'pif-staging-like';
const FILE = `${NAME}.sql`;
const M3920 = '20261223003920_job_recovery_isolation.sql';
const M3930 = '20261225003930_generation_charging.sql';
const work = mkdtempSync(path.join(tmpdir(), 'pif-3925-'));
const open: Db[] = [];

function run(command: string, args: string[]) {
  const r = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1' } });
  if (r.error) throw r.error;
  return { code: r.status, output: r.stdout + r.stderr };
}
/** The project's settings with four kinds of change: name, ports, automatic grants off, realtime on and seed off. */
function settings() {
  let text = readFileSync(path.join(ROOT, 'supabase/config.jsonc'), 'utf8');
  const change = (from: RegExp, to: string) => {
    expect(text.match(from), String(from)).not.toBeNull();
    text = text.replace(from, to);
  };
  change(/"project_id": "pif-studio"/, `"project_id": "${PROJECT}"`);
  change(/("(?:shadow_)?port"): 543(\d\d)/g, '$1: 553$2');
  change(/"inspector_port": 8083/, '"inspector_port": 8093');
  change(/\/\/ "auto_expose_new_tables": true/, '"auto_expose_new_tables": false');
  change(/("seed": \{(?:\s*\/\/[^\n]*)*\s*"enabled": )true/, '$1false');
  // Hosted projects have the realtime service; it adds one role that is a member of service_role.
  change(/("realtime": \{(?:\s*\/\/[^\n]*)*\s*"enabled": )false/, '$1true');
  return text;
}
async function admin<T>(text: string, database = 'postgres'): Promise<T[]> {
  const c = new Client({ connectionString: `postgresql://supabase_admin:postgres@127.0.0.1:${PORT}/${database}` });
  await c.connect();
  try {
    return (await c.query(text)).rows as T[];
  } finally {
    await c.end();
  }
}
/** The error code of a statement as the server's role, or the number of rows. */
const asServer = (db: Db, text: string) =>
  db.asService(async (c) => (await c.query(text)).rowCount).catch((e: { code: string }) => e.code);
const rest = async (db: Db) => (await db.sql<{ x: string }>(REST)).map((r) => r.x);

/** What a hosted project created without automatic grants reports for `postgres` in `public`. */
const EXPECTED_DEFAULTS = [
  { kind: 'S', rights: '{postgres=rwU/postgres}' },
  { kind: 'f', rights: '{postgres=X/postgres}' },
  {
    kind: 'r',
    rights: '{postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,service_role=Dxtm/postgres}',
  },
];

let all: Record<string, string>;
let accepted: Record<string, string>;
let staging: Record<string, string>;

beforeAll(async () => {
  mkdirSync(path.join(work, 'supabase', 'migrations'), { recursive: true });
  cpSync(path.join(ROOT, 'supabase/templates'), path.join(work, 'supabase/templates'), { recursive: true });
  writeFileSync(path.join(work, 'supabase/config.jsonc'), settings());
  const off = 'imgproxy,edge-runtime,logflare,vector,supavisor,studio,postgres-meta,mailpit,kong,postgrest';
  const r = run('npx', ['supabase', 'start', '--workdir', work, '-x', off]);
  // The output holds local demo keys, so only its end is shown, and only on failure.
  if (r.code !== 0) throw new Error(`the stack did not start: ${r.output.slice(-800)}`);
  // The one difference of the local setting: it leaves `w` (setval) on future sequences.
  await admin(
    'alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role',
  );
  // Auth, storage and realtime have made their schemas; their connections would prevent copies of the database.
  for (const s of ['auth', 'storage', 'realtime']) run('docker', ['stop', '-t', '5', `supabase_${s}_${PROJECT}`]);
  await admin(
    `select pg_terminate_backend(pid) from pg_stat_activity where datname = 'postgres' and pid <> pg_backend_pid()`,
  );
  await admin(`create database staging_start template postgres owner postgres`);

  all = await filesAfterBase();
  accepted = Object.fromEntries(Object.entries(all).filter(([f]) => f <= M3920));
  staging = Object.fromEntries(Object.entries(all).filter(([f]) => f < M3930));
});
afterAll(async () => {
  for (const db of open) await dropDb(db).catch(() => undefined);
  await closeHarness().catch(() => undefined);
  const r = run('npx', ['supabase', 'stop', '--workdir', work, '--no-backup']);
  rmSync(work, { recursive: true, force: true });
  expect(r.code, r.output.slice(-400)).toBe(0);
});
async function start(name: string) {
  const db = await createDb(name, 'staging_start');
  open.push(db);
  return db;
}

it('1. the starting state is that of a project without automatic grants, with nothing in it', async () => {
  const defaults = await admin(
    `select defaclobjtype as kind, defaclacl::text as rights from pg_default_acl
      where defaclrole = 'postgres'::regrole and defaclnamespace = 'public'::regnamespace
      order by defaclobjtype::text collate "C"`,
    'staging_start',
  );
  expect(defaults).toEqual(EXPECTED_DEFAULTS);
  expect(
    await admin(
      `select 1 from pg_default_acl where defaclrole = 'postgres'::regrole and defaclnamespace = 0
       union all select 1 from pg_class where relnamespace = 'public'::regnamespace
       union all select 1 from pg_namespace where nspname in ('app', 'supabase_migrations')`,
      'staging_start',
    ),
  ).toEqual([]);
  // The state before 3925 has 44 files, the staging set 45, without 3930.
  const base = 30; // files up to 3000, which the harness adds
  expect(Object.keys(accepted)).toHaveLength(44 - base);
  expect(Object.keys(staging)).toHaveLength(45 - base);
  expect(Object.keys(staging).at(-1)).toBe(FILE);
  expect(Object.keys(staging)).not.toContain(M3930);
  expect(Object.keys(all).at(-1)).toBe(M3930);
});

it('2 and 3. the 44 alone leave the exports unreadable; 3925 restores that read and nothing else', async () => {
  const db = await start('clean_44');
  const first = await applyWithCli(db, accepted);
  expect(first.code, first.output).toBe(0);
  expect(await migrationVersions(db)).toHaveLength(44);
  expect((await migrationVersions(db)).at(-1)).toBe(M3920.slice(0, 14));

  expect(await db.sql(SERVICE_RIGHTS)).toEqual(STAGING_BEFORE);
  for (const t of FIVE) expect(await asServer(db, `select 1 from public.${t}`), t).toBe('42501');
  const before = await rest(db);

  const second = await applyWithCli(db, staging);
  expect(second.code, second.output).toBe(0);
  expect((await migrationVersions(db)).slice(-2)).toEqual([M3920.slice(0, 14), NAME.slice(0, 14)]);
  expect(await db.sql(SERVICE_RIGHTS)).toEqual(AFTER);
  expect(await asServer(db, `select 1 from public.${EXPORTS}`)).toBe(0);
  for (const t of CLOSED) expect(await asServer(db, `select 1 from public.${t}`), t).toBe('42501');
  expect(await rest(db)).toEqual(before);

  // Direct reads of the server elsewhere never depended on automatic grants.
  const others = await db.sql<{ t: string }>(
    `select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
        and not has_table_privilege('service_role', c.oid, 'SELECT') order by 1`,
  );
  expect(others.map((r) => r.t)).toEqual([...CLOSED, 'platform_admin_changes'].sort());
  // A paid credit still arrives through the functions of their owner.
  const u = await db.createUser();
  await db.buyPack(u.orgId, 5);
  expect(await db.sql('select 1 from public.credit_grants')).toHaveLength(1);
});

it('3. the 45 staging files in one run give the same database, and 3930 is not among them', async () => {
  const db = await start('clean_45');
  const r = await applyWithCli(db, staging);
  expect(r.code, r.output).toBe(0);
  const versions = await migrationVersions(db);
  expect(versions).toHaveLength(45);
  expect(versions.at(-1)).toBe(NAME.slice(0, 14));
  expect(versions).not.toContain(M3930.slice(0, 14));
  expect(await db.sql(SERVICE_RIGHTS)).toEqual(AFTER);
  const stepwise = open.find((d) => d.name === 'm7_clean_44')!;
  expect(await rest(db)).toEqual(await rest(stepwise));
});

it('4. a failed check undoes 3925 whole, and the tool does not record it', async () => {
  const db = await start('clean_fail');
  const first = await applyWithCli(db, accepted);
  expect(first.code, first.output).toBe(0);
  await db.sql('grant references on public.pif_exports to anon');
  const before = await rest(db);
  const failed = await applyWithCli(db, staging);
  expect(failed.code).not.toBe(0);
  expect(failed.output).toContain('M3925_POSTCONDITION: anon holds REFERENCES on public.pif_exports');
  expect(await migrationVersions(db)).toHaveLength(44);
  expect(await db.sql(SERVICE_RIGHTS)).toEqual(STAGING_BEFORE);
  expect(await rest(db)).toEqual(before);
  // Once the cause is gone, the same file applies.
  await db.sql('revoke references on public.pif_exports from anon');
  const again = await applyWithCli(db, staging);
  expect(again.code, again.output).toBe(0);
  expect(await db.sql(SERVICE_RIGHTS)).toEqual(AFTER);
});
