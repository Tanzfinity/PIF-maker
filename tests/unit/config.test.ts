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

  it('defaults to the mock AI provider with no live provider approved', () => {
    const env = serverEnvSchema.parse(valid);
    expect(env.AI_PROVIDER).toBe('mock');
    expect(env.AI_LIVE_PROVIDER_APPROVED).toBe(false);
  });

  it('refuses the live AI provider without owner approval, a key and a model', () => {
    const live = { ...valid, AI_EXTERNAL_PROCESSING_ENABLED: 'true', AI_PROVIDER: 'openai' };
    expect(serverEnvSchema.safeParse(live).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...live, OPENAI_API_KEY: 'sk-test', AI_MODEL_STANDARD: 'm' }).success).toBe(
      false,
    );
    expect(
      serverEnvSchema.safeParse({ ...live, AI_LIVE_PROVIDER_APPROVED: 'true', AI_MODEL_STANDARD: 'm' }).success,
    ).toBe(false);
    expect(
      serverEnvSchema.safeParse({
        ...live,
        AI_LIVE_PROVIDER_APPROVED: 'true',
        OPENAI_API_KEY: 'sk-test',
        AI_MODEL_STANDARD: 'm',
      }).success,
    ).toBe(true);
  });

  it('refuses the mock provider with AI enabled in a Vercel production environment', () => {
    const mock = { ...valid, AI_EXTERNAL_PROCESSING_ENABLED: 'true' };
    expect(serverEnvSchema.safeParse(mock).success).toBe(true);
    vi.stubEnv('VERCEL_ENV', 'production');
    try {
      expect(serverEnvSchema.safeParse(mock).success).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses live Stripe keys without explicit approval', () => {
    expect(serverEnvSchema.safeParse({ ...valid, STRIPE_SECRET_KEY: 'sk_live_abc' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, STRIPE_SECRET_KEY: 'sk_test_abc' }).success).toBe(true);
  });

  it('rejects short secrets', () => {
    expect(serverEnvSchema.safeParse({ ...valid, CRON_SECRET: 'short' }).success).toBe(false);
  });
});
