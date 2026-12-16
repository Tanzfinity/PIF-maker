/**
 * Integrity sweep (Milestone 6 Stage 2, REC-M5 and REL-L4; prioritisation and metrics per D54).
 * Re-hashes a global batch of stored documents (flagged failures and recent changes first, then the
 * least recently verified, so every object is covered over time) and records each
 * result through `record_integrity_check`: a match refreshes `last_verified_at`; a mismatch or a
 * missing object marks the document `integrity_failed` and audits it for administrators. A read
 * that fails for another reason (Storage unavailable) is counted and retried on a later run.
 * It then counts orphaned objects and stale quarantine uploads. Nothing is deleted or repaired (N5).
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hashObject, StorageError, type Bucket } from '@/lib/storage';

type Reason = 'flagged' | 'recent' | 'rotation';
type Due = {
  id: string;
  organisation_id: string;
  storage_bucket: Bucket;
  storage_path: string;
  sha256: string;
  size_bytes: number;
  reason: Reason;
};

export type SweepMetrics = {
  duration_ms: number;
  batch_limit: number;
  bytes_checked: number;
  flagged_checked: number;
  flagged_still_failing: number;
  flagged_now_matching: number;
  recent_checked: number;
  rotation_checked: number;
  stopped_at_deadline: boolean;
};

export type SweepResult = {
  /** Documents re-hashed this run (all tiers; unreadable reads excluded). */
  checked: number;
  /** New failures recorded this run (available documents that no longer match or are missing). */
  failed: number;
  missing: number;
  unreadable: number;
  metrics: SweepMetrics;
  report: Record<string, unknown>;
};

/**
 * D54 (provisional): a global batch (not per organisation) of `batch` documents per run, in three
 * tiers chosen by integrity_sweep_batch: previously flagged failures, recent uploads or changes,
 * then the least recently verified. A flagged document is re-checked and reported only; its status
 * and timestamps are left exactly as they are.
 */
export async function runIntegritySweep(
  db: SupabaseClient,
  opts: { batch: number; organisationId?: string; deadline?: number; now?: () => number },
): Promise<SweepResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const { data, error } = await db.rpc('integrity_sweep_batch', {
    p_limit: opts.batch,
    p_org: opts.organisationId ?? null,
  });
  if (error) throw new Error(`integrity_sweep_batch: ${error.message}`);
  const metrics: SweepMetrics = {
    duration_ms: 0,
    batch_limit: opts.batch,
    bytes_checked: 0,
    flagged_checked: 0,
    flagged_still_failing: 0,
    flagged_now_matching: 0,
    recent_checked: 0,
    rotation_checked: 0,
    stopped_at_deadline: false,
  };
  const result: SweepResult = { checked: 0, failed: 0, missing: 0, unreadable: 0, metrics, report: {} };
  for (const d of (data as Due[] | null) ?? []) {
    if (opts.deadline && now() > opts.deadline) {
      metrics.stopped_at_deadline = true;
      break;
    }
    let ok: boolean;
    let missing = false;
    try {
      const h = await hashObject(d.storage_bucket, d.storage_path, db);
      metrics.bytes_checked += h.size;
      ok = h.sha256 === d.sha256;
    } catch (e) {
      if (e instanceof StorageError && e.code === 'NOT_FOUND') {
        missing = true;
        ok = false;
      } else {
        result.unreadable++;
        continue;
      }
    }
    result.checked++;
    if (d.reason === 'flagged') {
      // Report only: no status change, no timestamp change, no repeated alert.
      metrics.flagged_checked++;
      if (ok) metrics.flagged_now_matching++;
      else metrics.flagged_still_failing++;
      continue;
    }
    if (d.reason === 'recent') metrics.recent_checked++;
    else metrics.rotation_checked++;
    const rec = await db.rpc('record_integrity_check', { p_document: d.id, p_ok: ok, p_context: 'integrity_sweep' });
    if (rec.error) throw new Error(`record_integrity_check: ${rec.error.message}`);
    if (!ok) {
      result.failed++;
      if (missing) result.missing++;
    }
  }
  const [report, stats] = await Promise.all([
    db.rpc('integrity_orphan_report', { p_sample: 20, p_org: opts.organisationId ?? null, p_stale_hours: 24 }),
    db.rpc('integrity_sweep_stats', { p_org: opts.organisationId ?? null }),
  ]);
  if (report.error) throw new Error(`integrity_orphan_report: ${report.error.message}`);
  if (stats.error) throw new Error(`integrity_sweep_stats: ${stats.error.message}`);
  result.report = { ...(report.data as Record<string, unknown>), stats: stats.data };
  metrics.duration_ms = Math.max(0, Math.round(now() - started));
  const done = await db.rpc('record_integrity_sweep', {
    p_checked: result.checked,
    p_failed: result.failed,
    p_missing: result.missing,
    p_unreadable: result.unreadable,
    p_report: result.report,
    p_metrics: metrics,
  });
  if (done.error) throw new Error(`record_integrity_sweep: ${done.error.message}`);
  return result;
}
