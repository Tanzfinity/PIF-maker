'use server';
/**
 * Assistant actions (Milestone 3). Every action names its organisation explicitly and is checked
 * against the user's selection (aiActor); the database checks the role again. Nothing an AI
 * proposes changes a record until a person accepts it here.
 */
import { cookies } from 'next/headers';
import type { ActionState } from '@/components/forms/action-form';
import { serviceClient } from '@/lib/database/service';
import { userClient } from '@/lib/database/server';
import { DocumentError } from '@/lib/documents/errors';
import { AI_DISCLOSURE_VERSION } from '@/lib/ai/disclosure';
import { AI_MESSAGES } from '@/lib/ai/messages';
import { runConfiguredAiTask } from '@/lib/ai/server';
import { isTaskId } from '@/lib/ai/tasks';
import { getMemberships, requireUser } from '@/lib/auth/session';
import { check, runAction, str } from '@/lib/pif/action';
import { aiActor, ORG_COOKIE } from '@/lib/pif/context';
import { recomputeCompleteness } from '@/lib/pif/records';
import { STEP_SCHEMAS, isEditableStep } from '@/lib/pif/steps';
import { plural } from '@/lib/regulatory/completeness/v1';

const uuid = /^[0-9a-f-]{36}$/;
const id = (form: FormData, name: string) => {
  const v = str(form, name);
  if (!v || !uuid.test(v)) throw new DocumentError('INVALID_INPUT');
  return v;
};
const scopeOf = (form: FormData) => {
  const s = str(form, 'scope');
  if (s !== 'general_documents' && s !== 'formulation_data') throw new DocumentError('INVALID_INPUT');
  return s;
};

export async function selectOrganisation(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const org = id(form, 'organisation_id');
    const m = (await getMemberships()).find((x) => x.organisationId === org);
    if (!m) throw new DocumentError('FORBIDDEN');
    (await cookies()).set(ORG_COOKIE, org, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    });
    return `Working for ${m.organisationName}.`;
  });
}

export async function giveAiConsent(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = scopeOf(form);
    if (form.get('acknowledge') !== 'yes') throw new DocumentError('CONFIRMATION_REQUIRED');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    check(
      await serviceClient().rpc('record_ai_consent', {
        p_org: organisationId,
        p_actor: user.id,
        p_scope: scope,
        p_disclosure_version: AI_DISCLOSURE_VERSION,
      }),
    );
    return 'Agreement recorded.';
  });
}

export async function withdrawAiConsent(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = scopeOf(form);
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const r = await serviceClient().rpc('withdraw_ai_consent', {
      p_org: organisationId,
      p_actor: user.id,
      p_scope: scope,
    });
    if (r.error) check(r);
    return 'Withdrawn. The assistant will not process this kind of data from now on.';
  });
}

export async function setDocumentAiExclusion(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const doc = id(form, 'document_id');
    const exclude = str(form, 'exclude') === 'true';
    const { organisationId } = await aiActor(str(form, 'organisation_id'), 'editor');
    // The customer's own session writes the column (RLS and column grants apply).
    const db = await userClient();
    check(
      await db
        .from('pif_documents')
        .update({ ai_excluded: exclude })
        .eq('id', doc)
        .eq('organisation_id', organisationId)
        .select('id')
        .single(),
    );
    return exclude ? 'Excluded from AI processing.' : 'The assistant may now read this document.';
  });
}

export async function runAssistant(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const task = str(form, 'task') ?? '';
    if (!isTaskId(task)) throw new DocumentError('INVALID_INPUT');
    const documentId = id(form, 'document_id');
    const recordId = id(form, 'record_id');
    const formulation = str(form, 'formulation_id');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'editor');
    const r = await runConfiguredAiTask({
      organisationId,
      actorId: user.id,
      task,
      documentId,
      recordId,
      formulationId: formulation && uuid.test(formulation) ? formulation : null,
    });
    if (!r.ok) return { error: AI_MESSAGES[r.code] };
    const notes: string[] = [];
    if (r.stats.unverified_dropped)
      notes.push(
        `${plural(r.stats.unverified_dropped, 'item', 'items')} without a verifiable source ${r.stats.unverified_dropped === 1 ? 'was' : 'were'} left out`,
      );
    if (r.stats.blocked_assertions)
      notes.push(
        `${plural(r.stats.blocked_assertions, 'statement was', 'statements were')} withheld by the regulatory wording check`,
      );
    return runAction(
      async () =>
        `${plural(r.suggestions, 'suggestion', 'suggestions')} ready for your review${r.cacheHit ? ' (from an earlier identical request)' : ''}.` +
        (notes.length ? ` ${notes.join('; ')}.` : ''),
    );
  } catch (e) {
    return runAction(async () => {
      throw e;
    });
  }
}

export async function decideSuggestion(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const suggestion = id(form, 'suggestion_id');
    const accept = str(form, 'decision') === 'accept';
    const replace = form.get('replace_existing') === 'yes';
    const edited = form.get('value');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'editor');
    const db = serviceClient();
    const { data: s } = await db
      .from('ai_suggestions')
      .select('target, target_step, target_field, pif_record_id, proposed')
      .eq('id', suggestion)
      .eq('organisation_id', organisationId)
      .maybeSingle<{
        target: string;
        target_step: number | null;
        target_field: string | null;
        pif_record_id: string | null;
        proposed: unknown;
      }>();
    if (!s) throw new DocumentError('NOT_FOUND');
    let value: unknown = null;
    if (accept && s.target === 'section_field' && typeof edited === 'string') {
      const t = edited.trim();
      if (!t) throw new DocumentError('INVALID_INPUT');
      if (t !== s.proposed) value = t;
    }
    // The accepted value must also satisfy the wizard's own field rules.
    if (accept && s.target === 'section_field' && s.target_step && s.target_field && isEditableStep(s.target_step)) {
      const shape = STEP_SCHEMAS[s.target_step].shape as Record<
        string,
        { safeParse: (v: unknown) => { success: boolean } }
      >;
      if (!shape[s.target_field]?.safeParse(value ?? s.proposed).success) throw new DocumentError('INVALID_INPUT');
    }
    check(
      await db.rpc('decide_ai_suggestion', {
        p_org: organisationId,
        p_actor: user.id,
        p_suggestion: suggestion,
        p_accept: accept,
        p_replace_existing: replace,
        p_value: value,
      }),
    );
    if (accept && s.pif_record_id) await recomputeCompleteness(db, organisationId, s.pif_record_id);
    return accept ? 'Accepted and saved to your record.' : 'Rejected. Nothing was changed.';
  });
}
