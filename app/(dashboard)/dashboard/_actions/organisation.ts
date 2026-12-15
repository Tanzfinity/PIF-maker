'use server';
/**
 * Organisation selection and invitation acceptance (Milestone 6 Stage 1, SEC-H1, SEC-L9).
 * The selection is explicit and checked against the user's memberships on every request.
 */
import { redirect } from 'next/navigation';
import type { ActionState } from '@/components/forms/action-form';
import { acceptInvitation as accept } from '@/lib/auth/invitations';
import { getMemberships, requireUser } from '@/lib/auth/session';
import { serviceClient } from '@/lib/database/service';
import { DocumentError } from '@/lib/documents/errors';
import { runAction, str } from '@/lib/pif/action';
import { pinCurrentSelection, setSelectedOrganisation } from '@/lib/pif/context';

const uuid = /^[0-9a-f-]{36}$/;

function organisationIdOf(form: FormData) {
  const v = str(form, 'organisation_id');
  if (!v || !uuid.test(v)) throw new DocumentError('INVALID_INPUT');
  return v;
}

/** Switches the working organisation (stays on the current page). */
export async function selectOrganisation(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const m = await setSelectedOrganisation(organisationIdOf(form));
    return `Working for ${m.organisationName}.`;
  });
}

/** Switches the working organisation from the selection page and opens the dashboard. */
export async function chooseOrganisation(_: ActionState, form: FormData): Promise<ActionState> {
  const res = await runAction(async () => {
    await setSelectedOrganisation(organisationIdOf(form));
  });
  if (res?.error) return res;
  redirect('/dashboard');
}

/**
 * Accepts an invitation for the signed-in user. The current working organisation is pinned first,
 * so joining another organisation never changes where the user is working.
 */
export async function acceptInvitationAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    const token = str(form, 'token');
    if (!token) throw new DocumentError('INVITATION_INVALID');
    await pinCurrentSelection();
    const joined = await accept(serviceClient(), user.id, token);
    const name = (await getMemberships()).find((m) => m.organisationId === joined.organisationId)?.organisationName;
    return `You joined ${name ?? 'the organisation'} as ${joined.role}. You are still working in your current organisation; use “Switch organisation” to change.`;
  });
}
