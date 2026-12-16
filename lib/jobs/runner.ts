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
import { handlerFor, handlers } from './handlers';
import { JobError, type ClaimedJob } from './errors';
import { jobLog } from './log';
import type { SupabaseClient } from '@supabase/supabase-js';

export type DrainResult = {
  processed: number;
  succeeded: number;
  failed: number;
  /** Outcomes the database did not accept (RPC error or a lease that is no longer ours). */
  unreported?: number;
  /** claim_jobs failed: the drain ended early (code only). */
  claimError?: string;
  /** A retry scheduled by this drain became due inside the budget and one dispatch was sent. */
  followUp?: boolean;
};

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
    /**
     * Called at most once per drain when a job this drain scheduled for retry becomes due before
     * the budget ends (the routes pass dispatchWorker, so the retry starts in a fresh invocation
     * with a full budget). Without it a retry waits for the next dispatch or cron tick.
     */
    followUp?: () => Promise<unknown>;
    /**
     * Rendering jobs (lane 2) this drain may claim while other kinds are waiting (Stage 4.6,
     * default 3). After the cap the drain asks for the other kinds first and falls back to any
     * kind only when none is due, so rendering never stops while billing and scans still move.
     * Ignored when `kinds` is given.
     */
    renderCap?: number;
  },
): Promise<DrainResult> {
  const deadline = (opts.startedAt ?? Date.now()) + opts.budgetSeconds * 1000;
  const margin = opts.marginSeconds ?? DEFAULT_CLAIM_MARGIN_SECONDS;
  const result: DrainResult = { processed: 0, succeeded: 0, failed: 0 };
  const retried: string[] = [];
  const renderCap = opts.renderCap ?? DEFAULT_RENDER_CAP;
  let rendered = 0;
  while (result.processed < (opts.maxJobs ?? Infinity)) {
    // Only jobs whose whole lease fits in what is left of the budget are claimed. When nothing
    // due fits, claim_jobs returns nothing and the loop ends; a longer job waits for the next
    // invocation, which starts with a full budget (every timeout is <= budget - margin).
    // claim_jobs first reaps up to 10 expired leases (migration 2600), so a job whose worker died
    // is recovered by the next ordinary dispatch.
    const within = withinSeconds(deadline, Date.now(), margin);
    if (within < 1) break;
    // Taken before the call: the lease began at most this late, so the deadline is conservative.
    const claimedAt = Date.now();
    const claim = (kinds: string[] | null) =>
      db.rpc('claim_jobs', { p_worker: opts.worker, p_limit: 1, p_kinds: kinds, p_within_seconds: within });
    let { data, error } = await claim(opts.kinds ?? (rendered >= renderCap ? nonRenderKinds() : null));
    if (!error && !opts.kinds && rendered >= renderCap && !(data as ClaimedJob[] | null)?.length) {
      // Nothing else is waiting: keep rendering.
      ({ data, error } = await claim(null));
    }
    if (error) {
      // End this drain cleanly (it may run inside after()); nothing was claimed by this call.
      result.claimError = error.code ?? 'unknown';
      jobLog('claim_failed', { worker: opts.worker, code: result.claimError });
      break;
    }
    const job = (data as ClaimedJob[] | null)?.[0];
    if (!job) break;
    result.processed++;
    if (RENDER_KINDS.includes(job.kind)) rendered++;
    // One overall deadline per job (D55): the lease minus a safety margin. The handler watches the
    // signal; the runner stops waiting at the deadline either way and reports DEADLINE_EXCEEDED
    // (retryable) while the lease is still valid. A handler that ignores the signal and finishes
    // later cannot commit: its lease token is no longer the job's.
    const ctx = startDeadline(executionDeadline(claimedAt, job.timeout_seconds));
    try {
      const out = await untilDeadline(handlerFor(job.kind)(job, ctx), ctx.signal);
      ctx.dispose();
      await fault('job:before-complete');
      // false means the row was not updated: the handler already completed the job in the same
      // transaction as its commit (pif_generation, pif_export), or the lease is no longer ours.
      // Either way there is nothing more to do. An RPC error leaves the job running; the reaper
      // re-runs it after its lease, and every handler is idempotent (B6).
      const done = await db.rpc('complete_job', { p_job_id: job.id, p_lease: job.lease_token, p_result: out ?? null });
      if (done.error) {
        result.unreported = (result.unreported ?? 0) + 1;
        jobLog('complete_failed', { job_id: job.id, kind: job.kind, code: done.error.code ?? 'unknown' });
      } else {
        result.succeeded++;
      }
    } catch (e) {
      ctx.dispose();
      const err = e instanceof JobError ? e : new JobError('UNEXPECTED', 'handler error', true);
      // Error detail is a short code/message only: never document content.
      const failed = await db.rpc('fail_job', {
        p_job_id: job.id,
        p_lease: job.lease_token,
        p_code: err.code,
        p_detail: err.message.slice(0, 200),
        p_retryable: err.retryable,
      });
      result.failed++;
      if (failed.error) {
        result.unreported = (result.unreported ?? 0) + 1;
        jobLog('fail_failed', { job_id: job.id, kind: job.kind, code: failed.error.code ?? 'unknown' });
      } else if (failed.data === null) {
        // Stale lease: the job was reaped and belongs to another attempt now.
        result.unreported = (result.unreported ?? 0) + 1;
        jobLog('fail_stale_lease', { job_id: job.id, kind: job.kind, code: err.code });
      } else if (failed.data === 'retry_scheduled') {
        retried.push(job.id);
      }
    }
  }
  if (opts.followUp && retried.length)
    result.followUp = await followUpWhenDue(db, retried, deadline - margin * 1000, opts.followUp);
  return result;
}

/**
 * Waits (within this invocation only) until the earliest retry scheduled by this drain is due,
 * if that happens before `until`, then sends exactly one follow-up dispatch.
 */
async function followUpWhenDue(
  db: SupabaseClient,
  ids: string[],
  until: number,
  followUp: () => Promise<unknown>,
): Promise<boolean> {
  const { data, error } = await db.from('jobs').select('run_after').in('id', ids).eq('status', 'retry_scheduled');
  if (error || !data?.length) return false;
  const due = Math.min(...data.map((r) => new Date(r.run_after as string).getTime()));
  if (!(due < until)) return false;
  const wait = due - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    await followUp();
  } catch {
    jobLog('follow_up_failed', {});
  }
  return true;
}

export const DEFAULT_CLAIM_MARGIN_SECONDS = 5;

/** Lane 2 (app.job_lane, migration 2900): long rendering and packaging jobs. */
export const RENDER_KINDS = ['pif_generation', 'pif_export', 'data_export'];
export const DEFAULT_RENDER_CAP = 3;
const nonRenderKinds = () => Object.keys(handlers).filter((k) => !RENDER_KINDS.includes(k));

/** Whole seconds a newly claimed lease may last: time left to the deadline minus the margin. */
export function withinSeconds(deadlineMs: number, nowMs: number, marginSeconds: number): number {
  return Math.floor((deadlineMs - nowMs) / 1000) - marginSeconds;
}

/** Cron reaper (all expired leases; claim_jobs also reaps up to 10 inline). */
export async function reapExpiredLeases(db: SupabaseClient): Promise<number> {
  const r = await db.rpc('reap_expired_leases');
  if (r.error) throw new Error(`reap_expired_leases: ${r.error.code ?? 'unknown'}`);
  return r.data as number;
}

/** Releases expired reservations (D56: never one whose generation is queued or running). */
export async function sweepExpiredReservations(db: SupabaseClient): Promise<number> {
  const r = await db.rpc('sweep_expired_reservations');
  if (r.error) throw new Error(`sweep_expired_reservations: ${r.error.code ?? 'unknown'}`);
  return r.data as number;
}

/** Both backstop maintenance steps (kept for callers and tests). */
export async function maintenance(db: SupabaseClient) {
  return { reaped: await reapExpiredLeases(db), swept: await sweepExpiredReservations(db) };
}
