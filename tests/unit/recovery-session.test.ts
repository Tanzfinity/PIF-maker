/** Closure finding N2: which sessions may change the password without the current one. */
import { describe, expect, it } from 'vitest';
import { RECOVERY_WINDOW_SECONDS, isRecoverySession } from '@/lib/auth/recovery';

const now = 1_800_000_000;
const sid = '6f1c2c1e-1111-4222-8333-944455556666';
const otp = (age: number) => ({ session_id: sid, amr: [{ method: 'otp', timestamp: now - age }] });

describe('isRecoverySession', () => {
  it('accepts a session from a reset link followed within the window, marked for that session', () => {
    expect(isRecoverySession(otp(0), sid, now)).toBe(true);
    expect(isRecoverySession(otp(RECOVERY_WINDOW_SECONDS), sid, now)).toBe(true);
  });

  it('refuses a password session, even with a marker naming it', () => {
    expect(isRecoverySession({ session_id: sid, amr: [{ method: 'password', timestamp: now }] }, sid, now)).toBe(false);
  });

  it('refuses a one-time-link session without the recovery marker (e.g. an e-mail confirmation)', () => {
    expect(isRecoverySession(otp(10), undefined, now)).toBe(false);
    expect(isRecoverySession(otp(10), '', now)).toBe(false);
  });

  it('refuses a marker that names another session (copied from elsewhere)', () => {
    expect(isRecoverySession(otp(10), 'another-session-id', now)).toBe(false);
  });

  it('refuses an old recovery session and a timestamp in the future', () => {
    expect(isRecoverySession(otp(RECOVERY_WINDOW_SECONDS + 1), sid, now)).toBe(false);
    expect(isRecoverySession(otp(-3600), sid, now)).toBe(false);
  });

  it('refuses missing or malformed claims', () => {
    expect(isRecoverySession(null, sid, now)).toBe(false);
    expect(isRecoverySession({ amr: [{ method: 'otp', timestamp: now }] }, sid, now)).toBe(false);
    expect(isRecoverySession({ session_id: sid, amr: ['otp'] }, sid, now)).toBe(false);
    expect(isRecoverySession({ session_id: sid }, sid, now)).toBe(false);
  });
});
