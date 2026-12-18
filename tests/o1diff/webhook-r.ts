/**
 * Stage 7.4b Option O-1 (spec revision 6, §13 O-T6): the R side of the differential harness.
 *
 * Only used by `vitest.o1-diff.config.mts` with O1_DIFF_SIDE=R, where every import of
 * `lib/payments/webhook.ts` (other than from this file and the reference module) resolves here.
 * Everything is the production module except the two entry points that reach the invoice path:
 * the webhook handler and the reconciliation batch (and `reconcileRecentPayments`, which calls the
 * batch inside the production module) run the 3850 reference copy. Job handlers in lib/ keep the
 * production module (see the config); no replayed suite runs a reconciliation job.
 */
import {
  applyReconcileBatch as productionReconcileBatch,
  findUnreconciledPayments,
  type WebhookDeps,
} from '@/lib/payments/webhook';
import { referenceHandleStripeWebhook, referenceReconcileInvoices } from '../support/reference/invoice-path-3850';

export * from '@/lib/payments/webhook';
export const handleStripeWebhook = referenceHandleStripeWebhook;

/** 39e04be order: sessions (production, unchanged by O-1), then invoices on the reference path. */
export async function applyReconcileBatch(deps: WebhookDeps, sessions: string[], invoices: string[]) {
  const s = await productionReconcileBatch(deps, sessions, []);
  const i = await referenceReconcileInvoices(deps, invoices);
  return {
    checked: s.checked + i.checked,
    applied: s.applied + i.applied,
    review: s.review + i.review,
    failed: s.failed + i.failed,
  };
}

/** Same body as production `reconcileRecentPayments` (unchanged by O-1), on the R batch. */
export async function reconcileRecentPayments(deps: WebhookDeps, sinceSeconds = 72 * 3600) {
  const found = await findUnreconciledPayments(deps, sinceSeconds);
  const r = await applyReconcileBatch(deps, found.sessions, found.invoices);
  return { ...r, checked: found.checked };
}
