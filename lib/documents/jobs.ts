/** Job handlers for documents and exports, wired to configuration. */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import type { JobContext } from '@/lib/jobs/deadline';
import { clamavScanner, noScanner, type MalwareScanner } from '@/lib/storage/scanner';
import { sandboxScanner } from '@/lib/storage/sandbox-scanner';
import { scanDocument } from './scan';
import { buildExport } from './export';
import { recomputeCompleteness } from '@/lib/pif/records';
import { runIntegritySweep } from './integrity';

export function configuredScanner(): MalwareScanner {
  const env = serverEnv();
  if (env.MALWARE_SCANNER === 'vercel_sandbox') return sandboxScanner();
  return env.MALWARE_SCANNER === 'clamav' ? clamavScanner(env.CLAMAV_HOST, env.CLAMAV_PORT) : noScanner;
}

export async function documentScanHandler(job: ClaimedJob, ctx?: JobContext) {
  const id = job.payload.document_id;
  if (typeof id !== 'string') throw new JobError('BAD_PAYLOAD', 'document_id missing', false);
  const db = serviceClient();
  const result = await scanDocument(id, {
    db,
    scanner: configuredScanner(),
    maxBytes: serverEnv().UPLOAD_MAX_FILE_BYTES,
    signal: ctx?.signal,
  });
  // A promoted (or rejected) document changes what counts as supplied: recompute the record.
  const { data: doc } = await db
    .from('pif_documents')
    .select('organisation_id, pif_record_id')
    .eq('id', id)
    .maybeSingle<{ organisation_id: string; pif_record_id: string | null }>();
  if (doc?.pif_record_id) await recomputeCompleteness(db, doc.organisation_id, doc.pif_record_id);
  return result;
}

export async function dataExportHandler(job: ClaimedJob) {
  const id = job.payload.request_id;
  if (typeof id !== 'string') throw new JobError('BAD_PAYLOAD', 'request_id missing', false);
  const env = serverEnv();
  const db = serviceClient();
  try {
    const r = await buildExport(db, id, { maxBytes: env.EXPORT_MAX_BYTES, linkDays: env.EXPORT_LINK_DAYS });
    return { size: r.size };
  } catch (e) {
    // A permanent failure is recorded on the request so the customer sees it.
    if (e instanceof JobError && !e.retryable) {
      await db.rpc('record_export_result', {
        p_request: id,
        p_ok: false,
        p_path: null,
        p_sha256: null,
        p_size: null,
        p_error: e.code,
        p_expires_at: null,
      });
    }
    throw e;
  }
}

/**
 * When a scanner is configured, documents that were left quarantined for lack of one are queued
 * for scanning again (cron backstop). With no scanner this does nothing. A file the scanner cannot
 * read (`unscannable`) stays on hold and is not tried again every day: the answer would be the same.
 */
export async function requeueAwaitingScan(): Promise<number> {
  if (serverEnv().MALWARE_SCANNER === 'none') return 0;
  const db = serviceClient();
  const { data, error } = await db
    .from('pif_documents')
    .select('id, organisation_id')
    .eq('status', 'quarantined')
    .eq('storage_bucket', 'quarantine')
    .eq('scan_result->>verdict', 'unavailable')
    .or('scan_result->>reason.is.null,scan_result->>reason.neq.unscannable')
    .limit(100);
  if (error) return 0;
  const day = new Date().toISOString().slice(0, 10);
  for (const d of data ?? []) {
    await db.rpc('enqueue_job', {
      p_kind: 'document_scan',
      p_org: d.organisation_id,
      p_payload: { document_id: d.id },
      p_key: `document_scan:${d.id}:rescan:${day}`,
      p_run_after: null,
      p_max_attempts: 5,
      p_timeout_seconds: 45,
    });
  }
  return data?.length ?? 0;
}

/** Daily integrity sweep (Stage 2, D54): re-hash a global batch, report orphans and metrics; never deletes. */
export async function integritySweepHandler(job: ClaimedJob, ctx?: JobContext) {
  // Leave time to record the run within the job's lease (and within the runner's deadline, D55).
  const own = Date.now() + Math.max(5, job.timeout_seconds - 10) * 1000;
  const deadline = Math.min(own, (ctx?.deadline ?? Infinity) - 2_000);
  const r = await runIntegritySweep(serviceClient(), { batch: serverEnv().INTEGRITY_SWEEP_BATCH, deadline });
  return {
    checked: r.checked,
    failed: r.failed,
    missing: r.missing,
    unreadable: r.unreadable,
    metrics: r.metrics,
    report: r.report,
  };
}

/** Queues today's integrity sweep (idempotent per UTC day). */
export async function enqueueDailyIntegritySweep(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { error } = await serviceClient().rpc('enqueue_job', {
    p_kind: 'integrity_sweep',
    p_org: null,
    p_payload: {},
    p_key: `integrity_sweep:${day}`,
    p_timeout_seconds: 45,
  });
  if (error) throw new Error(`enqueue_job: ${error.message}`);
}
