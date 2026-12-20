/**
 * Organisation invitations (Milestone 6 Stage 1, SEC-H1). Memberships are created only by the
 * sign-up trigger or by accepting an invitation through the service-only SQL function
 * `accept_invitation`, which checks the token hash, the intended confirmed e-mail address, expiry
 * and single use. The plaintext token exists only in the invitation link; the database stores its
 * SHA-256 hash. There is no invitation-sending UI yet; member management is in /dashboard/members (Batch 2).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { toDocumentError } from '@/lib/documents/errors';

export const INVITATION_DEFAULT_SECONDS = 7 * 24 * 3600;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** 256 bits from the operating system's CSPRNG, URL-safe. */
export function newInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isWellFormedToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && TOKEN_FORMAT.test(token);
}

export type InvitationRole = 'viewer' | 'editor' | 'admin';

/** Creates an invitation and returns the plaintext token once (for the link). Server only. */
export async function createInvitation(
  db: SupabaseClient,
  input: { organisationId: string; actorId: string; email: string; role: InvitationRole; expiresInSeconds?: number },
): Promise<{ invitationId: string; token: string }> {
  const token = newInvitationToken();
  const { data, error } = await db.rpc('create_invitation', {
    p_org: input.organisationId,
    p_actor: input.actorId,
    p_email: input.email,
    p_role: input.role,
    p_token_hash: hashInvitationToken(token),
    p_expires_in_seconds: input.expiresInSeconds ?? INVITATION_DEFAULT_SECONDS,
  });
  if (error) throw toDocumentError(error.message);
  return { invitationId: data as string, token };
}

/** Accepts an invitation for `userId`. Refusals carry an INVITATION_* or related error code. */
export async function acceptInvitation(
  db: SupabaseClient,
  userId: string,
  token: string,
): Promise<{ organisationId: string; role: InvitationRole }> {
  if (!isWellFormedToken(token)) throw toDocumentError('INVITATION_INVALID: malformed');
  const { data, error } = await db.rpc('accept_invitation', {
    p_user: userId,
    p_token_hash: hashInvitationToken(token),
  });
  if (error) throw toDocumentError(error.message);
  const row = (data as { organisation_id: string; role: InvitationRole }[])[0];
  return { organisationId: row.organisation_id, role: row.role };
}
