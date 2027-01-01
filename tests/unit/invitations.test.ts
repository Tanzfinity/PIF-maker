/** lib/auth/invitations.ts: what the application sends, and how it behaves before migration 3970. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  hashInvitationToken,
  invitationsAvailable,
  invitationState,
  InvitationsUnavailableError,
  inviteMember,
  isWellFormedToken,
  joinOrganisation,
  newInvitationToken,
  withdrawInvitation,
} from '@/lib/auth/invitations';

const client = (answer: { data?: unknown; error?: { code: string; message: string } }) => {
  const rpc = vi.fn(async () => ({ data: answer.data ?? null, error: answer.error ?? null }));
  return { rpc, db: { rpc } as unknown as SupabaseClient };
};
const missing = { error: { code: 'PGRST202', message: 'Could not find the function' } };

describe('invitations through the session functions', () => {
  it('creating sends only the hash of the token and no actor', async () => {
    const { rpc, db } = client({ data: 'invitation-id' });
    const { token } = await inviteMember(db, { organisationId: 'org', email: 'a@example.test', role: 'editor' });
    expect(isWellFormedToken(token)).toBe(true);
    expect(rpc).toHaveBeenCalledWith('invite_member', {
      p_org: 'org',
      p_email: 'a@example.test',
      p_role: 'editor',
      p_token_hash: hashInvitationToken(token),
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(token);
  });

  it('accepting refuses a malformed token without asking the database', async () => {
    const { rpc, db } = client({});
    await expect(joinOrganisation(db, 'short')).rejects.toMatchObject({ code: 'INVITATION_INVALID' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('database refusals become the matching customer message', async () => {
    const { db } = client({ error: { code: 'P0001', message: 'INVITATION_EXPIRED: expired' } });
    await expect(joinOrganisation(db, newInvitationToken())).rejects.toMatchObject({ code: 'INVITATION_EXPIRED' });
  });
});

describe('before migration 3970 is applied', () => {
  it('invitations are reported as not available, and every call says so', async () => {
    const { db } = client(missing);
    expect(await invitationsAvailable(db)).toBe(false);
    for (const call of [
      () => inviteMember(db, { organisationId: 'org', email: 'a@example.test', role: 'viewer' }),
      () => withdrawInvitation(db, 'org', 'id'),
      () => joinOrganisation(db, newInvitationToken()),
      () => invitationState(db, newInvitationToken()),
    ])
      await expect(call()).rejects.toBeInstanceOf(InvitationsUnavailableError);
  });

  it('another failure is not mistaken for a missing migration', async () => {
    await expect(invitationsAvailable(client({ error: { code: '08006', message: 'x' } }).db)).rejects.toThrow();
    const ok = client({ data: [{ state: 'invalid', organisation_name: null, role: null }] });
    expect(await invitationsAvailable(ok.db)).toBe(true);
  });
});
