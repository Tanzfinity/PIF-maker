import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { serverEnvSchema } = await import('@/lib/config');

const valid = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(40),
  SUPABASE_SERVICE_ROLE_KEY: 's'.repeat(40),
  JOBS_SIGNING_SECRET: 'j'.repeat(64),
  CRON_SECRET: 'c'.repeat(64),
};

describe('server configuration', () => {
  it('applies safe defaults: AI off, tax off', () => {
    const env = serverEnvSchema.parse(valid);
    expect(env.AI_EXTERNAL_PROCESSING_ENABLED).toBe(false);
    expect(env.TAX_MODE).toBe('off');
    expect(env.JOB_DRAIN_BUDGET_SECONDS).toBeLessThan(60);
  });

  it('rejects job budgets that do not fit the worker route maxDuration', () => {
    expect(serverEnvSchema.safeParse({ ...valid, JOB_DRAIN_BUDGET_SECONDS: '60' }).success).toBe(false);
    expect(
      serverEnvSchema.safeParse({ ...valid, JOB_DEFAULT_TIMEOUT_SECONDS: '55', JOB_DRAIN_BUDGET_SECONDS: '50' })
        .success,
    ).toBe(false);
  });

  it('requires an OpenAI key only when AI is enabled', () => {
    expect(serverEnvSchema.safeParse({ ...valid, AI_EXTERNAL_PROCESSING_ENABLED: 'true' }).success).toBe(false);
  });

  it('refuses live Stripe keys without explicit approval', () => {
    expect(serverEnvSchema.safeParse({ ...valid, STRIPE_SECRET_KEY: 'sk_live_abc' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, STRIPE_SECRET_KEY: 'sk_test_abc' }).success).toBe(true);
  });

  it('rejects short secrets', () => {
    expect(serverEnvSchema.safeParse({ ...valid, CRON_SECRET: 'short' }).success).toBe(false);
  });
});
