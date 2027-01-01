'use server';

import { redirect } from 'next/navigation';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { translated } from '@/components/pif/messages';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { DocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import type { SaveSectionResult } from '@/lib/pif/autosave';
import { actingAs, selectedOrganisation } from '@/lib/pif/context';
import { check, runAction } from '@/lib/pif/action';
import { recomputeCompleteness } from '@/lib/pif/records';
import { saveSectionAs, type SaveSectionInput } from '@/lib/pif/save-section';

/** runAction with its refusals in the language of the page. */
const run = async (fn: () => Promise<string | void>) => translated(await getT(), await runAction(fn));

export async function createPifRecord(_: ActionState, form: FormData): Promise<ActionState> {
  let target = '';
  const res = await run(async () => {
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

/**
 * Autosave of one wizard step (WP1; rules and outcomes in lib/pif/save-section.ts). The database
 * refuses the write (CONFLICT) if anyone saved in between, so a newer change is never silently
 * overwritten. A missing session is returned, not redirected: a redirect would lose the text.
 */
export async function saveSection(input: SaveSectionInput): Promise<SaveSectionResult> {
  const db = await userClient();
  return saveSectionAs(
    {
      db,
      current: async () => {
        const { data, error } = await db.auth.getUser();
        if (!data.user) {
          // The sign-in service did not answer: that says nothing about the session.
          if (isAuthRetryableFetchError(error)) throw error;
          return null;
        }
        const { selected } = await selectedOrganisation();
        return {
          userId: data.user.id,
          organisationId: selected?.organisationId ?? null,
          role: selected?.role ?? null,
        };
      },
      recomputeCompleteness: (org, record) => recomputeCompleteness(serviceClient(), org, record),
    },
    input,
  );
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
  return run(async () => {
    const { organisationId } = await actingAs('viewer');
    const id = z.uuid().safeParse(form.get('record_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    const r = await recomputeCompleteness(serviceClient(), organisationId, id.data);
    const t = await getT();
    return r.supplied
      ? t('Checked: all required items are present. This is not a safety or compliance determination.')
      : t.n(
          r.blockingMissing.length,
          'Checked: {count} required item missing.',
          'Checked: {count} required items missing.',
        );
  });
}
