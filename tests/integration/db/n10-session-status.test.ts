/**
 * Batch 1 (migration 20261220003890): the application's platform-admin gate and the remaining N10
 * findings, against real Supabase Auth users, sessions and TOTP factors through PostgREST.
 *   L-1  public.platform_admin_session_status() and lib/auth/admin.ts: allowed only for a listed
 *        administrator whose live aal2 session uses the pinned factor; read-only, no audit row.
 *   M-1  service_role cannot write public tables directly.
 *   M-2  audit rows cannot be inserted directly by the API roles or deleted by anyone; legitimate
 *        audited operations still write them.
 *   M-3  service_role cannot execute app.is_platform_admin.
 *
 * Signs in 6 times (GoTrue's local limit is 30 per 5 minutes per address; each user is new).
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformAdminDecision } from '@/lib/auth/admin';
import { one, pool } from './helpers';
import {
  WRAPPER_ARGS,
  anonKey,
  claimsOf,
  codeOf,
  enrolVerify,
  grant,
  newUser,
  pinnedAdmin,
  privilegedCalls,
  rpcRaw,
  serviceKey,
  sessionRow,
  signIn,
  token,
} from './n10-support';

const STATUS = 'platform_admin_session_status';

async function auditCount(userId: string) {
  return Number(
    (await one<{ n: string }>(`select count(*) as n from public.audit_logs where actor_user_id = $1`, [userId])).n,
  );
}

/** Runs `sqlText` as `role` in a rolled-back transaction; returns the error code, or null. */
async function attempt(role: string, sqlText: string, args: unknown[] = []) {
  const c: PoolClient = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role })]);
    await c.query(sqlText, args);
    return null;
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message };
  } finally {
    await c.query('rollback').catch(() => undefined);
    c.release();
  }
}

let A: Awaited<ReturnType<typeof pinnedAdmin>>;
let tA: string;

beforeAll(async () => {
  A = await pinnedAdmin('status'); // sign-in 1
  tA = await token(A.c);
}, 60_000);

afterAll(async () => {
  await pool.end();
});

describe('L-1: platform_admin_session_status and the page gate', () => {
  it('allows a pinned administrator at aal2 with the pinned factor, and writes no audit row', async () => {
    expect(claimsOf(tA).aal).toBe('aal2');
    const before = await auditCount(A.id);
    const r = await rpcRaw(STATUS, {}, tA);
    expect(r).toEqual({ status: 200, body: true });
    expect(await platformAdminDecision(A.c)).toEqual({ allowed: true, userId: A.id });
    expect(await auditCount(A.id)).toBe(before);
    expect(await privilegedCalls(A.id)).toEqual([]);
  });

  it('refuses a session whose current factor is not the pinned one', async () => {
    const other = await pinnedAdmin('status-2nd'); // sign-in 2
    const f2 = await enrolVerify(other.c); // the session moves to the second, unpinned factor
    const t2 = await token(other.c);
    expect((await sessionRow(claimsOf(t2).session_id))?.factor_id).toBe(f2.factorId);
    expect(await rpcRaw(STATUS, {}, t2)).toEqual({ status: 200, body: false });
    expect(await platformAdminDecision(other.c)).toEqual({ allowed: false, reason: 'not_admin' });
  });

  it('refuses a listed administrator with no pinned factor', async () => {
    const u = await newUser('status-unpinned');
    await grant(u.id);
    const c = await signIn(u.email); // sign-in 3
    await enrolVerify(c);
    const t = await token(c);
    expect(claimsOf(t).aal).toBe('aal2');
    expect(await rpcRaw(STATUS, {}, t)).toEqual({ status: 200, body: false });
    expect(await platformAdminDecision(c)).toEqual({ allowed: false, reason: 'not_admin' });
  });

  it('refuses a pinned administrator in a password-only (aal1) session', async () => {
    const c = await signIn(A.email); // sign-in 4
    const t = await token(c);
    expect(claimsOf(t).aal).toBe('aal1');
    expect(await rpcRaw(STATUS, {}, t)).toEqual({ status: 200, body: false });
    expect(await platformAdminDecision(c)).toEqual({ allowed: false, reason: 'mfa_required' });
  });

  it('refuses a non-administrator at aal2', async () => {
    const u = await newUser('status-nonadmin');
    const c = await signIn(u.email); // sign-in 5
    await enrolVerify(c);
    const t = await token(c);
    expect(claimsOf(t).aal).toBe('aal2');
    expect(await rpcRaw(STATUS, {}, t)).toEqual({ status: 200, body: false });
    expect(await platformAdminDecision(c)).toEqual({ allowed: false, reason: 'not_admin' });
  });

  it('refuses a still-valid token after its session was revoked', async () => {
    const v = await pinnedAdmin('status-revoked'); // sign-in 6
    const t = await token(v.c);
    expect(await rpcRaw(STATUS, {}, t)).toEqual({ status: 200, body: true });
    await v.c.auth.signOut({ scope: 'global' });
    expect(await sessionRow(claimsOf(t).session_id)).toBeUndefined();
    expect(await rpcRaw(STATUS, {}, t)).toEqual({ status: 200, body: false });
  });

  it('is not executable by anon or service_role and takes no argument', async () => {
    const anon = await rpcRaw(STATUS, {}, anonKey);
    expect(anon.status).not.toBe(200);
    const svc = await rpcRaw(STATUS, {}, serviceKey, serviceKey);
    expect(svc.status).not.toBe(200);
    expect(codeOf(svc)).toBe('42501');
    // A caller-supplied identity is not accepted (no such signature).
    const withArg = await rpcRaw(STATUS, { p_admin: A.id }, tA);
    expect(withArg.status).not.toBe(200);
    expect(
      await one(
        `select pronargs, prosecdef, provolatile from pg_proc where oid = 'public.platform_admin_session_status()'::regprocedure`,
      ),
    ).toEqual({ pronargs: 0, prosecdef: true, provolatile: 'v' });
  });
});

describe('M-1, M-2, M-3: service_role and audit integrity', () => {
  it('M-2: service_role and authenticated cannot insert audit or history rows directly', async () => {
    for (const role of ['service_role', 'authenticated', 'anon']) {
      const ins = await attempt(
        role,
        `insert into public.audit_logs (actor_type, action) values ('system', 'forged.audit_row')`,
      );
      expect(ins?.code, role).toBe('42501');
      const hist = await attempt(
        role,
        `insert into public.change_history (organisation_id, table_name, row_id, operation) values ($1, 'audit_logs', gen_random_uuid(), 'update')`,
        [randomUUID()],
      );
      expect(hist?.code, role).toBe('42501');
    }
  });

  it('M-2: audit rows cannot be deleted by the API roles or by the table owner', async () => {
    // A row of its own, written by the table owner (the API roles cannot insert).
    const row = await one<{ id: string }>(
      `insert into public.audit_logs (actor_type, action) values ('system', 'm3890.delete_probe') returning id`,
    );
    for (const role of ['service_role', 'authenticated', 'anon']) {
      const del = await attempt(role, `delete from public.audit_logs where id = $1`, [row.id]);
      expect(del?.code, role).toBe('42501');
    }
    const c = await pool.connect();
    try {
      await c.query('begin');
      const e = (await c.query(`delete from public.audit_logs where id = $1`, [row.id]).catch((x) => x)) as {
        code?: string;
        message?: string;
      };
      expect(e.code).toBe('P0001');
      expect(e.message).toMatch(/IMMUTABLE: DELETE on public\.audit_logs/);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('M-2: a legitimate audited operation still writes its audit row', async () => {
    const before = (await privilegedCalls(A.id)).length;
    const r = await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), tA);
    expect(r.status).toBe(200);
    expect((await privilegedCalls(A.id)).length).toBe(before + 1);
  });

  it('M-1: service_role cannot insert, update or delete public tables; it reads only what is granted', async () => {
    const org = await one<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [A.id],
    );
    const writes = [
      `insert into public.subscription_allowances (organisation_id) values ('${org.organisation_id}')`,
      `update public.credit_balances set purchased_available = purchased_available + 100 where organisation_id = '${org.organisation_id}'`,
      `delete from public.organisation_members where organisation_id = '${org.organisation_id}'`,
      `update public.platform_admins set totp_factor_id = null where user_id = '${A.id}'`,
      `insert into public.payments (organisation_id) values ('${org.organisation_id}')`,
    ];
    for (const w of writes) expect((await attempt('service_role', w))?.code, w).toBe('42501');
    expect(await attempt('service_role', `select 1 from public.credit_balances limit 1`)).toBeNull();
    // Closed since migration 20261224003925.
    expect((await attempt('service_role', `select 1 from public.credit_grants limit 1`))?.code).toBe('42501');
    // Through the API as well.
    const res = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/credit_balances?organisation_id=eq.${org.organisation_id}`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ purchased_available: 1000 }),
      },
    );
    expect(res.status).toBe(403);
  });

  it('M-3: service_role cannot execute app.is_platform_admin', async () => {
    const e = await attempt('service_role', `select app.is_platform_admin($1)`, [A.id]);
    expect(e?.code).toBe('42501');
  });
});
