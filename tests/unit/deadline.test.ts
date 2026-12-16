import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const hang = vi.fn();
vi.mock('@/lib/jobs/handlers', () => ({ handlerFor: () => hang }));
const { drainJobs } = await import('@/lib/jobs/runner');
const { checkDeadline, executionDeadline, EXECUTION_MARGIN_SECONDS, remainingMs, startDeadline, untilDeadline } =
  await import('@/lib/jobs/deadline');
const { JobError } = await import('@/lib/jobs/errors');

describe('execution deadline arithmetic (Stage 4.2, D55)', () => {
  it('is the claim time plus the lease minus the safety margin', () => {
    expect(EXECUTION_MARGIN_SECONDS).toBe(5);
    expect(executionDeadline(1_000, 45)).toBe(1_000 + 40_000);
    expect(executionDeadline(1_000, 30, 10)).toBe(21_000);
    // Never before the claim, even for a lease shorter than the margin.
    expect(executionDeadline(1_000, 3)).toBe(1_000);
  });

  it('reports the time left and never a negative value', () => {
    expect(remainingMs(10_000, 4_000)).toBe(6_000);
    expect(remainingMs(10_000, 12_000)).toBe(0);
  });

  it('aborts at the deadline with a retryable DEADLINE_EXCEEDED', async () => {
    const ctx = startDeadline(Date.now() + 30);
    expect(() => checkDeadline(ctx.signal)).not.toThrow();
    await new Promise((r) => setTimeout(r, 60));
    expect(ctx.signal.aborted).toBe(true);
    expect(() => checkDeadline(ctx.signal)).toThrow(JobError);
    expect(ctx.signal.reason).toMatchObject({ code: 'DEADLINE_EXCEEDED', retryable: true });
  });

  it('stops waiting for work that ignores the signal', async () => {
    const ctx = startDeadline(Date.now() + 20);
    await expect(untilDeadline(new Promise(() => {}), ctx.signal)).rejects.toMatchObject({
      code: 'DEADLINE_EXCEEDED',
    });
    // Work that finishes first wins, and a deadline after that changes nothing.
    const ctx2 = startDeadline(Date.now() + 1_000);
    await expect(untilDeadline(Promise.resolve(7), ctx2.signal)).resolves.toBe(7);
    ctx2.dispose();
  });
});

describe('the runner enforces the deadline', () => {
  it('reports DEADLINE_EXCEEDED (retryable) with fail_job while the lease is still valid', async () => {
    // A 6 s lease leaves a 1 s deadline; the handler never finishes.
    hang.mockImplementation(() => new Promise(() => {}));
    const calls: Array<[string, Record<string, unknown>, number]> = [];
    let claimed = false;
    const db = {
      rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
        calls.push([name, args, Date.now()]);
        if (name === 'claim_jobs' && !claimed) {
          claimed = true;
          return { data: [{ id: 'j1', kind: 'x', lease_token: 'L', timeout_seconds: 6, attempts: 1 }], error: null };
        }
        if (name === 'fail_job') return { data: 'retry_scheduled', error: null };
        return { data: name === 'claim_jobs' ? [] : null, error: null };
      }),
    };
    const t0 = Date.now();
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, maxJobs: 1 });
    expect(r).toEqual({ processed: 1, succeeded: 0, failed: 1 });
    const fail = calls.find(([n]) => n === 'fail_job')!;
    expect(fail[1]).toMatchObject({ p_job_id: 'j1', p_lease: 'L', p_code: 'DEADLINE_EXCEEDED', p_retryable: true });
    expect(fail[2] - t0).toBeGreaterThanOrEqual(900);
    expect(fail[2] - t0).toBeLessThan(6_000); // well inside the 6 s lease
    expect(calls.some(([n]) => n === 'complete_job')).toBe(false);
  });

  it('passes the signal and the deadline to the handler', async () => {
    let seen: { signal?: AbortSignal; deadline?: number } = {};
    hang.mockImplementation(async (_job: unknown, ctx: { signal: AbortSignal; deadline: number }) => {
      seen = ctx;
      return { ok: true };
    });
    let claimed = false;
    const db = {
      rpc: vi.fn(async (name: string) => {
        if (name === 'claim_jobs' && !claimed) {
          claimed = true;
          return { data: [{ id: 'j2', kind: 'x', lease_token: 'L', timeout_seconds: 45, attempts: 1 }], error: null };
        }
        return { data: name === 'claim_jobs' ? [] : null, error: null };
      }),
    };
    const t0 = Date.now();
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55 });
    const t1 = Date.now();
    expect(r.succeeded).toBe(1);
    expect(seen.signal).toBeInstanceOf(AbortSignal);
    // deadline = claim time + 45 s lease - 5 s margin, and the claim happens between t0 and t1
    // (bounding by t0 alone failed in CI when the clock ticked between t0 and the claim).
    expect(seen.deadline!).toBeGreaterThanOrEqual(t0 + 40_000);
    expect(seen.deadline!).toBeLessThanOrEqual(t1 + 40_000);
  });
});
