import { describe, expect, it } from 'vitest';
import { sign, verify, verifyBearer } from '@/lib/jobs/signing';

const secret = 'x'.repeat(64);

describe('worker request signing', () => {
  it('accepts a fresh, correctly signed request', () => {
    const now = 1_800_000_000;
    expect(verify(secret, { signature: sign(secret, now, '{"a":1}'), timestamp: String(now) }, '{"a":1}', now)).toBe(
      true,
    );
  });

  it('rejects tampered bodies, wrong secrets, replays and malformed headers', () => {
    const now = 1_800_000_000;
    const sig = sign(secret, now, 'body');
    expect(verify(secret, { signature: sig, timestamp: String(now) }, 'body2', now)).toBe(false);
    expect(verify('y'.repeat(64), { signature: sig, timestamp: String(now) }, 'body', now)).toBe(false);
    expect(verify(secret, { signature: sig, timestamp: String(now) }, 'body', now + 301)).toBe(false);
    expect(verify(secret, { signature: null, timestamp: String(now) }, 'body', now)).toBe(false);
    expect(verify(secret, { signature: sig, timestamp: 'abc' }, 'body', now)).toBe(false);
    expect(verify(secret, { signature: 'zz', timestamp: String(now) }, 'body', now)).toBe(false);
  });

  it('checks the cron bearer token exactly', () => {
    expect(verifyBearer(secret, `Bearer ${secret}`)).toBe(true);
    expect(verifyBearer(secret, `Bearer ${secret}x`)).toBe(false);
    expect(verifyBearer(secret, null)).toBe(false);
  });
});
