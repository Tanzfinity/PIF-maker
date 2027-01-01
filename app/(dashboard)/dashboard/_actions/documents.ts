'use server';

import { refresh } from 'next/cache';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { serverEnv } from '@/lib/config';
import { translated } from '@/components/pif/messages';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { DocumentError, toDocumentError, userMessage } from '@/lib/documents/errors';
import { finishUpload, startUpload, verifiedDownloadUrl } from '@/lib/documents/service';
import { getT } from '@/lib/i18n/server';
import { dispatchWorker } from '@/lib/jobs/dispatch';
import { actingAs } from '@/lib/pif/context';
import { check, runAction } from '@/lib/pif/action';
import { currentFormula, recomputeCompleteness } from '@/lib/pif/records';
import { STEP_DOCUMENTS } from '@/lib/pif/steps';
import { withinLimit } from '@/lib/security/action-limits';
import { assertPifText } from '@/lib/validation/pif-text';

// Uploadable kinds are exactly those offered by the wizard steps (never 'generated_pif').
const KINDS = Object.values(STEP_DOCUMENTS)
  .flat()
  .map((d) => d.kind) as [string, ...string[]];
const SOURCES = ['safety_assessor', 'manufacturer', 'supplier', 'laboratory', 'customer', 'other'] as const;

/** runAction with its refusals in the language of the page. */
const run = async (fn: () => Promise<string | void>) => translated(await getT(), await runAction(fn));

async function rateLimit(key: string, max: number) {
  const ok = check(await serviceClient().rpc('consume_rate_limit', { p_key: key, p_window_seconds: 3600, p_max: max }));
  if (ok !== true) throw new DocumentError('RATE_LIMITED');
}

export type BeginUploadResult =
  { ok: true; documentId: string; path: string; token: string } | { ok: false; error: string };

export async function beginUpload(input: {
  recordId: string;
  kind: string;
  filename: string;
  mimeType: string;
  size: number;
  sourceType: string;
  sourceName?: string;
  sourceReference?: string;
  supersedesId?: string;
}): Promise<BeginUploadResult> {
  try {
    const { organisationId, user } = await actingAs('editor');
    const r = z
      .object({
        recordId: z.uuid(),
        kind: z.enum(KINDS),
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().max(200),
        size: z.number().int().min(1),
        sourceType: z.enum(SOURCES),
        sourceName: z.string().trim().max(200).optional(),
        sourceReference: z.string().trim().max(200).optional(),
        supersedesId: z.uuid().optional(),
      })
      .safeParse(input);
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    // The source details are printed in the PIF's document index (D44). The file and its name are
    // never refused for their content: an uploaded original is kept exactly as it is.
    assertPifText({ sourceName: r.data.sourceName, sourceReference: r.data.sourceReference });
    const env = serverEnv();
    await rateLimit(`upload:${organisationId}`, env.UPLOADS_PER_HOUR);
    const db = serviceClient();
    const { data: org } = await db
      .from('organisations')
      .select('storage_quota_bytes')
      .eq('id', organisationId)
      .single<{ storage_quota_bytes: number | null }>();
    const intent = await startUpload(db, {
      organisationId,
      actorId: user.id,
      recordId: r.data.recordId,
      kind: r.data.kind,
      filename: r.data.filename,
      mimeType: r.data.mimeType,
      size: r.data.size,
      sourceType: r.data.sourceType,
      sourceName: r.data.sourceName || null,
      sourceReference: r.data.sourceReference || null,
      supersedesId: r.data.supersedesId ?? null,
      // Per-organisation override, else the configured placeholder default (D3).
      quotaBytes: org?.storage_quota_bytes ?? env.STORAGE_QUOTA_DEFAULT_BYTES,
      maxFileBytes: env.UPLOAD_MAX_FILE_BYTES,
    });
    return { ok: true, ...intent };
  } catch (e) {
    return { ok: false, error: userMessage(e) };
  }
}

/** Called after the browser finished the upload: queues the malware scan and starts the worker. */
export async function completeUpload(documentId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const { organisationId, user } = await actingAs('editor');
    if (!z.uuid().safeParse(documentId).success) throw new DocumentError('INVALID_INPUT');
    await finishUpload(serviceClient(), organisationId, user.id, documentId);
    await dispatchWorker();
    refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: userMessage(e) };
  }
}

export async function downloadDocument(_: ActionState, form: FormData): Promise<ActionState> {
  let url = '';
  const res = await run(async () => {
    const { organisationId, user } = await actingAs('viewer');
    const id = z.uuid().safeParse(form.get('document_id'));
    if (!id.success) throw new DocumentError('INVALID_INPUT');
    if (!(await withinLimit('download', user.id))) throw new DocumentError('RATE_LIMITED');
    url = await verifiedDownloadUrl(serviceClient(), organisationId, user.id, id.data);
  });
  return url ? { download: url } : res;
}

/**
 * Corrects the source details of an uploaded document (the provenance the customer typed; printed in
 * the PIF's document index). The stored original, its name and hash are never touched; the database
 * allows editors to change only these provenance columns and records the change in the document's
 * history. Offered for D44 / S3-U4 corrections of text saved before the input check.
 */
export async function correctDocumentSource(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const r = z
      .object({
        document_id: z.uuid(),
        record_id: z.uuid(),
        source_name: z.string().trim().max(200),
        source_reference: z.string().trim().max(200),
      })
      .safeParse({
        document_id: form.get('document_id'),
        record_id: form.get('record_id'),
        source_name: form.get('source_name') ?? '',
        source_reference: form.get('source_reference') ?? '',
      });
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    assertPifText(
      { source_name: r.data.source_name, source_reference: r.data.source_reference },
      { source_name: 'Source name', source_reference: 'Source reference' },
    );
    const db = await userClient();
    check(
      await db
        .from('pif_documents')
        .update({ source_name: r.data.source_name || null, source_reference: r.data.source_reference || null })
        .eq('id', r.data.document_id)
        .eq('organisation_id', organisationId)
        .eq('pif_record_id', r.data.record_id)
        .select('id')
        .single(),
    );
    return (await getT())('Source details saved.');
  });
}

export async function declareCpsr(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = z
      .object({
        document_id: z.uuid(),
        record_id: z.uuid(),
        formula: z.string().max(200),
        assessor_name: z.string().trim().min(2).max(200),
        confirm: z.literal('on').optional(),
      })
      .safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    assertPifText({ assessor_name: r.data.assessor_name });
    const db = serviceClient();
    // The declaration is for the formula the customer saw, not for one a colleague saved meanwhile.
    if ((await currentFormula(db, organisationId, r.data.record_id)) !== r.data.formula) {
      throw new DocumentError('CONFLICT');
    }
    const { error } = await db.rpc('declare_cpsr', {
      p_org: organisationId,
      p_actor: user.id,
      p_document: r.data.document_id,
      p_assessor_name: r.data.assessor_name,
      p_confirm: r.data.confirm === 'on',
    });
    if (error) throw toDocumentError(error.message);
    await recomputeCompleteness(db, organisationId, r.data.record_id);
    return (await getT())('Declaration recorded.');
  });
}

export async function requestDocumentDeletion(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = z
      .object({ document_id: z.uuid(), record_id: z.uuid(), reason: z.string().trim().min(3).max(500) })
      .safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    const db = serviceClient();
    const { error } = await db.rpc('request_document_deletion', {
      p_org: organisationId,
      p_actor: user.id,
      p_document: r.data.document_id,
      p_reason: r.data.reason,
    });
    if (error) throw toDocumentError(error.message);
    await recomputeCompleteness(db, organisationId, r.data.record_id);
    return (await getT())(
      'Deletion requested. The file no longer counts towards this PIF. It is kept until the retention policy has been decided.',
    );
  });
}

export async function cancelDocumentDeletion(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId, user } = await actingAs('editor');
    const r = z.object({ document_id: z.uuid(), record_id: z.uuid() }).safeParse(Object.fromEntries(form));
    if (!r.success) throw new DocumentError('INVALID_INPUT');
    const db = serviceClient();
    const { error } = await db.rpc('cancel_document_deletion', {
      p_org: organisationId,
      p_actor: user.id,
      p_document: r.data.document_id,
    });
    if (error) throw toDocumentError(error.message);
    await recomputeCompleteness(db, organisationId, r.data.record_id);
    return (await getT())('Deletion request cancelled.');
  });
}

/** Re-reads the record's document states after a scan finishes (polled briefly by the browser). */
export async function refreshCompleteness(recordId: string) {
  try {
    const { organisationId, user } = await actingAs('viewer');
    if (!z.uuid().safeParse(recordId).success) return;
    // Display refresh only: over the limit, the page simply shows the last calculated state.
    if (!(await withinLimit('completeness', user.id))) return;
    await recomputeCompleteness(serviceClient(), organisationId, recordId);
    refresh();
  } catch {
    // Display refresh only.
  }
}
