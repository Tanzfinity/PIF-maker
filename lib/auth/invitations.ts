/**
 * Organisation invitations (D79, migration 3970). Memberships are created only by the sign-up trigger
 * or by accepting an invitation. Every call goes through the signed-in user's own client: the
 * database takes the person acting from the session and checks the role, token hash, confirmed
 * invited address, expiry and single use. The plaintext token exists only in the link that is shown
 * once; the database stores its SHA-256 hash. PIF Studio sends no invitation e-mail.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { toDocumentError } from '@/lib/documents/errors';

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

/** The database does not have the invitation functions yet (migration 3970 not applied). */
export class InvitationsUnavailableError extends Error {}

function check(error: PostgrestError | null) {
  if (!error) return;
  // PostgREST: no function with this name and arguments.
  if (error.code === 'PGRST202') throw new InvitationsUnavailableError();
  throw toDocumentError(error.message);
}

/** Creates an invitation for seven days and returns the plaintext token once (for the link). */
export async function inviteMember(
  db: SupabaseClient,
  input: { organisationId: string; email: string; role: InvitationRole },
): Promise<{ invitationId: string; token: string }> {
  const token = newInvitationToken();
  const { data, error } = await db.rpc('invite_member', {
    p_org: input.organisationId,
    p_email: input.email,
    p_role: input.role,
    p_token_hash: hashInvitationToken(token),
  });
  check(error);
  return { invitationId: data as string, token };
}

export async function withdrawInvitation(db: SupabaseClient, organisationId: string, invitationId: string) {
  const { error } = await db.rpc('withdraw_invitation', { p_org: organisationId, p_invitation: invitationId });
  check(error);
}

/** Accepts an invitation for the signed-in user. Refusals carry an INVITATION_* or related error code. */
export async function joinOrganisation(
  db: SupabaseClient,
  token: string,
): Promise<{ organisationId: string; role: InvitationRole }> {
  if (!isWellFormedToken(token)) throw toDocumentError('INVITATION_INVALID: malformed');
  const { data, error } = await db.rpc('join_organisation', { p_token_hash: hashInvitationToken(token) });
  check(error);
  const row = (data as { organisation_id: string; role: InvitationRole }[])[0];
  return { organisationId: row.organisation_id, role: row.role };
}

export type ClosedInvitationState =
  'invalid' | 'used' | 'withdrawn' | 'expired' | 'wrong_account' | 'email_not_confirmed' | 'already_member';
export type InvitationState =
  { state: 'open'; organisationName: string; role: InvitationRole } | { state: ClosedInvitationState };

/** What a link would do for the signed-in user. Read-only; accepting decides again. */
export async function invitationState(db: SupabaseClient, token: string): Promise<InvitationState> {
  const { data, error } = await db.rpc('invitation_state', { p_token_hash: hashInvitationToken(token) });
  check(error);
  const row = (data as { state: string; organisation_name: string; role: InvitationRole }[])[0];
  return row.state === 'open'
    ? { state: 'open', organisationName: row.organisation_name, role: row.role }
    : { state: row.state as ClosedInvitationState };
}

/** False while migration 3970 is not applied. Asks about a token that cannot exist. */
export async function invitationsAvailable(db: SupabaseClient): Promise<boolean> {
  try {
    await invitationState(db, '');
    return true;
  } catch (e) {
    if (e instanceof InvitationsUnavailableError) return false;
    throw e;
  }
}
