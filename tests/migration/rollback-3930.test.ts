/**
 * WP3: the rollback of migration 3930, run with `psql -f`, restores the schema of migration 3925 byte for byte. The
 * expected schema comes from a database built by the Supabase CLI and never migrated past 3925. LOCAL stack only
 * (M7_MIGRATION=1, after scripts/m7-template.sh); not part of CI. Guard, data checks and refusals are tested in CI:
 * tests/integration/jobs/migration-3930.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { afterAll, expect, it } from 'vitest';
import { applyWithCli, closeHarness, createDb, dropDb, filesAfterBase, schemaDump, type Db } from './harness';

const M3930 = '20261225003930_generation_charging.sql';
const FILE = 'supabase/rollback/20261225003930_generation_charging.down.sql';
const HOST = process.env.M7_DB_HOST ?? '127.0.0.1:54322';
const open: Db[] = [];
afterAll(async () => {
  for (const db of open) await dropDb(db);
  await closeHarness();
});
const psql = (db: Db, ...args: string[]) => {
  const r = spawnSync('psql', [`postgresql://postgres:postgres@${HOST}/${db.name}`, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PSQLRC: '/dev/null', PGOPTIONS: '' },
  });
  if (r.error) throw r.error;
  return r.stdout + r.stderr;
};

it('psql -f: refused without a change by default; allowed, the schema is that of 3925; the CLI applies 3930 whole or not at all', async () => {
  const all = await filesAfterBase();
  const upTo3925 = Object.fromEntries(Object.entries(all).filter(([f]) => f < M3930));
  expect(Object.keys(upTo3925).at(-1)).toMatch(/^20261224003925_/);
  const expected = await createDb('wp3_rollback_expected');
  const target = await createDb('wp3_rollback_target');
  open.push(expected, target);
  const built = await Promise.all([
    applyWithCli(expected, upTo3925),
    applyWithCli(target, { ...upTo3925, [M3930]: all[M3930] }),
  ]);
  for (const r of built) expect(r.code, r.output).toBe(0);
  const [at3925, at3930] = [await schemaDump(expected), await schemaDump(target)];
  expect(at3930).not.toBe(at3925);

  expect(psql(target, '-f', FILE)).toContain('M3930_ROLLBACK_REFUSED');
  expect(await schemaDump(target)).toBe(at3930);
  expect(psql(target, '-c', `set pif.allow_pre_3930_rollback = 'development'`, '-f', FILE)).not.toContain('ERROR');
  expect(await schemaDump(target)).toBe(at3925);
  // T-172, by name: the new function is gone, and the two replaced ones have their former text and parameters.
  const functions = async (db: Db) =>
    (
      await db.pool.query(
        `select oid::regprocedure::text as name, pg_get_functiondef(oid) as text, proacl::text as permissions, proowner::regrole::text as owner
           from pg_proc where pronamespace = 'app'::regnamespace
            and proname in ('next_credit_source', 'current_cpsr', 'start_generation_job') order by 1`,
      )
    ).rows;
  const restored = await functions(target);
  expect(restored).toEqual(await functions(expected));
  expect(restored.map((f) => f.name)).toEqual([
    'app.current_cpsr(uuid)',
    'app.start_generation_job(uuid,uuid,uuid,generation_kind,uuid,text)',
  ]);
  expect(restored[0].text).toContain('LANGUAGE sql');
  // And the migration again.
  expect(psql(target, '-v', 'ON_ERROR_STOP=1', '-1', '-f', `supabase/migrations/${M3930}`)).not.toContain('ERROR');
  expect(await schemaDump(target)).toBe(at3930);

  const failing = await applyWithCli(expected, {
    ...upTo3925,
    [M3930]: `${all[M3930]}\ndo $x$ begin raise exception 'INJECTED'; end $x$;\n`,
  });
  expect(failing.code).not.toBe(0);
  expect(failing.output).toContain('INJECTED');
  expect(await schemaDump(expected)).toBe(at3925);
});
