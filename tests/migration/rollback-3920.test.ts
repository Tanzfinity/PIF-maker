/**
 * R-1: the rollback of migration 3920, run with `psql -f`, restores the schema of migration 3910 byte for
 * byte. The expected schema comes from a database built by the Supabase CLI and never migrated past 3910.
 * LOCAL stack only (M7_MIGRATION=1, after scripts/m7-template.sh); not part of CI. The guard itself is
 * tested in CI: tests/integration/jobs/rollback-3920-guard.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { applyWithCli, closeHarness, createDb, dropDb, filesAfterBase, schemaDump, type Db } from './harness';

const M3920 = '20261223003920_job_recovery_isolation.sql';
const FILE = 'supabase/rollback/20261223003920_job_recovery_isolation.down.sql';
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

describe('rollback of migration 3920', () => {
  it('psql -f: refused without a change by default; authorised, the schema is that of 3910, byte for byte', async () => {
    const all = await filesAfterBase();
    const upTo3910 = Object.fromEntries(Object.entries(all).filter(([f]) => f < M3920));
    expect(Object.keys(upTo3910).at(-1)).toMatch(/^20261223003910_/);
    const expected = await createDb('r1_rollback_expected');
    const target = await createDb('r1_rollback_target');
    open.push(expected, target);
    const built = await Promise.all([
      applyWithCli(expected, upTo3910),
      applyWithCli(target, { ...upTo3910, [M3920]: all[M3920] }),
    ]);
    for (const r of built) expect(r.code, r.output).toBe(0);
    const [at3910, at3920] = [await schemaDump(expected), await schemaDump(target)];
    expect(at3920).not.toBe(at3910);

    expect(psql(target, '-f', FILE)).toContain('M3920_ROLLBACK_REFUSED');
    expect(await schemaDump(target)).toBe(at3920);

    expect(psql(target, '-c', `set pif.allow_pre_3920_rollback = 'development'`, '-f', FILE)).not.toContain('ERROR');
    expect(await schemaDump(target)).toBe(at3910);
  });
});
