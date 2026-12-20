/**
 * Milestone 6 Stage 1 — authentication controls against the local Supabase Auth server:
 * platform administrators need aal2 (TOTP), and signing out other sessions after a password
 * change really revokes them. Browser flows (confirmation and reset links, cookie flags,
 * throttling) are covered end to end in tests/e2e/auth-security.spec.ts.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { platformAdminDecision } from '@/lib/auth/admin';
import { totp } from '../../support/totp';
import { makePlatformAdmin, pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('auth tests need the local stack (.env.local)');
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const session = () =>
  createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

const PASSWORD = 'correct horse battery staple';

async function confirmedUser() {
  const email = `auth-${randomUUID()}@example.test`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { organisation_name: 'Auth test business' },
  });
  if (error) throw error;
  return { id: data.user.id, email };
}

async function signedIn(email: string, password = PASSWORD): Promise<SupabaseClient> {
  const c = session();
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

afterAll(async () => {
  await pool.end();
});

describe('platform administrators need a second factor (aal2)', () => {
  it('refuses users who are not platform administrators', async () => {
    const u = await confirmedUser();
    // Refused. Since Batch 1 (3890) the database does not tell the page whether the account is an
    // administrator, so a password-only session gets the second-factor hint; at aal2 a
    // non-administrator gets not_admin (n10-session-status.test.ts).
    expect(await platformAdminDecision(await signedIn(u.email))).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
  });

  it('refuses a listed administrator with a password-only (aal1) session', async () => {
    const u = await confirmedUser();
    await makePlatformAdmin(u.id);
    const c = await signedIn(u.email);
    expect((await c.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe('aal1');
    expect(await platformAdminDecision(c)).toEqual({ allowed: false, reason: 'mfa_required' });
  });

  it('refuses an administrator who has enrolled TOTP but not verified it in this session', async () => {
    const u = await confirmedUser();
    await makePlatformAdmin(u.id);
    const c = await signedIn(u.email);
    const { data: factor, error } = await c.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'test' });
    if (error) throw error;
    const { error: verifyError } = await c.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: totp(factor.totp.secret),
    });
    if (verifyError) throw verifyError;
    // A new password-only session for the same administrator: aal1, next level aal2.
    const fresh = await signedIn(u.email);
    const levels = (await fresh.auth.mfa.getAuthenticatorAssuranceLevel()).data;
    expect(levels).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal2' });
    expect(await platformAdminDecision(fresh)).toEqual({ allowed: false, reason: 'mfa_required' });
    // After verifying the factor in that session, access is allowed.
    const { error: again } = await fresh.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: totp(factor.totp.secret),
    });
    // The same 30-second code may be refused as already used; the next window is then valid.
    if (again) {
      await new Promise((r) => setTimeout(r, 31_000));
      const { error: retry } = await fresh.auth.mfa.challengeAndVerify({
        factorId: factor.id,
        code: totp(factor.totp.secret),
      });
      if (retry) throw retry;
    }
    // Batch 1 (L-1): the page gate also requires the session's factor to be the pinned one.
    expect(await platformAdminDecision(fresh)).toEqual({ allowed: false, reason: 'not_admin' });
    await pool.query(`select app.pin_platform_admin_factor($1, $2, 'auth-security test pin')`, [u.id, factor.id]);
    expect(await platformAdminDecision(fresh)).toEqual({ allowed: true, userId: u.id });
  }, 60_000);

  it('refuses when not signed in', async () => {
    expect(await platformAdminDecision(session())).toEqual({ allowed: false, reason: 'not_signed_in' });
  });
});

describe('sessions are revoked after a password change', () => {
  it('signing out other sessions invalidates their access and refresh tokens', async () => {
    const u = await confirmedUser();
    const other = await signedIn(u.email);
    const otherRefresh = (await other.auth.getSession()).data.session!.refresh_token;
    const current = await signedIn(u.email);

    const { error } = await current.auth.updateUser({ password: `${PASSWORD} changed` });
    if (error) throw error;
    const { error: revokeError } = await current.auth.signOut({ scope: 'others' });
    if (revokeError) throw revokeError;

    // The other session's access token no longer authenticates and its refresh token is dead.
    expect((await other.auth.getUser()).data.user).toBeNull();
    const refreshed = await session().auth.refreshSession({ refresh_token: otherRefresh });
    expect(refreshed.error).not.toBeNull();
    // The session that changed the password keeps working, and the old password is refused.
    expect((await current.auth.getUser()).data.user?.id).toBe(u.id);
    expect((await session().auth.signInWithPassword({ email: u.email, password: PASSWORD })).error).not.toBeNull();
  });
});
