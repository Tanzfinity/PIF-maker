/** Names of the retention policies, by key. */
export const RETENTION_NAME: Record<string, string> = {
  /* i18n */
  pif_documentation: 'PIF documentation',
  billing_records: 'Billing records',
  audit_and_security_logs: 'Audit and security logs',
  account_personal_data: 'Personal account data',
  rejected_uploads: 'Rejected uploads',
};

/**
 * The texts stored in `retention_policies` (migration 1100). The page shows the database text through
 * t(); they are listed here only so that the translation script finds them.
 */
export const RETENTION_TEXTS = [
  /* i18n */
  'Kept and accessible to the Responsible Person. Deletion requests are recorded; the files are not deleted.',
  'At least 10 years after the last batch of the product is placed on the market',
  'Kept for the statutory accounting and tax period.',
  'To be confirmed by an accountant',
  'Kept to evidence who changed what and when.',
  'Anonymised where no retention duty applies.',
  'Kept in the private quarantine bucket and never served.',
  'To be confirmed',
];
