/** Maps database error messages (CODE: detail) to stable application error codes. */
export const CREDIT_ERROR_CODES = [
  'GENERATION_UNAVAILABLE',
  'INVALID_DOCUMENTS',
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
  'NOT_ELIGIBLE',
  'NOT_AVAILABLE',
  'INTEGRITY_FAILED',
  'EXPORT_TOO_LARGE',
] as const;

/**
 * UNSUPPORTED_TEXT is not a database error either: the server refuses final generation before
 * calling the database while printed fields hold text a PIF cannot print (D44, S3-U4).
 * GENERATION_FAILED is not a database error: it is shown for a generation job that ended dead
 * (a genuine technical failure, credit already returned). GENERATION_UNAVAILABLE means the feature
 * is not offered yet: nothing was created and nothing was charged.
 */
export type CreditErrorCode =
  (typeof CREDIT_ERROR_CODES)[number] | 'GENERATION_FAILED' | 'UNSUPPORTED_TEXT' | 'UNEXPECTED';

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
  GENERATION_UNAVAILABLE:
    'Final PIF PDF generation is not available yet. Your records and documents are saved, and you have not been charged.',
  INVALID_DOCUMENTS: 'One of the selected documents cannot be included. Please review the document list.',
  GENERATION_FAILED:
    'We could not generate this PIF because of a technical problem on our side. Your credit has been returned and you can try again.',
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
  NOT_ELIGIBLE:
    'This PIF cannot be generated as a final PIF yet: required information or documents are missing, the CPSR declaration is not confirmed, or the record changed. Nothing was charged.',
  NOT_AVAILABLE: 'This file is not available yet. Please try again in a moment.',
  INTEGRITY_FAILED:
    'A stored file no longer matches its recorded fingerprint, so it was not provided. Our team has been alerted.',
  EXPORT_TOO_LARGE: 'This package is larger than the current package size limit. Please contact support.',
  UNSUPPORTED_TEXT:
    'Some saved text contains characters a PIF cannot print. Please correct the fields listed on the Review and Generate step. Nothing was charged.',
  UNEXPECTED: 'Something went wrong. Please try again.',
};
