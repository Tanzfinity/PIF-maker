/**
 * Platform administrator check (Milestone 6 Stage 1, SEC-M: admin MFA). An administrator must
 * be listed in platform_admins AND the current session must be at authenticator assurance level
 * aal2 (a verified TOTP factor in this session). A password-only session is refused even for a
 * listed administrator. Kept free of Next.js imports so it can be tested against Supabase Auth.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type AdminDecision =
  { allowed: true; userId: string } | { allowed: false; reason: 'not_signed_in' | 'not_admin' | 'mfa_required' };

/** `session` acts as the signed-in user; `service` reads platform_admins (service role only). */
export async function platformAdminDecision(session: SupabaseClient, service: SupabaseClient): Promise<AdminDecision> {
  const { data: auth, error } = await session.auth.getUser();
  if (error || !auth.user) return { allowed: false, reason: 'not_signed_in' };
  const { data: row, error: rowError } = await service
    .from('platform_admins')
    .select('user_id')
    .eq('user_id', auth.user.id)
    .maybeSingle();
  if (rowError || !row) return { allowed: false, reason: 'not_admin' };
  // The level is read from the verified session token: getUser above has already validated it
  // with the Auth server, so a forged or revoked token cannot reach this point.
  const { data: aal, error: aalError } = await session.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError || aal.currentLevel !== 'aal2') return { allowed: false, reason: 'mfa_required' };
  return { allowed: true, userId: auth.user.id };
}
