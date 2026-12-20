/**
 * Platform administrator check for application pages (Milestone 6 Stage 1 admin MFA; Batch 1, N10
 * finding L-1). The decision is the database's: public.platform_admin_session_status() (migration
 * 20261220003890) runs the same check as the five privileged wrappers, app.require_platform_admin_session:
 * listed in platform_admins, JWT and LIVE Auth session at aal2, and the session's factor is the
 * administrator's pinned verified TOTP factor. It is called with the user's own session; no service
 * client and no caller-supplied identity are involved. Anything other than an explicit `true` is a
 * refusal (fail closed). Kept free of Next.js imports so it can be tested against Supabase Auth.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type AdminDecision =
  { allowed: true; userId: string } | { allowed: false; reason: 'not_signed_in' | 'not_admin' | 'mfa_required' };

/** `session` acts as the signed-in user. */
export async function platformAdminDecision(session: SupabaseClient): Promise<AdminDecision> {
  const { data: auth, error } = await session.auth.getUser();
  if (error || !auth.user) return { allowed: false, reason: 'not_signed_in' };
  const { data: ok, error: rpcError } = await session.rpc('platform_admin_session_status');
  if (!rpcError && ok === true) return { allowed: true, userId: auth.user.id };
  // Refused. The reason is only a hint for the page; it never grants anything. A password-only
  // (aal1) session is told to complete its second factor; the database does not reveal whether
  // the account is an administrator.
  const { data: aal, error: aalError } = await session.auth.mfa.getAuthenticatorAssuranceLevel();
  if (!aalError && aal.currentLevel !== 'aal2') return { allowed: false, reason: 'mfa_required' };
  return { allowed: false, reason: 'not_admin' };
}
