import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const handler = vi.fn();
vi.mock('@/lib/jobs/handlers', () => ({ handlerFor: () => handler }));
const { runTick } = await import('@/lib/jobs/tick');
const { drainJobs } = await import('@/lib/jobs/runner');
const { healthWarnings } = await import('@/lib/jobs/health');
const { JobError } = await import('@/lib/jobs/errors');

const emptyHealth = {
  generated_at: 'now',
  oldest_due: [],
  running_past_lease: [],
  retried_24h: [],
  dead_24h: [],
  held_reservations_over_30m: [],
  awaiting_scan_over_review: [],
};

/** A fake service client: claim_jobs hands out `jobs` one by one; other RPCs answer `answers`. */
function fakeDb(
  jobs: unknown[] = [],
  answers: Record<string, { data: unknown; error: unknown }> = {},
  runAfter?: string,
) {
  const queue = [...jobs];
  const calls: string[] = [];
  return {
    calls,
    rpc: vi.fn(async (name: string) => {
      calls.push(name);
      if (name === 'claim_jobs') return { data: queue.length ? [queue.shift()] : [], error: null };
      if (name === 'job_queue_health') return { data: emptyHealth, error: null };
      return answers[name] ?? { data: null, error: null };
    }),
    from: () => ({
      select: () => ({
        in: () => ({ eq: async () => ({ data: runAfter ? [{ run_after: runAfter }] : [], error: null }) }),
      }),
    }),
  };
}

const tickDeps = (db: unknown, steps: Record<string, () => Promise<unknown>>) => ({
  db: db as never,
  startedAt: Date.now(),
  budgetSeconds: 55,
  marginSeconds: 5,
  worker: 'cron-test',
  steps,
});

describe('cron tick isolation (Stage 4.3)', () => {
  it('a failing maintenance step does not skip the other steps or the drain', async () => {
    const db = fakeDb();
    const later = vi.fn(async () => 3);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await runTick(
      tickDeps(db, {
        reaped: async () => {
          throw new Error('connection reset');
        },
        billing: later,
      }),
    );
    expect(r.failedSteps).toEqual(['reaped']);
    expect(later).toHaveBeenCalled();
    expect(r.steps).toEqual({ billing: 3 });
    expect(db.calls).toContain('claim_jobs');
    expect(db.calls).toContain('job_queue_health');
    // Logged with a code only.
    expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])))).toContainEqual({
      source: 'jobs',
      event: 'tick_step_failed',
      step: 'reaped',
      code: 'Error',
    });
    warn.mockRestore();
  });

  it('turns health into warning codes', () => {
    expect(healthWarnings(emptyHealth)).toEqual([]);
    expect(
      healthWarnings({
        ...emptyHealth,
        oldest_due: [{ kind: 'x', due: 1, oldest_age_seconds: 601 }],
        running_past_lease: [{ job_id: 'j', kind: 'x', attempts: 1, overdue_seconds: 5 }],
        dead_24h: [{ kind: 'x', code: 'C', jobs: 1 }],
        held_reservations_over_30m: [
          { reservation_id: 'r', generation_job_id: null, job_id: null, job_status: null, age_seconds: 1900 },
        ],
        awaiting_scan_over_review: [{ document_id: 'd', reason: 'scanner_error', waiting_days: 8 }],
      }),
    ).toEqual(['QUEUE_BACKLOG', 'LEASE_OVERDUE', 'JOBS_DEAD_24H', 'RESERVATIONS_HELD_30M', 'SCAN_REVIEW_DUE']);
    // R-1: absent on a database before migration 3920 (above), empty when nothing failed, else one code.
    expect(healthWarnings({ ...emptyHealth, recovery_failures: [] })).toEqual([]);
    expect(
      healthWarnings({
        ...emptyHealth,
        recovery_failures: [
          {
            subject_type: 'job',
            subject_id: 'j',
            kind: 'x',
            stage: 'lease_recovery',
            code: '22P02',
            occurrences: 1,
            first_seen_at: 'now',
            last_seen_at: 'now',
          },
        ],
      }),
    ).toEqual(['RECOVERY_FAILURES']);
  });
});

describe('follow-up dispatch after a retryable failure (Stage 4.3)', () => {
  const job = { id: 'j1', kind: 'x', lease_token: 'L', timeout_seconds: 30, attempts: 1 };

  it('sends exactly one dispatch once the retry is due inside the budget', async () => {
    handler.mockRejectedValue(new JobError('FLAKY', 'temporary', true));
    const db = fakeDb(
      [job],
      { fail_job: { data: 'retry_scheduled', error: null } },
      new Date(Date.now() + 150).toISOString(),
    );
    const followUp = vi.fn(async () => true);
    const t0 = Date.now();
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, followUp });
    expect(r).toMatchObject({ failed: 1, followUp: true });
    expect(followUp).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
  });

  it('leaves a retry due after the budget to the next dispatch or tick', async () => {
    handler.mockRejectedValue(new JobError('FLAKY', 'temporary', true));
    const db = fakeDb(
      [job],
      { fail_job: { data: 'retry_scheduled', error: null } },
      new Date(Date.now() + 120_000).toISOString(),
    );
    const followUp = vi.fn(async () => true);
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, followUp });
    expect(r.followUp).toBe(false);
    expect(followUp).not.toHaveBeenCalled();
  });

  it('no follow-up for a permanent failure, and a stale fail_job is logged, not counted as reported', async () => {
    handler.mockRejectedValue(new JobError('BAD', 'permanent', false));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = fakeDb([job], { fail_job: { data: null, error: null } });
    const followUp = vi.fn(async () => true);
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, followUp });
    expect(r).toMatchObject({ failed: 1, unreported: 1 });
    expect(followUp).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])).event)).toContain('fail_stale_lease');
    warn.mockRestore();
  });
});
