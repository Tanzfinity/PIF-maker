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
    JOB_DRAIN_BUDGET_SECONDS: int(50, 5, 900),

    // Credit engine
    FREE_GENERATIONS_PER_RECORD_PER_DAY: int(10, 1, 1000),
    RESERVATION_MINUTES: int(30, 5, 24 * 60),

    // AI privacy gate (ADR 0003). Off unless explicitly enabled.
    AI_EXTERNAL_PROCESSING_ENABLED: bool,
    OPENAI_API_KEY: z.string().optional(),

    // Storage (D3). PLACEHOLDER values until the owner decides the commercial limits: do not
    // treat these defaults as approved quotas. The per-file limit must not exceed the bucket limit
    // set in migration 5 (25 MiB).
    STORAGE_QUOTA_DEFAULT_BYTES: int(262_144_000, 1, 1_099_511_627_776),
    UPLOAD_MAX_FILE_BYTES: int(26_214_400, 1, 26_214_400),
    UPLOADS_PER_HOUR: int(60, 1, 10_000),
    PREVIEWS_PER_HOUR: int(120, 1, 10_000),
    EXPORT_MAX_BYTES: int(47_185_920, 1, 52_428_800),
    EXPORT_LINK_DAYS: int(7, 1, 30),

    // Malware scanning (D4). `none` keeps every upload quarantined (never marked clean).
    // `clamav` is the local scanner for development and CI only.
    MALWARE_SCANNER: z.enum(['none', 'clamav']).default('none'),
    CLAMAV_HOST: z.string().default('127.0.0.1'),
    CLAMAV_PORT: int(3310, 1, 65535),

    // Payments (Milestone 4). Tax collection is off until professionally confirmed (ADR 0002).
    TAX_MODE: z.enum(['off', 'stripe_tax']).default('off'),
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.JOB_DRAIN_BUDGET_SECONDS >= WORKER_ROUTE_MAX_DURATION) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_DRAIN_BUDGET_SECONDS'],
        message: `must be below the worker route maxDuration (${WORKER_ROUTE_MAX_DURATION}s)`,
      });
    }
    if (env.JOB_DEFAULT_TIMEOUT_SECONDS > env.JOB_DRAIN_BUDGET_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_DEFAULT_TIMEOUT_SECONDS'],
        message: 'a single job must fit inside the drain budget',
      });
    }
    if (env.AI_EXTERNAL_PROCESSING_ENABLED && !env.OPENAI_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['OPENAI_API_KEY'], message: 'required when AI processing is enabled' });
    }
    // D4: hosted uploads stay quarantined until a hosted scanner is selected, configured and
    // tested with the owner's approval. The local scanner is refused on Vercel.
    if (env.MALWARE_SCANNER !== 'none' && process.env.VERCEL) {
      ctx.addIssue({
        code: 'custom',
        path: ['MALWARE_SCANNER'],
        message: 'the local scanner is for development and CI only; hosted scanning needs owner approval (D4)',
      });
    }
    if (env.STRIPE_SECRET_KEY?.startsWith('sk_live_') && process.env.ALLOW_LIVE_PAYMENTS !== 'true') {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'live Stripe keys require ALLOW_LIVE_PAYMENTS=true (owner approval)',
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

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
