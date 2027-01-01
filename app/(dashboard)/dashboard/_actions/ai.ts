'use server';
/**
 * The only customer AI action left (ADR 0003, Amendment 1 to §3): withdrawing a consent that was
 * given before the amendment. There is no action that gives consent, lifts a document's exclusion,
 * runs an AI task or accepts a stored suggestion (see "Conditions for any future AI feature" there).
 */
import type { ActionState } from '@/components/forms/action-form';
import { translated } from '@/components/pif/messages';
import { serviceClient } from '@/lib/database/service';
import { DocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { check, runAction, str } from '@/lib/pif/action';
import { aiActor } from '@/lib/pif/context';

export async function withdrawAiConsent(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await getT();
  const res = await runAction(async () => {
    const scope = str(form, 'scope');
    if (scope !== 'general_documents' && scope !== 'formulation_data') throw new DocumentError('INVALID_INPUT');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const r = await serviceClient().rpc('withdraw_ai_consent', {
      p_org: organisationId,
      p_actor: user.id,
      p_scope: scope,
    });
    if (r.error) check(r);
    return t('Withdrawn.');
  });
  return translated(t, res);
}
