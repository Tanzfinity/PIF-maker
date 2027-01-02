'use server';

import { redirect } from 'next/navigation';
import { refresh } from 'next/cache';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { DocumentError, toDocumentError, userMessage } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { actingAs } from '@/lib/pif/context';
import { check, runAction } from '@/lib/pif/action';
import { assertPifText } from '@/lib/validation/pif-text';
import { fieldLabel } from '@/lib/validation/writing-systems';

const ingredientLabels = (row: number) =>
  Object.fromEntries(
    ['trade_name', 'inci_name', 'cas_no', 'concentration_original', 'function', 'supplier_name'].map((k) => [
      k,
      `Ingredient ${row}, ${fieldLabel(k).toLowerCase()}`,
    ]),
  );

/** Runs the action; a refusal comes back in the user's language (the English text is the key). */
async function run(fn: () => Promise<string | void>): Promise<ActionState> {
  const res = await runAction(fn);
  return res?.error ? { ...res, error: (await getT())(res.error) } : res;
}

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const productSchema = z.object({
  name: z.string().trim().min(1).max(200),
  brand: opt(200),
  category: opt(100),
  product_type: opt(100),
  intended_purpose: opt(2000),
  description: opt(5000),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new DocumentError('INVALID_INPUT');
  return r.data;
}

export async function createProduct(_: ActionState, form: FormData): Promise<ActionState> {
  let id = '';
  const res = await run(async () => {
    const { organisationId } = await actingAs('editor');
    const fields = parse(productSchema, Object.fromEntries(form));
    assertPifText(fields);
    const db = await userClient();
    id = check(
      await db
        .from('products')
        .insert({ ...fields, organisation_id: organisationId })
        .select('id')
        .single(),
    ).id;
  });
  if (id) redirect(`/dashboard/products/${id}`);
  return res;
}

export async function updateProduct(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const { id, revision, ...fields } = parse(
      productSchema.extend({ id: z.uuid(), revision: z.coerce.number().int().min(0) }),
      Object.fromEntries(form),
    );
    assertPifText(fields);
    const db = await userClient();
    check(
      await db
        .from('products')
        .update({ ...fields, revision: revision + 1 })
        .eq('id', id)
        .eq('organisation_id', organisationId)
        .select('id')
        .single(),
    );
    const t = await getT();
    return t('Product saved. PIFs already started keep their own copy of step 1; update them in the wizard.');
  });
}

export async function setProductArchived(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const r = parse(
      z.object({ id: z.uuid(), revision: z.coerce.number().int().min(0), archive: z.enum(['1', '0']) }),
      Object.fromEntries(form),
    );
    const db = await userClient();
    check(
      await db
        .from('products')
        .update({ archived_at: r.archive === '1' ? new Date().toISOString() : null, revision: r.revision + 1 })
        .eq('id', r.id)
        .eq('organisation_id', organisationId)
        .select('id')
        .single(),
    );
    const t = await getT();
    return r.archive === '1' ? t('Product archived.') : t('Product restored.');
  });
}

/** A scent is a product of its own (formula, PIF, label) that counts together with its main product. */
export async function addScent(_: ActionState, form: FormData): Promise<ActionState> {
  let id = '';
  const res = await run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = parse(z.object({ product_id: z.uuid(), name: productSchema.shape.name }), Object.fromEntries(form));
    assertPifText({ name: r.name });
    id = check(
      await serviceClient().rpc('add_scent', {
        p_org: organisationId,
        p_actor: user.id,
        p_product: r.product_id,
        p_name: r.name,
      }),
    ) as string;
  });
  if (id) redirect(`/dashboard/products/${id}`);
  return res;
}

export async function detachScent(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = parse(z.object({ id: z.uuid() }), Object.fromEntries(form));
    const { error } = await serviceClient().rpc('detach_scent', {
      p_org: organisationId,
      p_actor: user.id,
      p_product: r.id,
    });
    if (error) throw toDocumentError(error.message);
    return (await getT())('This is now a separate product.');
  });
}

export async function createFormulation(_: ActionState, form: FormData): Promise<ActionState> {
  let target = '';
  const res = await run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = parse(
      z.object({
        product_id: z.uuid(),
        label: z.string().trim().max(50).optional(),
        copy_from: z
          .uuid()
          .optional()
          .or(z.literal('').transform(() => undefined)),
      }),
      Object.fromEntries(form),
    );
    assertPifText({ version_label: r.label });
    const id = check(
      await serviceClient().rpc('create_formulation', {
        p_org: organisationId,
        p_actor: user.id,
        p_product: r.product_id,
        p_label: r.label ?? null,
        p_copy_from: r.copy_from ?? null,
      }),
    ) as string;
    target = `/dashboard/products/${r.product_id}/formulations/${id}`;
  });
  if (target) redirect(target);
  return res;
}

export async function updateFormulationDetails(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const r = parse(
      z.object({
        id: z.uuid(),
        revision: z.coerce.number().int().min(0),
        version_label: opt(50),
        notes: opt(5000),
      }),
      Object.fromEntries(form),
    );
    assertPifText({ version_label: r.version_label, notes: r.notes });
    const db = await userClient();
    check(
      await db
        .from('product_formulations')
        .update({ version_label: r.version_label ?? null, notes: r.notes ?? null, revision: r.revision + 1 })
        .eq('id', r.id)
        .eq('organisation_id', organisationId)
        .select('id')
        .single(),
    );
    const t = await getT();
    return t('Formulation details saved.');
  });
}

const ingredientSchema = z.object({
  id: z.uuid().optional(),
  trade_name: opt(200),
  inci_name: opt(300),
  cas_no: opt(100),
  concentration_value: z.number().min(0).max(100).nullable(),
  concentration_unit: z.enum(['%', '% w/w', '% v/v', 'mg/kg', 'ppm']).default('%'),
  concentration_original: opt(100),
  function: opt(200),
  supplier_name: opt(200),
});

export type IngredientInput = z.input<typeof ingredientSchema>;
export type SaveIngredientsResult = { ok: true; revision: number } | { ok: false; error: string; conflict?: boolean };

/** Saves the complete ingredient list atomically; refuses if someone else saved in the meantime. */
export async function saveIngredients(input: {
  formulationId: string;
  revision: number;
  items: IngredientInput[];
}): Promise<SaveIngredientsResult> {
  try {
    const { organisationId, user } = await actingAs('editor');
    const r = parse(
      z.object({
        formulationId: z.uuid(),
        revision: z.number().int().min(0),
        items: z.array(ingredientSchema).max(300),
      }),
      input,
    );
    r.items.forEach((item, n) => {
      const { id: _id, ...text } = item;
      void _id;
      assertPifText(text, ingredientLabels(n + 1));
    });
    const { data, error } = await serviceClient().rpc('save_formulation_ingredients', {
      p_org: organisationId,
      p_actor: user.id,
      p_formulation: r.formulationId,
      p_expected_revision: r.revision,
      p_items: r.items,
    });
    if (error) throw toDocumentError(error.message);
    refresh();
    return { ok: true, revision: data as number };
  } catch (e) {
    const err = e instanceof DocumentError ? e : null;
    return { ok: false, error: (await getT())(userMessage(e)), conflict: err?.code === 'CONFLICT' };
  }
}
