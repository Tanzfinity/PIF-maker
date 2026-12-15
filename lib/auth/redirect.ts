/**
 * Post-authentication destinations (Milestone 6 Stage 1). Only fixed, relative paths are allowed,
 * so a crafted link cannot send a user to another site (open redirect).
 */
const ALLOWED = ['/dashboard', '/reset-password'] as const;

export function safeNext(value: string | null | undefined, fallback = '/dashboard'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  const path = value.split(/[?#]/)[0];
  return ALLOWED.some((p) => path === p || path.startsWith(`${p}/`)) ? path : fallback;
}

export type OtpType = 'email' | 'recovery' | 'signup' | 'email_change';
export const isOtpType = (v: string | null): v is OtpType =>
  v === 'email' || v === 'recovery' || v === 'signup' || v === 'email_change';
