/**
 * The generated PDFs of a PIF and their export packages (WP2), through the customer's own access
 * (RLS) and the organisation filter. The two lists are read separately: package details that cannot
 * be read never hide a PDF. Null: the list could not be read.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAll, type Listing } from '@/lib/database/read-all';
import type { FileState, VersionView } from './generation-status';

export type GeneratedPdf = {
  id: string;
  pif_version_id: string;
  rendition_no: number;
  size_bytes: number;
  sha256: string;
  status: string;
  created_at: string;
  pif_versions: { major_no: number; minor_no: number };
};
export type PifExport = {
  id: string;
  document_id: string;
  status: string;
  size_bytes: number | null;
  file_count: number | null;
  error_code: string | null;
  created_at: string;
};
export type GeneratedFiles = { pdfs: Listing<GeneratedPdf> | null; exports: Listing<PifExport> | null };

export async function loadGeneratedFiles(db: SupabaseClient, orgId: string, recordId: string): Promise<GeneratedFiles> {
  const [pdfs, exports] = await Promise.all([
    readAll<GeneratedPdf>((from, to) =>
      db
        .from('pif_documents')
        .select(
          'id, pif_version_id, rendition_no, size_bytes, sha256, status, created_at, pif_versions(major_no, minor_no)',
          { count: 'exact' },
        )
        .eq('organisation_id', orgId)
        .eq('pif_record_id', recordId)
        .eq('kind', 'generated_pif')
        .order('rendition_no', { ascending: false })
        .order('id')
        .range(from, to),
    ),
    readAll<PifExport>((from, to) =>
      db
        .from('pif_exports')
        .select('id, document_id, status, size_bytes, file_count, error_code, created_at', { count: 'exact' })
        .eq('organisation_id', orgId)
        .eq('pif_record_id', recordId)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to),
    ),
  ]);
  return { pdfs, exports };
}

/** Whether a PDF of the version can be downloaded from the list that is shown with it. */
export function listedFile(v: Pick<VersionView, 'id' | 'file'>, pdfs: GeneratedFiles['pdfs']): FileState {
  if (pdfs?.rows.some((d) => d.pif_version_id === v.id && d.status === 'available')) return 'available';
  if (!pdfs || !pdfs.complete) return 'unknown';
  return 'unavailable';
}
