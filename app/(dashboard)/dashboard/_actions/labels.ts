'use server';

/** Label maker (stage 1). Every write goes through RLS as the signed-in user; roles are checked again here. */
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { DocumentError, toDocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { labelMark } from '@/lib/labels/finish';
import { checkLabel, detailsSchema, SIZE } from '@/lib/labels/label';
import { loadLabel } from '@/lib/labels/load';
import { check, runAction } from '@/lib/pif/action';
import { actingAs } from '@/lib/pif/context';
import { assertPifText } from '@/lib/validation/pif-text';

const page = (productId: string, labelId = '') => `/dashboard/products/${productId}${labelId && `/labels/${labelId}`}`;

function parse<T extends z.ZodType>(schema: T, form: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(form));
  if (!r.success) throw new DocumentError('INVALID_INPUT');
  return r.data;
}
const name = z.string().trim().min(1).max(80);
const optionalId = z.union([z.uuid(), z.literal('').transform(() => null)]);
const mm = ([min, max]: readonly [number, number]) =>
  z
    .string()
    .trim()
    .transform((v) => Number(v.replace(',', '.')))
    .pipe(z.number().min(min).max(max))
    .transform((v) => Math.round(v * 10) / 10);

export async function createLabel(_: ActionState, form: FormData): Promise<ActionState> {
  let to = '';
  const res = await runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const f = parse(z.object({ product_id: z.uuid(), name }), form);
    const db = await userClient();
    const mine = { organisation_id: organisationId };
    check(await db.from('products').select('id').eq('id', f.product_id).match(mine).maybeSingle());
    // Starts from what the product already has: its British PIF, otherwise the newest formula and the only person.
    const [pif, formulas, people] = await Promise.all([
      db
        .from('pif_records')
        .select('formulation_id, responsible_person_id')
        .match({ ...mine, product_id: f.product_id, market: 'GB' })
        .neq('lifecycle_status', 'archived')
        .maybeSingle(),
      db
        .from('product_formulations')
        .select('id')
        .match({ ...mine, product_id: f.product_id })
        .order('version_no', { ascending: false })
        .limit(1),
      db.from('responsible_persons').select('id').match(mine).is('archived_at', null).limit(2),
    ]);
    const only = people.data?.length === 1 ? people.data[0].id : null;
    const { id } = check(
      await db
        .from('product_labels')
        .insert({
          ...mine,
          ...f,
          formulation_id: pif.data?.formulation_id ?? formulas.data?.[0]?.id ?? null,
          responsible_person_id: pif.data?.responsible_person_id ?? only,
          details: detailsSchema.parse({}),
        })
        .select('id')
        .single(),
    );
    to = page(f.product_id, id);
  });
  if (to) redirect(to);
  return res;
}

export async function saveLabel(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const f = parse(
      z.object({
        id: z.uuid(),
        product_id: z.uuid(),
        revision: z.coerce.number().int().min(0),
        name,
        formulation_id: optionalId,
        responsible_person_id: optionalId,
        shape: z.enum(['rectangle', 'round']),
        width_mm: mm(SIZE.width),
        height_mm: mm(SIZE.height).optional(),
      }),
      form,
    );
    const details = detailsSchema.parse(Object.fromEntries(form));
    // An amount or month that was typed but cannot be used is refused, never dropped silently.
    const typed = (k: string) => String(form.get(k) ?? '').trim() !== '';
    if (
      (typed('content_value') && details.content_value === null) ||
      (typed('opened_months') && details.opened_months === null) ||
      (typed('best_before') && !details.best_before) ||
      ['function_text', 'directions', 'warnings', 'allergens', 'origin_country', 'batch_code'].some(
        (k) => typed(k) && !details[k as 'directions'],
      )
    )
      throw new DocumentError('INVALID_INPUT');
    assertPifText(details);
    const height_mm = f.shape === 'round' ? f.width_mm : f.height_mm;
    if (height_mm === undefined) throw new DocumentError('INVALID_INPUT');
    const db = await userClient();
    if (f.formulation_id)
      check(
        await db
          .from('product_formulations')
          .select('id')
          .match({ id: f.formulation_id, product_id: f.product_id, organisation_id: organisationId })
          .maybeSingle(),
      );
    const { id, product_id, revision, ...fields } = f;
    check(
      await db
        .from('product_labels')
        .update({ ...fields, height_mm, details, revision: revision + 1 })
        .match({ id, product_id, organisation_id: organisationId })
        .select('id')
        .maybeSingle(),
    );
    return (await getT())('Label saved.');
  });
}

/** The customer confirms the saved label. It counts once; finishing it again after a change is free. */
export async function finishLabel(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user } = await actingAs('editor');
    const f = parse(
      z.object({
        id: z.uuid(),
        product_id: z.uuid(),
        revision: z.coerce.number().int().min(0),
        mark: z.string(),
        sure: z.literal('on'),
      }),
      form,
    );
    const label = await loadLabel(await userClient(), organisationId, f.product_id, f.id);
    if (!label) throw new DocumentError('NOT_FOUND');
    const mark = labelMark(label.input, label.size);
    // The product, the formula or the person can change without the label: confirm only what was shown.
    if (label.row.revision !== f.revision || mark !== f.mark) throw new DocumentError('CONFLICT');
    if (checkLabel(label.input).some((c) => !c.done)) throw new DocumentError('INVALID_STATE');
    const { error } = await serviceClient().rpc('finish_label', {
      p_org: organisationId,
      p_actor: user.id,
      p_label: f.id,
      p_revision: f.revision,
      p_mark: mark,
    });
    if (error) throw toDocumentError(error.message);
    return (await getT())('Label finished.');
  });
}

export async function deleteLabel(_: ActionState, form: FormData): Promise<ActionState> {
  let to = '';
  const res = await runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const f = parse(z.object({ id: z.uuid(), product_id: z.uuid(), sure: z.literal('on') }), form);
    const db = await userClient();
    check(
      await db
        .from('product_labels')
        .delete()
        .match({ id: f.id, product_id: f.product_id, organisation_id: organisationId })
        .select('id')
        .maybeSingle(),
    );
    to = page(f.product_id);
  });
  if (to) redirect(to);
  return res;
}
