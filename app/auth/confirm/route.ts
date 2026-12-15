/**
 * Verifies single-use e-mail links (Milestone 6 Stage 1): sign-up confirmation and password
 * reset. Supabase Auth checks the token hash, its expiry and that it has not been used; a used or
 * expired link is refused. The destination is limited to a fixed set of relative paths.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { safeNext, isOtpType } from '@/lib/auth/redirect';
import { userClient } from '@/lib/database/server';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get('token_hash');
  const type = params.get('type');
  const fallback = type === 'recovery' ? '/reset-password' : '/dashboard';
  const next = safeNext(params.get('next'), fallback);
  const failed = new URL(type === 'recovery' ? '/forgot-password?error=link' : '/sign-in?error=link', request.url);

  if (!tokenHash || !/^[A-Za-z0-9_-]{8,128}$/.test(tokenHash) || !isOtpType(type)) {
    return NextResponse.redirect(failed, { status: 303 });
  }
  const db = await userClient();
  const { error } = await db.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return NextResponse.redirect(failed, { status: 303 });
  // A recovery link may only lead to the password form.
  const target = type === 'recovery' ? '/reset-password' : next;
  const res = NextResponse.redirect(new URL(target, request.url), { status: 303 });
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
}
