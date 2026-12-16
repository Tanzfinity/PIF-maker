/**
 * Drain loop for the job queue. Runs inside a Vercel Function (after() in /api/jobs/run, or the
 * cron backstop). Claims one job at a time until the time budget is spent. The budget is measured
 * from `startedAt` (the start of the invocation, so the cron tick's maintenance counts against it)
 * and claim_jobs is given the true remaining seconds minus a safety margin: it claims only jobs
 * whose lease fits (Stage 4.1, migration 2500). Correctness never depends on this running often:
 * leases expire, the reaper reschedules, dead jobs release credits.
 */
import 'server-only';
import { fault } from './faults';
import { executionDeadline, startDeadline, untilDeadline } from './deadline';
import { handlerFor } from './handlers';
import { JobError, type ClaimedJob } from './errors';
import type { SupabaseClient } from '@supabase/supabase-js';

export type DrainResult = { processed: number; succeeded: number; failed: number };

export async function drainJobs(
  db: SupabaseClient,
  opts: {
    worker: string;
    budgetSeconds: number;
    kinds?: string[];
    /** Epoch ms when the invocation started; defaults to now. */
    startedAt?: number;
    /** Seconds kept free at the end of the budget; defaults to 5. */
    marginSeconds?: number;
    /** Stop after this many jobs (manual recovery and tests run exactly one). */
    maxJobs?: number;
  },
): Promise<DrainResult> {
  const deadline = (opts.startedAt ?? Date.now()) + opts.budgetSeconds * 1000;
  const margin = opts.marginSeconds ?? DEFAULT_CLAIM_MARGIN_SECONDS;
  const result: DrainResult = { processed: 0, succeeded: 0, failed: 0 };
  while (result.processed < (opts.maxJobs ?? Infinity)) {
    // Only jobs whose whole lease fits in what is left of the budget are claimed. When nothing
    // due fits, claim_jobs returns nothing and the loop ends; a longer job waits for the next
    // invocation, which starts with a full budget (every timeout is <= budget - margin).
    const within = withinSeconds(deadline, Date.now(), margin);
    if (within < 1) break;
    // Taken before the call: the lease began at most this late, so the deadline is conservative.
    const claimedAt = Date.now();
    const { data, error } = await db.rpc('claim_jobs', {
      p_worker: opts.worker,
      p_limit: 1,
      p_kinds: opts.kinds ?? null,
      p_within_seconds: within,
    });
    if (error) throw new Error(`claim_jobs failed: ${error.code ?? 'unknown'}`);
    const job = (data as ClaimedJob[] | null)?.[0];
    if (!job) break;
    result.processed++;
    // One overall deadline per job (D55): the lease minus a safety margin. The handler watches the
    // signal; the runner stops waiting at the deadline either way and reports DEADLINE_EXCEEDED
    // (retryable) while the lease is still valid. A handler that ignores the signal and finishes
    // later cannot commit: its lease token is no longer the job's.
    const ctx = startDeadline(executionDeadline(claimedAt, job.timeout_seconds));
    try {
      const out = await untilDeadline(handlerFor(job.kind)(job, ctx), ctx.signal);
      ctx.dispose();
      await fault('job:before-complete');
      await db.rpc('complete_job', { p_job_id: job.id, p_lease: job.lease_token, p_result: out ?? null });
      result.succeeded++;
    } catch (e) {
      ctx.dispose();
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
  }
  return result;
}

export const DEFAULT_CLAIM_MARGIN_SECONDS = 5;

/** Whole seconds a newly claimed lease may last: time left to the deadline minus the margin. */
export function withinSeconds(deadlineMs: number, nowMs: number, marginSeconds: number): number {
  return Math.floor((deadlineMs - nowMs) / 1000) - marginSeconds;
}

/** Backstop maintenance run by the cron tick. */
export async function maintenance(db: SupabaseClient) {
  const reaped = await db.rpc('reap_expired_leases');
  const swept = await db.rpc('sweep_expired_reservations');
  if (reaped.error || swept.error) throw new Error('maintenance failed');
  return { reaped: reaped.data as number, swept: swept.data as number };
}
