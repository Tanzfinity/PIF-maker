/** Billing errors shown to customers. Never includes Stripe or database detail. */
export const BILLING_ERROR_CODES = [
  'BILLING_UNAVAILABLE',
  'PRODUCT_UNAVAILABLE',
  'PRICING_MISMATCH',
  'SUBSCRIPTION_EXISTS',
  'CHECKOUT_OPEN',
  'RATE_LIMITED',
  'NO_CUSTOMER',
  'FORBIDDEN',
  'ORGANISATION_SELECTION_REQUIRED',
  'ORGANISATION_MISMATCH',
  // Stage 7.4b plan changes (docs/reviews/milestone-7-stage-4b-technical-specification.md §6.3).
  'FEATURE_DISABLED',
  'NOT_ACTIVE',
  'CANCELLATION_SCHEDULED',
  'CHANGE_PENDING',
  'RECONCILING',
  'CUTOFF_PASSED',
  'SAME_PLAN',
  'LEGACY_CONFIRMATION_REQUIRED',
  'PROCESSING',
  'QUOTE_CHANGED',
  'CARD_REFUSED',
  'CHANGE_UNPAID',
  'UNEXPECTED',
] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];

export class BillingError extends Error {
  constructor(public readonly code: BillingErrorCode) {
    super(code);
  }
}

export function toBillingError(message: string | undefined): BillingError {
  const code = BILLING_ERROR_CODES.find((c) => message?.includes(c));
  return new BillingError(code ?? 'UNEXPECTED');
}

export const BILLING_ERROR_MESSAGES: Record<BillingErrorCode, string> = /* i18n */ {
  BILLING_UNAVAILABLE: 'Payments are not available at the moment. Nothing has been charged.',
  PRODUCT_UNAVAILABLE: 'This option is not available at the moment. Nothing has been charged.',
  PRICING_MISMATCH: 'This option is not available because its price could not be confirmed. Nothing has been charged.',
  SUBSCRIPTION_EXISTS:
    'Your organisation already has a subscription. Use “Manage subscription” to change or cancel it.',
  CHECKOUT_OPEN:
    'A subscription checkout is already open for your organisation. Finish it, or try again after it expires (30 minutes).',
  RATE_LIMITED:
    'Too many checkout attempts for your organisation. Please try again in an hour. Nothing has been charged.',
  NO_CUSTOMER: 'There is no billing account for your organisation yet. It is created with your first purchase.',
  FORBIDDEN: 'Only owners and administrators can manage billing.',
  ORGANISATION_SELECTION_REQUIRED: 'Choose the organisation you are working for in Settings first.',
  ORGANISATION_MISMATCH: 'The selected organisation changed. Reload the page and try again.',
  FEATURE_DISABLED: 'Plan changes are not available at the moment. Your current plan is unchanged.',
  NOT_ACTIVE: 'Plan changes need an active subscription.',
  CANCELLATION_SCHEDULED:
    'Your subscription is set to end at the end of this period, so the plan cannot be changed. Your current plan is unchanged.',
  CHANGE_PENDING:
    'A change to your subscription is being reviewed by PIF Studio. Plan changes are available again once it is resolved.',
  RECONCILING: 'Your subscription is being updated. Please try again in a few minutes. Your current plan is unchanged.',
  CUTOFF_PASSED:
    'Plan changes close one hour before renewal. You can request a change for the following renewal once this one has completed.',
  SAME_PLAN: 'You are already on this plan.',
  LEGACY_CONFIRMATION_REQUIRED:
    'Please confirm that you understand you cannot return to your current plan before requesting the change.',
  PROCESSING: 'An earlier plan change is still being processed. Please try again in a few minutes.',
  QUOTE_CHANGED:
    'The price changed since you opened this page. Look at it again, then confirm. Nothing has been charged.',
  CARD_REFUSED:
    'Your card was not accepted, so your plan is unchanged. Check your card under “Manage subscription”, then try again.',
  CHANGE_UNPAID:
    'An earlier change is still waiting for its payment. Finish that payment first, or wait a day: then the change is dropped.',
  UNEXPECTED: 'Something went wrong. Nothing has been charged. Please try again.',
};
