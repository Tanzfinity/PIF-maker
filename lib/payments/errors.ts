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

export const BILLING_ERROR_MESSAGES: Record<BillingErrorCode, string> = {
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
  UNEXPECTED: 'Something went wrong. Nothing has been charged. Please try again.',
};
