import type { AiErrorCode } from './run';

/** Customer messages for assistant results. No database or provider text is ever shown. */
export const AI_MESSAGES: Record<AiErrorCode, string> = {
  AI_DISABLED:
    'The assistant is switched off on this platform. You can complete everything manually; nothing was sent anywhere.',
  NOT_FOUND: 'We could not find that document in this PIF.',
  DOCUMENT_INELIGIBLE:
    'The assistant cannot read this document. Safety reports (CPSRs) are never sent to the assistant.',
  DOCUMENT_NOT_AVAILABLE: 'This document is not available yet. It must pass the malware scan first.',
  DOCUMENT_EXCLUDED:
    'This document is excluded from AI processing. Switch it on first if you want the assistant to read it.',
  NO_CONSENT:
    'Your organisation has not agreed to AI processing for this kind of data. An owner or admin can review this in Settings.',
  CONSENT_OUTDATED:
    'The AI processing notice has changed since your organisation agreed to it. An owner or admin needs to review it again in Settings.',
  SCOPE_MISMATCH:
    'This is a confidential formulation document. It needs the separate agreement for confidential formulation data.',
  FORMULATION_REQUIRED: 'Choose the formulation for this PIF in step 3 before extracting ingredients.',
  UNREADABLE:
    'The assistant cannot read this file. It reads PDFs that contain text and CSV files; scanned images, Word and Excel files are not supported.',
  TOO_LARGE: 'This document is too long for the assistant. Nothing was sent.',
  INTEGRITY_FAILED: 'This file failed an integrity check and was not processed.',
  AI_BUDGET_EXCEEDED: 'Your organisation has used this month’s assistant allowance. Everything still works manually.',
  AI_RATE_LIMITED: 'Too many assistant requests this hour. Please try again later.',
  PROVIDER_ERROR: 'The assistant could not finish. Nothing was changed. Please try again.',
  SCHEMA_INVALID: 'The assistant’s answer did not pass our checks and was discarded. Nothing was changed.',
  CONSENT_WITHDRAWN: 'AI processing was withdrawn while the assistant was working. The result was discarded.',
  FORBIDDEN: 'You do not have permission to do this.',
};
