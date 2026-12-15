import { describe, expect, it } from 'vitest';
import { resolveSelection } from '@/lib/auth/selection';
import { hashInvitationToken, isWellFormedToken, newInvitationToken } from '@/lib/auth/invitations';

const a = { organisationId: 'a' };
const b = { organisationId: 'b' };

describe('organisation selection (SEC-L9)', () => {
  it('selects nothing without a membership', () => {
    expect(resolveSelection([], 'a')).toEqual({ selected: null, reason: 'no_membership' });
  });
  it('uses the only membership', () => {
    expect(resolveSelection([a], undefined)).toEqual({ selected: a, reason: 'only_membership' });
    expect(resolveSelection([a], 'zzz')).toEqual({ selected: a, reason: 'only_membership' });
  });
  it('never picks the first of several memberships automatically', () => {
    expect(resolveSelection([a, b], undefined)).toEqual({ selected: null, reason: 'choice_required' });
    expect(resolveSelection([b, a], undefined).selected).toBeNull();
  });
  it('honours an explicit selection only while the membership exists', () => {
    expect(resolveSelection([a, b], 'b')).toEqual({ selected: b, reason: 'explicit' });
    expect(resolveSelection([a, b], 'c')).toEqual({ selected: null, reason: 'choice_required' });
  });
});

describe('invitation tokens', () => {
  it('are 256-bit random, URL-safe and stored only as SHA-256 hex', () => {
    const t = newInvitationToken();
    expect(isWellFormedToken(t)).toBe(true);
    expect(newInvitationToken()).not.toBe(t);
    expect(hashInvitationToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInvitationToken(t)).not.toContain(t);
    expect(isWellFormedToken('short')).toBe(false);
    expect(isWellFormedToken(`${t.slice(0, 42)}/`)).toBe(false);
  });
});
