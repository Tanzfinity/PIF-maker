'use server';

import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { serviceClient } from '@/lib/database/service';
import { DocumentError } from '@/lib/documents/errors';
import { dataExportIntact } from '@/lib/documents/export';
import { dispatchWorker } from '@/lib/jobs/dispatch';
import { actingAs } from '@/lib/pif/context';
import { getT } from '@/lib/i18n/server';
import { check, runAction } from '@/lib/pif/action';
import { signedDownloadUrl } from '@/lib/storage';
import { withinLimit } from '@/lib/security/action-limits';

export async function requestDataExport(): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user } = await actingAs('admin');
    if (!(await withinLimit('data-export', organisationId))) throw new DocumentError('RATE_LIMITED');
    check(await serviceClient().rpc('request_data_export', { p_org: organisationId, p_actor: user.id }));
    await dispatchWorker();
    return (await getT())('Export requested. It is prepared in the background; refresh this page in a minute.');
  });
}

export async function downloadExport(_: ActionState, form: FormData): Promise<ActionState> {
  let url = '';
  const res = await runAction(async () => {
    const { organisationId, user } = await actingAs('admin');
    const id = z.uuid().safeParse(form.get('request_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    const db = serviceClient();
    const r = check(
      await db.rpc('authorise_export_download', { p_org: organisationId, p_actor: user.id, p_request: id.data }),
    ) as {
      path: string;
      sha256: string | null;
    };
    // The stored archive is re-hashed and re-checked before any link is issued.
    if (!(await dataExportIntact(db, r.path, r.sha256))) throw new DocumentError('INTEGRITY_FAILED');
    url = await signedDownloadUrl('exports', r.path, 'pif-studio-export.zip', 'application/zip', db);
  });
  return url ? { download: url } : res;
}

export async function requestAccountClosure(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user } = await actingAs('owner');
    const r = z
      .object({ reason: z.string().trim().max(1000).optional(), confirm: z.literal('on') })
      .safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('CONFIRMATION_REQUIRED');
    check(
      await serviceClient().rpc('request_account_closure', {
        p_org: organisationId,
        p_actor: user.id,
        p_reason: r.data.reason || null,
      }),
    );
    return (await getT())('Closure request recorded. Nothing has been deleted.');
  });
}

export async function cancelAccountClosure(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user } = await actingAs('owner');
    const id = z.uuid().safeParse(form.get('request_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    const { error } = await serviceClient().rpc('cancel_account_closure', {
      p_org: organisationId,
      p_actor: user.id,
      p_request: id.data,
    });
    if (error) throw new DocumentError('INVALID_STATE');
    return (await getT())('Closure request cancelled.');
  });
}
