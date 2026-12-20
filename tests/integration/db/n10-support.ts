/**
 * N10-1 test support: real Supabase Auth users, sessions and TOTP factors against the LOCAL stack,
 * and calls to the five administrator wrappers through PostgREST exactly as a browser session would.
 * Never used against a hosted project (the URL check below refuses anything but 127.0.0.1/localhost).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { totp } from '../../support/totp';
import { pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
export const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('N10 tests need the local stack');
export const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
export const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
export const service = createClient(url, serviceKey, opts);
export const anonClient = () => createClient(url, anonKey, opts);
export const PASSWORD = 'correct horse battery staple n10';
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Claims = { sub: string; role: string; aal: string; session_id: string; amr?: { method: string }[] };
export const claimsOf = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Claims;

export async function newUser(tag: string) {
  const email = `n10-${tag}-${randomUUID().slice(0, 8)}@example.test`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { organisation_name: `N10 ${tag}` },
  });
  if (error) throw error;
  return { id: data.user.id, email };
}

export async function signIn(email: string, password = PASSWORD) {
  const c = anonClient();
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

export async function token(c: SupabaseClient) {
  const t = (await c.auth.getSession()).data.session?.access_token;
  if (!t) throw new Error('no session');
  return t;
}

/** Enrols a TOTP factor in the session and verifies it (the session becomes aal2 on this factor). */
export async function enrolVerify(c: SupabaseClient) {
  const { data: f, error } = await c.auth.mfa.enroll({ factorType: 'totp', friendlyName: `n10-${randomUUID().slice(0, 6)}` });
  if (error) throw error;
  const { error: e2 } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(f.totp.secret) });
  if (e2) throw e2;
  return { factorId: f.id, secret: f.totp.secret };
}

/** Verifies an already enrolled factor again in the session (waits for the next 30 s window). */
export async function reverify(c: SupabaseClient, factor: { factorId: string; secret: string }) {
  await sleep(30_000 - (Date.now() % 30_000) + 1_200);
  const { error } = await c.auth.mfa.challengeAndVerify({ factorId: factor.factorId, code: totp(factor.secret) });
  if (error) throw error;
}

/** Owner-side registry operations (the documented §8 procedure; database owner only). */
export async function grant(userId: string) {
  await pool.query(`select app.grant_platform_admin($1, 'N10 test grant')`, [userId]);
}
export async function pin(userId: string, factorId: string, reason = 'N10 test pin') {
  await pool.query(`select app.pin_platform_admin_factor($1, $2, $3)`, [userId, factorId, reason]);
}

/** A pinned administrator at aal2. */
export async function pinnedAdmin(tag: string) {
  const u = await newUser(tag);
  await grant(u.id);
  const c = await signIn(u.email);
  const f = await enrolVerify(c);
  await pin(u.id, f.factorId);
  return { ...u, c, factor: f };
}

/** One PostgREST RPC call with an explicit key and bearer token (no client-side session logic). */
export async function rpcRaw(fn: string, args: Record<string, unknown>, bearer: string, apikey = anonKey) {
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: r.status, body: body as { code?: string; message?: string } | unknown };
}
export const codeOf = (r: { body: unknown }) => (r.body as { code?: string } | null)?.code;

/** Arguments for each wrapper that reach the business layer without side effects of note. */
export const WRAPPER_ARGS: Record<string, (ids?: Record<string, string>) => Record<string, unknown>> = {
  admin_adjust_credits: (i = {}) => ({
    p_org: i.org ?? randomUUID(),
    p_quantity: 1,
    p_reason: 'N10 test adjustment',
    p_key: `n10_${randomUUID()}`,
  }),
  cancel_job: (i = {}) => ({ p_job_id: i.job ?? randomUUID(), p_reason: 'N10 test cancel' }),
  requeue_job: (i = {}) => ({ p_job_id: i.job ?? randomUUID(), p_reason: 'N10 test requeue' }),
  resolve_subscription_change: (i = {}) => ({
    p_change: i.change ?? randomUUID(),
    p_outcome: 'stored_terms_kept',
    p_note: 'N10 test note',
  }),
  resolve_stalled_plan_change: (i = {}) => ({ p_request: i.request ?? randomUUID(), p_note: 'N10 test note' }),
};
export const WRAPPERS = Object.keys(WRAPPER_ARGS);

export async function privilegedCalls(userId: string) {
  return (
    await pool.query(
      `select metadata as details, target_id, organisation_id from public.audit_logs
        where action = 'admin.privileged_call' and actor_user_id = $1 order by created_at`,
      [userId],
    )
  ).rows as { details: Record<string, unknown>; target_id: string; organisation_id: string | null }[];
}

export async function sessionRow(sessionId: string) {
  return (
    await pool.query(`select id, user_id, aal, factor_id from auth.sessions where id = $1`, [sessionId])
  ).rows[0] as { id: string; user_id: string; aal: string; factor_id: string | null } | undefined;
}

export async function history(userId: string) {
  return (
    await pool.query(
      `select event, old_factor_sha256, new_factor_sha256, reason from public.platform_admin_changes
        where user_id = $1 order by id`,
      [userId],
    )
  ).rows as { event: string; old_factor_sha256: string | null; new_factor_sha256: string | null; reason: string | null }[];
}

export async function orgOf(userId: string) {
  return (await pool.query(`select organisation_id from public.organisation_members where user_id = $1`, [userId]))
    .rows[0].organisation_id as string;
}
