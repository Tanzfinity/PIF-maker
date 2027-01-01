/**
 * N10-1 (migration 20261219003880) — effective privileges (S0-1), the migration's post-condition
 * block, the catalogue rules of S0-6 and the guarded rollbacks. Database owner only; no Auth calls.
 * Specification §6: SEC-ACL1, SEC-ACL2, SEC-D3 to SEC-D5, REG-3.
 */
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createUser, pool, sql } from './helpers';

const MIGRATION = readFileSync('supabase/migrations/20261219003880_platform_admin_identity.sql', 'utf8');
const ROLLBACK = readFileSync('supabase/rollback/20261219003880_platform_admin_identity.down.sql', 'utf8');
const ROLLBACK_2700 = readFileSync('supabase/rollback/20261216002700_lock_order.down.sql', 'utf8');
// Batch 1: 3890 builds on 3880. Tests of the 3880 state roll 3890 back first, inside their transaction.
const ROLLBACK_3890 = readFileSync('supabase/rollback/20261220003890_service_role_least_privilege.down.sql', 'utf8');
// 3970 adds four customer functions that the allow-lists of 3880 and 3890 predate.
const ROLLBACK_3970 = readFileSync('supabase/rollback/20270101003970_invitation_session_wrappers.down.sql', 'utf8');
const undo3970 = async (c: PoolClient) => {
  await c.query(`select set_config('pif.allow_pre_3970_rollback', 'development', true)`);
  expect(await errorIn(c, ROLLBACK_3970)).toBeNull();
};
const undo3890 = async (c: PoolClient) => {
  await c.query(`select set_config('pif.allow_pre_3890_rollback', 'development', true)`);
  expect(await errorIn(c, ROLLBACK_3890)).toBeNull();
};

const WRAPPERS = [
  'public.admin_adjust_credits(uuid, integer, text, text)',
  'public.cancel_job(uuid, text)',
  'public.requeue_job(uuid, text)',
  'public.resolve_subscription_change(uuid, text, text)',
  'public.resolve_stalled_plan_change(uuid, text)',
];
const INTERNAL = [
  'app.admin_adjust_credits_impl(uuid, uuid, integer, text, text)',
  'app.cancel_job_impl(uuid, uuid, text)',
  'app.requeue_job_gate_impl(uuid, uuid, text)',
  'app.requeue_job_impl(uuid, uuid, text)',
  'app.resolve_subscription_change_impl(uuid, uuid, text, text)',
  'app.resolve_stalled_plan_change_impl(uuid, uuid, text)',
  'app.sha256_hex(uuid)',
  'app.platform_admin_pin_check()',
  'app.platform_admin_history()',
  'app.platform_admin_reason(text)',
  'app.grant_platform_admin(uuid, text, uuid)',
  'app.revoke_platform_admin(uuid, text)',
  'app.unpin_platform_admin_factor(uuid, text)',
  'app.pin_platform_admin_factor(uuid, uuid, text)',
  'app.require_platform_admin_session(interval)',
  'app.record_privileged_call(uuid, text, uuid, jsonb)',
];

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

describe('SEC-ACL1: effective privileges after migration 3880', () => {
  it('the five wrappers: authenticated only; no PUBLIC, anon or service_role', async () => {
    const rows = await sql<{ sig: string; anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(
      `select s as sig, has_function_privilege('anon', s::regprocedure, 'execute') as anon,
              has_function_privilege('authenticated', s::regprocedure, 'execute') as auth,
              has_function_privilege('service_role', s::regprocedure, 'execute') as svc,
              exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = s::regprocedure and a.grantee = 0) as pub
         from unnest($1::text[]) s`,
      [WRAPPERS],
    );
    for (const r of rows) expect(r, r.sig).toEqual({ sig: r.sig, anon: false, auth: true, svc: false, pub: false });
  });

  it('SEC-D3: no API role executes an _impl, the helper, or an owner, audit or trigger function', async () => {
    const rows = await sql<{ sig: string; anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(
      `select s as sig, has_function_privilege('anon', s::regprocedure, 'execute') as anon,
              has_function_privilege('authenticated', s::regprocedure, 'execute') as auth,
              has_function_privilege('service_role', s::regprocedure, 'execute') as svc,
              exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       where p.oid = s::regprocedure and a.grantee = 0) as pub
         from unnest($1::text[]) s`,
      [INTERNAL],
    );
    expect(rows).toHaveLength(INTERNAL.length);
    for (const r of rows) expect(r, r.sig).toEqual({ sig: r.sig, anon: false, auth: false, svc: false, pub: false });
  });

  it('tables: the history is closed to every API role; the registry is SELECT-only for service_role (OQ-3)', async () => {
    const privs = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
    const rows = await sql<{ t: string; role: string; priv: string; has: boolean }>(
      `select t, r as role, p as priv, has_table_privilege(r, t, p) as has
         from unnest(array['public.platform_admins', 'public.platform_admin_changes']) t,
              unnest(array['anon', 'authenticated', 'service_role']) r, unnest($1::text[]) p`,
      [privs],
    );
    const granted = rows.filter((r) => r.has).map((r) => `${r.t} ${r.role} ${r.priv}`);
    expect(granted).toEqual(['public.platform_admins service_role SELECT']);
    // Column privileges cannot reopen a write either.
    const cols = await sql(
      `select c.column_name, r from information_schema.columns c, unnest(array['anon','authenticated','service_role']) r
        where c.table_schema = 'public' and c.table_name in ('platform_admins', 'platform_admin_changes')
          and (has_column_privilege(r, format('public.%I', c.table_name), c.column_name, 'INSERT')
               or has_column_privilege(r, format('public.%I', c.table_name), c.column_name, 'UPDATE'))`,
    );
    expect(cols).toEqual([]);
  });
});

describe('SEC-D4 / SEC-D5: catalogue rules', () => {
  it('in public and app, anon and authenticated may execute only the five wrappers, the 3890 session check, the four 3970 invitation functions and the four RLS helpers', async () => {
    const rows = await sql<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p
        where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
          and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
        order by 1`,
    );
    expect(rows.map((r) => r.sig).sort()).toEqual(
      [
        'admin_adjust_credits(uuid,integer,text,text)',
        'app.ai_section_field_allowed(smallint,text)',
        'app.has_org_role(uuid,member_role)',
        'app.now()',
        'app.shares_org_with(uuid)',
        'cancel_job(uuid,text)',
        'invitation_state(text)',
        'invite_member(uuid,text,member_role,text,integer)',
        'join_organisation(text)',
        'platform_admin_session_status()',
        'requeue_job(uuid,text)',
        'resolve_stalled_plan_change(uuid,text)',
        'resolve_subscription_change(uuid,text,text)',
        'withdraw_invitation(uuid,uuid)',
      ].sort(),
    );
  });

  it('no function an API role can execute (anon, authenticated or service_role) sets request.* settings', async () => {
    const rows = await sql(
      `select p.oid::regprocedure::text as sig from pg_proc p
        where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace)
          and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')
               or has_function_privilege('service_role', p.oid, 'execute'))
          and p.prosrc ~* 'set_config\\s*\\(\\s*''request\\.'`,
    );
    expect(rows).toEqual([]);
  });

  it("every new function has search_path ''; the wrappers, helper, audit and trigger functions are SECURITY DEFINER", async () => {
    const all = [...WRAPPERS, ...INTERNAL.slice(6)];
    const rows = await sql<{ sig: string; definer: boolean; cfg: string[] | null }>(
      `select s as sig, p.prosecdef as definer, p.proconfig as cfg
         from unnest($1::text[]) s join pg_proc p on p.oid = s::regprocedure`,
      [all],
    );
    expect(rows).toHaveLength(all.length);
    for (const r of rows) expect(r.cfg, r.sig).toContain('search_path=""');
    for (const r of rows.filter((x) => !['app.sha256_hex(uuid)', 'app.platform_admin_reason(text)'].includes(x.sig)))
      expect(r.definer, r.sig).toBe(true);
  });

  it('SEC-D6 / S0-8 (static): the helper uses now() and never current_user or app.now()', async () => {
    const src = (
      await sql<{ s: string }>(
        `select prosrc as s from pg_proc where oid = 'app.require_platform_admin_session(interval)'::regprocedure`,
      )
    )[0].s;
    // Code only: line comments may name what the helper must not use.
    const code = src.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/current_user|app\.now\(\)|clock_override/);
    expect(src).toMatch(/for share/);
    expect(src).not.toMatch(/for key share/i);
  });
});

describe('SEC-ACL2: the migration post-condition block', () => {
  const block = MIGRATION.slice(MIGRATION.lastIndexOf('\ndo $$'), MIGRATION.lastIndexOf('end $$;') + 'end $$;'.length);

  it('passes on the migrated database and fails after a deliberately wrong grant', async () => {
    expect(block).toMatch(/N10_POSTCONDITION/);
    await inTx(async (c) => {
      // The block compares the moved bodies with the hashes recorded before the move.
      const defs = await c.query(
        `select jsonb_object_agg(s, md5(p.prosrc)) as j from unnest(array[
           'app.admin_adjust_credits_impl(uuid, uuid, integer, text, text)', 'app.cancel_job_impl(uuid, uuid, text)',
           'app.requeue_job_gate_impl(uuid, uuid, text)', 'app.requeue_job_impl(uuid, uuid, text)',
           'app.resolve_subscription_change_impl(uuid, uuid, text, text)', 'app.resolve_stalled_plan_change_impl(uuid, uuid, text)',
           'app.is_platform_admin(uuid)']) s join pg_proc p on p.oid = s::regprocedure`,
      );
      await c.query(`select set_config('pif.m3880_defs', $1, true)`, [JSON.stringify(defs.rows[0].j)]);
      await undo3970(c);
      // 3880's block describes the 3880 state: 3890 adds one API function its allow-list predates.
      expect(await errorIn(c, block)).toMatch(
        /unexpected API-executable function (public\.)?platform_admin_session_status\(\)/,
      );
      await undo3890(c);
      expect(await errorIn(c, block)).toBeNull();
      for (const wrong of [
        `grant execute on function app.cancel_job_impl(uuid, uuid, text) to service_role`,
        `grant execute on function public.cancel_job(uuid, text) to service_role`,
        `grant insert on public.platform_admins to service_role`,
        `grant select on public.platform_admin_changes to authenticated`,
        `grant execute on function app.require_platform_admin_session(interval) to authenticated`,
      ]) {
        await c.query('savepoint w');
        await c.query(wrong);
        expect(await errorIn(c, block), wrong).toMatch(/N10_POSTCONDITION/);
        await c.query('rollback to savepoint w');
      }
    });
  });
});

describe('REG-3: guarded rollbacks', () => {
  it('the 3880 rollback refuses while N10 data exists; with the development acknowledgement it leaves no p_admin or service_role path', async () => {
    await inTx(async (c) => {
      const u = await createUser('N10 rollback guard');
      await c.query(`select app.grant_platform_admin($1, 'N10 rollback guard')`, [u.userId]);
      await c.query(`select set_config('pif.n10_rollback_ack', 'development-discard', true)`);
      // Batch 1 guard: refused while 3890 is applied, even with the 3880 acknowledgement.
      expect(await errorIn(c, ROLLBACK)).toMatch(/N10_ROLLBACK_REFUSED: migration 20261220003890 is applied/);
      await undo3890(c);
      await c.query(`select set_config('pif.n10_rollback_ack', '', true)`);
      expect(await errorIn(c, ROLLBACK)).toMatch(/N10_ROLLBACK_REFUSED/);
      await c.query(`select set_config('pif.n10_rollback_ack', 'development-discard', true)`);
      expect(await errorIn(c, ROLLBACK)).toBeNull();
      const left = await c.query(
        `select p.oid::regprocedure::text as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('admin_adjust_credits', 'cancel_job', 'requeue_job', 'resolve_subscription_change', 'resolve_stalled_plan_change')`,
      );
      expect(left.rows).toEqual([]);
      const svc = await c.query(
        `select count(*)::int as n from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname like '%\\_impl'
          and has_function_privilege('service_role', p.oid, 'execute')`,
      );
      expect(svc.rows[0].n).toBe(0);
      expect((await c.query(`select to_regclass('public.platform_admin_changes') as t`)).rows[0].t).toBeNull();
    });
    // The transaction was rolled back: N10 is still in place.
    expect((await sql(`select to_regclass('public.platform_admin_changes') as t`))[0].t).toBe('platform_admin_changes');
  });

  it('the 2700 rollback refuses on an N10 database without its development acknowledgement', async () => {
    await inTx(async (c) => {
      expect(await errorIn(c, ROLLBACK_2700)).toMatch(/N10_GUARD/);
    });
  });
});
