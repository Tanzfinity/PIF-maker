/**
 * Drain loop for the job queue. Runs inside a Vercel Function (after() in /api/jobs/run, or the
 * cron backstop). Claims one job at a time until the time budget is spent, so each claimed job's
 * lease fits inside the function's maxDuration. Correctness never depends on this running often:
 * leases expire, the reaper reschedules, dead jobs release credits.
 */
import 'server-only';
import { fault } from './faults';
import { handlerFor } from './handlers';
import { JobError, type ClaimedJob } from './errors';
import type { SupabaseClient } from '@supabase/supabase-js';

export type DrainResult = { processed: number; succeeded: number; failed: number };

export async function drainJobs(
  db: SupabaseClient,
  opts: { worker: string; budgetSeconds: number; kinds?: string[] },
): Promise<DrainResult> {
  const deadline = Date.now() + opts.budgetSeconds * 1000;
  const result: DrainResult = { processed: 0, succeeded: 0, failed: 0 };
  while (Date.now() < deadline) {
    // Jobs whose lease fits inside the remaining budget are claimed first, so one long job at the
    // head of the queue cannot starve short ones (migration 13).
    const remaining = Math.floor((deadline - Date.now()) / 1000);
    if (remaining < 1) break;
    const { data, error } = await db.rpc('claim_jobs', {
      p_worker: opts.worker,
      p_limit: 1,
      p_kinds: opts.kinds ?? null,
      p_prefer_within_seconds: remaining,
    });
    if (error) throw new Error(`claim_jobs failed: ${error.code ?? 'unknown'}`);
    const job = (data as ClaimedJob[] | null)?.[0];
    if (!job) break;
    result.processed++;
    try {
      const out = await handlerFor(job.kind)(job);
      await fault('job:before-complete');
      await db.rpc('complete_job', { p_job_id: job.id, p_lease: job.lease_token, p_result: out ?? null });
      result.succeeded++;
    } catch (e) {
      const err = e instanceof JobError ? e : new JobError('UNEXPECTED', 'handler error', true);
      // Error detail is a short code/message only: never document content.
      await db.rpc('fail_job', {
        p_job_id: job.id,
        p_lease: job.lease_token,
        p_code: err.code,
        p_detail: err.message.slice(0, 200),
        p_retryable: err.retryable,
      });
      result.failed++;
    }
    // Stop claiming if a job like this one could not finish inside the remaining budget.
    if (deadline - Date.now() < job.timeout_seconds * 1000) break;
  }
  return result;
}

/** Backstop maintenance run by the cron tick. */
export async function maintenance(db: SupabaseClient) {
  const reaped = await db.rpc('reap_expired_leases');
  const swept = await db.rpc('sweep_expired_reservations');
  if (reaped.error || swept.error) throw new Error('maintenance failed');
  return { reaped: reaped.data as number, swept: swept.data as number };
}
