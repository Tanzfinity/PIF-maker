/**
 * Customer-facing messages for document and record errors. Database errors are mapped by their
 * code prefix; nothing from the database message itself is shown to the customer.
 */
export const DOCUMENT_MESSAGES = {
  /* i18n */
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'We could not find that item.',
  LOAD_FAILED: 'We could not load this PIF. This does not mean that it is missing. Please try again.',
  DOCUMENTS_INCOMPLETE:
    'We could not load all documents of this PIF, so its completeness could not be checked again. Please try again.',
  TYPE_NOT_ALLOWED: 'This file type is not accepted. Upload a PDF, PNG, JPEG, CSV, DOCX or XLSX file.',
  UPLOADS_UNAVAILABLE: 'Uploading files is switched off at the moment. Files already in PIF Studio are not affected.',
  FILE_TOO_LARGE: 'This file is larger than the upload limit.',
  QUOTA_EXCEEDED: 'Your storage allowance is full. Nothing was uploaded.',
  USE_REPLACE: 'This PIF already has a CPSR. Use “Replace” so the original is kept.',
  INVALID_REPLACEMENT: 'This document cannot be replaced (it may already have a replacement in progress).',
  UPLOAD_MISSING: 'The upload did not finish. Please try again.',
  NOT_AVAILABLE: 'This document is not available for download yet.',
  INTEGRITY_FAILED:
    'This file failed an integrity check and has been withheld. Our team has been alerted. Nothing has been changed.',
  RETAINED: 'This document is part of a generated PIF version and must be kept.',
  CONFIRMATION_REQUIRED: 'Please confirm the declaration.',
  CONFLICT:
    'This was changed in another window or by a colleague since you opened it. Your changes were not saved. Reload to see the latest version.',
  INVALID_REFERENCE: 'That selection is not valid for this PIF.',
  NOTIFICATION_MARKET_MISMATCH:
    'This notification reference or confirmation does not match the market of this PIF (Great Britain: SCPN; Northern Ireland and the EU: CPNP). Nothing was saved.',
  INVALID_INPUT: 'Please check the information you entered.',
  INVALID_STATE: 'This action is not possible in the document’s current state.',
  ALREADY_REQUESTED: 'A request of this type is already open.',
  RATE_LIMITED: 'Too many requests. Please wait a little and try again.',
  ORGANISATION_SELECTION_REQUIRED:
    'You belong to more than one organisation. Choose which one you are working for, then try again.',
  INVITATION_INVALID: 'This invitation link is not valid. Ask the organisation for a new invitation.',
  INVITATION_EXPIRED: 'This invitation has expired. Ask the organisation for a new invitation.',
  INVITATION_USED: 'This invitation has already been used.',
  INVITATION_REVOKED: 'This invitation was withdrawn by the organisation.',
  INVITATION_EMAIL_MISMATCH:
    'This invitation was sent to a different e-mail address. Sign in with the address it was sent to.',
  EMAIL_NOT_CONFIRMED: 'Confirm your e-mail address first, then open the invitation again.',
  ALREADY_MEMBER: 'This account is already a member of that organisation.',
  LAST_OWNER: 'An organisation must keep at least one owner. Nothing was changed.',
  UPLOAD_SIZE_MISMATCH:
    'The uploaded file does not match the file that was selected, so it was rejected. Please upload it again.',
  ORGANISATION_MISMATCH:
    'The selected organisation changed since this page was opened. Nothing was done. Reload the page and try again.',
  STALE_SUGGESTION: 'This field changed after the suggestion was made, so it was not applied. Edit the field yourself.',
  CONFIRM_REPLACE: 'This field already has a value. Tick “Replace the current value” to use the suggestion instead.',
  ALREADY_DECIDED: 'This suggestion has already been accepted or rejected.',
  FORMULATION_LOCKED: 'This formulation is locked. Create a new formulation version to change its ingredients.',
  SOURCE_UNAVAILABLE:
    'The source document of this suggestion has been replaced, has a removal request or is unavailable, so it cannot be accepted. Enter the value yourself.',
  AI_DOCUMENT_INELIGIBLE: 'Customer documents are never processed by AI.',
  AI_PROCESSING_PROHIBITED: 'AI processing is not available in PIF Studio. Nothing was changed.',
  UNSUPPORTED_CHARACTERS:
    'Some of the text contains characters that cannot be printed in a PIF. Version 1 supports Latin, Greek and Cyrillic text. Nothing was saved.',
  PLACES_FULL:
    'Every product of your plan is used. You can still edit, update and download your products. To finish a new product, archive one you no longer sell. It frees its place after 30 days.',
  FREE_PIFS_USED:
    'You have used every free PIF. You can still change and download the PIFs you finished. Nothing was changed.',
  FREE_LABELS_USED:
    'You have used every free label. You can still change and download the labels you finished. Nothing was changed.',
  PRODUCT_ARCHIVED: 'This product is archived. Restore it first.',
  MAIN_ARCHIVED: 'The main product of this scent is archived. Restore the main product first.',
  SCENTS_FULL: 'This product already has the largest number of scents, 20.',
  SCENT_NEEDS_FORMULA:
    'A scent is compared with its main product. Add the ingredients to the formula of both products, then try again.',
  SCENT_DIFFERENT:
    'This looks like a different product: its formula differs too much from the main product. Only the scent and small adjustments may differ. Open the product and make it a separate product.',
  UNKNOWN: 'Something went wrong. Nothing was changed. Please try again.',
} as const;

export type DocumentErrorCode = keyof typeof DOCUMENT_MESSAGES;

export class DocumentError extends Error {
  constructor(public readonly code: DocumentErrorCode) {
    super(code);
  }
  get userMessage(): string {
    return DOCUMENT_MESSAGES[this.code];
  }
}

/** D44: names the field and the characters (no customer text beyond those characters is echoed). */
export class UnsupportedTextError extends DocumentError {
  constructor(
    public readonly field: string,
    private readonly detail: string,
  ) {
    super('UNSUPPORTED_CHARACTERS');
  }
  override get userMessage() {
    return this.detail;
  }
}

export function toDocumentError(dbMessage: string): DocumentError {
  const prefix = /^([A-Z_]+):/.exec(dbMessage)?.[1] ?? (/CONFLICT/.test(dbMessage) ? 'CONFLICT' : '');
  if (prefix === 'IMMUTABLE') return new DocumentError('INVALID_STATE');
  if (prefix === 'INVALID_PROFILE') return new DocumentError('INVALID_INPUT');
  if (prefix in DOCUMENT_MESSAGES) return new DocumentError(prefix as DocumentErrorCode);
  if (/row-level security|permission denied/.test(dbMessage)) return new DocumentError('FORBIDDEN');
  if (/single JSON object|no rows/.test(dbMessage)) return new DocumentError('NOT_FOUND');
  if (/check constraint|invalid input syntax|violates/.test(dbMessage)) return new DocumentError('INVALID_INPUT');
  return new DocumentError('UNKNOWN');
}

export function userMessage(e: unknown): string {
  if (e instanceof DocumentError) return e.userMessage;
  if (e instanceof Error && e.message === 'FORBIDDEN') return DOCUMENT_MESSAGES.FORBIDDEN;
  return DOCUMENT_MESSAGES.UNKNOWN;
}
