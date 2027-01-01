import type { Role } from '@/lib/auth/session';

/** English role names; wrap with t() where they are shown. */
export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
}; /* i18n */

// docs/security/security-model.md §1 (capability table).
export const ROLE_HELP: Record<Role, string> = {
  /* i18n */
  viewer: 'Reads products, PIFs, documents, balances and history.',
  editor: 'Also edits products and the PIF wizard, adds documents and generates PIFs.',
  admin: 'Also buys credits, manages billing, the business profile and members.',
  owner: 'Also requests account closure and manages owners.',
};
