'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { DocumentError, toDocumentError, UnsupportedTextError, userMessage } from '@/lib/documents/errors';
import { actingAs } from '@/lib/pif/context';
import { check, runAction } from '@/lib/pif/action';
import { recomputeCompleteness } from '@/lib/pif/records';
import { isEditableStep, STEP_SCHEMAS } from '@/lib/pif/steps';
import { plural } from '@/lib/regulatory/completeness/v1';
import { assertPifText } from '@/lib/validation/pif-text';

export async function createPifRecord(_: ActionState, form: FormData): Promise<ActionState> {
  let target = '';
  const res = await runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const r = z
      .object({ product_id: z.uuid(), market: z.enum(['GB', 'NI', 'EU']) })
      .safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    const db = await userClient();
    // The newest profile for the market that is not retired. Profiles are draft until a
    // qualified professional reviews them (D13); the review page says so.
    const profile = check(
      await db
        .from('regulatory_profiles')
        .select('id')
        .eq('market', r.data.market)
        .neq('status', 'retired')
        .order('version', { ascending: false })
        .limit(1)
        .single(),
    );
    const rec = check(
      await db
        .from('pif_records')
        .insert({
          organisation_id: organisationId,
          product_id: r.data.product_id,
          market: r.data.market,
          regulatory_profile_id: profile.id,
        })
        .select('id')
        .single(),
    );
    await recomputeCompleteness(serviceClient(), organisationId, rec.id);
    target = `/dashboard/pifs/${rec.id}/1`;
  });
  if (target) redirect(target);
  return res;
}

export type SaveSectionResult =
  { ok: true; revision: number; savedAt: string } | { ok: false; error: string; conflict?: boolean; field?: string };

/**
 * Autosave of one wizard step. The client sends the revision it loaded; the database refuses the
 * write (CONFLICT) if anyone saved in between, so a newer change is never silently overwritten.
 */
export async function saveSection(input: {
  recordId: string;
  step: number;
  revision: number;
  data: Record<string, unknown>;
  completed?: boolean;
}): Promise<SaveSectionResult> {
  try {
    const { organisationId } = await actingAs('editor');
    const base = z
      .object({
        recordId: z.uuid(),
        step: z.number().int(),
        revision: z.number().int().min(0),
        completed: z.boolean().optional(),
      })
      .safeParse(input);
    if (!base.success || !isEditableStep(base.data.step)) throw new DocumentError('INVALID_INPUT');
    const data = STEP_SCHEMAS[base.data.step].strict().safeParse(input.data);
    if (!data.success) throw new DocumentError('INVALID_INPUT');
    assertPifText(data.data);
    const db = await userClient();
    const { data: row, error } = await db
      .from('pif_sections')
      .update({
        data: data.data,
        revision: base.data.revision + 1,
        ...(base.data.completed === undefined ? {} : { completed: base.data.completed }),
      })
      .eq('pif_record_id', base.data.recordId)
      .eq('organisation_id', organisationId)
      .eq('step', base.data.step)
      .select('revision, updated_at')
      .single();
    if (error) throw toDocumentError(error.message);
    await recomputeCompleteness(serviceClient(), organisationId, base.data.recordId);
    return { ok: true, revision: row.revision as number, savedAt: row.updated_at as string };
  } catch (e) {
    return {
      ok: false,
      error: userMessage(e),
      conflict: e instanceof DocumentError && e.code === 'CONFLICT',
      // D44: the field holding a character a PIF cannot print, so the form can show it there.
      field: e instanceof UnsupportedTextError ? e.field : undefined,
    };
  }
}

/** Remembers the step the user last opened (resume). Viewers simply do not record it. */
export async function rememberStep(recordId: string, step: number) {
  try {
    const { organisationId } = await actingAs('editor');
    if (!z.uuid().safeParse(recordId).success || step < 1 || step > 7) return;
    const db = await userClient();
    await db
      .from('pif_records')
      .update({ current_step: step })
      .eq('id', recordId)
      .eq('organisation_id', organisationId);
  } catch {
    // Best effort only.
  }
}

export async function recheckCompleteness(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId } = await actingAs('viewer');
    const id = z.uuid().safeParse(form.get('record_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    const r = await recomputeCompleteness(serviceClient(), organisationId, id.data);
    return r.supplied
      ? 'Checked: all required items are present. This is not a safety or compliance determination.'
      : `Checked: ${plural(r.blockingMissing.length, 'required item', 'required items')} missing.`;
  });
}
