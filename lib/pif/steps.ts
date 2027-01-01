/**
 * The seven wizard steps (CLAUDE.md §5) and the schema of the data each step stores in
 * pif_sections.data. Shared by the browser (form layout) and the server (validation).
 */
import { z } from 'zod';
import { isValidClaimCategories } from './claims';

const t = (max: number) => z.string().max(max).optional();
const id = z.union([z.uuid(), z.literal('')]).optional();

export const STEP_SCHEMAS = {
  1: z.object({
    name: t(200),
    brand: t(200),
    category: t(100),
    product_type: t(100),
    intended_purpose: t(2000),
    description: t(5000),
  }),
  2: z.object({
    responsible_person_id: id,
    manufacturer_name: t(200),
    manufacturer_address: t(500),
    manufacturer_country: t(2),
    notification_reference: t(100),
    // The customer's explicit confirmation of the system the reference belongs to; must match the
    // record's market (lib/regulatory/notification.ts; also enforced in the database).
    notification_system: z.enum(['SCPN', 'CPNP', '']).optional(),
  }),
  3: z.object({ formulation_id: id, formula_notes: t(5000) }),
  4: z.object({
    method: t(10000),
    manufacturing_site: t(500),
    gmp_statement: t(5000),
    gmp_standard: t(200),
  }),
  5: z.object({ safety_notes: t(5000) }),
  6: z.object({
    // Comma-separated keys from lib/pif/claims.ts (provisional list, D33). Material.
    claim_categories: z.string().max(500).refine(isValidClaimCategories, 'Unknown claim category').optional(),
    claims: t(5000),
    animal_testing_statement: t(2000),
    declarations_notes: t(5000),
  }),
} as const;

export type EditableStep = keyof typeof STEP_SCHEMAS;
export const isEditableStep = (n: number): n is EditableStep => n >= 1 && n <= 6;

/** `title` names the step in messages; `short` is used in the step bar and on the step buttons. */
export const STEPS = [
  /* i18n */
  { step: 1, title: 'Product information', short: 'Product' },
  { step: 2, title: 'Business information', short: 'Business' },
  { step: 3, title: 'Formulation', short: 'Formulation' },
  { step: 4, title: 'Manufacturing', short: 'Manufacturing' },
  { step: 5, title: 'Safety documentation', short: 'Safety' },
  { step: 6, title: 'Claims and declarations', short: 'Claims' },
  { step: 7, title: 'Review', short: 'Review' },
] as const;

/** Document kinds uploaded on each step. */
export const STEP_DOCUMENTS: Record<number, { kind: string; label: string }[]> = {
  /* i18n */
  3: [
    { kind: 'formula_sheet', label: 'Formula sheet (confidential)' },
    { kind: 'supplier_spec', label: 'Supplier specifications' },
  ],
  4: [{ kind: 'gmp', label: 'GMP evidence' }],
  5: [
    { kind: 'cpsr', label: 'Cosmetic Product Safety Report (CPSR)' },
    { kind: 'stability', label: 'Stability data' },
    { kind: 'micro', label: 'Microbiological data' },
    { kind: 'packaging', label: 'Packaging compatibility' },
    { kind: 'other', label: 'Other safety documents' },
  ],
  6: [
    { kind: 'claims_evidence', label: 'Claims evidence' },
    { kind: 'animal_testing', label: 'Animal testing statements' },
  ],
};

export const DOCUMENT_KIND_LABEL: Record<string, string> = Object.fromEntries(
  Object.values(STEP_DOCUMENTS)
    .flat()
    .map((d) => [d.kind, d.label]),
);
