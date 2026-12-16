/**
 * Server side of closure finding N2: decides whether the signed-in session may change the password
 * without the current one (a recent recovery session, see lib/auth/recovery.ts), and verifies the
 * current password otherwise. The check uses a separate client with no cookies, so the person's own
 * session is untouched until the check passes. The session it creates sets the new password and
 * then becomes the browser's session (Supabase Auth ends all other sessions on a password change).
 */
import 'server-only';
import { cookies } from 'next/headers';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { serverEnv } from '@/lib/config';
import { RECOVERY_COOKIE, isRecoverySession, type SessionClaims } from '@/lib/auth/recovery';

/** True when the current session came from a reset link followed within the recovery window. */
export async function inRecoverySession(db: SupabaseClient): Promise<boolean> {
  const { data, error } = await db.auth.getClaims();
  if (error || !data) return false;
  const marker = (await cookies()).get(RECOVERY_COOKIE)?.value;
  return isRecoverySession(data.claims as SessionClaims, marker, Math.floor(Date.now() / 1000));
}

/** Signs in with the current password on an isolated client; null when the password is wrong. */
export async function verifyCurrentPassword(email: string, password: string): Promise<SupabaseClient | null> {
  const env = serverEnv();
  const isolated = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await isolated.auth.signInWithPassword({ email, password });
  return error || !data.session ? null : isolated;
}

export async function clearRecoveryMarker() {
  (await cookies()).delete(RECOVERY_COOKIE);
}
