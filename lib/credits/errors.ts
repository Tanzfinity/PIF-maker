/** Maps database error messages (CODE: detail) to stable application error codes. */
export const CREDIT_ERROR_CODES = [
  'INSUFFICIENT_CREDITS',
  'CONFIRMATION_REQUIRED',
  'CLASSIFICATION_CHANGED',
  'RATE_LIMITED',
  'FORBIDDEN',
  'NOT_FOUND',
  'AMOUNT_MISMATCH',
  'UNKNOWN_PRODUCT',
  'STALE_LEASE',
  'REASON_REQUIRED',
] as const;

export type CreditErrorCode = (typeof CREDIT_ERROR_CODES)[number] | 'UNEXPECTED';

export class CreditError extends Error {
  constructor(public readonly code: CreditErrorCode) {
    super(code);
  }
}

export function toCreditError(message: string | undefined): CreditError {
  const code = CREDIT_ERROR_CODES.find((c) => message?.startsWith(c));
  return new CreditError(code ?? 'UNEXPECTED');
}

/** Customer-facing wording. Never says "safe", "compliant" or "approved". */
export const CREDIT_ERROR_MESSAGES: Record<CreditErrorCode, string> = {
  INSUFFICIENT_CREDITS: 'You have no PIF credits left. Buy a credit pack or subscribe to continue.',
  CONFIRMATION_REQUIRED: 'Please confirm that you want to use 1 credit for this new version.',
  CLASSIFICATION_CHANGED: 'Your PIF changed since the review. Please review the changes again.',
  RATE_LIMITED: 'You have reached today’s limit for free regenerations of this PIF. Please try again tomorrow.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'We could not find that record.',
  AMOUNT_MISMATCH: 'The payment amount did not match the price.',
  UNKNOWN_PRODUCT: 'Unknown product.',
  STALE_LEASE: 'The job was taken over by another worker.',
  REASON_REQUIRED: 'A reason is required.',
  UNEXPECTED: 'Something went wrong. Please try again.',
};
