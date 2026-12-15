/**
 * Job handler registry. A handler throws JobError(retryable=false) for permanent failures.
 * The PDF renderer for pif_generation is built in Milestone 5. Until then a pif_generation job
 * fails permanently (NO_HANDLER), which marks it dead and releases its reserved credit: customers
 * are never charged for it (and final generation is switched off in the database anyway).
 */
import { JobError, type ClaimedJob } from './errors';
import { documentScanHandler, dataExportHandler } from '@/lib/documents/jobs';
import { billingDailyHandler, billingEmailHandler } from '@/lib/payments/jobs';

export { JobError, type ClaimedJob };

export type JobHandler = (job: ClaimedJob) => Promise<Record<string, unknown> | void>;

export const handlers: Record<string, JobHandler> = {
  noop: async () => ({ ok: true }),
  document_scan: documentScanHandler,
  data_export: dataExportHandler,
  billing_daily: billingDailyHandler,
  billing_email: billingEmailHandler,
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
