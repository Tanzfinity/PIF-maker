/**
 * The AI processing disclosure shown before an owner or admin consents (ai-data-processing.md §5).
 * DRAFT wording awaiting legal review (P9, D11). Changing what is sent, to whom, where or for how
 * long requires a new version: consents given under an older version stop authorising processing
 * (ai_authorise returns CONSENT_OUTDATED) until someone consents again.
 */
export const AI_DISCLOSURE_VERSION = 'ai-disclosure-v1-draft';

export const AI_SCOPE_TEXT = {
  general_documents: {
    title: 'General supporting document processing',
    body: 'Supplier specifications, certificates, test reports, GMP evidence and claims evidence that you choose to send to the assistant.',
  },
  formulation_data: {
    title: 'Confidential formulation data processing',
    body: 'Formula sheets and ingredient lists with concentrations. This is a separate opt-in. Each confidential document also stays excluded until you switch it on individually.',
  },
} as const;

export const AI_DISCLOSURE_POINTS = [
  'The assistant is optional. Everything in PIF Studio works without it.',
  'Only documents you send to the assistant are processed, and only the text of those documents. Your organisation name, user details and other products are not included.',
  'Safety reports (CPSRs) are never sent to the assistant.',
  'The AI service provider, the place of processing and the retention period will be named here before AI processing is switched on for customer documents. Processing is currently switched off.',
  'Requests are sent without provider-side storage and are not used for model training.',
  'The assistant proposes values with their source. Nothing becomes part of your records until you review and accept it. The assistant does not assess safety, does not prepare a CPSR and does not decide compliance.',
  'You can withdraw consent at any time in Settings. It takes effect immediately for new requests.',
] as const;
