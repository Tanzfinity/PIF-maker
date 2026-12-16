'use server';
/**
 * Authentication actions. Milestone 6 Stage 1: throttled per account and per address, the same
 * answer whether or not an e-mail address has an account, e-mail confirmation before sign-in,
 * password reset through single-use links, and other sessions signed out after a reset.
 */
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { serverEnv } from '@/lib/config';
import { clearRecoveryMarker, inRecoverySession, verifyCurrentPassword } from '@/lib/auth/password-change';
import { userClient } from '@/lib/database/server';
import { captchaOptions } from '@/lib/security/captcha';
import { AUTH_LIMITS, allowAll, clientIp } from '@/lib/security/rate-limit';
import { unsupportedCharacters, unsupportedMessage } from '@/lib/validation/writing-systems';

export type AuthState = { error?: string; message?: string } | undefined;

const TOO_MANY = 'Too many attempts. Please wait a few minutes and try again.';
const CHECK_EMAIL =
  'Check your email for a link to confirm your account. If you already have an account, sign in or reset your password instead.';
const RESET_SENT =
  'If an account exists for this address, we have sent a link to reset the password. It expires in one hour.';

const email = z.email().max(254);
const password = z.string().min(12, 'Use at least 12 characters.').max(128);

const registerSchema = z.object({
  email,
  password,
  // Printed on every PIF (D44): Latin, Greek and Cyrillic text only in version 1.
  organisationName: z
    .string()
    .trim()
    .min(1, 'Enter your business name.')
    .max(200)
    .superRefine((v, ctx) => {
      const list = unsupportedCharacters(v);
      if (list.length) ctx.addIssue({ code: 'custom', message: unsupportedMessage('Business name', list) });
    }),
});
const signInSchema = z.object({ email, password: z.string().min(1).max(128) });

const confirmUrl = (next: string) => `${serverEnv().APP_URL}/auth/confirm?next=${encodeURIComponent(next)}`;

export async function register(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = registerSchema.safeParse({
    email: form.get('email'),
    password: form.get('password'),
    organisationName: form.get('organisationName'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the form.' };
  const ok = await allowAll([
    ['auth:register:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:register:email', parsed.data.email, AUTH_LIMITS.registerPerEmail],
  ]);
  if (!ok) return { error: TOO_MANY };
  const db = await userClient();
  const { data, error } = await db.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: { organisation_name: parsed.data.organisationName },
      emailRedirectTo: confirmUrl('/dashboard'),
      ...captchaOptions(form),
    },
  });
  // Supabase Auth reports an existing address; the form answers exactly as for a new one.
  if (error?.code === 'user_already_exists') return { message: CHECK_EMAIL };
  // Supabase Auth refuses to resend a confirmation e-mail to an unconfirmed (or just created)
  // address within its resend interval, while a confirmed address gets user_already_exists.
  // Answering "too many attempts" here would tell the two apart (Stage 1 closure review), so
  // the answer is the same. Attempts stay capped by the limiter above; the code is logged.
  if (error?.code === 'over_email_send_rate_limit') {
    console.warn('[auth] sign-up e-mail not resent', error.code);
    return { message: CHECK_EMAIL };
  }
  if (error) {
    if (error.code === 'weak_password') return { error: 'Choose a stronger password.' };
    if (error.status === 429) return { error: TOO_MANY };
    // The code only (never the address): enough to diagnose without personal data in logs.
    console.warn('[auth] sign-up refused', error.code ?? error.status);
    return { error: 'We could not create the account. Please check your details and try again.' };
  }
  // With confirmations on (the default) there is no session: the same answer for new and
  // existing addresses, so the form cannot be used to discover accounts.
  if (!data.session) return { message: CHECK_EMAIL };
  redirect('/dashboard');
}

export async function signIn(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = signInSchema.safeParse({ email: form.get('email'), password: form.get('password') });
  if (!parsed.success) return { error: 'Enter your email and password.' };
  const ok = await allowAll([
    ['auth:signin:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:signin:email', parsed.data.email, AUTH_LIMITS.signInPerEmail],
  ]);
  if (!ok) return { error: TOO_MANY };
  const db = await userClient();
  const { error } = await db.auth.signInWithPassword({ ...parsed.data, options: captchaOptions(form) });
  if (error) {
    // Only reachable with the correct password, so it reveals nothing to someone guessing.
    if (error.code === 'email_not_confirmed') {
      return { error: 'Confirm your email address first: follow the link in the email we sent you.' };
    }
    if (error.status === 429) return { error: TOO_MANY };
    return { error: 'Incorrect email or password.' };
  }
  redirect('/dashboard');
}

export async function requestPasswordReset(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = email.safeParse(form.get('email'));
  if (!parsed.success) return { error: 'Enter your email address.' };
  const ok = await allowAll([
    ['auth:reset:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:reset:email', parsed.data, AUTH_LIMITS.resetPerEmail],
  ]);
  if (!ok) return { error: TOO_MANY };
  const db = await userClient();
  // The result is deliberately ignored: the answer is the same whether or not the account exists.
  await db.auth.resetPasswordForEmail(parsed.data, {
    redirectTo: confirmUrl('/reset-password'),
    ...captchaOptions(form),
  });
  return { message: RESET_SENT };
}

const updateSchema = z
  .object({ password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: 'The two passwords do not match.' });

/**
 * Sets a new password and signs out every other session, so a stolen session cannot outlive it.
 * Closure finding N2: without the current password, only a session created by following a reset
 * link in the last 15 minutes may do this (lib/auth/recovery.ts). Any other session must give the
 * current password, checked on an isolated client (throttled per user before the check).
 */
export async function updatePassword(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = updateSchema.safeParse({ password: form.get('password'), confirm: form.get('confirm') });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the form.' };
  const db = await userClient();
  const { data: auth } = await db.auth.getUser();
  if (!auth.user?.email) return { error: 'This reset link has expired. Ask for a new one.' };
  const ok = await allowAll([['auth:password-update:user', auth.user.id, AUTH_LIMITS.passwordUpdatePerUser]]);
  if (!ok) return { error: TOO_MANY };

  // The client that sets the password: this session when it is a recent recovery session,
  // otherwise a fresh session proved by the current password.
  let setter = db;
  if (!(await inRecoverySession(db))) {
    const current = form.get('current');
    if (typeof current !== 'string' || current.length === 0 || current.length > 128) {
      return { error: 'Enter your current password.' };
    }
    const verified = await verifyCurrentPassword(auth.user.email, current);
    if (!verified) return { error: 'Your current password is incorrect.' };
    setter = verified as unknown as typeof db;
  }
  const { error } = await setter.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === 'same_password') return { error: 'Choose a password you have not used for this account.' };
    if (error.code === 'weak_password') return { error: 'Choose a stronger password.' };
    if (error.code === 'reauthentication_needed') return { error: 'This reset link has expired. Ask for a new one.' };
    return { error: 'We could not change the password. Ask for a new reset link and try again.' };
  }
  await clearRecoveryMarker();
  if (setter !== db) {
    // Supabase Auth ends every other session when a password changes, including the browser's own
    // one here. Continue on the fresh session proved by the current password instead.
    const { data: fresh } = await setter.auth.getSession();
    const moved =
      fresh.session &&
      !(
        await db.auth.setSession({
          access_token: fresh.session.access_token,
          refresh_token: fresh.session.refresh_token,
        })
      ).error;
    if (!moved) return { error: 'Your password was changed. Sign in again with the new password.' };
  }
  // Signs out every session but this one.
  const { error: revokeError } = await db.auth.signOut({ scope: 'others' });
  if (revokeError) {
    return { error: 'Your password was changed, but other sessions could not be signed out. Sign out and in again.' };
  }
  redirect('/dashboard');
}

export async function signOut() {
  const db = await userClient();
  await db.auth.signOut();
  redirect('/sign-in');
}
