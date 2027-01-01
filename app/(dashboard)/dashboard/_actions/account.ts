'use server';
/**
 * Account (profile) settings. Only the columns the existing column grant lets a user update on
 * their own profile row are used (migration 0500: update (full_name, locale, marketing_opt_in),
 * policy profiles_update: id = auth.uid()). Version 1 exposes the display name only. The write goes
 * through the RLS-scoped user client.
 */
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { DocumentError, toDocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { runAction } from '@/lib/pif/action';

const schema = z.object({ full_name: z.string().trim().max(200) });

export async function updateProfile(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    const parsed = schema.safeParse({ full_name: form.get('full_name') ?? '' });
    if (!parsed.success) throw new DocumentError('INVALID_INPUT');
    const db = await userClient();
    const { data, error } = await db
      .from('profiles')
      .update({ full_name: parsed.data.full_name || null })
      .eq('id', user.id)
      .select('id');
    if (error) throw toDocumentError(error.message);
    if (!data?.length) throw new DocumentError('NOT_FOUND');
    return (await getT())('Your name was saved.');
  });
}
