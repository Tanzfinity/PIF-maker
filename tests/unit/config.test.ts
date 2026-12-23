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

  it('refuses to open AI in every environment, for the mock and the live provider', () => {
    const attempts = [
      { AI_EXTERNAL_PROCESSING_ENABLED: 'true' },
      { AI_EXTERNAL_PROCESSING_ENABLED: 'true', AI_PROVIDER: 'mock' },
      { AI_PROVIDER: 'openai' },
      {
        AI_EXTERNAL_PROCESSING_ENABLED: 'true',
        AI_PROVIDER: 'openai',
        AI_LIVE_PROVIDER_APPROVED: 'true', // the switch of the earlier policy: no effect
        OPENAI_API_KEY: 'sk-test',
        AI_MODEL_STANDARD: 'm',
      },
    ];
    try {
      for (const target of [undefined, 'development', 'preview', 'production']) {
        vi.stubEnv('VERCEL_ENV', target);
        expect(serverEnvSchema.safeParse(valid).success, String(target)).toBe(true);
        for (const a of attempts) {
          expect(serverEnvSchema.safeParse({ ...valid, ...a }).success, `${target} ${JSON.stringify(a)}`).toBe(false);
        }
      }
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
