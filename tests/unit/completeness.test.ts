import { describe, expect, it } from 'vitest';
import { evaluate, type CompletenessInput, type Rule } from '@/lib/regulatory/completeness/v1';

const rules: Rule[] = [
  {
    code: 'PRODUCT.NAME',
    section: 'product',
    severity: 'blocking',
    rule_type: 'field_present',
    params: { step: 1, path: 'name' },
    guidance_md: 'Enter the product name.',
  },
  {
    code: 'BUSINESS.RESPONSIBLE_PERSON',
    section: 'business',
    severity: 'blocking',
    rule_type: 'custom',
    params: { check: 'responsible_person_complete' },
    guidance_md: null,
  },
  {
    code: 'FORMULATION.INGREDIENTS',
    section: 'formulation',
    severity: 'blocking',
    rule_type: 'custom',
    params: { check: 'formulation_has_ingredients' },
    guidance_md: null,
  },
  {
    code: 'FORMULATION.CONCENTRATIONS',
    section: 'formulation',
    severity: 'warning',
    rule_type: 'custom',
    params: { check: 'ingredient_concentrations' },
    guidance_md: null,
  },
  {
    code: 'SAFETY.CPSR',
    section: 'safety',
    severity: 'blocking',
    rule_type: 'custom',
    params: { check: 'cpsr_declared' },
    guidance_md: null,
  },
  {
    code: 'SAFETY.STABILITY',
    section: 'safety',
    severity: 'warning',
    rule_type: 'document_present',
    params: { kind: 'stability' },
    guidance_md: 'Upload stability data.',
  },
  {
    code: 'CLAIMS.EVIDENCE',
    section: 'claims',
    severity: 'blocking',
    rule_type: 'custom',
    params: { check: 'claims_evidence_if_claims' },
    guidance_md: null,
  },
];

const complete: CompletenessInput = {
  sections: { 1: { name: 'Rose cream' }, 6: { claims: [] } },
  responsiblePerson: { name: 'RP Ltd', address: '1 High St', country: 'GB' },
  formulation: { ingredients: [{ inci_name: 'AQUA', concentration_value: 70 }] },
  documents: [{ kind: 'cpsr' }],
  cpsrStatus: 'uploaded_declared_signed',
  rules,
};

describe('completeness checker v1 (presence only)', () => {
  it('reports supplied only when every blocking item is present and the CPSR is declared', () => {
    const r = evaluate(complete);
    expect(r.blockingMissing).toEqual([]);
    expect(r.supplied).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(['SAFETY.STABILITY']);
    expect(r.results.find((x) => x.code === 'CLAIMS.EVIDENCE')?.outcome).toBe('not_applicable');
  });

  it('an undeclared CPSR keeps the PIF incomplete', () => {
    const r = evaluate({ ...complete, cpsrStatus: 'uploaded_pending_declaration' });
    expect(r.supplied).toBe(false);
    expect(r.blockingMissing.map((b) => b.message)).toEqual([
      'A CPSR is uploaded, but the declaration has not been confirmed.',
    ]);
  });

  it('lists each missing item with guidance', () => {
    const r = evaluate({
      ...complete,
      sections: { 1: { name: '  ' }, 6: { claims: ['hydrating'] } },
      responsiblePerson: { name: 'RP', address: null, country: 'GB' },
      formulation: { ingredients: [{ inci_name: 'AQUA', concentration_value: null }] },
      cpsrStatus: 'missing',
    });
    expect(Object.fromEntries(r.blockingMissing.map((b) => [b.code, b.message]))).toEqual({
      'PRODUCT.NAME': 'Enter the product name.',
      'BUSINESS.RESPONSIBLE_PERSON': 'The Responsible Person is missing: address.',
      'SAFETY.CPSR': 'No CPSR has been uploaded.',
      'CLAIMS.EVIDENCE': 'You list 1 claim but no claims evidence is uploaded.',
    });
    expect(r.warnings.map((w) => w.code)).toEqual(['FORMULATION.CONCENTRATIONS', 'SAFETY.STABILITY']);
    expect(r.steps[1]).toEqual({ required: 1, done: 0 });
    expect(r.supplied).toBe(false);
  });

  it('words counts in the singular and plural, and names concentrations entered as text', () => {
    const msg = (ingredients: CompletenessInput['formulation']) =>
      evaluate({ ...complete, formulation: ingredients }).results.find((x) => x.code === 'FORMULATION.CONCENTRATIONS')!;
    const one = msg({ ingredients: [{ inci_name: 'AQUA', concentration_value: null }] });
    expect(one.message).toBe('1 ingredient has no concentration.');
    const two = msg({
      ingredients: [
        { inci_name: 'AQUA', concentration_value: null },
        { inci_name: 'GLYCERIN', concentration_value: '' },
      ],
    });
    expect(two.message).toBe('2 ingredients have no concentration.');
    const asText = msg({
      ingredients: [
        { inci_name: 'AQUA', concentration_value: null },
        { inci_name: 'LINALOOL', concentration_value: null, concentration_original: '<0.03 %' },
      ],
    });
    expect(asText.message).toBe(
      '1 ingredient has no concentration; 1 ingredient has a concentration entered as text rather than a single number (kept as entered).',
    );
    // Wording only: the outcome is unchanged.
    expect([one.outcome, two.outcome, asText.outcome]).toEqual(['fail', 'fail', 'fail']);
    const claims = (n: number) =>
      evaluate({
        ...complete,
        sections: { ...complete.sections, 6: { claims: Array.from({ length: n }, (_, i) => `claim ${i}`) } },
        documents: complete.documents.filter((d) => d.kind !== 'claims_evidence'),
      }).results.find((x) => x.code === 'CLAIMS.EVIDENCE')!.message;
    expect(claims(1)).toBe('You list 1 claim but no claims evidence is uploaded.');
    expect(claims(2)).toBe('You list 2 claims but no claims evidence is uploaded.');
  });

  it('an unknown rule type never passes silently', () => {
    const r = evaluate({
      ...complete,
      rules: [{ ...rules[0], rule_type: 'custom', params: { check: 'future_check' } }],
    });
    expect(r.results[0].outcome).toBe('fail');
    expect(r.supplied).toBe(false);
  });
});
