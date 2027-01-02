/**
 * Organisation data export (D18: export is available; deletion is not). Produces a ZIP with:
 *   data/*.json       every customer-owned table for the organisation
 *   documents/...     each uploaded original, byte-identical (re-hashed against its record)
 *   manifest.json     every file with SHA-256, size and, for originals, upload date and source
 * Any original whose bytes no longer match its recorded SHA-256 aborts the export
 * (INTEGRITY_FAILED), is marked integrity_failed and raises an audit alert.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { zipSync, type Zippable } from 'fflate';
import { JobError } from '@/lib/jobs/errors';
import { safeFilename, sha256Hex, storageKeys } from '@/lib/storage/inspect';
import { hashObject, readObject, StorageError, writeExport } from '@/lib/storage';
import { ArchiveIntegrityError, verifyArchive } from '@/lib/storage/archive';

const TABLES = [
  'organisations',
  'organisation_members',
  'responsible_persons',
  'products',
  'product_formulations',
  'ingredients',
  'product_labels',
  'pif_records',
  'pif_sections',
  'pif_documents',
  'pif_versions',
  'validation_results',
  'subscriptions',
  'subscription_allowances',
  'credit_balances',
  'credit_transactions',
  'payments',
  'organisation_ai_consents',
  'change_history',
  'audit_logs',
  'data_requests',
] as const;

type ManifestEntry = {
  path: string;
  sha256: string;
  size: number;
  type: 'data' | 'original';
  document_id?: string;
  kind?: string;
  uploaded_at?: string;
  source_type?: string;
  source_name?: string | null;
  signature_present?: boolean | null;
};

type DocRow = {
  id: string;
  kind: string;
  status: string;
  storage_bucket: string;
  storage_path: string;
  original_filename: string;
  sha256: string | null;
  size_bytes: number;
  uploaded_at: string;
  source_type: string;
  source_name: string | null;
  signature_present: boolean | null;
};

export async function buildExport(
  db: SupabaseClient,
  requestId: string,
  opts: { maxBytes: number; linkDays: number },
): Promise<{ path: string; sha256: string; size: number }> {
  const { data: claim, error: claimError } = await db.rpc('mark_export_processing', { p_request: requestId });
  if (claimError) throw new JobError('LOAD_FAILED', 'could not start export');
  if (!claim) throw new JobError('NOT_FOUND', 'export request not open', false);
  const org = (claim as { organisation_id: string }).organisation_id;

  const files: Zippable = {};
  const manifest: ManifestEntry[] = [];
  let total = 0;
  const add = (path: string, bytes: Uint8Array, entry: Omit<ManifestEntry, 'path' | 'sha256' | 'size'>) => {
    total += bytes.length;
    if (total > opts.maxBytes) throw new JobError('EXPORT_TOO_LARGE', 'export exceeds the configured size', false);
    // level 0: stored as-is (the bytes inside the archive are the original bytes).
    files[path] = [bytes, { level: 0 }];
    manifest.push({ path, sha256: sha256Hex(bytes), size: bytes.length, ...entry });
  };

  for (const table of TABLES) {
    const column = table === 'organisations' ? 'id' : 'organisation_id';
    const { data, error } = await db.from(table).select('*').eq(column, org).limit(50_000);
    if (error) throw new JobError('LOAD_FAILED', `could not read ${table}`);
    add(`data/${table}.json`, new TextEncoder().encode(JSON.stringify(data ?? [], null, 2)), { type: 'data' });
  }

  const { data: docs, error: docsError } = await db
    .from('pif_documents')
    .select(
      'id, kind, status, storage_bucket, storage_path, original_filename, sha256, size_bytes, uploaded_at, source_type, source_name, signature_present',
    )
    .eq('organisation_id', org)
    .in('status', ['available'])
    .order('uploaded_at');
  if (docsError) throw new JobError('LOAD_FAILED', 'could not list documents');
  const originals = new Map<string, string>();
  for (const d of (docs ?? []) as DocRow[]) {
    let bytes: Uint8Array;
    try {
      bytes = await readObject(d.storage_bucket as 'documents', d.storage_path, db);
    } catch (e) {
      // Storage unavailable (Stage 4.7, B5): retry later; never recorded as an integrity failure.
      if (e instanceof StorageError) throw new JobError('STORAGE_FAILED', 'could not read a stored original');
      throw e;
    }
    if (sha256Hex(bytes) !== d.sha256) {
      await db.rpc('record_integrity_check', { p_document: d.id, p_ok: false, p_context: 'export' });
      throw new JobError('INTEGRITY_FAILED', 'a stored original does not match its recorded hash', false);
    }
    await db.rpc('record_integrity_check', { p_document: d.id, p_ok: true, p_context: 'export' });
    originals.set(d.id, d.sha256 as string);
    add(`documents/${d.id}/${safeFilename(d.original_filename)}`, bytes, {
      type: 'original',
      document_id: d.id,
      kind: d.kind,
      uploaded_at: d.uploaded_at,
      source_type: d.source_type,
      source_name: d.source_name,
      signature_present: d.signature_present,
    });
  }

  const readme =
    'PIF Studio data export.\n\n' +
    'manifest.json lists every file with its SHA-256. Files under documents/ are the original uploads, ' +
    'byte-identical to what was uploaded. This export is a copy of your data; it is not a Product ' +
    'Information File and does not state that any product is safe or compliant.\n';
  files['README.txt'] = new TextEncoder().encode(readme);
  files['manifest.json'] = new TextEncoder().encode(
    JSON.stringify(
      { organisation_id: org, request_id: requestId, generated_at: new Date().toISOString(), files: manifest },
      null,
      2,
    ),
  );

  const zip = zipSync(files);
  // Checked before it is stored: every listed file present and matching, nothing unlisted, and
  // every original carrying exactly the SHA-256 of its record (verified above).
  try {
    verifyDataExport(zip, originals);
  } catch (err) {
    if (err instanceof ArchiveIntegrityError)
      throw new JobError('INTEGRITY_FAILED', `the export failed its integrity check (${err.failure})`, false);
    throw err;
  }
  const path = storageKeys.export(org, requestId);
  await writeExport(path, zip, db);
  const sha256 = sha256Hex(zip);
  const expires = new Date(Date.now() + opts.linkDays * 86_400_000).toISOString();
  const { error: doneError } = await db.rpc('record_export_result', {
    p_request: requestId,
    p_ok: true,
    p_path: path,
    p_sha256: sha256,
    p_size: zip.length,
    p_error: null,
    p_expires_at: expires,
  });
  if (doneError) throw new JobError('RECORD_FAILED', 'could not record export');
  return { path, sha256, size: zip.length };
}

/** The data export's own layout: manifest.json lists every file but README.txt; no SHA256SUMS. */
export function verifyDataExport(zip: Uint8Array, originals?: ReadonlyMap<string, string>) {
  return verifyArchive(zip, { sums: false, unlisted: ['README.txt'], originals });
}

/**
 * Before a data export download link is issued: the stored archive must match its recorded
 * SHA-256 and pass verifyDataExport, and each original in it must still carry the SHA-256 of its
 * document record. Returns false on any mismatch; nothing is changed.
 */
export async function dataExportIntact(db: SupabaseClient, path: string, sha256: string | null) {
  if (!sha256) return false;
  const stored = await hashObject('exports', path, db);
  if (stored.sha256 !== sha256) return false;
  try {
    const { manifest } = verifyDataExport(stored.bytes);
    const ids = manifest.filter((f) => f.type === 'original' && f.document_id).map((f) => f.document_id as string);
    const expected = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db
        .from('pif_documents')
        .select('id, sha256')
        .in('id', ids.slice(i, i + 200));
      if (error) throw new JobError('LOAD_FAILED', 'could not load document records');
      for (const r of data ?? []) if (r.sha256) expected.set(r.id as string, r.sha256 as string);
    }
    verifyDataExport(stored.bytes, expected);
    return true;
  } catch (err) {
    if (err instanceof ArchiveIntegrityError) return false;
    throw err;
  }
}
