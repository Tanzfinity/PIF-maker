/** Strict AI output schemas: what the provider is asked for and what the server accepts. */
import { describe, expect, it } from 'vitest';
import { TASKS, jsonSchemaFor, type TaskId } from '@/lib/ai/tasks';

type Json = Record<string, unknown>;
function objects(node: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(node)) node.forEach((n) => objects(n, out));
  else if (node && typeof node === 'object') {
    const o = node as Json;
    if (o.type === 'object') out.push(o);
    Object.values(o).forEach((v) => objects(v, out));
  }
  return out;
}

const valid: Record<TaskId, unknown> = {
  document_extraction: {
    fields: [{ field: 'product_name', value: 'X', page: 1, quote: 'Product name: X', confidence: 0.9 }],
    not_found: ['brand'],
    uncertainties: [],
  },
  ingredient_extraction: {
    ingredients: [
      {
        inci_name: 'Aqua',
        trade_name: null,
        concentration_original: '70 %',
        function: null,
        page: 1,
        quote: 'Aqua | 70 %',
        confidence: 1,
      },
    ],
    uncertainties: [],
  },
  document_classification: { suggested_kind: 'stability', page: 1, quote: 'Stability study', confidence: 0.8 },
  evidence_summary: {
    points: [{ point: 'Stored 12 weeks.', page: 1, quote: '12 weeks', confidence: 0.8 }],
    limitations: [],
  },
};

describe('AI output schemas', () => {
  it.each(Object.keys(TASKS) as TaskId[])('%s: JSON schema is strict (no extra keys, every key required)', (id) => {
    const schema = jsonSchemaFor(TASKS[id]);
    const objs = objects(schema);
    expect(objs.length).toBeGreaterThan(0);
    for (const o of objs) {
      expect(o.additionalProperties).toBe(false);
      expect([...((o.required as string[]) ?? [])].sort()).toEqual(Object.keys(o.properties as Json).sort());
    }
    // No verdict field exists in any schema (regulatory-risks.md §4, control 1).
    expect(JSON.stringify(schema)).not.toMatch(/"(safe|compliant|approved|certified|verdict|is_safe|compliance)"/);
  });

  it.each(Object.keys(TASKS) as TaskId[])('%s: accepts a valid answer and rejects malformed ones', (id) => {
    const schema = TASKS[id].schema;
    expect(schema.safeParse(valid[id]).success).toBe(true);
    expect(schema.safeParse({ ...(valid[id] as Json), organisation_id: 'x' }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse('text').success).toBe(false);
  });

  it('rejects out-of-range pages and confidences, unknown fields and oversized answers', () => {
    const s = TASKS.document_extraction.schema;
    const f = (over: Json) => ({
      fields: [{ field: 'product_name', value: 'X', page: 1, quote: 'q', confidence: 0.5, ...over }],
      not_found: [],
      uncertainties: [],
    });
    expect(s.safeParse(f({ page: 0 })).success).toBe(false);
    expect(s.safeParse(f({ confidence: 1.5 })).success).toBe(false);
    expect(s.safeParse(f({ field: 'is_safe' })).success).toBe(false);
    expect(s.safeParse(f({ quote: 'x'.repeat(401) })).success).toBe(false);
    expect(s.safeParse(f({ extra: true })).success).toBe(false);
    expect(
      TASKS.document_classification.schema.safeParse({
        ...(valid.document_classification as Json),
        suggested_kind: 'cpsr',
      }).success,
    ).toBe(false);
  });

  it('no task may read a CPSR or a generated PIF', () => {
    for (const t of Object.values(TASKS)) {
      expect(t.kinds).not.toContain('cpsr');
      expect(t.kinds).not.toContain('generated_pif');
    }
  });

  it('ingredient extraction always needs the confidential formulation scope', () => {
    expect(TASKS.ingredient_extraction.scope('standard')).toBe('formulation_data');
    expect(TASKS.document_extraction.scope('standard')).toBe('general_documents');
    expect(TASKS.document_extraction.scope('confidential_formulation')).toBe('formulation_data');
  });
});
