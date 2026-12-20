/**
 * N10-1 (migration 20261219003880) — the five administrator operations take the administrator from
 * the live Auth session: real Supabase Auth users, sessions and TOTP factors, calls through PostgREST.
 * Specification: docs/reviews/n10-1-platform-admin-identity-specification.md §6 (acceptance matrix).
 *
 * GoTrue limits sign-ins to 30 per 5 minutes per address in the local configuration: this file signs
 * in 9 times in total.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformAdminDecision } from '@/lib/auth/admin';
import { AdminForbiddenError, adminAdjustCredits, cancelJob, requeueJob } from '@/lib/admin/rpc';
import {
  addMonths,
  balance,
  createUser,
  errorOf,
  one,
  payInvoice,
  pool,
  setClock,
  sql,
  subscribe,
  svc,
} from './helpers';
import {
  PASSWORD,
  WRAPPERS,
  WRAPPER_ARGS,
  anonClient,
  anonKey,
  claimsOf,
  codeOf,
  enrolVerify,
  grant,
  history,
  newUser,
  orgOf,
  pin,
  pinnedAdmin,
  privilegedCalls,
  reverify,
  rpcRaw,
  service,
  serviceKey,
  sessionRow,
  signIn,
  token,
} from './n10-support';

const FORBIDDEN = { status: 403, code: '42501' };
const refused = (r: { status: number; body: unknown }) => ({ status: r.status, code: codeOf(r) });

/** Runs `fn` in a transaction that impersonates a PostgREST request (role setting + claims). */
async function asRequest<T>(role: string, claims: Record<string, unknown>, fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', $1, true)`, [role]);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    return await fn(c);
  } finally {
    await c.query('rollback').catch(() => undefined);
    c.release();
  }
}
const sqlError = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message };
  }
};

async function queuedJob(orgId: string | null = null) {
  return (
    await one<{ id: string }>(
      `insert into public.jobs (kind, organisation_id, payload, idempotency_key, run_after)
       values ('noop', $1, '{}', $2, now() + interval '1 day') returning id`,
      [orgId, `n10_${randomUUID()}`],
    )
  ).id;
}

/** A Stage 7.4a anchor change (subscription_changes row), as in rls.test.ts. */
async function pendingChange() {
  const u = await createUser('N10 change fixture');
  const anchor = new Date(Date.now() - 3_600_000).toISOString();
  await svc('sync_stripe_prices', [
    JSON.stringify([
      {
        key: 'plan_monthly',
        stripe_price_id: 'price_tplanmonthly',
        amount_minor: 200,
        currency: 'gbp',
        interval: 'month',
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      },
    ]),
  ]);
  const subId = `sub_${randomUUID()}`;
  const end = addMonths(anchor, 1);
  const observe = (a: string) =>
    svc('observe_subscription', [
      u.orgId,
      subId,
      'price_tplanmonthly',
      'plan_monthly',
      'active',
      a,
      anchor,
      end,
      false,
      null,
      'webhook',
      null,
    ]);
  await observe(anchor);
  await payInvoice(u.orgId, subId, anchor, end, 200);
  await observe(new Date(Date.now() - 1_800_000).toISOString());
  return (await one<{ id: string }>(`select id from public.subscription_changes where organisation_id = $1`, [u.orgId]))
    .id;
}

/** A stalled plan change request on a fresh subscription (owner-seeded; no pending subscription change). */
async function stalledRequest() {
  const u = await createUser('N10 stalled fixture');
  const anchor = new Date(Date.now() - 3_600_000).toISOString();
  const s = await subscribe(u.orgId, 'plan_monthly', anchor);
  const effective = new Date(Date.now() + 86_400_000).toISOString();
  return (
    await one<{ id: string }>(
      `insert into public.plan_change_requests (organisation_id, subscription_id, stripe_subscription_id, from_product_id,
         to_product_id, from_stripe_price_id, to_stripe_price_id, from_interval, to_interval, from_credits, to_credits,
         expected_fields, effective_at, expected_anchor, cutoff_at, status, status_reason, requested_by, idempotency_key)
       select s.organisation_id, s.id, s.stripe_subscription_id, s.credit_product_id, p.id, 'price_n10_from', 'price_n10_to',
              'month', 'month', 5, 5, '{product}', $3::timestamptz, $3::timestamptz, $3::timestamptz - interval '1 hour',
              'stalled', 'not_applied_by_stripe', $2, gen_random_uuid()
         from public.subscriptions s, public.credit_products p
        where s.stripe_subscription_id = $1 and p.key = 'plan_starter'
       returning id`,
      [s.subId, u.userId, effective],
    )
  ).id;
}

let A: Awaited<ReturnType<typeof pinnedAdmin>>;
let tA: string; // A's aal2 token on the pinned factor
let N: { id: string; email: string; t: string };
let victimOrg: string;

beforeAll(async () => {
  A = await pinnedAdmin('a');
  tA = await token(A.c);
  const n = await newUser('nonadmin');
  const nc = await signIn(n.email);
  await enrolVerify(nc);
  N = { ...n, t: await token(nc) };
  victimOrg = await orgOf(N.id);
}, 60_000);

afterAll(async () => {
  await setClock(null);
  await pool.end();
});

describe('SEC-I: identity comes from the live session, never from the caller', () => {
  it('SEC-I1 / SEC-I2: the service role (legacy JWT and secret key) and anon are refused on every wrapper', async () => {
    const bearers: [string, string, string][] = [
      ['service_role legacy JWT', serviceKey, serviceKey],
      ['anon', anonKey, anonKey],
    ];
    if (process.env.SUPABASE_SECRET_KEY)
      bearers.push(['sb_secret key', process.env.SUPABASE_SECRET_KEY, process.env.SUPABASE_SECRET_KEY]);
    for (const [label, apikey, bearer] of bearers)
      for (const fn of WRAPPERS) {
        const r = await rpcRaw(fn, WRAPPER_ARGS[fn](), bearer, apikey);
        expect([401, 403], `${label} ${fn}`).toContain(r.status);
        expect(codeOf(r), `${label} ${fn}`).toBe('42501');
      }
    expect(process.env.SUPABASE_SECRET_KEY ? 3 : 2).toBe(bearers.length);
  });

  it('SEC-I3: an authenticated non-administrator at aal2 is refused (42501) on every wrapper', async () => {
    expect(claimsOf(N.t).aal).toBe('aal2');
    for (const fn of WRAPPERS) expect(refused(await rpcRaw(fn, WRAPPER_ARGS[fn](), N.t)), fn).toEqual(FORBIDDEN);
  });

  it('SEC-I6: the old p_admin signatures are gone from the API (not found), whatever the key', async () => {
    const r = await rpcRaw(
      'admin_adjust_credits',
      { p_org: victimOrg, p_admin: A.id, p_quantity: 1, p_reason: 'old path', p_key: `n10_${randomUUID()}` },
      serviceKey,
      serviceKey,
    );
    expect(r.status).toBe(404);
    expect(codeOf(r)).toBe('PGRST202');
    const r2 = await rpcRaw('cancel_job', { p_job_id: randomUUID(), p_admin: A.id, p_reason: 'old path' }, tA);
    expect(r2.status).toBe(404);
  });

  it('SEC-I7 / SEC-A1 / SEC-D1: a pinned administrator succeeds; the actor and the privileged-call row are the verified user', async () => {
    const job = await queuedJob(victimOrg);
    expect(await cancelJob(A.c, { jobId: job, reason: 'N10 cancel through the session' })).toBe(true);
    expect((await one<{ status: string }>(`select status from public.jobs where id = $1`, [job])).status).toBe(
      'cancelled',
    );
    expect(
      await one(
        `select actor_user_id, actor_type from public.audit_logs where action = 'job.cancelled' and target_id = $1`,
        [job],
      ),
    ).toEqual({ actor_user_id: A.id, actor_type: 'admin' });

    const before = await balance(victimOrg);
    await adminAdjustCredits(A.c, {
      organisationId: victimOrg,
      quantity: 2,
      reason: 'N10 goodwill',
      idempotencyKey: `n10_${randomUUID()}`,
    });
    expect((await balance(victimOrg)).purchased_available).toBe(before.purchased_available + 2);
    const adj = await one<{ actor_user_id: string }>(
      `select actor_user_id from public.audit_logs where action = 'credit.admin_adjustment' and organisation_id = $1
        order by created_at desc limit 1`,
      [victimOrg],
    );
    expect(adj.actor_user_id).toBe(A.id);

    const calls = await privilegedCalls(A.id);
    expect(calls.map((c) => c.details.fn)).toEqual(['cancel_job', 'admin_adjust_credits']);
    const sid = claimsOf(tA).session_id;
    for (const c of calls) {
      expect(c.details).toMatchObject({ aal: 'aal2', path: 'n10' });
      expect(c.details.session_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(c.details.factor_sha256).toMatch(/^[0-9a-f]{64}$/);
      // SEC-A2: no raw session or factor id, token or TOTP secret.
      const text = JSON.stringify(c.details);
      for (const secret of [sid, A.factor.factorId, A.factor.secret, tA]) expect(text).not.toContain(secret);
    }
    expect(calls[1].organisation_id).toBe(victimOrg);
  });

  it('all five wrappers reach their business logic for a pinned administrator (REG-2 call path)', async () => {
    const dead = await queuedJob();
    await pool.query(`update public.jobs set status = 'dead' where id = $1`, [dead]);
    expect(await requeueJob(A.c, { jobId: dead, reason: 'N10 requeue' })).toBe(true);

    const change = await pendingChange();
    const r1 = await rpcRaw(
      'resolve_subscription_change',
      { p_change: change, p_outcome: 'stored_terms_kept', p_note: 'N10 resolution' },
      tA,
    );
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(
      await one(`select resolved_by from public.subscription_change_resolutions where change_id = $1`, [change]),
    ).toEqual({ resolved_by: A.id });

    const req = await stalledRequest();
    const r2 = await rpcRaw('resolve_stalled_plan_change', { p_request: req, p_note: 'N10 checked in Stripe' }, tA);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect((r2.body as { status: string }).status).toBe('closed');
    expect(
      await one(
        `select actor_user_id from public.audit_logs where action = 'billing.plan_change_closed' and target_id = $1`,
        [req],
      ),
    ).toEqual({ actor_user_id: A.id });
  });

  it('SEC-A3 / SEC-M1: business errors leave no privileged-call row; authorisation comes before validation', async () => {
    const n0 = (await privilegedCalls(A.id)).length;
    const bad = await rpcRaw('cancel_job', { p_job_id: randomUUID(), p_reason: '' }, tA);
    expect(bad.status).toBe(400);
    expect((bad.body as { message: string }).message).toMatch(/^REASON_REQUIRED/);
    const nf = await rpcRaw('resolve_stalled_plan_change', { p_request: randomUUID(), p_note: 'unknown id' }, tA);
    expect(nf.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(nf)).not.toBe('42501');
    expect((await privilegedCalls(A.id)).length).toBe(n0);
    // A non-administrator with an invalid reason gets 42501, not REASON_REQUIRED.
    expect(refused(await rpcRaw('cancel_job', { p_job_id: randomUUID(), p_reason: '' }, N.t))).toEqual(FORBIDDEN);
    expect(
      refused(await rpcRaw('admin_adjust_credits', { p_org: null, p_quantity: 0, p_reason: '', p_key: null }, N.t)),
    ).toEqual(FORBIDDEN);
    // Wrong types and unknown arguments never reach the function.
    const t = await rpcRaw('cancel_job', { p_job_id: 'not-a-uuid', p_reason: 'x x x' }, tA);
    expect(t.status).toBe(400);
    expect((await rpcRaw('cancel_job', { p_job_id: randomUUID(), p_reason: 'abc', p_admin: A.id }, tA)).status).toBe(
      404,
    );
    // Null ids: no privileged effect (no job matches; nothing changes).
    expect((await rpcRaw('cancel_job', { p_job_id: null, p_reason: 'null id' }, tA)).body).toBe(false);
  });
});

describe('SEC-D: role context, definer chains and forged context (raw SQL as the database owner)', () => {
  it('SEC-D2: a service-role definer chain into a wrapper is refused (default privileges make it possible)', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(
        `create function public.n10_tmp_chain() returns boolean language sql security definer set search_path = ''
           as $$ select public.cancel_job(gen_random_uuid(), 'definer chain') $$`,
      );
      expect(
        (await c.query(`select has_function_privilege('service_role', 'public.n10_tmp_chain()', 'execute') as x`))
          .rows[0].x,
      ).toBe(true);
      await c.query(`select set_config('role', 'service_role', true)`);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
      const e = await sqlError(c.query(`select public.n10_tmp_chain()`));
      expect(e?.code).toBe('42501');
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it("SEC-D1 / S0-8: inside nested definers the role setting stays the caller's; a matching live session passes", async () => {
    const claims = claimsOf(tA);
    const r = await asRequest('authenticated', claims, async (c) => {
      const ctx = (await c.query(`select current_setting('role') as role, current_user as cu, session_user as su`))
        .rows[0];
      const ok = (await c.query(`select public.cancel_job(gen_random_uuid(), 'nested definer') as v`)).rows[0].v;
      return { ctx, ok };
    });
    expect(r.ctx.role).toBe('authenticated');
    expect(r.ok).toBe(false); // unknown job: the identity checks passed and the business layer answered
  });

  it('SEC-F2 / S0-6: forged claims do not pass (no live session, wrong user, aal1 session, role mismatch, forged amr)', async () => {
    const real = claimsOf(tA);
    const forged: [string, string, Record<string, unknown>][] = [
      ['no such session', 'authenticated', { ...real, session_id: randomUUID() }],
      ["another user, A's session", 'authenticated', { ...real, sub: N.id }],
      ['non-admin session claiming A', 'authenticated', { ...claimsOf(N.t), sub: A.id }],
      ['JWT role service_role', 'authenticated', { ...real, role: 'service_role' }],
      ['role setting anon', 'anon', real],
      ['malformed session id', 'authenticated', { ...real, session_id: 'x' }],
      ['aal1 claim', 'authenticated', { ...real, aal: 'aal1' }],
    ];
    for (const [label, role, claims] of forged) {
      const e = await asRequest(role, claims, (c) =>
        sqlError(c.query(`select public.cancel_job(gen_random_uuid(), 'forged')`)),
      );
      // anon has no EXECUTE at all; every other case reaches the helper and is refused.
      expect(e?.code, label).toBe('42501');
    }
    // A forged recent amr claim does not make a stale session fresh (freshness reads auth.mfa_amr_claims).
    await pool.query(
      `update auth.mfa_amr_claims set updated_at = now() - interval '20 minutes'
        where session_id = $1 and authentication_method = 'totp'`,
      [real.session_id],
    );
    const e = await asRequest(
      'authenticated',
      { ...real, amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] },
      (c) =>
        sqlError(
          c.query(`select public.admin_adjust_credits($1, 1, 'forged amr', $2)`, [victimOrg, `n10_${randomUUID()}`]),
        ),
    );
    expect(e?.code).toBe('42501');
  });

  it('SEC-F1 / SEC-D6: admin_adjust_credits needs a TOTP verification in the last 15 minutes; the other four do not; the test clock is ignored', async () => {
    // A's TOTP evidence was aged by the previous test (20 minutes).
    const adj = () =>
      rpcRaw(
        'admin_adjust_credits',
        { p_org: victimOrg, p_quantity: 1, p_reason: 'N10 fresh', p_key: `n10_${randomUUID()}` },
        tA,
      );
    expect(refused(await adj())).toEqual(FORBIDDEN);
    expect(
      (await rpcRaw('cancel_job', { p_job_id: randomUUID(), p_reason: 'not subject to freshness' }, tA)).status,
    ).toBe(200);
    await reverify(A.c, A.factor); // a real TOTP verification in this session
    const fresh = await token(A.c);
    expect(claimsOf(fresh).session_id).toBe(claimsOf(tA).session_id);
    expect((await adj()).status).toBe(200); // freshness is the session's, so even the older token passes
    // SEC-D6: app.clock_override does not move the helper's clock.
    await setClock(new Date(Date.now() + 2 * 3_600_000).toISOString());
    try {
      expect((await adj()).status).toBe(200);
    } finally {
      await setClock(null);
    }
  }, 90_000);
});

describe('SEC-P: factor pinning, stale tokens and impersonation', () => {
  it('SEC-P1: a listed administrator at aal2 without a pinned factor is refused', async () => {
    const b = await newUser('unpinned');
    await grant(b.id);
    const bc = await signIn(b.email);
    await enrolVerify(bc);
    const t = await token(bc);
    expect(claimsOf(t).aal).toBe('aal2');
    expect(await platformAdminDecision(bc)).toEqual({ allowed: false, reason: 'not_admin' }); // L-1: the page gate requires the pin too (3890)
    for (const fn of WRAPPERS) expect(refused(await rpcRaw(fn, WRAPPER_ARGS[fn](), t)), fn).toEqual(FORBIDDEN);
    await expect(cancelJob(bc, { jobId: randomUUID(), reason: 'unpinned' })).rejects.toBeInstanceOf(
      AdminForbiddenError,
    );
  });

  it('SEC-I5: after a global sign-out the old aal2 token is still accepted by PostgREST, but the wrappers refuse it', async () => {
    const c = await pinnedAdmin('signout');
    const t = await token(c.c);
    expect((await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t)).status).toBe(200);
    await c.c.auth.signOut({ scope: 'global' });
    expect(await sessionRow(claimsOf(t).session_id)).toBeUndefined();
    const still = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/profiles?select=id`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${t}` },
    });
    expect(still.status).toBe(200); // S0-2: the JWT is still valid until it expires
    for (const fn of WRAPPERS) expect(refused(await rpcRaw(fn, WRAPPER_ARGS[fn](), t)), fn).toEqual(FORBIDDEN);
  });

  it('SEC-P2 / SEC-P3b / SEC-P3 / SEC-I8: a second factor verified last is refused; deleting the pinned factor clears the pin', async () => {
    // A verifies a second, unpinned factor in the same session: the session moves to it (S0-9).
    const f2 = await enrolVerify(A.c);
    const t2 = await token(A.c);
    expect(claimsOf(t2).aal).toBe('aal2');
    expect((await sessionRow(claimsOf(t2).session_id))?.factor_id).toBe(f2.factorId);
    expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t2))).toEqual(FORBIDDEN);
    expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), tA))).toEqual(FORBIDDEN); // same session, older token

    // The pinned factor is deleted through the Auth admin API (as an attacker with the key could).
    const { error } = await service.auth.admin.mfa.deleteFactor({ id: A.factor.factorId, userId: A.id });
    expect(error).toBeNull();
    expect(
      await one(`select totp_factor_id, pinned_at from public.platform_admins where user_id = $1`, [A.id]),
    ).toEqual({
      totp_factor_id: null,
      pinned_at: null,
    });
    const h = await history(A.id);
    expect(h.at(-1)).toMatchObject({ event: 'factor_deleted', new_factor_sha256: null, reason: 'auth factor deleted' });
    expect(h.at(-1)?.old_factor_sha256).toMatch(/^[0-9a-f]{64}$/);
    for (const t of [tA, t2]) {
      expect(claimsOf(t).aal).toBe('aal2');
      expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t))).toEqual(FORBIDDEN);
    }
  });

  it('SEC-P5a / SEC-I4: password-reset impersonation reaches aal2 with a new factor but is refused by the pin', async () => {
    const v = await pinnedAdmin('victim-pw');
    const attackerPw = `Attacker-${randomUUID()}`;
    expect((await service.auth.admin.updateUserById(v.id, { password: attackerPw })).error).toBeNull();
    const at = await signIn(v.email, attackerPw);
    const t1 = await token(at);
    expect(claimsOf(t1).aal).toBe('aal1');
    // SEC-I4: a pinned administrator at aal1 is refused.
    expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t1))).toEqual(FORBIDDEN);
    // The attacker deletes the victim's factor with the key and enrols their own.
    const { data } = await service.auth.admin.mfa.listFactors({ userId: v.id });
    for (const f of data!.factors) await service.auth.admin.mfa.deleteFactor({ id: f.id, userId: v.id });
    await enrolVerify(at);
    const t2 = await token(at);
    expect(claimsOf(t2).aal).toBe('aal2');
    expect(await platformAdminDecision(at)).toEqual({ allowed: false, reason: 'not_admin' }); // L-1: no longer fooled (3890)
    for (const fn of WRAPPERS) expect(refused(await rpcRaw(fn, WRAPPER_ARGS[fn](), t2)), fn).toEqual(FORBIDDEN);
    expect((await history(v.id)).map((x) => x.event)).toEqual(['granted', 'pinned', 'factor_deleted']);
  });

  it('SEC-P5b: magic-link impersonation (no password change) is refused by the pin', async () => {
    const v = await pinnedAdmin('victim-ml');
    const { data: gl, error } = await service.auth.admin.generateLink({ type: 'magiclink', email: v.email });
    expect(error).toBeNull();
    const mc = anonClient();
    const { error: ve } = await mc.auth.verifyOtp({ token_hash: gl.properties!.hashed_token, type: 'magiclink' });
    expect(ve).toBeNull();
    expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), await token(mc)))).toEqual(FORBIDDEN);
    await service.auth.admin.mfa.deleteFactor({ id: v.factor.factorId, userId: v.id });
    await enrolVerify(mc);
    const t = await token(mc);
    expect(claimsOf(t).aal).toBe('aal2');
    for (const fn of WRAPPERS) expect(refused(await rpcRaw(fn, WRAPPER_ARGS[fn](), t)), fn).toEqual(FORBIDDEN);
  });

  it('SEC-P8 / SEC-P9: pin refusals and the §8 recovery procedure end to end', async () => {
    const e = await pinnedAdmin('recovery');
    const other = await newUser('other');
    const otherFactor = (
      await one<{ id: string }>(`select id from auth.mfa_factors where user_id = $1 limit 1`, [A.id])
    ).id; // A's f2
    // ALREADY_PINNED.
    expect(await errorOf(pin(e.id, e.factor.factorId))).toMatch(/^ALREADY_PINNED/);
    // §8 step 1–3: the administrator reports a lost device; the owner suspends (unpins) and the
    // sessions are revoked; the old factor is deleted.
    await pool.query(`select app.unpin_platform_admin_factor($1, 'N10 lost device')`, [e.id]);
    expect(refused(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), await token(e.c)))).toEqual(FORBIDDEN);
    // A pre-suspension factor cannot be pinned again (PIN_STALE); another user's factor (PIN_INVALID).
    expect(await errorOf(pin(e.id, e.factor.factorId))).toMatch(/^PIN_STALE/);
    expect(await errorOf(pin(e.id, otherFactor))).toMatch(/^PIN_INVALID/);
    expect(
      await errorOf(pool.query(`select app.pin_platform_admin_factor($1, $2, 'x')`, [e.id, e.factor.factorId])),
    ).toMatch(/^REASON_REQUIRED/);
    await service.auth.admin.signOut(await token(e.c), 'global');
    await service.auth.admin.mfa.deleteFactor({ id: e.factor.factorId, userId: e.id });
    // Step 4–6: identity verified out of band (owner); the administrator signs in, enrols a new factor.
    const c2 = await signIn(e.email);
    const { data: unverified } = await c2.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'n10-unverified' });
    expect(await errorOf(pin(e.id, unverified!.id))).toMatch(/^PIN_INVALID/); // unverified factor
    await c2.auth.mfa.unenroll({ factorId: unverified!.id });
    const f = await enrolVerify(c2);
    // Step 7: the owner pins the new factor; step 8: one privileged call confirms.
    await pin(e.id, f.factorId, 'N10 recovery: identity verified by second channel');
    expect((await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), await token(c2))).status).toBe(200);
    expect((await history(e.id)).map((x) => x.event)).toEqual(['granted', 'pinned', 'unpinned', 'pinned']);
    expect(other.id).not.toBe(e.id);
    void PASSWORD;
  }, 60_000);
});

describe('SEC-P6 / SEC-P7: the registry is owner-only; its history is append-only', () => {
  it('SEC-P6: the service role can read but not write platform_admins through PostgREST', async () => {
    const u = await createUser('N10 P6');
    const { error: ins } = await service.from('platform_admins').insert({ user_id: u.userId });
    expect(ins?.code).toBe('42501');
    const { error: upd } = await service.from('platform_admins').update({ granted_by: null }).eq('user_id', A.id);
    expect(upd?.code).toBe('42501');
    const { error: del } = await service.from('platform_admins').delete().eq('user_id', A.id);
    expect(del?.code).toBe('42501');
    const { data, error } = await service.from('platform_admins').select('user_id').eq('user_id', A.id);
    expect(error).toBeNull();
    expect(data).toEqual([{ user_id: A.id }]);
    const { error: h } = await service.from('platform_admin_changes').select('id').limit(1);
    expect(h?.code).toBe('42501');
    expect(await sql(`select 1 from public.platform_admins where user_id = $1`, [u.userId])).toEqual([]);
  });

  it('SEC-P7: grant, revoke, pin, unpin and factor deletion are recorded; the history cannot be changed', async () => {
    const u = await createUser('N10 P7');
    await pool.query(`select app.grant_platform_admin($1, 'N10 P7 grant')`, [u.userId]);
    await pool.query(`select app.revoke_platform_admin($1, 'N10 P7 revoke')`, [u.userId]);
    expect(await history(u.userId)).toEqual([
      { event: 'granted', old_factor_sha256: null, new_factor_sha256: null, reason: 'N10 P7 grant' },
      { event: 'revoked', old_factor_sha256: null, new_factor_sha256: null, reason: 'N10 P7 revoke' },
    ]);
    expect(await errorOf(pool.query(`select app.grant_platform_admin($1, '')`, [u.userId]))).toMatch(
      /^REASON_REQUIRED/,
    );
    for (const stmt of [
      `update public.platform_admin_changes set reason = 'x' where user_id = $1`,
      `delete from public.platform_admin_changes where user_id = $1`,
    ])
      expect(await errorOf(pool.query(stmt, [u.userId]))).not.toBe('');
    expect(await errorOf(pool.query(`truncate public.platform_admin_changes`))).not.toBe('');
    expect((await history(u.userId)).length).toBe(2);
  });
});
