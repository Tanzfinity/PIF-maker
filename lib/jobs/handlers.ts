/**
 * Job handler registry. A handler throws JobError(retryable=false) for permanent failures.
 * A job that dies (permanent failure or attempts exhausted) is handled by app.on_job_dead: a
 * pif_generation job releases its reserved credit, a pif_export job marks its package failed.
 */
import { JobError, type ClaimedJob } from './errors';
import type { JobContext } from './deadline';
import { documentScanHandler, dataExportHandler, integritySweepHandler } from '@/lib/documents/jobs';
import {
  billingAllowanceBatchHandler,
  billingDailyHandler,
  billingEmailHandler,
  billingLedgerCheckHandler,
  billingReconcileBatchHandler,
  billingSubscriptionCheckHandler,
  billingScheduleReleaseHandler,
  billingPlanChangeResolveHandler,
  billingPlanChangeSweepHandler,
} from '@/lib/payments/jobs';
import { exportJobHandler, generationJobHandler } from '@/lib/pdf/jobs';

export { JobError, type ClaimedJob };

export type JobHandler = (job: ClaimedJob, ctx?: JobContext) => Promise<Record<string, unknown> | void>;

export const handlers: Record<string, JobHandler> = {
  noop: async () => ({ ok: true }),
  document_scan: documentScanHandler,
  data_export: dataExportHandler,
  billing_daily: billingDailyHandler,
  billing_allowance_batch: billingAllowanceBatchHandler,
  billing_reconcile_batch: billingReconcileBatchHandler,
  billing_ledger_check: billingLedgerCheckHandler,
  billing_subscription_check: billingSubscriptionCheckHandler,
  billing_email: billingEmailHandler,
  billing_schedule_release: billingScheduleReleaseHandler,
  billing_plan_change_resolve: billingPlanChangeResolveHandler,
  billing_plan_change_sweep: billingPlanChangeSweepHandler,
  pif_generation: generationJobHandler,
  pif_export: exportJobHandler,
  integrity_sweep: integritySweepHandler,
};

export function handlerFor(kind: string): JobHandler {
  const h = handlers[kind];
  if (!h) {
    return async () => {
      throw new JobError('NO_HANDLER', `no handler registered for job kind ${kind}`, false);
    };
  }
  return h;
}
