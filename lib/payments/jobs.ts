/**
 * Daily billing job (`billing_daily`), queued once per day by the cron tick:
 *   1. Stripe reconciliation: re-applies paid sessions and invoices from the last 72 hours that
 *      have no recorded payment (missed or failed webhooks). Skipped when billing is not configured.
 *   2. Allowance backstop: tops up the current allowance period of every subscribed organisation,
 *      so the monthly allocation does not wait for a login or a webhook.
 *   3. Ledger reconciliation: compares stored balances with the ledger; drift is audited, never repaired.
 */
import 'server-only';
import { serviceClient } from '@/lib/database/service';
import { billingConfigured, webhookDeps } from './checkout';
import { reconcileRecentPayments } from './webhook';
import { sendBillingEmail } from './emails';
import { isStripeTestKey, serverEnv } from '@/lib/config';
import type { ClaimedJob } from '@/lib/jobs/errors';

export async function billingDailyHandler(): Promise<Record<string, unknown>> {
  const db = serviceClient();
  const stripe = billingConfigured()
    ? await reconcileRecentPayments(webhookDeps())
    : { skipped: 'billing not configured' };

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

/** Queues today's billing job (idempotent per UTC day). */
export async function enqueueDailyBilling(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { error } = await serviceClient().rpc('enqueue_job', {
    p_kind: 'billing_daily',
    p_org: null,
    p_payload: {},
    p_key: `billing_daily:${day}`,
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
