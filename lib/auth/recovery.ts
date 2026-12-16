/**
 * Recovery sessions (Milestone 6, closure finding N2). A password may be changed without the
 * current password only in a session that was created by verifying a password-reset link a short
 * time ago. Supabase Auth marks such a session with an `otp` authentication method; so does a
 * session from an e-mail confirmation link, so the confirm action also sets a short-lived HttpOnly
 * marker naming the session it created. Both must agree. Any other session (a password sign-in, an
 * older recovery session, a stolen session cookie) must give the current password.
 * Kept free of Next.js imports so it can be unit-tested.
 */
export const RECOVERY_COOKIE = 'pif_recovery';
/** How long after following a reset link the password can be changed without the current one. */
export const RECOVERY_WINDOW_SECONDS = 15 * 60;

type AmrEntry = { method?: string; timestamp?: number };
export type SessionClaims = { session_id?: string; amr?: AmrEntry[] | string[] };

/**
 * True only when the session (verified claims) was established by a one-time link within the
 * window and the recovery marker names that same session.
 */
export function isRecoverySession(
  claims: SessionClaims | null | undefined,
  marker: string | null | undefined,
  nowSeconds: number,
): boolean {
  if (!claims?.session_id || !marker || marker !== claims.session_id) return false;
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  return amr.some(
    (e) =>
      typeof e === 'object' &&
      (e.method === 'otp' || e.method === 'recovery') &&
      typeof e.timestamp === 'number' &&
      e.timestamp <= nowSeconds + 60 &&
      nowSeconds - e.timestamp <= RECOVERY_WINDOW_SECONDS,
  );
}
