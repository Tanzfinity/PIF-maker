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
import { getT } from '@/lib/i18n/server';
import { captchaOptions } from '@/lib/security/captcha';
import { AUTH_LIMITS, allowAll, clientIp } from '@/lib/security/rate-limit';
import { describeCharacters, unsupportedCharacters } from '@/lib/validation/writing-systems';

export type AuthState = { error?: string; message?: string } | undefined;

// prettier-ignore
const MESSAGE = { /* i18n */
  tooMany: 'Too many attempts. Please wait a few minutes and try again.',
  checkEmail:
    'Check your email for a link to confirm your account. If you already have an account, sign in or reset your password instead.',
  resetSent:
    'If an account exists for this address, we have sent a link to reset the password. It expires in one hour.',
  checkForm: 'Check the form.',
  email: 'Invalid email address',
  passwordLength: 'Use at least 12 characters.',
  passwordsDiffer: 'The two passwords do not match.',
  businessName: 'Enter your business name.',
};

/** Marks the D44 issue; the message itself names the characters found (see register). */
const UNSUPPORTED = 'unsupported-characters';

const email = z.email(MESSAGE.email).max(254);
const password = z.string().min(12, MESSAGE.passwordLength).max(128);

const registerSchema = z.object({
  email,
  password,
  // Printed on every PIF (D44): Latin, Greek and Cyrillic text only in version 1.
  organisationName: z
    .string()
    .trim()
    .min(1, MESSAGE.businessName)
    .max(200)
    .refine((v) => unsupportedCharacters(v).length === 0, { message: UNSUPPORTED }),
});
const signInSchema = z.object({ email, password: z.string().min(1).max(128) });

const confirmUrl = (next: string) => `${serverEnv().APP_URL}/auth/confirm?next=${encodeURIComponent(next)}`;

export async function register(_: AuthState, form: FormData): Promise<AuthState> {
  const t = await getT();
  const parsed = registerSchema.safeParse({
    email: form.get('email'),
    password: form.get('password'),
    organisationName: form.get('organisationName'),
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message;
    if (message !== UNSUPPORTED) return { error: t(message ?? MESSAGE.checkForm) };
    const found = unsupportedCharacters(String(form.get('organisationName')).trim());
    return {
      error: t.n(
        found.length,
        'Business name: contains a character that cannot be printed in a PIF: {characters}. Version 1 supports Latin, Greek and Cyrillic text. Nothing was saved; please change the text.',
        'Business name: contains characters that cannot be printed in a PIF: {characters}. Version 1 supports Latin, Greek and Cyrillic text. Nothing was saved; please change the text.',
        { characters: describeCharacters(found) },
      ),
    };
  }
  const ok = await allowAll([
    ['auth:register:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:register:email', parsed.data.email, AUTH_LIMITS.registerPerEmail],
  ]);
  if (!ok) return { error: t(MESSAGE.tooMany) };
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
  if (error?.code === 'user_already_exists') return { message: t(MESSAGE.checkEmail) };
  // Supabase Auth refuses to resend a confirmation e-mail to an unconfirmed (or just created)
  // address within its resend interval, while a confirmed address gets user_already_exists.
  // Answering "too many attempts" here would tell the two apart (Stage 1 closure review), so
  // the answer is the same. Attempts stay capped by the limiter above; the code is logged.
  if (error?.code === 'over_email_send_rate_limit') {
    console.warn('[auth] sign-up e-mail not resent', error.code);
    return { message: t(MESSAGE.checkEmail) };
  }
  if (error) {
    if (error.code === 'weak_password') return { error: t('Choose a stronger password.') };
    if (error.status === 429) return { error: t(MESSAGE.tooMany) };
    // The code only (never the address): enough to diagnose without personal data in logs.
    console.warn('[auth] sign-up refused', error.code ?? error.status);
    return { error: t('We could not create the account. Please check your details and try again.') };
  }
  // With confirmations on (the default) there is no session: the same answer for new and
  // existing addresses, so the form cannot be used to discover accounts.
  if (!data.session) return { message: t(MESSAGE.checkEmail) };
  redirect('/dashboard');
}

export async function signIn(_: AuthState, form: FormData): Promise<AuthState> {
  const t = await getT();
  const parsed = signInSchema.safeParse({ email: form.get('email'), password: form.get('password') });
  if (!parsed.success) return { error: t('Enter your email and password.') };
  const ok = await allowAll([
    ['auth:signin:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:signin:email', parsed.data.email, AUTH_LIMITS.signInPerEmail],
  ]);
  if (!ok) return { error: t(MESSAGE.tooMany) };
  const db = await userClient();
  const { error } = await db.auth.signInWithPassword({ ...parsed.data, options: captchaOptions(form) });
  if (error) {
    // Only reachable with the correct password, so it reveals nothing to someone guessing.
    if (error.code === 'email_not_confirmed') {
      return { error: t('Confirm your email address first: follow the link in the email we sent you.') };
    }
    if (error.status === 429) return { error: t(MESSAGE.tooMany) };
    return { error: t('Incorrect email or password.') };
  }
  redirect('/dashboard');
}

export async function requestPasswordReset(_: AuthState, form: FormData): Promise<AuthState> {
  const t = await getT();
  const parsed = email.safeParse(form.get('email'));
  if (!parsed.success) return { error: t('Enter your email address.') };
  const ok = await allowAll([
    ['auth:reset:ip', await clientIp(), AUTH_LIMITS.perIp()],
    ['auth:reset:email', parsed.data, AUTH_LIMITS.resetPerEmail],
  ]);
  if (!ok) return { error: t(MESSAGE.tooMany) };
  const db = await userClient();
  // The result is deliberately ignored: the answer is the same whether or not the account exists.
  await db.auth.resetPasswordForEmail(parsed.data, {
    redirectTo: confirmUrl('/reset-password'),
    ...captchaOptions(form),
  });
  return { message: t(MESSAGE.resetSent) };
}

const updateSchema = z
  .object({ password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: MESSAGE.passwordsDiffer });

/**
 * Sets a new password and signs out every other session, so a stolen session cannot outlive it.
 * Closure finding N2: without the current password, only a session created by following a reset
 * link in the last 15 minutes may do this (lib/auth/recovery.ts). Any other session must give the
 * current password, checked on an isolated client (throttled per user before the check).
 */
export async function updatePassword(_: AuthState, form: FormData): Promise<AuthState> {
  const t = await getT();
  const parsed = updateSchema.safeParse({ password: form.get('password'), confirm: form.get('confirm') });
  if (!parsed.success) return { error: t(parsed.error.issues[0]?.message ?? MESSAGE.checkForm) };
  const db = await userClient();
  const { data: auth } = await db.auth.getUser();
  if (!auth.user?.email) return { error: t('This reset link has expired. Ask for a new one.') };
  const ok = await allowAll([['auth:password-update:user', auth.user.id, AUTH_LIMITS.passwordUpdatePerUser]]);
  if (!ok) return { error: t(MESSAGE.tooMany) };

  // The client that sets the password: this session when it is a recent recovery session,
  // otherwise a fresh session proved by the current password.
  let setter = db;
  if (!(await inRecoverySession(db))) {
    const current = form.get('current');
    if (typeof current !== 'string' || current.length === 0 || current.length > 128) {
      return { error: t('Enter your current password.') };
    }
    const verified = await verifyCurrentPassword(auth.user.email, current);
    if (!verified) return { error: t('Your current password is incorrect.') };
    setter = verified as unknown as typeof db;
  }
  const { error } = await setter.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === 'same_password') return { error: t('Choose a password you have not used for this account.') };
    if (error.code === 'weak_password') return { error: t('Choose a stronger password.') };
    if (error.code === 'reauthentication_needed')
      return { error: t('This reset link has expired. Ask for a new one.') };
    return { error: t('We could not change the password. Ask for a new reset link and try again.') };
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
    if (!moved) return { error: t('Your password was changed. Sign in again with the new password.') };
  }
  // Signs out every session but this one.
  const { error: revokeError } = await db.auth.signOut({ scope: 'others' });
  if (revokeError) {
    return {
      error: t('Your password was changed, but other sessions could not be signed out. Sign out and in again.'),
    };
  }
  redirect('/dashboard');
}

export async function signOut() {
  const db = await userClient();
  await db.auth.signOut();
  redirect('/sign-in');
}
