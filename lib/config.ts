/**
 * Server configuration, validated once with zod. Secrets are only read on the server
 * (this module imports 'server-only'); the browser receives only NEXT_PUBLIC_* values.
 */
import 'server-only';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');
const int = (def: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(def);

/** The worker route's maxDuration (seconds). Keep in sync with app/api/jobs/run/route.ts. */
export const WORKER_ROUTE_MAX_DURATION = 60;

/** The longest lease a job may ask for. Must equal app.job_max_timeout_seconds() (migration 2500). */
export const JOB_MAX_TIMEOUT_SECONDS = 45;

/**
 * Time an invocation may spend before its first claim (start-up, the cron tick's maintenance)
 * while a job of JOB_MAX_TIMEOUT_SECONDS still fits: budget - margin >= longest job + this.
 */
export const JOB_CLAIM_HEADROOM_SECONDS = 5;

export const serverEnvSchema = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
    APP_URL: z.url().default('http://localhost:3000'),

    // Background jobs (docs/architecture/overview.md §4)
    JOBS_SIGNING_SECRET: z.string().min(32),
    CRON_SECRET: z.string().min(32),
    JOB_DEFAULT_TIMEOUT_SECONDS: int(45, 5, 900),
    JOB_DRAIN_BUDGET_SECONDS: int(55, 5, 900),
    // Seconds of the drain budget never handed to a new lease (Stage 4.1).
    JOB_CLAIM_MARGIN_SECONDS: int(5, 1, 30),
    JOB_RENDER_CAP: int(3, 1, 50),

    // Credit engine
    FREE_GENERATIONS_PER_RECORD_PER_DAY: int(10, 1, 1000),
    RESERVATION_MINUTES: int(30, 5, 24 * 60),

    // AI is prohibited for customer documents and formulation information, and no field is approved
    // for it (ADR 0003, Amendment 1 to §3). If either setting tries to open it, serverEnv() throws,
    // in every environment and for every provider. That happens on first use, not when the server
    // starts: see docs/security/ai-data-processing.md §1. No code uses these settings to run AI. The
    // remaining AI settings are kept for a possible future feature and have no effect.
    AI_EXTERNAL_PROCESSING_ENABLED: bool,
    AI_PROVIDER: z.enum(['mock', 'openai']).default('mock'),
    AI_MODEL_STANDARD: z.string().max(100).optional(),
    AI_PRICE_INPUT_MICRO_GBP_PER_1K: int(100, 0, 1_000_000),
    AI_PRICE_OUTPUT_MICRO_GBP_PER_1K: int(400, 0, 1_000_000),
    AI_REQUEST_TIMEOUT_SECONDS: int(40, 5, 55),
    // Fair-use limits (D3/D25). PLACEHOLDER values until the owner decides them.
    AI_RUNS_PER_MONTH_FREE: int(20, 0, 100_000),
    AI_RUNS_PER_MONTH_SUBSCRIBER: int(100, 0, 100_000),
    AI_RUNS_PER_HOUR: int(30, 1, 10_000),
    AI_MONTHLY_COST_CEILING_MICRO_GBP: int(500_000, 0, 1_000_000_000),
    AI_MAX_INPUT_CHARS: int(60_000, 1_000, 500_000),
    AI_MAX_OUTPUT_TOKENS: int(4_000, 256, 32_000),

    // Storage (D3). PLACEHOLDER values until the owner decides the commercial limits: do not
    // treat these defaults as approved quotas. The per-file limit must not exceed the bucket limit
    // set in migration 5 (25 MiB).
    STORAGE_QUOTA_DEFAULT_BYTES: int(262_144_000, 1, 1_099_511_627_776),
    UPLOAD_MAX_FILE_BYTES: int(26_214_400, 1, 26_214_400),
    UPLOADS_PER_HOUR: int(60, 1, 10_000),
    PREVIEWS_PER_HOUR: int(120, 1, 10_000),
    // Milestone 6 Stage 1 limits on expensive operations (PLACEHOLDER values, lib/security/action-limits.ts).
    DOWNLOADS_PER_HOUR: int(300, 1, 100_000),
    COMPLETENESS_REFRESHES_PER_HOUR: int(600, 1, 100_000),
    // PIF export packages per organisation per day (decision D52: separate from data exports).
    EXPORTS_PER_DAY: int(20, 1, 1_000),
    // GDPR data exports per organisation per day (decision D52; provisional value).
    DATA_EXPORTS_PER_DAY: int(3, 1, 100),
    // Documents re-hashed per daily integrity sweep (Stage 2; provisional, see the Stage 2 report).
    INTEGRITY_SWEEP_BATCH: int(50, 1, 500),
    // D57: uploads waiting this many days for a scan are reported in queue health for manual review.
    SCAN_REVIEW_DAYS: int(7, 1, 90),
    EXPORT_MAX_BYTES: int(47_185_920, 1, 52_428_800),
    EXPORT_LINK_DAYS: int(7, 1, 30),

    // Final PIF generation (Milestone 5). The renderer runs inside the 50 s worker run (D21).
    // PDF_CHROMIUM_PATH: the Chromium binary; unset uses the packaged one on Vercel and Playwright's elsewhere.
    PDF_CHROMIUM_PATH: z.string().max(500).optional(),
    PDF_RENDER_TIMEOUT_SECONDS: int(30, 5, 40),
    // PIF export package limit (D34, provisional): the Supabase per-object limit is 50 MiB.
    PIF_PACKAGE_MAX_BYTES: int(52_428_800, 1, 52_428_800),
    PIF_EXPORTS_PER_HOUR: int(30, 1, 1000),

    // Malware scanning (D4). `none` keeps every upload quarantined (never marked clean).
    // `clamav` is the local scanner for development and CI only. `vercel_sandbox` is the hosted
    // scanner, approved for the preview with invented files only.
    MALWARE_SCANNER: z.enum(['none', 'clamav', 'vercel_sandbox']).default('none'),
    CLAMAV_HOST: z.string().default('127.0.0.1'),
    CLAMAV_PORT: int(3310, 1, 65535),

    // Payments (Milestone 4). Tax collection is off until professionally confirmed (ADR 0002).
    TAX_MODE: z.enum(['off', 'stripe_tax']).default('off'),
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    // Customer Portal configuration created by scripts/stripe-setup.mjs (cancel at period end,
    // no plan switching). Optional: without it Stripe's default configuration is used.
    STRIPE_PORTAL_CONFIGURATION: z
      .string()
      .regex(/^bpc_[A-Za-z0-9]+$/)
      .optional(),
    // Stripe's minimum is 30 minutes. An open subscription checkout blocks a second one until then.
    CHECKOUT_EXPIRY_MINUTES: int(30, 30, 24 * 60),
    TAX_ID_COLLECTION: bool,
    // Billing emails (D31). `none` records each email job without sending; `mailpit` delivers to
    // the local Supabase test mailbox (development and CI only). No paid email service is used.
    EMAIL_TRANSPORT: z.enum(['none', 'mailpit']).default('none'),
    EMAIL_TEST_URL: z.string().url().default('http://127.0.0.1:54324'),
    EMAIL_FROM_ADDRESS: z.string().email().default('billing@pif-studio.test'),
    TAX_REQUIRE_BILLING_ADDRESS: z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((v) => v === 'true' || v === '1'),
  })
  .superRefine((env, ctx) => {
    if (env.JOB_DRAIN_BUDGET_SECONDS >= WORKER_ROUTE_MAX_DURATION) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_DRAIN_BUDGET_SECONDS'],
        message: `must be below the worker route maxDuration (${WORKER_ROUTE_MAX_DURATION}s)`,
      });
    }
    if (
      env.JOB_DRAIN_BUDGET_SECONDS - env.JOB_CLAIM_MARGIN_SECONDS <
      JOB_MAX_TIMEOUT_SECONDS + JOB_CLAIM_HEADROOM_SECONDS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_CLAIM_MARGIN_SECONDS'],
        message: `the drain budget minus the claim margin must fit the longest job (${JOB_MAX_TIMEOUT_SECONDS}s) plus ${JOB_CLAIM_HEADROOM_SECONDS}s of start-up`,
      });
    }
    if (env.JOB_DEFAULT_TIMEOUT_SECONDS > JOB_MAX_TIMEOUT_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_DEFAULT_TIMEOUT_SECONDS'],
        message: `a job timeout may not exceed ${JOB_MAX_TIMEOUT_SECONDS}s`,
      });
    }
    if (env.JOB_DEFAULT_TIMEOUT_SECONDS > env.JOB_DRAIN_BUDGET_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_DEFAULT_TIMEOUT_SECONDS'],
        message: 'a single job must fit inside the drain budget',
      });
    }
    if (env.AI_EXTERNAL_PROCESSING_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_EXTERNAL_PROCESSING_ENABLED'],
        message: 'AI processing is prohibited in every environment (ADR 0003, Amendment 1 to §3)',
      });
    }
    if (env.AI_PROVIDER !== 'mock') {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message: 'the live AI provider is disconnected (ADR 0003, Amendment 1 to §3)',
      });
    }
    // D4: the local scanner is refused on Vercel; the hosted one runs on the preview only until the
    // owner approves it for production.
    if (env.MALWARE_SCANNER === 'vercel_sandbox' && process.env.VERCEL_ENV !== 'preview') {
      ctx.addIssue({
        code: 'custom',
        path: ['MALWARE_SCANNER'],
        message: 'the hosted scanner is approved for the preview only (D4)',
      });
    }
    if (env.MALWARE_SCANNER === 'clamav' && process.env.VERCEL) {
      ctx.addIssue({
        code: 'custom',
        path: ['MALWARE_SCANNER'],
        message: 'the local scanner is for development and CI only (D4)',
      });
    }
    // Milestone 4 is test mode only: anything that is not a test key is refused unless the owner
    // has approved live payments (ALLOW_LIVE_PAYMENTS), which has not happened.
    if (
      env.STRIPE_SECRET_KEY &&
      !isStripeTestKey(env.STRIPE_SECRET_KEY) &&
      process.env.ALLOW_LIVE_PAYMENTS !== 'true'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'only Stripe test-mode keys are accepted; live keys require owner approval (ALLOW_LIVE_PAYMENTS)',
      });
    }
    // D31: test delivery only. The test mailbox must be local and is refused on Vercel.
    if (env.EMAIL_TRANSPORT === 'mailpit') {
      const host = new URL(env.EMAIL_TEST_URL).hostname;
      if (process.env.VERCEL || !['127.0.0.1', 'localhost'].includes(host)) {
        ctx.addIssue({
          code: 'custom',
          path: ['EMAIL_TRANSPORT'],
          message:
            'the test mailbox is for local development and CI only; a real email service needs owner approval (D31)',
        });
      }
    }
    if (env.STRIPE_WEBHOOK_SECRET && !env.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) {
      ctx.addIssue({ code: 'custom', path: ['STRIPE_WEBHOOK_SECRET'], message: 'must be a webhook signing secret' });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Stripe test-mode secret or restricted keys. */
export function isStripeTestKey(key: string): boolean {
  return /^(sk|rk)_test_[A-Za-z0-9]+$/.test(key);
}

/** Live payments are approved only by the owner, per environment. Not approved in Milestone 4. */
export function livePaymentsAllowed(): boolean {
  return process.env.ALLOW_LIVE_PAYMENTS === 'true';
}

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (!cached) {
    const parsed = serverEnvSchema.safeParse(process.env);
    if (!parsed.success) {
      // Names only: never echo values, which may be secrets.
      const fields = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new Error(`Invalid server configuration: ${fields}`);
    }
    cached = parsed.data;
  }
  return cached;
}
