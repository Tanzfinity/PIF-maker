'use server';

import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { userClient } from '@/lib/database/server';
import { DocumentError } from '@/lib/documents/errors';
import { actingAs } from '@/lib/pif/context';
import { getT } from '@/lib/i18n/server';
import { check, runAction } from '@/lib/pif/action';
import { assertPifText } from '@/lib/validation/pif-text';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();
const country = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([A-Z]{2})?$/, 'Use a two-letter country code, for example GB.')
  .transform((v) => (v === '' ? null : v))
  .nullable();
const revision = z.coerce.number().int().min(0);

const organisationSchema = z.object({
  name: z.string().trim().min(1).max(200),
  legal_name: text(200),
  company_number: text(50),
  address_line1: text(200),
  address_line2: text(200),
  city: text(100),
  postcode: text(20),
  region: text(100),
  country,
  revision,
});

function parse<T extends z.ZodType>(schema: T, form: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(form));
  if (!r.success) throw new DocumentError('INVALID_INPUT');
  return r.data;
}

export async function updateOrganisation(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId } = await actingAs('admin');
    const { revision: rev, ...fields } = parse(organisationSchema, form);
    // The organisation name is printed on every PIF (D44).
    assertPifText({ name: fields.name }, { name: 'Business name' });
    const db = await userClient();
    check(
      await db
        .from('organisations')
        .update({ ...fields, revision: rev + 1 })
        .eq('id', organisationId)
        .select('id')
        .single(),
    );
    return (await getT())('Business details saved.');
  });
}

const rpSchema = z.object({
  id: z
    .uuid()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  name: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(500),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/),
  email: text(254),
  phone: text(50),
  market_scope: z.array(z.enum(['GB', 'NI', 'EU'])).min(1),
  revision: revision.optional(),
});

export async function saveResponsiblePerson(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const r = rpSchema.safeParse({ ...Object.fromEntries(form), market_scope: form.getAll('market_scope') });
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    const { id, revision: rev, ...fields } = r.data;
    assertPifText(
      { name: fields.name, address: fields.address, country: fields.country, email: fields.email, phone: fields.phone },
      { name: 'Responsible Person name', address: 'Responsible Person address' },
    );
    const db = await userClient();
    if (id) {
      check(
        await db
          .from('responsible_persons')
          .update({ ...fields, revision: (rev ?? 0) + 1 })
          .eq('id', id)
          .eq('organisation_id', organisationId)
          .select('id')
          .single(),
      );
      return (await getT())('Responsible Person saved.');
    }
    check(
      await db
        .from('responsible_persons')
        .insert({ ...fields, organisation_id: organisationId })
        .select('id')
        .single(),
    );
    return (await getT())('Responsible Person added.');
  });
}

export async function setResponsiblePersonArchived(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId } = await actingAs('editor');
    const r = z.object({ id: z.uuid(), revision, archive: z.enum(['1', '0']) }).safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    const db = await userClient();
    check(
      await db
        .from('responsible_persons')
        .update({
          archived_at: r.data.archive === '1' ? new Date().toISOString() : null,
          revision: r.data.revision + 1,
        })
        .eq('id', r.data.id)
        .eq('organisation_id', organisationId)
        .select('id')
        .single(),
    );
    const t = await getT();
    return r.data.archive === '1' ? t('Responsible Person archived.') : t('Responsible Person restored.');
  });
}
