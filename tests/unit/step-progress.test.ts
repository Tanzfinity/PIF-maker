import { describe, expect, it } from 'vitest';
import { REVIEW_STEP, stepComplete, stepsCompleteCount, type StepProgress } from '@/components/pif/step-progress';
import { STEPS } from '@/lib/pif/steps';
import { evaluate, type CompletenessInput, type Rule } from '@/lib/regulatory/completeness/v1';

// Progress as the completeness checker returns it: required items per step, keyed 1–6
// (lib/regulatory/completeness/v1.ts maps no section to step 7).
const NONE: StepProgress = {
  1: { required: 3, done: 0 },
  2: { required: 2, done: 0 },
  3: { required: 1, done: 0 },
  4: { required: 2, done: 0 },
  5: { required: 1, done: 0 },
  6: { required: 1, done: 0 },
};
const ALL: StepProgress = Object.fromEntries(
  Object.entries(NONE).map(([k, p]) => [k, { required: p.required, done: p.required }]),
);

describe('PIF Sections counter (Batch 2B correction C1)', () => {
  it('has seven steps, the last being Review', () => {
    expect(STEPS).toHaveLength(7);
    expect(STEPS[REVIEW_STEP - 1].title).toBe('Review');
  });

  it('counts no sections when nothing required is present', () => {
    expect(stepsCompleteCount(NONE, false)).toBe(0);
    for (const s of STEPS) expect(stepComplete(s.step, NONE, false)).toBe(false);
  });

  it('counts only the steps whose required items are all present (partial)', () => {
    const partial: StepProgress = {
      ...NONE,
      1: { required: 3, done: 3 },
      3: { required: 1, done: 1 },
      4: { required: 2, done: 1 },
    };
    expect(stepsCompleteCount(partial, false)).toBe(2);
    expect(stepComplete(1, partial)).toBe(true);
    expect(stepComplete(4, partial)).toBe(false);
  });

  it('counts a step 1–6 with no required items as complete, as before', () => {
    const { 6: _omitted, ...withoutClaims } = ALL;
    expect(stepComplete(6, withoutClaims)).toBe(true);
  });

  it('marks Review complete when the checker reports everything supplied', () => {
    expect(stepComplete(REVIEW_STEP, ALL, true)).toBe(true);
  });

  it('reaches 7 of 7 when all seven sections are complete', () => {
    expect(stepsCompleteCount(ALL, true)).toBe(7);
  });

  it('never shows 7 of 7 without the supplied result, even when steps 1–6 are complete', () => {
    // For example a declared-signed CPSR is still missing: the checker reports supplied = false.
    expect(stepComplete(REVIEW_STEP, ALL, false)).toBe(false);
    expect(stepComplete(REVIEW_STEP, ALL)).toBe(false);
    expect(stepsCompleteCount(ALL, false)).toBe(6);
  });

  it('keeps Review incomplete while a required item the checker places on step 7 is missing', () => {
    const withReviewItem: StepProgress = { ...ALL, [REVIEW_STEP]: { required: 1, done: 0 } };
    expect(stepComplete(REVIEW_STEP, withReviewItem, true)).toBe(false);
    expect(stepsCompleteCount(withReviewItem, true)).toBe(6);
    const reviewItemPresent: StepProgress = { ...ALL, [REVIEW_STEP]: { required: 1, done: 1 } };
    expect(stepsCompleteCount(reviewItemPresent, true)).toBe(7);
  });

  it('does not let the supplied result complete any other step', () => {
    // An input the checker never produces (supplied with items missing): only Review is affected.
    expect(stepsCompleteCount(NONE, true)).toBe(1);
    expect(stepComplete(1, NONE, true)).toBe(false);
  });
});

// The same flow with the real checker: the counter reads its `steps` and `supplied` results only.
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
    code: 'MANUFACTURING.METHOD',
    section: 'manufacturing',
    severity: 'blocking',
    rule_type: 'field_present',
    params: { step: 4, path: 'method' },
    guidance_md: 'Describe the method of manufacture.',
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
    code: 'CLAIMS.ANIMAL_TESTING',
    section: 'claims',
    severity: 'blocking',
    rule_type: 'field_present',
    params: { step: 6, path: 'animal_testing' },
    guidance_md: 'Enter the information on animal testing.',
  },
];
const complete: CompletenessInput = {
  sections: { 1: { name: 'Rose cream' }, 4: { method: 'Cold process' }, 6: { animal_testing: 'None' } },
  responsiblePerson: { name: 'RP Ltd', address: '1 High St', country: 'GB' },
  formulation: { ingredients: [{ inci_name: 'AQUA', concentration_value: 70 }] },
  documents: [{ kind: 'cpsr' }],
  cpsrStatus: 'uploaded_declared_signed',
  rules,
};
const count = (input: CompletenessInput) => {
  const r = evaluate(input);
  return stepsCompleteCount(r.steps, r.supplied);
};

describe('PIF Sections counter with the completeness checker (C1)', () => {
  it('shows 7 of 7 when every required item is present and the CPSR is declared signed', () => {
    expect(evaluate(complete).supplied).toBe(true);
    expect(count(complete)).toBe(7);
  });

  it('shows 5 of 7 while the CPSR declaration is not confirmed (Safety and Review both open)', () => {
    // The CPSR rule is on step 5, and the checker reports supplied = false.
    expect(count({ ...complete, cpsrStatus: 'uploaded_pending_declaration' })).toBe(5);
  });

  it('keeps Review open while any required item is missing', () => {
    const r = evaluate({ ...complete, sections: { ...complete.sections, 4: { method: '' } } });
    expect(stepComplete(4, r.steps, r.supplied)).toBe(false);
    expect(stepComplete(REVIEW_STEP, r.steps, r.supplied)).toBe(false);
    expect(stepsCompleteCount(r.steps, r.supplied)).toBe(5);
  });
});
