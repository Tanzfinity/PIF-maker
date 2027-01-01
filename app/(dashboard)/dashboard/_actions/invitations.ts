'use server';
/**
 * Team invitations by link (D79). Every database call uses the signed-in user's own client; the
 * functions of migration 3970 take the person acting from the session and check the role again.
 * No e-mail is sent: the inviter copies the link, which is returned once and never stored.
 */
import { refresh } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import {
  InvitationsUnavailableError,
  inviteMember,
  joinOrganisation,
  withdrawInvitation,
} from '@/lib/auth/invitations';
import { getMemberships } from '@/lib/auth/session';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { DocumentError, userMessage, type DocumentErrorCode } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { str } from '@/lib/pif/action';
import { actingAs, pinCurrentSelection } from '@/lib/pif/context';

export type InviteState = { error?: string; created?: { link: string; email: string } } | undefined;

/** Where the general message does not fit an invitation. */
const INVITE_MESSAGE: Partial<Record<DocumentErrorCode, string>> = /* i18n */ {
  INVALID_INPUT: 'Enter a valid e-mail address and choose a role.',
  ALREADY_MEMBER: 'This person is already in your organisation.',
  RATE_LIMITED: 'Your organisation has created many invitations in the last hour. Please try again later.',
  NOT_FOUND: 'This invitation is no longer open. It may have been accepted or withdrawn.',
};

/** The customer message for a failure, as in runAction: redirects pass through, nothing internal is shown. */
async function failure(e: unknown): Promise<{ error: string }> {
  unstable_rethrow(e);
  const t = await getT();
  if (e instanceof InvitationsUnavailableError) {
    return { error: t('Invitations are not available yet. Nothing was changed.') };
  }
  if (!(e instanceof DocumentError) && !(e instanceof Error && e.message === 'FORBIDDEN')) {
    console.error('invitation action failed', e instanceof Error ? e.name : 'unknown');
  }
  return { error: t(userMessage(e)) };
}

/** The same for the inviter, with the messages above. */
async function inviterFailure(e: unknown): Promise<{ error: string }> {
  const t = await getT();
  const code = e instanceof DocumentError ? e.code : undefined;
  return code && INVITE_MESSAGE[code] ? { error: t(INVITE_MESSAGE[code]) } : failure(e);
}

export async function createInvitationAction(_: InviteState, form: FormData): Promise<InviteState> {
  try {
    const { organisationId, org } = await actingAs('admin');
    const input = z
      .object({ email: z.email().max(320), role: z.enum(['viewer', 'editor', 'admin']) })
      .safeParse({ email: str(form, 'email'), role: form.get('role') });
    if (!input.success) throw new DocumentError('INVALID_INPUT');
    // D79: the database refuses this too; checked here for a clear answer.
    if (input.data.role === 'admin' && org.role !== 'owner') throw new DocumentError('FORBIDDEN');
    const { token } = await inviteMember(await userClient(), { organisationId, ...input.data });
    refresh();
    const base = serverEnv().APP_URL.replace(/\/$/, '');
    return {
      created: { link: `${base}/dashboard/invitations/accept?token=${token}`, email: input.data.email.toLowerCase() },
    };
  } catch (e) {
    return inviterFailure(e);
  }
}

export async function withdrawInvitationAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { organisationId } = await actingAs('admin');
    const id = z.uuid().safeParse(form.get('invitation_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    await withdrawInvitation(await userClient(), organisationId, id.data);
    refresh();
    return { message: (await getT())('Invitation withdrawn.') };
  } catch (e) {
    return inviterFailure(e);
  }
}

/**
 * Accepts an invitation for the signed-in user. The current working organisation is pinned first,
 * so joining another organisation never changes where the user is working.
 */
export async function joinOrganisationAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const token = str(form, 'token');
    if (!token) throw new DocumentError('INVITATION_INVALID');
    await pinCurrentSelection();
    const joined = await joinOrganisation(await userClient(), token);
    const memberships = await getMemberships();
    const name = memberships.find((m) => m.organisationId === joined.organisationId)?.organisationName ?? '';
    refresh();
    const t = await getT();
    return {
      message:
        memberships.length > 1
          ? t('You joined {organisation}. You are still working in your current organisation.', { organisation: name })
          : t('You joined {organisation}.', { organisation: name }),
    };
  } catch (e) {
    return failure(e);
  }
}
