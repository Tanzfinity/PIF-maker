/** Maps database error messages (CODE: detail) to stable application error codes. */
import { DOCUMENT_MESSAGES } from '@/lib/documents/errors';
import type { ChargeBlock } from '@/lib/pif/charge-guard';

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
  // Migration 3930.
  'REQUEST_KEY_REUSED',
  'ORGANISATION_DELETED',
  'RECORD_ARCHIVED',
  'GENERATION_IN_PROGRESS',
  'RULES_VERSION_CHANGED',
  'CREDIT_SETTLING',
  'CREDIT_SOURCE_CHANGED',
  // Migration 3980.
  'ATTEMPT_LIMIT',
  // Migration 4000.
  'PLACES_FULL',
  'FREE_PIFS_USED',
  'PRODUCT_ARCHIVED',
  'SCENT_NEEDS_FORMULA',
  'SCENT_DIFFERENT',
] as const;

/**
 * UNSUPPORTED_TEXT is not a database error either: the server refuses final generation before
 * calling the database while printed fields hold text a PIF cannot print (D44, S3-U4).
 * GENERATION_FAILED is not a database error: it is shown for a generation job that ended dead
 * (a genuine technical failure, credit already returned). GENERATION_UNAVAILABLE means the feature
 * is not offered yet: nothing was created and nothing was charged.
 * CHARGE_*: the temporary WP2 safeguard refused before calling the database (lib/pif/charge-guard.ts).
 * OUTCOME_UNKNOWN: a request was sent and no recognised answer came back; it may have been accepted.
 */
export type CreditErrorCode =
  | (typeof CREDIT_ERROR_CODES)[number]
  | ChargeBlock
  | 'GENERATION_FAILED'
  | 'UNSUPPORTED_TEXT'
  | 'OUTCOME_UNKNOWN'
  | 'UNEXPECTED';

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
export const CREDIT_ERROR_MESSAGES: Record<CreditErrorCode, string> = /* i18n */ {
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
    'This PIF cannot be generated as a final PIF yet: required information or documents are missing, the CPSR declaration is not confirmed, or the record changed. This request did not use a credit.',
  NOT_AVAILABLE: 'This file is not available yet. Please try again in a moment.',
  INTEGRITY_FAILED:
    'A stored file no longer matches its recorded fingerprint, so it was not provided. Our team has been alerted.',
  EXPORT_TOO_LARGE: 'This package is larger than the current package size limit. Please contact support.',
  REQUEST_KEY_REUSED:
    'This request was already used for something else, so nothing was started. Please reload this page and review the PIF again.',
  ORGANISATION_DELETED:
    'This organisation was deleted, so nothing new can be generated. This request did not use a credit.',
  RECORD_ARCHIVED: 'This PIF is archived, so nothing new can be generated. This request did not use a credit.',
  GENERATION_IN_PROGRESS:
    'Another version of this PIF is being generated. Please wait until it has finished, then review this PIF again. This request did not use a credit.',
  RULES_VERSION_CHANGED:
    'The rules that decide which changes use a credit were updated after an earlier version of this PIF. To avoid charging you by mistake, a paid version cannot be generated at the moment. This request did not use a credit.',
  CREDIT_SETTLING:
    'The credit of the last attempt has not been returned yet. Please try again in about an hour. This request did not use a credit.',
  CREDIT_SOURCE_CHANGED:
    'A different kind of credit would be used now than the one shown, so this request was not started and did not use a credit. Please review and confirm again.',
  ATTEMPT_LIMIT:
    'This version was tried several times in the last 24 hours without a result. Please try again tomorrow. This request did not use a credit.',
  PLACES_FULL: DOCUMENT_MESSAGES.PLACES_FULL,
  FREE_PIFS_USED: DOCUMENT_MESSAGES.FREE_PIFS_USED,
  PRODUCT_ARCHIVED: DOCUMENT_MESSAGES.PRODUCT_ARCHIVED,
  SCENT_NEEDS_FORMULA: DOCUMENT_MESSAGES.SCENT_NEEDS_FORMULA,
  SCENT_DIFFERENT: DOCUMENT_MESSAGES.SCENT_DIFFERENT,
  UNSUPPORTED_TEXT:
    'Some saved text contains characters a PIF cannot print. Please correct the fields listed on the Review and Generate step. This request did not use a credit.',
  CHARGE_UNRESOLVED:
    'PIF Studio cannot work out reliably whether generating this content should use a credit, because another version of this PIF was generated after this content was first tried. To avoid charging you by mistake, it cannot be generated at the moment. No credit has been reserved for this request.',
  CHARGE_WAIT:
    'Another version of this PIF is still being generated. Please wait until it has finished, then review this PIF again, so that a credit is not used by mistake. No credit has been reserved for this request.',
  CHARGE_UNVERIFIED:
    'We could not check whether generating this content should use a credit, so it was not started. No credit has been reserved for this request. Please try again later.',
  OUTCOME_UNKNOWN:
    'We could not confirm whether generation started. Open Versions and downloads and check there before you try again.',
  UNEXPECTED: 'Something went wrong. Please try again.',
};

/** The same refusals while the product plans are switched on (migration 4020): no credit is involved. */
const PLAN_MESSAGES: Partial<Record<CreditErrorCode, string>> = /* i18n */ {
  NOT_ELIGIBLE:
    'This PIF cannot be generated as a final PIF yet: required information or documents are missing, the CPSR declaration is not confirmed, or the record changed.',
  ORGANISATION_DELETED: 'This organisation was deleted, so nothing new can be generated.',
  RECORD_ARCHIVED: 'This PIF is archived, so nothing new can be generated.',
  GENERATION_IN_PROGRESS:
    'Another version of this PIF is being generated. Please wait until it has finished, then review this PIF again.',
  ATTEMPT_LIMIT:
    'This version was tried several times in the last 24 hours without a result. Please try again tomorrow.',
  UNSUPPORTED_TEXT:
    'Some saved text contains characters a PIF cannot print. Please correct the fields listed on the Review and Generate step.',
};
export const creditErrorText = (code: CreditErrorCode, byPlan: boolean) =>
  (byPlan && PLAN_MESSAGES[code]) || CREDIT_ERROR_MESSAGES[code];
