/**
 * Execution deadline for one claimed job (Milestone 6 Stage 4.2, decision D55).
 *
 * A job's lease lasts timeout_seconds from its claim. The worker gives the handler ONE overall
 * deadline, the lease minus a safety margin, and an AbortSignal that fires at that deadline.
 * Everything long-running (Chromium launch, printing, post-processing, packaging, storage) checks
 * the signal, so the worker can report a retryable DEADLINE_EXCEEDED with fail_job while its lease
 * is still valid, instead of running on until the lease expires and another worker takes over.
 * There is no heartbeat: a lease is never extended (D55).
 */
import { JobError } from './errors';

/** Seconds of the lease kept for reporting the outcome (complete_job / fail_job) and cleanup. */
export const EXECUTION_MARGIN_SECONDS = 5;

export type JobContext = {
  /** Aborts at `deadline`; its reason is a retryable JobError('DEADLINE_EXCEEDED'). */
  signal: AbortSignal;
  /** Epoch milliseconds by which the handler must have finished. */
  deadline: number;
};

export function deadlineExceeded(): JobError {
  return new JobError('DEADLINE_EXCEEDED', 'the job did not finish before its execution deadline', true);
}

/** The handler's deadline: claim time + lease - margin (never before the claim). */
export function executionDeadline(
  claimedAtMs: number,
  timeoutSeconds: number,
  marginSeconds = EXECUTION_MARGIN_SECONDS,
): number {
  return claimedAtMs + Math.max(0, timeoutSeconds - marginSeconds) * 1000;
}

/** Milliseconds left before the deadline (0 once passed). */
export function remainingMs(deadline: number, now = Date.now()): number {
  return Math.max(0, deadline - now);
}

/** Starts the deadline timer for a claimed job. Call `dispose` when the handler has settled. */
export function startDeadline(deadline: number): JobContext & { dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(deadlineExceeded()), remainingMs(deadline));
  return { signal: controller.signal, deadline, dispose: () => clearTimeout(timer) };
}

/** Throws the signal's reason (DEADLINE_EXCEEDED) if the deadline has passed. */
export function checkDeadline(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof JobError ? signal.reason : deadlineExceeded();
}

/**
 * Resolves with `work`, or rejects with the signal's reason as soon as the signal aborts. The
 * work itself is not cancelled by this (it must watch the signal); a later rejection of it is
 * swallowed so it cannot surface as an unhandled rejection.
 */
export function untilDeadline<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  work.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof JobError ? signal.reason : deadlineExceeded());
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}
