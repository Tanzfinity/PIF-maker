/**
 * Which documents of a PIF count (migration 3980). One rule for the pages, the completeness check, the
 * snapshot and, through app.current_cpsr, the database.
 */
import type { DocumentRow } from './records';

type Doc = Pick<
  DocumentRow,
  'id' | 'kind' | 'status' | 'storage_bucket' | 'uploaded_at' | 'supersedes_id' | 'deletion_requested_at'
>;

/** It passed the scan and was in use; it may have been withheld since. A failed upload never was. */
const wasInUse = (d: Doc) =>
  d.storage_bucket === 'documents' &&
  (d.status === 'available' || d.status === 'integrity_failed') &&
  !d.deletion_requested_at;

/**
 * Documents a later one took the place of. A replacement that is withheld now still counts: the file the
 * customer replaced never comes back by itself.
 */
export function replacedIds(docs: Doc[]): Set<string> {
  return new Set(docs.flatMap((d) => (d.supersedes_id && wasInUse(d) ? [d.supersedes_id] : [])));
}

/** Mirrors app.current_cpsr: the newest CPSR that was in use, and none while that one is withheld. */
export function currentCpsrId(docs: Doc[]): string | null {
  const replaced = replacedIds(docs);
  let newest: Doc | undefined;
  for (const d of docs) {
    if (d.kind !== 'cpsr' || !wasInUse(d) || replaced.has(d.id)) continue;
    // Plain comparison: the database writes these times in one format, to the microsecond.
    if (!newest || d.uploaded_at > newest.uploaded_at || (d.uploaded_at === newest.uploaded_at && d.id < newest.id)) {
      newest = d;
    }
  }
  return newest?.status === 'available' ? newest.id : null;
}

/** The documents a new PIF contains: available, not replaced, and of several CPSRs only the current one. */
export function currentDocuments<T extends Doc>(docs: T[]): T[] {
  const replaced = replacedIds(docs);
  const cpsr = currentCpsrId(docs);
  return docs.filter(
    (d) =>
      d.status === 'available' &&
      !d.deletion_requested_at &&
      !replaced.has(d.id) &&
      (d.kind !== 'cpsr' || d.id === cpsr),
  );
}
