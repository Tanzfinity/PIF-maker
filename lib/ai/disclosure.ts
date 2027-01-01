/**
 * Titles of the consent scopes used before ADR 0003 Amendment 1 to §3, kept so that an earlier
 * consent can be shown and withdrawn. No new consent is requested or accepted. A future AI feature
 * needs its own notice; these consents never carry over to it.
 */
export const AI_SCOPE_TITLES = /* i18n */ {
  general_documents: 'General supporting document processing',
  formulation_data: 'Confidential formulation data processing',
} as const;
