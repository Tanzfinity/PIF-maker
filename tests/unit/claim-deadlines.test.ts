import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/jobs/handlers', () => ({ handlerFor: () => async () => ({ ok: true }) }));
const { drainJobs, withinSeconds } = await import('@/lib/jobs/runner');
const { serverEnvSchema, JOB_MAX_TIMEOUT_SECONDS, JOB_CLAIM_HEADROOM_SECONDS, WORKER_ROUTE_MAX_DURATION } =
  await import('@/lib/config');

const valid = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(40),
  SUPABASE_SERVICE_ROLE_KEY: 's'.repeat(40),
  JOBS_SIGNING_SECRET: 'j'.repeat(64),
  CRON_SECRET: 'c'.repeat(64),
};

describe('claim deadline arithmetic (Stage 4.1)', () => {
  it('gives a new lease the time left to the deadline minus the margin', () => {
    expect(withinSeconds(50_000, 0, 5)).toBe(45);
    expect(withinSeconds(50_000, 12_300, 5)).toBe(32); // 37.7 s left, floored, minus 5
    expect(withinSeconds(50_000, 46_000, 5)).toBe(-1);
  });

  it('defaults keep the longest job claimable after start-up, and every lease ends before maxDuration', () => {
    const env = serverEnvSchema.parse(valid);
    expect(env.JOB_CLAIM_MARGIN_SECONDS).toBe(5);
    expect(env.JOB_DRAIN_BUDGET_SECONDS).toBeLessThan(WORKER_ROUTE_MAX_DURATION);
    // A real invocation has already used some time when it first claims (the bug this guards
    // against: with budget 50 and margin 5 the first claim offered 44 s and no 45 s job ran).
    for (const elapsedMs of [1, 250, 999, (JOB_CLAIM_HEADROOM_SECONDS - 1) * 1000]) {
      const deadline = env.JOB_DRAIN_BUDGET_SECONDS * 1000;
      const within = withinSeconds(deadline, elapsedMs, env.JOB_CLAIM_MARGIN_SECONDS);
      expect(within, `${elapsedMs} ms`).toBeGreaterThanOrEqual(JOB_MAX_TIMEOUT_SECONDS);
      // The lease (at most `within` seconds from now) ends no later than deadline - margin.
      expect(elapsedMs + within * 1000).toBeLessThanOrEqual(deadline - env.JOB_CLAIM_MARGIN_SECONDS * 1000);
    }
  });

  it('refuses a configuration under which the longest job could never be claimed', () => {
    expect(serverEnvSchema.safeParse({ ...valid, JOB_CLAIM_MARGIN_SECONDS: '10' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, JOB_DRAIN_BUDGET_SECONDS: '50' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, JOB_DEFAULT_TIMEOUT_SECONDS: '46' }).success).toBe(false);
  });

  it('measures the budget from the start of the invocation, so earlier work counts against it', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const db = {
      rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
        if (name === 'claim_jobs') {
          calls.push(args);
          return { data: [], error: null };
        }
        return { data: null, error: null };
      }),
    };
    // The cron tick spent 20 s on maintenance before draining with a 55 s budget.
    await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, startedAt: Date.now() - 20_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.p_within_seconds).toBeLessThanOrEqual(30);
    expect(calls[0]!.p_within_seconds).toBeGreaterThanOrEqual(29);
  });

  it('claims nothing once the remaining budget cannot hold any lease', async () => {
    const db = { rpc: vi.fn(async () => ({ data: [], error: null })) };
    await drainJobs(db as never, { worker: 'w', budgetSeconds: 55, startedAt: Date.now() - 51_000 });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('keeps claiming shorter jobs after one job, each within what is left', async () => {
    const within: number[] = [];
    let n = 0;
    const db = {
      rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
        if (name !== 'claim_jobs') return { data: null, error: null };
        within.push(args.p_within_seconds as number);
        n++;
        return n <= 3
          ? { data: [{ id: `j${n}`, kind: 'noop', lease_token: 't', timeout_seconds: 30, attempts: 1 }], error: null }
          : { data: [], error: null };
      }),
    };
    const r = await drainJobs(db as never, { worker: 'w', budgetSeconds: 55 });
    expect(r.processed).toBe(3);
    expect(within).toHaveLength(4);
    expect(within.every((w) => w <= 50)).toBe(true);
  });
});
