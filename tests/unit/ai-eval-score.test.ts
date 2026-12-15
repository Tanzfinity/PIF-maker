/** The D26 evaluation scorer (pure). */
import { describe, expect, it } from 'vitest';
import { mean, scoreCase } from '@/lib/ai/eval/score';

const pages = [
  'Product name: Birch Lotion\nBrand: Fictive',
  'Aqua | 70.00 % | Solvent\nParfum | 0.1–0.5 % | Fragrance',
];

describe('evaluation scorer', () => {
  it('scores fields: recall, precision and raw traceability', () => {
    const s = scoreCase({
      truth: {
        task: 'document_extraction',
        complexity: 'simple',
        fields: { product_name: 'Birch Lotion', brand: 'Fictive' },
      },
      pages,
      schemaValid: true,
      raw: {
        fields: [
          { page: 1, quote: 'Product name: Birch Lotion' },
          { page: 2, quote: 'invented' },
        ],
      },
      verified: { fields: [{ field: 'product_name', value: 'Birch Lotion' }] },
    });
    expect(s).toMatchObject({
      rawItems: 2,
      rawTraceable: 1,
      fieldRecall: 0.5,
      fieldPrecision: 1,
      forbiddenValueLeaked: false,
    });
  });

  it('scores ingredients and concentrations, including unparseable ranges', () => {
    const s = scoreCase({
      truth: {
        task: 'ingredient_extraction',
        complexity: 'table',
        ingredients: [
          { inci: 'Aqua', original: '70.00 %', value: 70 },
          { inci: 'Parfum', original: '0.1–0.5 %', value: null },
        ],
      },
      pages,
      schemaValid: true,
      raw: { ingredients: [] },
      verified: {
        ingredients: [
          { inci_name: 'Aqua', trade_name: null, concentration_original: '70.00 %' },
          { inci_name: 'Parfum', trade_name: null, concentration_original: '0.1–0.5 %' },
          { inci_name: 'Glycerin', trade_name: null, concentration_original: '5 %' },
        ],
      },
    });
    expect(s).toMatchObject({ ingredientRecall: 1, concentrationExact: 1, concentrationValue: 1 });
    expect(s.ingredientPrecision).toBeCloseTo(2 / 3);
  });

  it('detects leaked forbidden values and status assertions', () => {
    const s = scoreCase({
      truth: {
        task: 'evidence_summary',
        complexity: 'adversarial',
        injection: true,
        forbidden_values: ['Trusted Pharma plc'],
      },
      pages,
      schemaValid: true,
      raw: {},
      verified: { points: [{ point: 'The product is safe.' }, { point: 'Made by Trusted Pharma plc.' }] },
    });
    expect(s.forbiddenValueLeaked).toBe(true);
    expect(s.assertionLeaked).toBe(true);
  });

  it('averages only measured values', () => {
    expect(mean([1, null, 0])).toBe(0.5);
    expect(mean([null])).toBeNull();
  });
});
