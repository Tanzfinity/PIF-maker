import type { Translate } from '@/lib/i18n/translate';
import { CLAIM_CATEGORIES } from '@/lib/pif/claims';
import { STEP_SCHEMAS, type EditableStep } from '@/lib/pif/steps';
import { NOTIFICATION_SYSTEM, type Market } from '@/lib/regulatory/notification';
import type { FieldDef } from './step-form';

type Option = { value: string; label: string };

/* Whole sentences per market: the name of a country changes its form inside a sentence in many languages. */
const NOTIFICATION = {
  /* i18n */
  GB: {
    label: 'SCPN notification reference (if notified)',
    hint: 'Enter the reference exactly as the Submit Cosmetic Product Notification (SCPN) gave it to you. PIF Studio does not submit or check notifications.',
    confirm: 'This is my SCPN reference for this product in Great Britain.',
  },
  NI: {
    label: 'CPNP notification reference (if notified)',
    hint: 'Enter the reference exactly as the Cosmetic Products Notification Portal (CPNP) gave it to you. PIF Studio does not submit or check notifications.',
    confirm: 'This is my CPNP reference for this product in Northern Ireland.',
  },
  EU: {
    label: 'CPNP notification reference (if notified)',
    hint: 'Enter the reference exactly as the Cosmetic Products Notification Portal (CPNP) gave it to you. PIF Studio does not submit or check notifications.',
    confirm: 'This is my CPNP reference for this product in the European Union.',
  },
};

function maxOf(step: EditableStep, name: string): number {
  const shape = STEP_SCHEMAS[step].shape as Record<
    string,
    { maxLength?: number | null; unwrap?: () => { maxLength?: number | null } }
  >;
  return shape[name]?.unwrap?.().maxLength ?? 200;
}

/** The form fields of a step, translated. `options`: the Responsible Persons (step 2) or formulations (step 3). */
export function stepFields(t: Translate, step: EditableStep, market: Market, options: Option[]): FieldDef[] {
  const field = (name: string, label: string, kind: FieldDef['kind'], more: Partial<FieldDef> = {}): FieldDef => ({
    name,
    label,
    kind,
    maxLength: maxOf(step, name),
    ...more,
  });
  const wide = { wide: true };
  switch (step) {
    case 1:
      return [
        field('name', t('Product name'), 'text'),
        field('brand', t('Brand'), 'text'),
        field('category', t('Category'), 'text', { hint: t('For example: face cream, shampoo, lip balm.') }),
        field('product_type', t('Product type'), 'text', { hint: t('For example: leave-on or rinse-off.') }),
        field('intended_purpose', t('Intended purpose and use'), 'textarea'),
        field('description', t('Product description'), 'textarea'),
      ];
    case 2:
      return [
        field('responsible_person_id', t('Responsible Person'), 'select', {
          maxLength: 36,
          hint: t('Add or edit Responsible Persons in Organisation.'),
          options,
        }),
        field('manufacturer_name', t('Manufacturer'), 'text'),
        field('manufacturer_address', t('Manufacturer address'), 'textarea'),
        field('manufacturer_country', t('Manufacturer country'), 'text', {
          maxLength: 2,
          hint: t('Two-letter code.'),
        }),
        // GB: SCPN. NI and EU: CPNP (lib/regulatory/notification.ts; draft profiles, qualified review pending).
        field('notification_reference', t(NOTIFICATION[market].label), 'text', {
          hint: t(NOTIFICATION[market].hint),
        }),
        field('notification_system', t(NOTIFICATION[market].confirm), 'confirm', {
          maxLength: 4,
          confirmValue: NOTIFICATION_SYSTEM[market],
          hint: t('Your PIF shows the reference under this market’s notification system only after you confirm it.'),
        }),
      ];
    case 3:
      return [
        field('formulation_id', t('Formulation version'), 'select', { maxLength: 36, options }),
        field('formula_notes', t('Notes on the formula'), 'textarea'),
      ];
    case 4:
      return [
        field('method', t('Method of manufacture'), 'textarea', wide),
        field('gmp_statement', t('Statement on Good Manufacturing Practice'), 'textarea', {
          ...wide,
          hint: t('Describe how the product is made in line with GMP (for example, EN ISO 22716).'),
        }),
        field('manufacturing_site', t('Manufacturing site'), 'textarea'),
        field('gmp_standard', t('GMP standard followed'), 'text'),
      ];
    case 5:
      return [field('safety_notes', t('Notes on the safety documentation'), 'textarea', wide)];
    case 6:
      return [
        field('claim_categories', t('Claim categories'), 'checkboxes', {
          ...wide,
          maxLength: 500,
          hint: t(
            'Select every kind of claim the product makes. Adding or removing a category is a material change (a new major version).',
          ),
          options: CLAIM_CATEGORIES.map((c) => ({ value: c.key, label: t(c.label) })),
        }),
        field('claims', t('Product claims (one per line)'), 'textarea'),
        field('animal_testing_statement', t('Animal testing information'), 'textarea'),
        field('declarations_notes', t('Other declarations'), 'textarea', wide),
      ];
  }
}
