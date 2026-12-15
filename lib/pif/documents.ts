import type { DocumentRow } from './records';

/** Mirrors app.current_cpsr: newest available CPSR not requested for deletion or replaced. */
export function currentCpsrId(docs: DocumentRow[]): string | null {
  const replaced = new Set(
    docs
      .filter((d) => d.supersedes_id && d.status === 'available' && !d.deletion_requested_at)
      .map((d) => d.supersedes_id),
  );
  const cpsr = docs
    .filter((d) => d.kind === 'cpsr' && d.status === 'available' && !d.deletion_requested_at && !replaced.has(d.id))
    .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
  return cpsr[0]?.id ?? null;
}
