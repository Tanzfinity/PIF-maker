/**
 * Document operations on an explicit database client and actor. Callers (server actions) check
 * the user's identity and role first; every database function checks the role again.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createQuarantineUpload,
  hashObject,
  objectExists,
  signedDownloadUrl,
  storedSize,
  type Bucket,
} from '@/lib/storage';
import { isAllowedMime, type AllowedMime } from '@/lib/storage/inspect';
import { DocumentError, toDocumentError } from './errors';

export type UploadRequest = {
  organisationId: string;
  actorId: string;
  recordId: string | null;
  kind: string;
  filename: string;
  mimeType: string;
  size: number;
  sourceType: string;
  sourceName?: string | null;
  sourceReference?: string | null;
  supersedesId?: string | null;
  quotaBytes: number | null;
  maxFileBytes: number;
};

/** Whether new uploads are accepted (D87). Null: not known; the database decides at each upload anyway. */
export async function uploadsSwitchedOn(db: SupabaseClient): Promise<boolean | null> {
  const { data, error } = await db.rpc('uploads_switched_on');
  return error || typeof data !== 'boolean' ? null : data;
}

export async function startUpload(db: SupabaseClient, r: UploadRequest) {
  if (!isAllowedMime(r.mimeType)) throw new DocumentError('TYPE_NOT_ALLOWED');
  const { data, error } = await db.rpc('create_upload_intent', {
    p_org: r.organisationId,
    p_actor: r.actorId,
    p_record: r.recordId,
    p_kind: r.kind,
    p_filename: r.filename,
    p_mime: r.mimeType,
    p_size: r.size,
    p_source_type: r.sourceType,
    p_source_name: r.sourceName ?? null,
    p_source_reference: r.sourceReference ?? null,
    p_supersedes: r.supersedesId ?? null,
    p_quota_bytes: r.quotaBytes,
    p_max_file_bytes: r.maxFileBytes,
  });
  if (error) throw toDocumentError(error.message);
  const intent = data as { document_id: string; bucket: string; path: string };
  const upload = await createQuarantineUpload(intent.path, db);
  return { documentId: intent.document_id, path: upload.path, token: upload.token };
}

export async function finishUpload(db: SupabaseClient, organisationId: string, actorId: string, documentId: string) {
  const { data: doc } = await db
    .from('pif_documents')
    .select('storage_path, storage_bucket, organisation_id, size_bytes')
    .eq('id', documentId)
    .eq('organisation_id', organisationId)
    .maybeSingle<{ storage_path: string; storage_bucket: string; size_bytes: number | string }>();
  if (!doc) throw new DocumentError('NOT_FOUND');
  if (doc.storage_bucket !== 'quarantine' || !(await objectExists('quarantine', doc.storage_path, db))) {
    throw new DocumentError('UPLOAD_MISSING');
  }
  // The size the browser declared (checked against quota and limits at upload start) must be the
  // size actually stored; otherwise the quota could be bypassed (Milestone 6 Stage 1).
  const actual = await storedSize('quarantine', doc.storage_path, db);
  if (actual === null) throw new DocumentError('UPLOAD_MISSING');
  if (actual !== Number(doc.size_bytes)) {
    const { error: rejectError } = await db.rpc('reject_upload', {
      p_org: organisationId,
      p_actor: actorId,
      p_document: documentId,
      p_reason: 'size_mismatch',
      p_actual_size: actual,
    });
    if (rejectError) throw toDocumentError(rejectError.message);
    throw new DocumentError('UPLOAD_SIZE_MISMATCH');
  }
  const { data, error } = await db.rpc('record_upload_completed', {
    p_org: organisationId,
    p_actor: actorId,
    p_document: documentId,
  });
  if (error) throw toDocumentError(error.message);
  return data as string;
}

/**
 * Authorises (and audits) a download, re-hashes the stored bytes, and only then returns a
 * 60-second signed URL served as an attachment. A mismatch marks the document integrity_failed,
 * alerts administrators through the audit log, and refuses the download.
 */
export async function verifiedDownloadUrl(
  db: SupabaseClient,
  organisationId: string,
  actorId: string,
  documentId: string,
) {
  const { data, error } = await db.rpc('authorise_document_download', {
    p_org: organisationId,
    p_actor: actorId,
    p_document: documentId,
  });
  if (error) throw toDocumentError(error.message);
  const d = data as { bucket: Bucket; path: string; sha256: string; filename: string; mime_type: AllowedMime };
  const stored = await hashObject(d.bucket, d.path, db);
  const ok = stored.sha256 === d.sha256;
  await db.rpc('record_integrity_check', { p_document: documentId, p_ok: ok, p_context: 'download' });
  if (!ok) throw new DocumentError('INTEGRITY_FAILED');
  return signedDownloadUrl(d.bucket, d.path, d.filename, d.mime_type, db);
}
