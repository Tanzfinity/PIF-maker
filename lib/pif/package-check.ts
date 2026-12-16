/**
 * The check a stored PIF export package passes before a download link is issued (Stage 2
 * follow-up): the archive passes verifyArchive with SHA256SUMS, and the PIF PDF and every original
 * carry exactly the SHA-256 in the version snapshot, which must still equal each document record.
 * Returns false on any mismatch; nothing is changed.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArchiveIntegrityError, verifyArchive } from '@/lib/storage/archive';
import type { FinalSnapshot } from './snapshot';

export async function packageMatchesRecords(db: SupabaseClient, exportId: string, zip: Uint8Array) {
  const { data: e } = await db.from('pif_exports').select('pif_version_id, document_id').eq('id', exportId).single();
  if (!e) return false;
  const [{ data: v }, { data: pdf }] = await Promise.all([
    db.from('pif_versions').select('snapshot').eq('id', e.pif_version_id).single(),
    db.from('pif_documents').select('id, sha256').eq('id', e.document_id).single(),
  ]);
  const docs = ((v?.snapshot as FinalSnapshot | null)?.documents ?? []).map((x) => ({ id: x.id, sha256: x.sha256 }));
  if (!v || !pdf?.sha256) return false;
  const expected = new Map<string, string>([[pdf.id as string, pdf.sha256 as string]]);
  for (const x of docs) expected.set(x.id, x.sha256);
  if (docs.length) {
    const { data: rows } = await db
      .from('pif_documents')
      .select('id, sha256')
      .in(
        'id',
        docs.map((x) => x.id),
      );
    const recorded = new Map((rows ?? []).map((r) => [r.id as string, r.sha256 as string | null]));
    if (docs.some((x) => recorded.get(x.id) !== x.sha256)) return false;
  }
  try {
    verifyArchive(zip, {
      sums: true,
      originals: expected,
      isOriginal: (f) => f.role === 'original' || f.role === 'pif',
    });
    return true;
  } catch (err) {
    if (err instanceof ArchiveIntegrityError) return false;
    throw err;
  }
}
