'use server';
/**
 * Verifies a single-use e-mail link (closure finding N1, decision D50). Only this action, run when
 * the person presses the button on /auth/confirm, consumes the token: opening the link (a GET, as
 * mail scanners do) never does. Next.js accepts server actions only from the same origin, so another
 * site cannot submit the form on someone's behalf. Supabase Auth checks the token hash, expiry and
 * single use.
 */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isOtpType, safeNext } from '@/lib/auth/redirect';
import { RECOVERY_COOKIE, RECOVERY_WINDOW_SECONDS } from '@/lib/auth/recovery';
import { userClient } from '@/lib/database/server';
import { AUTH_COOKIE_OPTIONS } from '@/lib/database/cookie-options';

const TOKEN_HASH = /^[A-Za-z0-9_-]{8,128}$/;

export async function confirmLink(form: FormData) {
  const tokenHash = String(form.get('token_hash') ?? '');
  const type = String(form.get('type') ?? '');
  const failed = type === 'recovery' ? '/forgot-password?error=link' : '/sign-in?error=link';
  if (!TOKEN_HASH.test(tokenHash) || !isOtpType(type)) redirect(failed);

  const db = await userClient();
  const store = await cookies();
  // Whatever happens next, an older recovery marker must not survive a change of session.
  store.delete(RECOVERY_COOKIE);
  const { error } = await db.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) redirect(failed);

  if (type === 'recovery') {
    const { data } = await db.auth.getClaims();
    const sessionId = (data?.claims as { session_id?: string } | undefined)?.session_id;
    if (sessionId) {
      store.set(RECOVERY_COOKIE, sessionId, { ...AUTH_COOKIE_OPTIONS, maxAge: RECOVERY_WINDOW_SECONDS });
    }
    // A recovery link may only lead to the password form.
    redirect('/reset-password');
  }
  redirect(safeNext(String(form.get('next') ?? ''), '/dashboard'));
}
