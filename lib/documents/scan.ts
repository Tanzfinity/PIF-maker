/**
 * The `document_scan` job: quarantine → checks → promotion (docs/reviews/milestone-1-technical-review.md §2).
 *
 *  1. read the quarantined bytes (exactly as uploaded);
 *  2. size limit, real type from magic bytes (must match the declared type), SHA-256;
 *  3. malware scan; with no scanner the document stays quarantined (never marked clean);
 *  4. signature detection on PDFs (detection only; bytes are never re-saved);
 *  5. server-side copy to documents/{org}/{id}/{sha256}, then re-read and re-hash the copy;
 *  6. record the outcome in the database; remove the quarantine staging copy.
 * Errors carry codes only, never document content.
 */
import 'server-only';
import { fault } from '@/lib/jobs/faults';
import type { SupabaseClient } from '@supabase/supabase-js';
import { JobError } from '@/lib/jobs/errors';
import { detectType, inspectPdfSignatures, isAllowedMime, sha256Hex, storageKeys } from '@/lib/storage/inspect';
import type { MalwareScanner } from '@/lib/storage/scanner';
import { copyToDocuments, hashObject, readObject, removeQuarantineCopy, StorageError } from '@/lib/storage';

type Doc = {
  id: string;
  organisation_id: string;
  status: string;
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number | string;
};

export type ScanDeps = { db: SupabaseClient; scanner: MalwareScanner; maxBytes: number; signal?: AbortSignal };
export type ScanResult = { outcome: 'promoted' | 'rejected' | 'awaiting_scanner' | 'integrity_failed' | 'skipped' };

async function record(db: SupabaseClient, args: Record<string, unknown>) {
  const { data, error } = await db.rpc('record_scan_outcome', args);
  if (error) throw new JobError('RECORD_FAILED', 'could not record scan outcome');
  return data as string;
}

export async function scanDocument(documentId: string, deps: ScanDeps): Promise<ScanResult> {
  const { db, scanner, maxBytes, signal } = deps;
  const { data: doc, error } = await db
    .from('pif_documents')
    .select('id, organisation_id, status, storage_bucket, storage_path, mime_type, size_bytes')
    .eq('id', documentId)
    .maybeSingle<Doc>();
  if (error) throw new JobError('LOAD_FAILED', 'could not load document');
  if (!doc) throw new JobError('NOT_FOUND', 'document not found', false);
  if (doc.status !== 'quarantined' || doc.storage_bucket !== 'quarantine') return { outcome: 'skipped' };

  let bytes: Uint8Array;
  try {
    bytes = await readObject('quarantine', doc.storage_path, db);
  } catch (e) {
    // Not uploaded (yet): retry a few times, then the job dies; the row stays quarantined.
    throw new JobError('OBJECT_MISSING', e instanceof StorageError ? e.code : 'read failed');
  }

  const base = {
    p_document: doc.id,
    p_size: bytes.length,
    p_signature_present: null,
    p_signature_info: null,
    p_signature_integrity: null,
    p_new_path: null,
  };
  const sha256 = sha256Hex(bytes);
  const reject = async (reason: string, extra: Record<string, unknown> = {}) => {
    await record(db, {
      ...base,
      p_outcome: 'rejected',
      p_sha256: sha256,
      p_detected_mime: null,
      p_scan: { verdict: 'rejected', reason, engine: scanner.engine, ...extra },
    });
    return { outcome: 'rejected' } as const;
  };

  if (bytes.length === 0) return reject('empty');
  // Second check of the declared size (the first is at upload completion): the quota was
  // reserved for the declared size, so a different stored size is refused.
  if (bytes.length !== Number(doc.size_bytes)) {
    return reject('size_mismatch', { declared_size: Number(doc.size_bytes), actual_size: bytes.length });
  }
  if (bytes.length > maxBytes) return reject('too_large');
  const detected = detectType(bytes);
  if (!detected) return reject('type_not_allowed');
  if (!isAllowedMime(doc.mime_type) || detected !== doc.mime_type) return reject('type_mismatch', { detected });

  let verdict;
  try {
    verdict = await scanner.scan(bytes, signal);
  } catch (e) {
    throw new JobError('SCANNER_ERROR', e instanceof Error ? e.message.slice(0, 50) : 'scanner error');
  }
  if (verdict.verdict === 'infected') return reject('malware', { signature: verdict.signature });
  // D87: the scanner works but cannot read all of this file. Trying again gives the same answer.
  if (verdict.verdict === 'unavailable' && verdict.reason === 'unscannable') return reject('unscannable');
  if (verdict.verdict === 'unavailable') {
    await record(db, {
      ...base,
      p_outcome: 'awaiting_scanner',
      p_sha256: sha256,
      p_detected_mime: detected,
      p_scan: { verdict: 'unavailable', engine: verdict.engine },
    });
    return { outcome: 'awaiting_scanner' };
  }

  const sig = detected === 'application/pdf' ? inspectPdfSignatures(bytes) : null;
  const target = storageKeys.document(doc.organisation_id, doc.id, sha256);
  await copyToDocuments(doc.storage_path, target, db);
  await fault('scan:after-copy');
  const copy = await hashObject('documents', target, db);
  const scanInfo = {
    verdict: 'clean',
    engine: verdict.engine,
    detected_mime: detected,
    scanned_at: new Date().toISOString(),
    active_content: sig?.info.active_content ?? false,
  };
  if (copy.sha256 !== sha256 || copy.size !== bytes.length) {
    await record(db, {
      ...base,
      p_outcome: 'integrity_failed',
      p_sha256: null,
      p_detected_mime: detected,
      p_scan: { ...scanInfo, verdict: 'integrity_failed' },
    });
    return { outcome: 'integrity_failed' };
  }
  await record(db, {
    ...base,
    p_outcome: 'promoted',
    p_sha256: sha256,
    p_detected_mime: detected,
    p_signature_present: sig ? sig.present : false,
    p_signature_info: sig?.present ? sig.info : null,
    // Detection only: a signed file is 'unknown' (not cryptographically validated), never 'intact'.
    p_signature_integrity: sig?.present ? 'unknown' : 'not_signed',
    p_scan: scanInfo,
    p_new_path: target,
  });
  // The original now lives in `documents`; the quarantine copy was only a staging copy.
  await removeQuarantineCopy(doc.storage_path, db).catch(() => undefined);
  return { outcome: 'promoted' };
}
