/**
 * The shared fixed-window limiter (public.consume_rate_limit) behind the Milestone 6 Stage 1
 * throttles: sign-in, registration and reset per account and per address, downloads,
 * completeness refreshes and exports. Service role only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { asAnon, asUser, createUser, errorOf, pool, svc } from './helpers';

afterAll(async () => {
  await pool.end();
});

describe('rate limiter', () => {
  it('allows exactly max requests per window and keeps keys apart', async () => {
    const key = `auth:signin:email:${randomUUID()}`;
    const results: boolean[] = [];
    for (let i = 0; i < 12; i++) results.push(await svc<boolean>('consume_rate_limit', [key, 900, 10]));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(results.slice(10)).toEqual([false, false]);
    expect(await svc<boolean>('consume_rate_limit', [`${key}:other`, 900, 10])).toBe(true);
  });

  it('holds under concurrent requests (no more than max are allowed)', async () => {
    const key = `download:${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 25 }, () => svc<boolean>('consume_rate_limit', [key, 3600, 5])),
    );
    expect(results.filter(Boolean)).toHaveLength(5);
  });

  it('cannot be called or reset by customers', async () => {
    const u = await createUser();
    expect(await errorOf(asUser(u.userId, (c) => c.query(`select public.consume_rate_limit('x', 60, 1000)`)))).toMatch(
      /permission denied/,
    );
    expect(await errorOf(asAnon((c) => c.query(`select public.consume_rate_limit('x', 60, 1000)`)))).toMatch(
      /permission denied/,
    );
    expect(await errorOf(asUser(u.userId, (c) => c.query(`delete from public.rate_limit_buckets`)))).toMatch(
      /permission denied/,
    );
  });
});
