'use server';
/**
 * Organisation selection (Milestone 6 Stage 1, SEC-H1, SEC-L9).
 * The selection is explicit and checked against the user's memberships on every request.
 */
import { redirect } from 'next/navigation';
import type { ActionState } from '@/components/forms/action-form';
import { DocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { runAction, str } from '@/lib/pif/action';
import { setSelectedOrganisation } from '@/lib/pif/context';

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
    return (await getT())('Working for {name}.', { name: m.organisationName });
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
