/**
 * Migration 20261220003890 (Batch 1): its postcondition block on the migrated database, its failure
 * after deliberately wrong changes (M-1, M-2, M-3, L-1 and the M-3 regression guard), and the guarded
 * development rollback, which restores exactly the recorded pre-3890 privileges. Every change runs
 * in a transaction that is rolled back.
 */
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './helpers';

const MIGRATION = readFileSync('supabase/migrations/20261220003890_service_role_least_privilege.sql', 'utf8');
const ROLLBACK = readFileSync('supabase/rollback/20261220003890_service_role_least_privilege.down.sql', 'utf8');
// 3970 adds four customer functions that 3890's allow-list predates: roll it back first, inside the transaction.
const ROLLBACK_3970 = readFileSync('supabase/rollback/20270101003970_invitation_session_wrappers.down.sql', 'utf8');
const block = MIGRATION.slice(MIGRATION.lastIndexOf('\ndo $$'), MIGRATION.lastIndexOf('end $$;') + 'end $$;'.length);

afterAll(async () => {
  await pool.end();
});

async function inTx<T>(fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    return await fn(c);
  } finally {
    await c.query('rollback').catch(() => undefined);
    c.release();
  }
}
const errorIn = async (c: PoolClient, text: string) => {
  await c.query('savepoint s');
  try {
    await c.query(text);
    await c.query('release savepoint s');
    return null;
  } catch (e) {
    await c.query('rollback to savepoint s');
    return (e as Error).message;
  }
};
const undo3970 = async (c: PoolClient) => {
  await c.query(`select set_config('pif.allow_pre_3970_rollback', 'development', true)`);
  expect(await errorIn(c, ROLLBACK_3970)).toBeNull();
};
/** The block compares SELECT privileges with the set recorded before the revokes. */
const recordSelect = (c: PoolClient) =>
  c.query(
    `select set_config('pif.m3890_select_before', coalesce((
       select string_agg(c.relname, ',' order by c.relname) from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_table_privilege('service_role', c.oid, 'SELECT')), ''), true)`,
  );
/**
 * service_role's table, column, default (postgres) and is_platform_admin privileges, keyed as the
 * snapshot rows are (kind|object|column|privilege|grantable), for exact comparison.
 */
const SERVICE_STATE = `
  select coalesce(jsonb_agg(x order by x), '[]') as s from (
    select concat_ws('|', 'table', c.relname, '', a.privilege_type, a.is_grantable) as x
      from pg_class c cross join lateral aclexplode(c.relacl) a
     where c.relnamespace = 'public'::regnamespace and a.grantee = 'service_role'::regrole
    union all
    select concat_ws('|', 'column', c.relname, att.attname, a.privilege_type, a.is_grantable)
      from pg_class c join pg_attribute att on att.attrelid = c.oid and att.attnum > 0
      cross join lateral aclexplode(att.attacl) a
     where c.relnamespace = 'public'::regnamespace and a.grantee = 'service_role'::regrole
    union all
    select concat_ws('|', case when d.defaclobjtype = 'r' then 'default' else 'default-' || d.defaclobjtype::text end,
                     case when d.defaclnamespace = 0 then '' else d.defaclnamespace::regnamespace::text end,
                     '', a.privilege_type, a.is_grantable)
      from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and a.grantee = 'service_role'::regrole
    union all
    select concat_ws('|', 'execute', 'app.is_platform_admin(uuid)', '', a.privilege_type, a.is_grantable)
      from pg_proc p cross join lateral aclexplode(p.proacl) a
     where p.oid = 'app.is_platform_admin(uuid)'::regprocedure and a.grantee = 'service_role'::regrole
  ) q`;

describe('migration 3890 postcondition block', () => {
  it('passes on the migrated database', async () => {
    expect(block).toMatch(/M3890_POSTCONDITION/);
    await inTx(async (c) => {
      await recordSelect(c);
      // The allow-list still notices any function it does not know, including those of 3970.
      expect(await errorIn(c, block)).toMatch(/unexpected API-executable function/);
      await undo3970(c);
      expect(await errorIn(c, block)).toBeNull();
    });
  });

  it('fails after each deliberately wrong change', async () => {
    const wrongs: [string, RegExp][] = [
      [`grant insert on public.payments to service_role`, /keeps write access to public\.payments/],
      [`grant update (purchased_available) on public.credit_balances to service_role`, /keeps write access/],
      [`grant delete on public.audit_logs to service_role`, /keeps write access to public\.audit_logs/],
      [
        `alter default privileges for role postgres in schema public grant insert on tables to service_role`,
        /default privilege still gives service_role/,
      ],
      [`revoke select on public.credit_balances from service_role`, /SELECT privileges changed/],
      [`drop trigger audit_logs_no_delete on public.audit_logs`, /audit_logs delete trigger missing/],
      [`grant execute on function app.is_platform_admin(uuid) to service_role`, /execute app\.is_platform_admin/],
      [`grant execute on function public.platform_admin_session_status() to anon`, /platform_admin_session_status/],
      [
        `grant execute on function app.require_platform_admin_session(interval) to authenticated`,
        /unexpected API-executable/,
      ],
      [
        `create function public.m3890_probe_admin(p_admin_id uuid) returns void language sql as 'select null';
         grant execute on function public.m3890_probe_admin(uuid) to service_role`,
        /takes an administrator identity/,
      ],
      [
        `create function app.m3890_probe_check(p uuid) returns boolean language sql as 'select app.is_platform_admin(p)';
         grant execute on function app.m3890_probe_check(uuid) to service_role`,
        /takes an administrator identity or calls is_platform_admin/,
      ],
    ];
    await inTx(async (c) => {
      await recordSelect(c);
      await undo3970(c);
      for (const [wrong, why] of wrongs) {
        await c.query('savepoint w');
        await c.query(wrong);
        expect(await errorIn(c, block), wrong).toMatch(why);
        await c.query('rollback to savepoint w');
      }
      // A customer-actor argument is not flagged.
      await c.query(`create function public.m3890_probe_actor(p_actor uuid) returns void language sql as 'select null';
         grant execute on function public.m3890_probe_actor(uuid) to service_role`);
      expect(await errorIn(c, block)).toBeNull();
    });
  });
});

describe('migration 3890 guarded rollback', () => {
  it('refuses without the development acknowledgement', async () => {
    await inTx(async (c) => {
      expect(await errorIn(c, ROLLBACK)).toMatch(/M3890_ROLLBACK_REFUSED/);
    });
  });

  it('restores the recorded pre-3890 privileges exactly, and the migration applies again on top', async () => {
    await inTx(async (c) => {
      await undo3970(c);
      const recorded = (
        await c.query(
          `select concat_ws('|', kind, object, column_name, privilege, grantable) as k
             from app.m3890_service_role_grants order by 1`,
        )
      ).rows.map((r: { k: string }) => r.k);
      // The snapshot holds what was removed: table writes and the is_platform_admin EXECUTE at least.
      expect(recorded.some((k) => /^table\|[^|]+\|\|INSERT\|/.test(k))).toBe(true);
      expect(recorded.some((k) => k.startsWith('execute|'))).toBe(true);
      // After 3890 none of the recorded privileges is held.
      const after3890 = (await c.query(SERVICE_STATE)).rows[0].s as string[];
      for (const k of recorded) expect(after3890, k).not.toContain(k);

      await c.query(`select set_config('pif.allow_pre_3890_rollback', 'development', true)`);
      expect(await errorIn(c, ROLLBACK)).toBeNull();
      const restored = (await c.query(SERVICE_STATE)).rows[0].s as string[];
      // Exact: restored = after-3890 state plus exactly the recorded entries (grant options included).
      expect(after3890.filter((x) => !restored.includes(x))).toEqual([]);
      expect(restored.filter((x) => !after3890.includes(x)).sort()).toEqual([...recorded].sort());
      expect((await c.query(`select to_regclass('app.m3890_service_role_grants') as t`)).rows[0].t).toBeNull();
      expect(
        (await c.query(`select to_regprocedure('public.platform_admin_session_status()') as f`)).rows[0].f,
      ).toBeNull();
      expect(
        (await c.query(`select count(*)::int as n from pg_trigger where tgname = 'audit_logs_no_delete'`)).rows[0].n,
      ).toBe(0);

      // Forward again: the migration re-applies cleanly and its postcondition passes.
      expect(await errorIn(c, MIGRATION)).toBeNull();
      expect((await c.query(SERVICE_STATE)).rows[0].s).toEqual(after3890);
    });
    expect((await pool.query(`select to_regclass('app.m3890_service_role_grants') as t`)).rows[0].t).not.toBeNull();
  });
});

describe('service_role residual privileges after 3890 (inventory, review item 4)', () => {
  // Records what migration 3890 deliberately does NOT change, so CI shows the effective state. It
  // asserts only what 3890 guarantees; the rest is printed under [3890-residual] for review.
  it('records the remaining service_role privileges and asserts none is a public table write', async () => {
    const q = async (text: string) => (await pool.query(text)).rows;
    const inventory = {
      role: await q(`select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit
                       from pg_roles where rolname = 'service_role'`),
      memberOf: await q(`select r.rolname from pg_auth_members m join pg_roles r on r.oid = m.roleid
                          where m.member = 'service_role'::regrole order by 1`),
      publicTableNonSelect: await q(
        `select a.privilege_type, count(*)::int as tables from pg_class c cross join lateral aclexplode(c.relacl) a
          where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
            and a.grantee = 'service_role'::regrole
            and a.privilege_type <> 'SELECT' group by 1 order by 1`,
      ),
      publicSequences: await q(
        `select a.privilege_type, count(*)::int as sequences from pg_class c cross join lateral aclexplode(c.relacl) a
          where c.relnamespace = 'public'::regnamespace and c.relkind = 'S' and a.grantee = 'service_role'::regrole
          group by 1 order by 1`,
      ),
      schemas: await q(
        `select n.nspname, has_schema_privilege('service_role', n.oid, 'USAGE') as usage,
                has_schema_privilege('service_role', n.oid, 'CREATE') as create
           from pg_namespace n where n.nspname in ('public', 'app', 'auth', 'storage', 'extensions', 'graphql_public')
          order by 1`,
      ),
      defaultAclsGrantingServiceRole: await q(
        `select d.defaclrole::regrole::text as for_role,
                case when d.defaclnamespace = 0 then '(global)' else d.defaclnamespace::regnamespace::text end as schema,
                d.defaclobjtype as objtype, string_agg(a.privilege_type, ',' order by a.privilege_type) as privileges
           from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
          where a.grantee = 'service_role'::regrole group by 1, 2, 3 order by 1, 2, 3`,
      ),
      storageObjects: await q(
        `select p as privilege from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
          where has_table_privilege('service_role', 'storage.objects', p)`,
      ),
      // TRIGGER on a table is usable only with EXECUTE on a trigger function.
      executableTriggerFunctions: await q(
        `select p.oid::regprocedure::text as sig from pg_proc p
          where p.prorettype = 'trigger'::regtype and has_function_privilege('service_role', p.oid, 'execute')
            and p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) order by 1`,
      ),
      executableFunctions: await q(
        `select n.nspname, count(*)::int as functions from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'app') and has_function_privilege('service_role', p.oid, 'execute')
          group by 1 order by 1`,
      ),
    };
    console.log(`[3890-residual] ${JSON.stringify(inventory)}`);
    // Guaranteed by 3890 (and 2200 for TRUNCATE): no write privilege on public tables.
    for (const r of inventory.publicTableNonSelect as { privilege_type: string }[])
      expect(['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']).not.toContain(r.privilege_type);
    for (const d of inventory.defaultAclsGrantingServiceRole as {
      for_role: string;
      schema: string;
      objtype: string;
      privileges: string;
    }[])
      if (d.for_role === 'postgres' && d.objtype === 'r' && ['public', '(global)'].includes(d.schema))
        expect(d.privileges.split(',')).not.toEqual(expect.arrayContaining(['INSERT']));
  });
});
