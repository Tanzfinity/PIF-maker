/**
 * Integrity sweep (Milestone 6 Stage 2, REC-M5 and REL-L4). Re-hashes a rotating batch of stored
 * documents (least recently verified first, so every object is covered over time) and records each
 * result through `record_integrity_check`: a match refreshes `last_verified_at`; a mismatch or a
 * missing object marks the document `integrity_failed` and audits it for administrators. A read
 * that fails for another reason (Storage unavailable) is counted and retried on a later run.
 * It then counts orphaned objects and stale quarantine uploads. Nothing is deleted or repaired (N5).
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hashObject, StorageError, type Bucket } from '@/lib/storage';

type Due = { id: string; organisation_id: string; storage_bucket: Bucket; storage_path: string; sha256: string };

export type SweepResult = {
  checked: number;
  failed: number;
  missing: number;
  unreadable: number;
  report: Record<string, unknown>;
};

export async function runIntegritySweep(
  db: SupabaseClient,
  opts: { batch: number; organisationId?: string; deadline?: number },
): Promise<SweepResult> {
  const { data, error } = await db.rpc('integrity_sweep_batch', {
    p_limit: opts.batch,
    p_org: opts.organisationId ?? null,
  });
  if (error) throw new Error(`integrity_sweep_batch: ${error.message}`);
  const result: SweepResult = { checked: 0, failed: 0, missing: 0, unreadable: 0, report: {} };
  for (const d of (data as Due[] | null) ?? []) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    let ok: boolean;
    try {
      ok = (await hashObject(d.storage_bucket, d.storage_path, db)).sha256 === d.sha256;
    } catch (e) {
      if (e instanceof StorageError && e.code === 'NOT_FOUND') {
        result.missing++;
        ok = false;
      } else {
        result.unreadable++;
        continue;
      }
    }
    const rec = await db.rpc('record_integrity_check', { p_document: d.id, p_ok: ok, p_context: 'integrity_sweep' });
    if (rec.error) throw new Error(`record_integrity_check: ${rec.error.message}`);
    result.checked++;
    if (!ok) result.failed++;
  }
  const report = await db.rpc('integrity_orphan_report', {
    p_sample: 20,
    p_org: opts.organisationId ?? null,
    p_stale_hours: 24,
  });
  if (report.error) throw new Error(`integrity_orphan_report: ${report.error.message}`);
  result.report = report.data as Record<string, unknown>;
  const done = await db.rpc('record_integrity_sweep', {
    p_checked: result.checked,
    p_failed: result.failed,
    p_missing: result.missing,
    p_unreadable: result.unreadable,
    p_report: result.report,
  });
  if (done.error) throw new Error(`record_integrity_sweep: ${done.error.message}`);
  return result;
}
