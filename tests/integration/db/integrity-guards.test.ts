/**
 * Milestone 6 Stage 2A (migration 2200): append-only records cannot be truncated or rewritten
 * (SEC-L3), concurrent owner changes keep an owner (SEC-L4), schema app grants nothing to PUBLIC by
 * default (SEC-L5), and every foreign key has an index (PERF-L1).
 * Every statement that could destroy data runs in a transaction that is rolled back.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { addMember, buyPack, createUser, one, pool, sql, svc } from './helpers';

afterAll(() => pool.end());

/** Runs `stmt` as `role` (or as the owner when role is null) and always rolls back. */
async function attempt(role: 'service_role' | 'authenticated' | 'anon' | null, stmt: string): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    if (role) await c.query(`select set_config('role', $1, true)`, [role]);
    await c.query(stmt);
    return 'allowed';
  } catch (e) {
    return (e as Error).message;
  } finally {
    await c.query('rollback').catch(() => {});
    c.release();
  }
}

const APPEND_ONLY = [
  'audit_logs',
  'change_history',
  'credit_transactions',
  'pif_versions',
  'payments',
  'stripe_events',
];

describe('append-only records (SEC-L3)', () => {
  it('no API role holds TRUNCATE on any table', async () => {
    const rows = await sql(
      `select table_name, grantee from information_schema.role_table_grants
        where table_schema = 'public' and privilege_type = 'TRUNCATE' and grantee in ('anon', 'authenticated', 'service_role')`,
    );
    expect(rows).toEqual([]);
  });

  it('TRUNCATE is refused for the server and, by trigger, even for the table owner', async () => {
    // Make sure the tables are not empty, so a silent success would be visible.
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    for (const t of APPEND_ONLY) {
      expect(await attempt('service_role', `truncate public.${t} cascade`), t).toMatch(/permission denied/);
      expect(await attempt(null, `truncate public.${t} cascade`), t).toMatch(/IMMUTABLE: TRUNCATE/);
    }
  });

  it('a newly created table gives the API roles no TRUNCATE', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`create table public.s2_probe (id int)`);
      const r = await c.query(
        `select grantee from information_schema.role_table_grants
          where table_schema = 'public' and table_name = 's2_probe' and privilege_type = 'TRUNCATE'
            and grantee in ('anon', 'authenticated', 'service_role')`,
      );
      expect(r.rows).toEqual([]);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('the server cannot change or delete audit, history or ledger rows', async () => {
    for (const t of ['audit_logs', 'change_history', 'credit_transactions']) {
      expect(await attempt('service_role', `delete from public.${t}`), t).toMatch(/permission denied/);
      expect(await attempt('service_role', `update public.${t} set created_at = created_at`), t).toMatch(
        /permission denied/,
      );
    }
    expect(await attempt('service_role', `delete from public.pif_versions`)).toMatch(/permission denied/);
    // The ledger's row trigger still applies to the owner.
    expect(await attempt(null, `delete from public.credit_transactions`)).toMatch(/IMMUTABLE/);
  });

  it('the server can still append audit and ledger rows through the normal functions', async () => {
    const u = await createUser();
    const count = async (t: string) =>
      (await one<{ n: number }>(`select count(*)::int as n from public.${t} where organisation_id = $1`, [u.orgId])).n;
    const audit = await count('audit_logs');
    const ledger = await count('credit_transactions');
    await svc('request_data_export', [u.orgId, u.userId]);
    await buyPack(u.orgId, 'credits_1', 129);
    expect(await count('audit_logs')).toBeGreaterThan(audit);
    expect(await count('credit_transactions')).toBeGreaterThan(ledger);
  });
});

describe('one owner at least, under concurrency (SEC-L4)', () => {
  it('two owners demoting each other at the same time leave exactly one owner', async () => {
    for (let round = 0; round < 8; round++) {
      const a = await createUser();
      const b = await createUser();
      await addMember(a.orgId, b.userId, 'owner');
      const s1 = await pool.connect();
      const s2 = await pool.connect();
      try {
        await s1.query('begin');
        await s2.query('begin');
        // Each session demotes the other owner; the deferred check runs at commit.
        await s1.query(
          `update public.organisation_members set role = 'admin' where organisation_id = $1 and user_id = $2`,
          [a.orgId, b.userId],
        );
        await s2.query(
          `update public.organisation_members set role = 'admin' where organisation_id = $1 and user_id = $2`,
          [a.orgId, a.userId],
        );
        const results = await Promise.allSettled([s1.query('commit'), s2.query('commit')]);
        const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
        expect(failed, `round ${round}`).toHaveLength(1);
        expect(String(failed[0].reason)).toMatch(/LAST_OWNER/);
      } finally {
        await s1.query('rollback').catch(() => {});
        await s2.query('rollback').catch(() => {});
        s1.release();
        s2.release();
      }
      const owners = await one<{ n: number }>(
        `select count(*)::int as n from public.organisation_members where organisation_id = $1 and role = 'owner'`,
        [a.orgId],
      );
      expect(owners.n, `round ${round}`).toBe(1);
    }
  });

  it('two owners removing each other at the same time leave exactly one owner', async () => {
    const a = await createUser();
    const b = await createUser();
    await addMember(a.orgId, b.userId, 'owner');
    const s1 = await pool.connect();
    const s2 = await pool.connect();
    try {
      await s1.query('begin');
      await s2.query('begin');
      await s1.query(`delete from public.organisation_members where organisation_id = $1 and user_id = $2`, [
        a.orgId,
        b.userId,
      ]);
      await s2.query(`delete from public.organisation_members where organisation_id = $1 and user_id = $2`, [
        a.orgId,
        a.userId,
      ]);
      const results = await Promise.allSettled([s1.query('commit'), s2.query('commit')]);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    } finally {
      await s1.query('rollback').catch(() => {});
      await s2.query('rollback').catch(() => {});
      s1.release();
      s2.release();
    }
    const owners = await one<{ n: number }>(
      `select count(*)::int as n from public.organisation_members where organisation_id = $1 and role = 'owner'`,
      [a.orgId],
    );
    expect(owners.n).toBe(1);
  });
});

describe('function privileges in schema app (SEC-L5)', () => {
  it('no app function is executable by PUBLIC or anon', async () => {
    const rows = await sql<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app'
          and (p.proacl is null
               or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
               or has_function_privilege('anon', p.oid, 'execute'))`,
    );
    expect(rows).toEqual([]);
  });

  it('a newly created app function is not executable by PUBLIC, anon or authenticated', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`create function app.s2_probe() returns int language sql as 'select 1'`);
      const r = await c.query(
        `select has_function_privilege('anon', 'app.s2_probe()', 'execute') as anon,
                has_function_privilege('authenticated', 'app.s2_probe()', 'execute') as auth`,
      );
      expect(r.rows[0]).toEqual({ anon: false, auth: false });
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('foreign-key indexes (PERF-L1)', () => {
  it('every foreign key in schema public has an index whose leading columns are its columns', async () => {
    const rows = await sql(
      `select c.conrelid::regclass::text as tbl, c.conname
         from pg_constraint c join pg_namespace n on n.oid = c.connamespace
        where c.contype = 'f' and n.nspname = 'public'
          and not exists (
            select 1 from pg_index i
             where i.indrelid = c.conrelid
               and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
               and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey)`,
    );
    expect(rows).toEqual([]);
  });
});
