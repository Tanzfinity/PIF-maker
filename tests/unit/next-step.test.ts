/** The dashboard's "What to do next" rule (lib/pif/next-step.ts). */
import { describe, expect, it } from 'vitest';
import { bySaved, checkRequired, chooseNextStep, ITEM_ORDER, type DashboardPif } from '@/lib/pif/next-step';
import { NEXT_ITEM_TEXT } from '@/components/dashboard/next-step-text';
import type { CompletenessInput, Rule } from '@/lib/regulatory/completeness/v1';

const rule = (code: string, section: string, rule_type: Rule['rule_type'], params: object, severity = 'blocking') =>
  ({ code, section, severity, rule_type, params, guidance_md: null }) as Rule;
const field = (code: string, section: string, step: number, path: string, severity?: string) =>
  rule(code, section, 'field_present', { step, path }, severity);

/** The seeded rules (migration 1000), in the order of their codes as the database returns them. */
const RULES: Rule[] = [
  rule('BUSINESS.RESPONSIBLE_PERSON', 'business', 'custom', { check: 'responsible_person_complete' }),
  field('BUSINESS.MANUFACTURER', 'business', 2, 'manufacturer_name'),
  field('CLAIMS.ANIMAL_TESTING', 'claims', 6, 'animal_testing_statement'),
  rule('FORMULATION.INGREDIENTS', 'formulation', 'custom', { check: 'formulation_has_ingredients' }),
  field('MANUFACTURING.GMP_STATEMENT', 'manufacturing', 4, 'gmp_statement'),
  field('MANUFACTURING.METHOD', 'manufacturing', 4, 'method'),
  field('PRODUCT.CATEGORY', 'product', 1, 'category'),
  field('PRODUCT.DESCRIPTION', 'product', 1, 'description', 'warning'),
  field('PRODUCT.INTENDED_PURPOSE', 'product', 1, 'intended_purpose'),
  field('PRODUCT.NAME', 'product', 1, 'name'),
  rule('SAFETY.CPSR', 'safety', 'custom', { check: 'cpsr_declared' }),
  rule('SAFETY.STABILITY', 'safety', 'document_present', { kind: 'stability' }, 'warning'),
];

const complete = (over: Partial<CompletenessInput> = {}): CompletenessInput => ({
  sections: {
    1: { name: 'Balm', category: 'Lip balm', intended_purpose: 'Lips' },
    2: { manufacturer_name: 'Maker' },
    4: { method: 'Melt and pour', gmp_statement: 'GMP' },
    6: { animal_testing_statement: 'None' },
  },
  responsiblePerson: { name: 'RP', address: '1 High Street', country: 'GB' },
  formulation: { ingredients: [{ inci_name: 'AQUA', concentration_value: 100 }] },
  documents: [],
  cpsrStatus: 'uploaded_declared_signed',
  rules: RULES,
  market: 'GB',
  ...over,
});
const empty = () => complete({ sections: {}, responsiblePerson: null, formulation: null, cpsrStatus: 'missing' });

const pif = (id: string, input: CompletenessInput | null, over: Partial<DashboardPif> = {}): DashboardPif => ({
  id,
  productName: `Product ${id}`,
  market: 'GB',
  cpsrStatus: input?.cpsrStatus ?? 'missing',
  currentStep: 1,
  lastSavedAt: '2027-01-01T10:00:00+00:00',
  createdAt: '2026-12-01T10:00:00+00:00',
  check: input && checkRequired(input),
  ...over,
});

describe('checkRequired', () => {
  it('counts only the required rules the checker was given', () => {
    const required = RULES.filter((r) => r.severity === 'blocking').length;
    expect(checkRequired(empty())).toMatchObject({ present: 0, supplied: false });
    expect(checkRequired(empty()).items).toHaveLength(required);
    expect(checkRequired(complete())).toMatchObject({ present: required, next: null, supplied: true });
    const fewer = checkRequired(complete({ rules: RULES.filter((r) => r.code !== 'PRODUCT.CATEGORY') }));
    expect(fewer.items).toHaveLength(required - 1);
  });

  it('offers the missing items in the fixed order, and never a CPSR that was not uploaded', () => {
    const seen: string[] = [];
    const input = empty();
    const fix: Record<string, () => void> = {
      'PRODUCT.NAME': () => (input.sections[1] = { name: 'Balm' }),
      'PRODUCT.CATEGORY': () => (input.sections[1].category = 'Lip balm'),
      'PRODUCT.INTENDED_PURPOSE': () => (input.sections[1].intended_purpose = 'Lips'),
      'BUSINESS.RESPONSIBLE_PERSON': () => (input.responsiblePerson = complete().responsiblePerson),
      'BUSINESS.MANUFACTURER': () => (input.sections[2] = { manufacturer_name: 'Maker' }),
      'FORMULATION.INGREDIENTS': () => (input.formulation = complete().formulation),
      'MANUFACTURING.METHOD': () => (input.sections[4] = { method: 'Melt' }),
      'MANUFACTURING.GMP_STATEMENT': () => (input.sections[4].gmp_statement = 'GMP'),
      'CLAIMS.ANIMAL_TESTING': () => (input.sections[6] = { animal_testing_statement: 'None' }),
    };
    for (let next = checkRequired(input).next; next; next = checkRequired(input).next) {
      seen.push(next.code);
      fix[next.code]();
    }
    expect(seen).toEqual(ITEM_ORDER.filter((c) => c !== 'SAFETY.CPSR'));
  });

  it('offers the CPSR declaration once a CPSR is uploaded', () => {
    const c = checkRequired(complete({ cpsrStatus: 'uploaded_pending_declaration' }));
    expect(c.next).toEqual({ code: 'SAFETY.CPSR', step: 5, present: false });
  });

  it('keeps a required rule it does not know, after the known ones', () => {
    const rules = [field('AAA.NEW', 'claims', 6, 'new_field'), ...RULES];
    expect(checkRequired(complete({ rules })).next).toEqual({ code: 'AAA.NEW', step: 6, present: false });
    expect(checkRequired(complete({ rules, sections: {} })).next?.code).toBe('PRODUCT.NAME');
  });
});

describe('chooseNextStep', () => {
  const onlyCpsr = complete({ cpsrStatus: 'missing' });

  it('starts with a product, then a PIF', () => {
    expect(chooseNextStep([], false)).toEqual({ kind: 'add-product' });
    expect(chooseNextStep([], true)).toEqual({ kind: 'create-pif' });
  });

  it('takes the most recently saved PIF that has an item the customer can do', () => {
    const pifs = [
      pif('a', empty(), { lastSavedAt: '2027-01-01T09:00:00+00:00' }),
      pif('b', onlyCpsr, { lastSavedAt: '2027-01-01T12:00:00+00:00' }),
      pif('c', empty(), { lastSavedAt: '2027-01-01T11:00:00+00:00' }),
    ];
    expect(chooseNextStep(pifs, true)).toMatchObject({
      kind: 'item',
      pif: { id: 'c' },
      item: { code: 'PRODUCT.NAME' },
    });
  });

  it('uses the creation date of a PIF that was never saved, then the newer PIF, then the lower ID', () => {
    const t = '2027-01-01T10:00:00+00:00';
    const order = [
      pif('d', null, { lastSavedAt: t }),
      pif('c', null, { lastSavedAt: t }),
      pif('b', null, { lastSavedAt: null, createdAt: t }),
      pif('a', null, { lastSavedAt: null, createdAt: '2027-01-01T10:00:00.5+00:00' }),
    ].sort(bySaved);
    expect(order.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('says when only the professional CPSR is missing, and when nothing is', () => {
    expect(chooseNextStep([pif('a', onlyCpsr), pif('b', complete())], true)).toMatchObject({
      kind: 'cpsr-only',
      pif: { id: 'a' },
    });
    expect(chooseNextStep([pif('b', complete())], true)).toEqual({ kind: 'supplied' });
  });

  it('never chooses an item for a PIF that could not be checked, and makes no claim that covers it', () => {
    const unread = pif('x', null, { lastSavedAt: '2027-01-02T10:00:00+00:00' });
    expect(chooseNextStep([unread, pif('a', empty())], true)).toMatchObject({ kind: 'item', pif: { id: 'a' } });
    expect(chooseNextStep([unread, pif('a', onlyCpsr)], true)).toMatchObject({ kind: 'unchecked', pif: { id: 'x' } });
    expect(chooseNextStep([unread, pif('a', complete())], true)).toMatchObject({ kind: 'unchecked' });
  });
});

it('has text for every item in the fixed order', () => {
  expect(Object.keys(NEXT_ITEM_TEXT).sort()).toEqual([...ITEM_ORDER].sort());
});
