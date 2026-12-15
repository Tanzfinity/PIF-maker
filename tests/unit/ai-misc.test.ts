/** Content-free logging, cost arithmetic and deterministic consistency checks. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiLog } from '@/lib/ai/log';
import { costMicroGbp, worstCaseCostMicroGbp } from '@/lib/ai/cost';
import { checkConsistency, type SuggestionFact } from '@/lib/ai/consistency';
import { findAiAssertions } from '@/lib/ai/language';

afterEach(() => vi.restoreAllMocks());

describe('aiLog', () => {
  it('writes whitelisted codes and numbers only', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    aiLog('finished', {
      task: 'document_extraction',
      outcome: 'ok',
      inputTokens: 10,
      // @ts-expect-error not an allowed key
      quote: 'Product name: Secret Cream',
      code: 'has spaces: Secret Cream',
    });
    const line = String(spy.mock.calls[0][0]);
    expect(JSON.parse(line)).toEqual({ ai: 'finished', task: 'document_extraction', outcome: 'ok', inputTokens: 10 });
    expect(line).not.toContain('Secret');
  });
});

describe('cost', () => {
  it('computes micro-pounds from per-1k-token prices, rounding up', () => {
    expect(costMicroGbp(1000, 1000, { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 })).toBe(500);
    expect(costMicroGbp(1, 0, { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 })).toBe(1);
    expect(costMicroGbp(0, 0, { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 })).toBe(0);
  });
  it('reserves a worst case: two characters per token and the full output cap', () => {
    const p = { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 };
    expect(worstCaseCostMicroGbp(60_000, 4000, p)).toBe(costMicroGbp(30_000, 4000, p));
    expect(worstCaseCostMicroGbp(60_000, 4000, p)).toBeGreaterThan(costMicroGbp(15_000, 4000, p));
  });
});

describe('consistency checks', () => {
  const ev = (doc: string, page = 1) => [{ document_id: doc, page, quote: 'q' }];
  const fact = (o: Partial<SuggestionFact>): SuggestionFact => ({
    id: Math.random().toString(),
    target: 'section_field',
    target_step: 2,
    target_field: 'manufacturer_name',
    label: 'Manufacturer name',
    proposed: 'A Ltd',
    evidence: ev('d1'),
    status: 'proposed',
    ...o,
  });
  const names = { d1: 'spec.pdf', d2: 'gmp.pdf' };

  it('reports documents that disagree with each other and with the record, and nothing when they agree', () => {
    const f = checkConsistency({
      facts: [fact({}), fact({ proposed: 'B Ltd', evidence: ev('d2', 3) })],
      sections: { 2: { manufacturer_name: 'A Ltd' } },
      ingredients: [],
      documentNames: names,
    });
    expect(f.map((x) => x.severity)).toEqual(['warning', 'info']);
    expect(f[0].message).toBe(
      'Your documents give different values for Manufacturer name: “A Ltd” in spec.pdf (page 1); “B Ltd” in gmp.pdf (page 3).',
    );
    expect(
      checkConsistency({
        facts: [fact({}), fact({ proposed: 'a  ltd', evidence: ev('d2') })],
        sections: {},
        ingredients: [],
        documentNames: names,
      }),
    ).toEqual([]);
  });

  it('compares ingredient concentrations between documents and the formulation', () => {
    const ing = (c: string, doc: string) =>
      fact({
        target: 'ingredient',
        target_step: null,
        target_field: null,
        label: 'Glycerin',
        evidence: ev(doc),
        proposed: { inci_name: 'Glycerin', concentration_original: c, concentration_value: parseFloat(c) },
      });
    const f = checkConsistency({
      facts: [ing('5 %', 'd1'), ing('4 %', 'd2')],
      sections: {},
      ingredients: [{ inci_name: 'Aqua', concentration_value: 70, concentration_original: null }],
      documentNames: names,
    });
    expect(f.map((x) => x.message)).toEqual([
      'Your documents give different concentrations for Glycerin: 5 % in spec.pdf (page 1); 4 % in gmp.pdf (page 1).',
      'Aqua is in your formulation but was not found in the ingredient documents read by the assistant.',
    ]);
    const g = checkConsistency({
      facts: [ing('5 %', 'd1')],
      sections: {},
      ingredients: [{ inci_name: 'glycerin', concentration_value: 6, concentration_original: null }],
      documentNames: names,
    });
    expect(g[0].message).toBe('Glycerin: your formulation says 6 %, but spec.pdf (page 1) says 5 %.');
  });

  it('facts whose source is replaced, removed or unavailable are not used as evidence', () => {
    for (const state of ['source_replaced', 'source_removal_requested', 'source_unavailable'] as const) {
      expect(
        checkConsistency({
          facts: [fact({}), fact({ proposed: 'B Ltd', evidence: ev('d2'), evidence_state: state })],
          sections: {},
          ingredients: [],
          documentNames: names,
        }),
      ).toEqual([]);
    }
  });

  it('rejected and superseded suggestions are ignored; findings never assert status', () => {
    expect(
      checkConsistency({
        facts: [fact({}), fact({ proposed: 'B', status: 'rejected' })],
        sections: {},
        ingredients: [],
        documentNames: names,
      }),
    ).toEqual([]);
    const f = checkConsistency({
      facts: [fact({}), fact({ proposed: 'B Ltd', evidence: ev('d2') })],
      sections: { 2: { manufacturer_name: 'C' } },
      ingredients: [],
      documentNames: names,
    });
    for (const x of f) expect(findAiAssertions(x.message)).toEqual([]);
  });
});
