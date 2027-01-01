/**
 * Stage 7.4b (§12): what the credits page Plan section shows. Pure: rows in, view state out.
 *
 * Rule (§12): a requested plan is never displayed as active. The current plan comes from
 * `subscriptions.credit_product_id` only, which changes solely on acceptance; this module never
 * derives the current plan from a request.
 */

export type PlanRequestRow = {
  id: string;
  status: 'pending' | 'open' | 'superseded' | 'withdrawn' | 'applied' | 'failed' | 'stalled' | 'closed';
  status_reason: string | null;
  from_product_id: string;
  to_product_id: string;
  effective_at: string;
  cutoff_at: string;
  requested_at: string;
  status_changed_at: string;
  applied_at: string | null;
  stripe_schedule_id: string | null;
  stripe_released_at: string | null;
};

export type PlanSectionState =
  | { kind: 'none' }
  | { kind: 'processing' }
  | { kind: 'requested'; request: PlanRequestRow; afterCutoff: boolean }
  | { kind: 'reconciling'; request: PlanRequestRow }
  | { kind: 'applied'; request: PlanRequestRow }
  | { kind: 'withdrawn'; request: PlanRequestRow; reason: string }
  | { kind: 'failed'; request: PlanRequestRow };

/** Withdrawal reasons in plain words (§12). */
export const WITHDRAWN_REASON: Record<string, string> = {
  /* i18n */
  customer: 'withdrawn by you',
  schedule_released: 'withdrawn because the subscription was changed or cancelled with our payment provider',
  schedule_detached: 'withdrawn because the subscription was changed or cancelled with our payment provider',
  schedule_canceled: 'withdrawn because the subscription was changed or cancelled with our payment provider',
  subscription_ended: 'withdrawn because the subscription ended',
  cancellation_scheduled: 'withdrawn because a cancellation was scheduled',
  refund: 'withdrawn because the current period was refunded',
  dispute_lost: 'withdrawn because of a payment dispute',
  staff: 'withdrawn by PIF Studio after a billing review',
};

const withdrawnReason = (r: string | null) => WITHDRAWN_REASON[r ?? ''] ?? 'withdrawn after a billing change';

/**
 * The state of the most recent request (superseded rows are history only). `now` is passed in so the
 * cutoff display is deterministic in tests.
 */
export function planSectionState(requests: PlanRequestRow[], now: Date): PlanSectionState {
  const latest = [...requests]
    .filter((r) => r.status !== 'superseded')
    .sort(
      (a, b) => b.requested_at.localeCompare(a.requested_at) || b.status_changed_at.localeCompare(a.status_changed_at),
    )[0];
  if (!latest) return { kind: 'none' };
  switch (latest.status) {
    case 'pending':
      return { kind: 'processing' };
    case 'open':
      return { kind: 'requested', request: latest, afterCutoff: now.getTime() >= new Date(latest.cutoff_at).getTime() };
    case 'stalled':
      return { kind: 'reconciling', request: latest };
    case 'applied':
      // §4.6: after acceptance, further changes stay unavailable until the release is confirmed.
      return latest.stripe_released_at
        ? { kind: 'applied', request: latest }
        : { kind: 'reconciling', request: latest };
    case 'withdrawn':
      return { kind: 'withdrawn', request: latest, reason: withdrawnReason(latest.status_reason) };
    case 'failed':
    case 'closed':
      return { kind: 'failed', request: latest };
    default:
      return { kind: 'none' };
  }
}

/** Whether a new request (or replacement) control may be offered; the server re-checks everything. */
export function mayRequest(state: PlanSectionState, cancelAtPeriodEnd: boolean, status: string | null): boolean {
  if (cancelAtPeriodEnd || (status !== 'active' && status !== 'trialing')) return false;
  if (state.kind === 'processing' || state.kind === 'reconciling') return false;
  if (state.kind === 'requested') return !state.afterCutoff;
  return true;
}
