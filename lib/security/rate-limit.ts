/**
 * Server-side throttling (Milestone 6 Stage 1). Fixed windows in Postgres
 * (public.consume_rate_limit, service role only), so limits hold across serverless instances.
 * Keys never contain an e-mail address or IP in clear: both are hashed first.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { headers } from 'next/headers';
import { serviceClient } from '@/lib/database/service';

export type Limit = { max: number; windowSeconds: number };

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * Per-account limits are fixed and low. Per-IP limits are generous and configurable
 * (RATE_LIMIT_AUTH_PER_IP), because offices and mobile networks share addresses.
 */
export const AUTH_LIMITS = {
  signInPerEmail: { max: 10, windowSeconds: 15 * 60 },
  registerPerEmail: { max: 5, windowSeconds: 60 * 60 },
  resetPerEmail: { max: 5, windowSeconds: 60 * 60 },
  passwordUpdatePerUser: { max: 5, windowSeconds: 60 * 60 },
  perIp: () => ({ max: num(process.env.RATE_LIMIT_AUTH_PER_IP, 60), windowSeconds: 15 * 60 }),
} as const;

export const hashKey = (value: string) => createHash('sha256').update(value.trim().toLowerCase()).digest('hex');

/** The caller's address as reported by the hosting proxy (first hop), or 'unknown'. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get('x-vercel-forwarded-for') ?? h.get('x-forwarded-for') ?? h.get('x-real-ip') ?? '';
  return forwarded.split(',')[0]?.trim() || 'unknown';
}

/** Consumes one request from the bucket; false when the limit is reached (or the check fails). */
export async function consume(scope: string, subject: string, limit: Limit): Promise<boolean> {
  const { data, error } = await serviceClient().rpc('consume_rate_limit', {
    p_key: `${scope}:${hashKey(subject)}`,
    p_window_seconds: limit.windowSeconds,
    p_max: limit.max,
  });
  // Fail closed: if the limiter cannot be reached, refuse rather than allow unlimited attempts.
  if (error) return false;
  return data === true;
}

/** Checks every bucket (all are consumed, so a flood on one key cannot hide behind another). */
export async function allowAll(checks: [string, string, Limit][]): Promise<boolean> {
  const results = await Promise.all(checks.map(([scope, subject, limit]) => consume(scope, subject, limit)));
  return results.every(Boolean);
}
