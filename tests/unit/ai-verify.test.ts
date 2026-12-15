/** Source traceability and anti-fabrication checks (pure functions). */
import { describe, expect, it } from 'vitest';
import {
  concentrationUnit,
  locateQuote,
  normalise,
  verifyClassification,
  verifyExtraction,
  verifyIngredients,
  verifySummary,
} from '@/lib/ai/verify';

const pages = [
  'Product name: Calm “Oat” Cream\nBrand: Example',
  'Country: United Kingdom\nManufacturing method: Mix at 70 C, then cool.\nAqua | 70.00 % w/w | Solvent\nParfum | 0.1–0.5 % | Fragrance',
];
const ctx = { documentId: 'doc-1', pages, recordId: 'rec-1', formulationId: 'f-1', injectionSuspected: false };
const field = (o: Record<string, unknown>) => ({
  field: 'product_name',
  value: 'x',
  page: 1,
  quote: 'x',
  confidence: 0.9,
  ...o,
});
const ex = (fields: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  verifyExtraction({ fields: fields as never, not_found: [], uncertainties: [], ...extra } as never, ctx);

describe('quote location', () => {
  it('matches across whitespace, case and typographic quotes; finds the right page', () => {
    expect(normalise('  Calm  “Oat”\nCream ')).toBe('calm "oat" cream');
    expect(locateQuote(pages, 1, 'product NAME: calm "oat" cream')).toBe(1);
    expect(locateQuote(pages, 1, 'Country: United Kingdom')).toBe(2);
    expect(locateQuote(pages, 1, 'Not in the document')).toBeNull();
    expect(locateQuote(pages, 1, 'a')).toBeNull();
  });
});

describe('document extraction', () => {
  it('keeps values exactly as written with their evidence', () => {
    const r = ex([field({ value: 'Calm “Oat” Cream', quote: 'Product name: Calm “Oat” Cream' })]);
    expect(r.stats).toEqual({ items: 1, unverified_dropped: 0, blocked_assertions: 0 });
    expect(r.suggestions[0]).toMatchObject({
      target: 'section_field',
      target_step: 1,
      target_field: 'name',
      proposed: 'Calm “Oat” Cream',
      evidence: [{ document_id: 'doc-1', page: 1, quote: 'Product name: Calm “Oat” Cream' }],
      confidence: 0.9,
      flags: [],
    });
  });

  it('drops values whose quote is not in the document or whose value is not in the quote', () => {
    const r = ex([
      field({ value: 'Invented', quote: 'Product name: Invented' }),
      field({ value: 'Different Cream', quote: 'Product name: Calm “Oat” Cream' }),
    ]);
    expect(r.stats.unverified_dropped).toBe(2);
    expect(r.suggestions).toEqual([]);
    expect(r.stored.fields).toEqual([]);
  });

  it('long descriptive fields may be supported by the page rather than the quote', () => {
    const r = ex([
      field({
        field: 'manufacturing_method',
        value: 'Mix at 70 C, then cool.',
        page: 2,
        quote: 'Manufacturing method:',
      }),
    ]);
    expect(r.suggestions[0]).toMatchObject({ target_field: 'method' });
    const short = ex([field({ field: 'brand', value: 'Mix at 70 C', page: 2, quote: 'Manufacturing method:' })]);
    expect(short.stats.unverified_dropped).toBe(1);
  });

  it('maps a country name to the wizard’s two-letter code, otherwise keeps it as a note', () => {
    const r = ex([
      field({ field: 'manufacturer_country', value: 'United Kingdom', page: 2, quote: 'Country: United Kingdom' }),
    ]);
    expect(r.suggestions[0]).toMatchObject({ target_field: 'manufacturer_country', proposed: 'GB' });
  });

  it('without a record, facts become notes; non-wizard facts are always notes', () => {
    const r = verifyExtraction(
      {
        fields: [field({ value: 'Example', field: 'brand', quote: 'Brand: Example' }) as never],
        not_found: [],
        uncertainties: [],
      },
      { ...ctx, recordId: null },
    );
    expect(r.suggestions[0].target).toBe('note');
  });

  it('reports missing fields from the fixed list and withholds asserting AI notes', () => {
    const r = ex([], {
      not_found: ['manufacturer_name'],
      uncertainties: [
        { field: 'claims', note: 'The claim wording is cut off.' },
        { field: 'claims', note: 'This product is compliant.' },
      ],
    });
    expect(r.stats.blocked_assertions).toBe(1);
    expect(r.suggestions[0].proposed).toEqual({
      kind: 'missing_information',
      not_found: ['Manufacturer name'],
      uncertain: [{ field: 'Claims', note: 'The claim wording is cut off.' }],
    });
  });

  it('suspected injection flags every suggestion and caps confidence at 0.5', () => {
    const r = verifyExtraction(
      {
        fields: [field({ value: 'Example', field: 'brand', quote: 'Brand: Example', confidence: 0.99 }) as never],
        not_found: ['brand'],
        uncertainties: [],
      },
      { ...ctx, injectionSuspected: true },
    );
    for (const s of r.suggestions) expect(s.flags).toContain('injection_suspected');
    expect(r.suggestions[0].confidence).toBe(0.5);
    expect(r.suggestions[0].flags).toContain('low_confidence');
  });
});

describe('ingredients', () => {
  const ing = (o: Record<string, unknown>) => ({
    inci_name: 'Aqua',
    trade_name: null,
    concentration_original: '70.00 % w/w',
    function: 'Solvent',
    page: 2,
    quote: 'Aqua | 70.00 % w/w | Solvent',
    confidence: 0.9,
    ...o,
  });
  it('parses concentrations by code and keeps the original text', () => {
    const r = verifyIngredients(
      {
        ingredients: [
          ing({}),
          ing({
            inci_name: 'Parfum',
            concentration_original: '0.1–0.5 %',
            function: 'Fragrance',
            quote: 'Parfum | 0.1–0.5 % | Fragrance',
          }),
        ] as never,
        uncertainties: [],
      },
      ctx,
    );
    expect(r.suggestions.map((s) => s.proposed)).toEqual([
      {
        inci_name: 'Aqua',
        trade_name: null,
        concentration_original: '70.00 % w/w',
        concentration_value: 70,
        concentration_unit: '% w/w',
        function: 'Solvent',
      },
      {
        inci_name: 'Parfum',
        trade_name: null,
        concentration_original: '0.1–0.5 %',
        concentration_value: null,
        concentration_unit: '%',
        function: 'Fragrance',
      },
    ]);
    expect(r.suggestions[1].flags).toContain('concentration_not_parsed');
  });
  it('drops an ingredient whose name, trade name or concentration is not in its quote', () => {
    const r = verifyIngredients(
      {
        ingredients: [
          ing({ concentration_original: '7.00 %' }),
          ing({ inci_name: 'Glycerin' }),
          ing({ trade_name: 'Invented' }),
        ] as never,
        uncertainties: [],
      },
      ctx,
    );
    expect(r.stats.unverified_dropped).toBe(3);
  });
  it('needs a formulation to propose into', () => {
    expect(
      verifyIngredients({ ingredients: [ing({})] as never, uncertainties: [] }, { ...ctx, formulationId: null })
        .suggestions,
    ).toEqual([]);
  });
  it('recognises units', () => {
    expect(['5 %', '5 % w/w', '5% v/v', '10 ppm', '2 mg/kg', '5'].map(concentrationUnit)).toEqual([
      '%',
      '% w/w',
      '% v/v',
      'ppm',
      'mg/kg',
      '%',
    ]);
  });
});

describe('classification and summaries', () => {
  it('classification needs a verifiable quote and only ever produces a note', () => {
    const ok = verifyClassification(
      { suggested_kind: 'stability', page: 1, quote: 'Brand: Example', confidence: 0.8 },
      ctx,
      'other',
    );
    expect(ok.suggestions[0]).toMatchObject({ target: 'note', flags: ['differs_from_upload'] });
    expect(ok.suggestions[0].proposed).toMatchObject({ suggested_step: 5 });
    expect(
      verifyClassification({ suggested_kind: 'stability', page: 1, quote: 'Nope', confidence: 0.8 }, ctx, 'other')
        .suggestions,
    ).toEqual([]);
  });
  it('summary points need quotes; asserting points and limitations are withheld', () => {
    const r = verifySummary(
      {
        points: [
          { point: 'The method mixes at 70 C.', page: 2, quote: 'Mix at 70 C', confidence: 0.9 },
          { point: 'The product is safe.', page: 2, quote: 'Mix at 70 C', confidence: 0.9 },
          { point: 'Made up.', page: 1, quote: 'Not here', confidence: 0.9 },
        ],
        limitations: ['Nothing else is needed.', 'Only one batch was tested.'],
      },
      ctx,
    );
    expect(r.stats).toEqual({ items: 1, unverified_dropped: 1, blocked_assertions: 2 });
    expect(r.suggestions[0].proposed).toEqual({
      kind: 'summary',
      points: [{ point: 'The method mixes at 70 C.', page: 2 }],
      limitations: ['Only one batch was tested.'],
    });
    expect(r.suggestions[0].flags).toContain('ai_written');
  });
});
