/**
 * Daily billing (`billing_daily`), queued once per day by the cron tick. Stage 4.6 (flag
 * `billing_fanout`, on by default): it only plans, so no single job has to fit the whole platform
 * into one lease:
 *   - `billing_reconcile_batch` jobs of at most BILLING_BATCH_SIZE Stripe ids: paid sessions and
 *     invoices from the last 72 hours with no recorded payment (missed or failed webhooks);
 *   - `billing_allowance_batch` jobs of BILLING_BATCH_SIZE subscribed organisations (sorted by id,
 *     deterministic batches, `plan_billing_batches`): tops up the current allowance period;
 *   - one `billing_ledger_check`: compares stored balances with the ledger; drift is audited, never
 *     repaired;
 *   - Stage 7.4a R-opt: `billing_subscription_check` jobs of at most BILLING_BATCH_SIZE stored live
 *     subscriptions, re-read from Stripe (read-only, paced) to detect changes of terms made without
 *     a delivered webhook. Detection and review only: nothing is changed in Stripe, nothing is
 *     accepted, no payment is recorded.
 * Every step is idempotent, so a batch that runs twice or overlaps another grants nothing twice.
 * With the flag off, this one job does all three steps itself (the behaviour before Stage 4.6).
 */
import 'server-only';
import { serviceClient } from '@/lib/database/service';
import { billingConfigured, webhookDeps } from './checkout';
import { checkPlanSubscriptions, reconcilePayments } from '@/lib/plans/webhook';
import { checkSubscriptions, findUnreconciledPayments } from './webhook';
import { sendBillingEmail } from './emails';
import { isStripeTestKey, serverEnv } from '@/lib/config';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import { checkDeadline, type JobContext } from '@/lib/jobs/deadline';
import {
  PLAN_CHANGE_SWEEP_PAUSE_MS,
  planChangeResolveJob,
  planChangeSweep,
  scheduleReleaseJob,
} from './plan-change-jobs';

export const BILLING_BATCH_SIZE = 50;
/** R-opt: pause between Stripe subscription reads (at most about 10 reads a second per job). */
export const SUBSCRIPTION_CHECK_PAUSE_MS = 100;

export async function billingDailyHandler(job?: ClaimedJob): Promise<Record<string, unknown>> {
  const db = serviceClient();
  const day = (job?.payload?.day as string | undefined) ?? new Date().toISOString().slice(0, 10);
  const plan = await db.rpc('plan_billing_batches', { p_day: day, p_batch: BILLING_BATCH_SIZE });
  if (plan.error) throw new Error(`plan_billing_batches: ${plan.error.message}`);
  const planned = plan.data as { fanout: boolean; allowance_batches?: number; organisations?: number };
  if (!planned.fanout) return billingDailySingle();

  let reconcileBatches = 0;
  if (billingConfigured()) {
    const found = await findUnreconciledPayments(webhookDeps());
    const ids = [
      ...found.sessions.map((id) => ({ t: 's' as const, id })),
      ...found.invoices.map((id) => ({ t: 'i' as const, id })),
    ];
    for (let i = 0; i < ids.length; i += BILLING_BATCH_SIZE) {
      const chunk = ids.slice(i, i + BILLING_BATCH_SIZE);
      const { error } = await db.rpc('enqueue_job', {
        p_kind: 'billing_reconcile_batch',
        p_org: null,
        p_payload: {
          day,
          sessions: chunk.filter((x) => x.t === 's').map((x) => x.id),
          invoices: chunk.filter((x) => x.t === 'i').map((x) => x.id),
        },
        p_key: `billing_reconcile_batch:${day}:${chunk[0].id}`,
        p_timeout_seconds: 45,
      });
      if (error) throw new Error(`enqueue_job: ${error.message}`);
      reconcileBatches++;
    }
  }
  const subscriptionCheckBatches = billingConfigured() ? await planSubscriptionChecks(db, day) : 0;
  return {
    planned: true,
    allowance_batches: planned.allowance_batches,
    organisations: planned.organisations,
    reconcile_batches: reconcileBatches,
    subscription_check_batches: subscriptionCheckBatches,
    stripe: billingConfigured() ? 'planned' : 'billing not configured',
  };
}

/**
 * Stage 7.4a R-opt: one `billing_subscription_check` job per page of stored live subscriptions
 * (keyset by Stripe id, deterministic). Keyed per day and first id, so a re-run of the planner
 * the same day enqueues nothing twice: one check per subscription per day.
 */
async function planSubscriptionChecks(db: ReturnType<typeof serviceClient>, day: string): Promise<number> {
  // Credit plans, then the plans by number of products.
  return (
    (await planChecksFrom(db, day, 'subscriptions_for_stripe_check')) +
    (await planChecksFrom(db, day, 'product_plan_subscriptions'))
  );
}

async function planChecksFrom(
  db: ReturnType<typeof serviceClient>,
  day: string,
  source: 'subscriptions_for_stripe_check' | 'product_plan_subscriptions',
): Promise<number> {
  let after: string | null = null;
  let batches = 0;
  for (;;) {
    const page: { data: unknown; error: { message: string } | null } = await db.rpc(source, {
      p_after: after,
      p_limit: BILLING_BATCH_SIZE,
    });
    if (page.error) throw new Error(`${source}: ${page.error.message}`);
    const rows = (page.data as (string | { stripe_subscription_id: string })[] | null) ?? [];
    if (rows.length === 0) return batches;
    const subscriptions: string[] = rows.map((r) => (typeof r === 'string' ? r : r.stripe_subscription_id));
    const products = source === 'product_plan_subscriptions';
    const payload = products ? { day, subscriptions, products } : { day, subscriptions };
    const { error } = await db.rpc('enqueue_job', {
      p_kind: 'billing_subscription_check',
      p_org: null,
      p_payload: payload,
      p_key: `billing_subscription_check:${day}:${subscriptions[0]}`,
      p_timeout_seconds: 45,
    });
    if (error) throw new Error(`enqueue_job: ${error.message}`);
    batches++;
    if (rows.length < BILLING_BATCH_SIZE) return batches;
    after = subscriptions[subscriptions.length - 1];
  }
}

/** The pre-Stage-4.6 behaviour, used when `billing_fanout` is off. */
async function billingDailySingle(): Promise<Record<string, unknown>> {
  const db = serviceClient();
  const stripe = billingConfigured() ? await reconcileRecent() : { skipped: 'billing not configured' };

  const { data: orgs, error } = await db.rpc('subscribed_organisations');
  if (error) throw new Error(`subscribed_organisations: ${error.message}`);
  let topped = 0;
  for (const org of (orgs as string[] | null) ?? []) {
    const r = await db.rpc('ensure_current_allowance', { p_org: org });
    if (r.error) throw new Error(`ensure_current_allowance: ${r.error.message}`);
    topped++;
  }
  const drift = await db.rpc('record_reconciliation');
  if (drift.error) throw new Error(`record_reconciliation: ${drift.error.message}`);
  return { stripe, allowances_checked: topped, ledger_drift: drift.data as number };
}

async function reconcileRecent() {
  const deps = webhookDeps();
  const found = await findUnreconciledPayments(deps);
  return { ...(await reconcilePayments(deps, found.sessions, found.invoices)), checked: found.checked };
}

const ids = (v: unknown, max: number) => {
  if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === 'string' && x.length <= 255))
    throw new JobError('INVALID_PAYLOAD', 'batch payload is invalid', false);
  return v as string[];
};

/** Tops up the current allowance period of each organisation in the batch (idempotent). */
export async function billingAllowanceBatchHandler(job: ClaimedJob, ctx?: JobContext) {
  const db = serviceClient();
  const orgs = ids(job.payload.organisation_ids, 500);
  let checked = 0;
  for (const org of orgs) {
    // Stop before the deadline; the retry re-checks the whole batch (nothing is granted twice).
    checkDeadline(ctx?.signal);
    const r = await db.rpc('ensure_current_allowance', { p_org: org });
    if (r.error) throw new JobError('ALLOWANCE_FAILED', 'ensure_current_allowance failed');
    checked++;
  }
  return { allowances_checked: checked };
}

/** Applies missed Stripe payments by id (idempotent). */
export async function billingReconcileBatchHandler(job: ClaimedJob, ctx?: JobContext) {
  if (!billingConfigured()) return { skipped: 'billing not configured' };
  const sessions = ids(job.payload.sessions ?? [], 500);
  const invoices = ids(job.payload.invoices ?? [], 500);
  checkDeadline(ctx?.signal);
  return reconcilePayments(webhookDeps(), sessions, invoices);
}

/**
 * Stage 7.4a R-opt: re-reads each subscription of the batch from Stripe (read-only, paced) and
 * observes it. Detection and review only, idempotent (a difference is recorded once). Failures
 * are counted, listed in the job result by id and error code, and logged; a failure of one
 * subscription does not stop the batch.
 */
export async function billingSubscriptionCheckHandler(job: ClaimedJob, ctx?: JobContext) {
  if (!billingConfigured()) return { skipped: 'billing not configured' };
  const subscriptions = ids(job.payload.subscriptions ?? [], 500);
  const check = job.payload.products === true ? checkPlanSubscriptions : checkSubscriptions;
  const r = await check(webhookDeps(), subscriptions, {
    beforeEach: () => checkDeadline(ctx?.signal),
    pauseMs: SUBSCRIPTION_CHECK_PAUSE_MS,
  });
  if (r.failed > 0) console.error('billing_subscription_check failures', JSON.stringify(r.errors));
  return r;
}

/** Compares stored balances with the ledger; drift is audited, never repaired. */
export async function billingLedgerCheckHandler() {
  const drift = await serviceClient().rpc('record_reconciliation');
  if (drift.error) throw new JobError('LEDGER_CHECK_FAILED', 'record_reconciliation failed');
  return { ledger_drift: drift.data as number };
}

/** Queues today's billing job (idempotent per UTC day). */
export async function enqueueDailyBilling(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { error } = await serviceClient().rpc('enqueue_job', {
    p_kind: 'billing_daily',
    p_org: null,
    p_payload: { day },
    p_key: `billing_daily:${day}`,
    p_timeout_seconds: 45,
  });
  if (error) throw new Error(`enqueue_job: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Stage 7.4b plan changes (spec §8.5). Lifecycle jobs: not gated by the plan_changes switch, so a
// schedule is never stranded; with no request ever created they find nothing to do.
// ---------------------------------------------------------------------------
const requestIdOf = (job: ClaimedJob) => {
  const id = job.payload.request_id;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new JobError('INVALID_PAYLOAD', 'request_id is invalid', false);
  }
  return id;
};

/** `billing_schedule_release`: release a schedule the request still owns, then confirm it. */
export async function billingScheduleReleaseHandler(job: ClaimedJob) {
  if (!billingConfigured()) return { skipped: 'billing not configured' };
  return scheduleReleaseJob(webhookDeps(), requestIdOf(job));
}

/** `billing_plan_change_resolve`: settle a pending request (verification first; fail closed). */
export async function billingPlanChangeResolveHandler(job: ClaimedJob) {
  if (!billingConfigured()) return { skipped: 'billing not configured' };
  return planChangeResolveJob(webhookDeps(), requestIdOf(job));
}

/** `billing_plan_change_sweep` (hourly): stall, reconcile, resolve and confirm releases. */
export async function billingPlanChangeSweepHandler(_job: ClaimedJob, ctx?: JobContext) {
  if (!billingConfigured()) {
    // Without Stripe only the database part runs (stalling open requests past the window).
    const { data, error } = await serviceClient().rpc('sweep_plan_changes', { p_now: null });
    if (error) throw new Error(`sweep_plan_changes: ${error.message}`);
    return { stalled: (data as { stalled: number }).stalled, stripe: 'billing not configured' };
  }
  return planChangeSweep(webhookDeps(), {
    beforeEach: () => checkDeadline(ctx?.signal),
    pauseMs: PLAN_CHANGE_SWEEP_PAUSE_MS,
  });
}

/**
 * Queues this hour's plan-change sweep (spec §8.5a). Called by the five-minute cron tick; the key
 * makes the twelve ticks of an hour create one job per UTC hour.
 */
export async function enqueueHourlyPlanChangeSweep(now = new Date()) {
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const hour = iso.slice(11, 13);
  const { error } = await serviceClient().rpc('enqueue_job', {
    p_kind: 'billing_plan_change_sweep',
    p_org: null,
    p_payload: { hour: `${day}T${hour}` },
    p_key: `plan_change_sweep:${day}:${hour}`,
    p_timeout_seconds: 45,
  });
  if (error) throw new Error(`enqueue_job: ${error.message}`);
}

/** `billing_email` jobs (D31): test delivery only (lib/email/transport.ts). */
export async function billingEmailHandler(job: ClaimedJob) {
  const env = serverEnv();
  return sendBillingEmail(job, {
    db: serviceClient(),
    transport: { transport: env.EMAIL_TRANSPORT, testUrl: env.EMAIL_TEST_URL, from: env.EMAIL_FROM_ADDRESS },
    appUrl: env.APP_URL,
    testMode: !env.STRIPE_SECRET_KEY || isStripeTestKey(env.STRIPE_SECRET_KEY),
  });
}
