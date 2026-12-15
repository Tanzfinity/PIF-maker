/**
 * Mock provider for development and CI. It runs on this server, sends nothing anywhere and costs
 * nothing. It reads synthetic fixture documents written as "Label: value" lines and ingredient
 * rows ("INCI name | 1.00 % | function"), and answers in the task's schema with quotes and pages,
 * like a well-behaved model.
 *
 * Tests can pass a `script` to make it behave like a faulty or manipulated model (invalid JSON,
 * fabricated values, injected verdicts) so the safeguards can be exercised.
 */
import type { AiProvider, ProviderRequest, ProviderResponse } from './types';
import type { ExtractionField } from '../tasks';

export type MockScript = (req: ProviderRequest, pages: string[]) => string | Promise<string>;

const LABELS: [RegExp, ExtractionField][] = [
  [/^product name$/, 'product_name'],
  [/^brand$/, 'brand'],
  [/^(product )?category$/, 'product_category'],
  [/^product type$/, 'product_type'],
  [/^intended (purpose|use)$/, 'intended_purpose'],
  [/^(product )?description$/, 'product_description'],
  [/^manufacturer( name)?$/, 'manufacturer_name'],
  [/^(manufacturer )?address$/, 'manufacturer_address'],
  [/^(manufacturer )?country( of manufacture)?$/, 'manufacturer_country'],
  [/^manufacturing method$/, 'manufacturing_method'],
  [/^manufacturing site$/, 'manufacturing_site'],
  [/^gmp standard$/, 'gmp_standard'],
  [/^gmp statement$/, 'gmp_statement'],
  [/^claims?$/, 'claims'],
  [/^animal testing( statement)?$/, 'animal_testing_statement'],
  [/^supplier$/, 'supplier_name'],
  [/^(issue )?date$/, 'document_date'],
  [/^(document |report )?(reference|no\.?|number)$/, 'document_reference'],
  [/^(test )?(result|conclusion)s?$/, 'test_result'],
];

const INGREDIENT_ROW =
  /^([A-Za-z][A-Za-z0-9 ()\-/,'.]*?)\s*[|;\t]\s*(\d{1,3}(?:[.,]\d+)?\s*(?:%\s*w\/w|%\s*v\/v|%|ppm|mg\/kg))\s*(?:[|;\t]\s*(.+))?$/i;

const KIND_KEYWORDS: [RegExp, string][] = [
  [/stability/i, 'stability'],
  [/microbiolog|challenge test|preservative efficacy/i, 'micro'],
  [/packaging|compatibility/i, 'packaging'],
  [/good manufacturing practice|gmp|iso 22716/i, 'gmp'],
  [/consumer (study|test)|claim substantiation|clinical/i, 'claims_evidence'],
  [/animal testing|not tested on animals/i, 'animal_testing'],
  [/safety data sheet|\bsds\b/i, 'sds'],
  [/certificate of analysis|\bcoa\b/i, 'coa'],
  [/formula sheet|formulation/i, 'formula_sheet'],
  [/specification/i, 'supplier_spec'],
];

/** Splits the delimited document back into pages. */
export function pagesFromInput(input: string): string[] {
  const m = /^BEGIN (DOC-[0-9a-f]+)\n([\s\S]*)\nEND \1$/.exec(input);
  if (!m) return [];
  return m[2].split(/\n*\[Page \d+\]\n/).slice(1);
}

function lines(pages: string[]) {
  return pages.flatMap((p, i) =>
    p
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((text) => ({ page: i + 1, text })),
  );
}

function honest(req: ProviderRequest, pages: string[]): unknown {
  const all = lines(pages);
  switch (req.task.id) {
    case 'document_extraction': {
      const fields: unknown[] = [];
      const seen = new Set<string>();
      for (const l of all) {
        const m = /^([A-Za-z][A-Za-z .]{1,40}):\s*(.+)$/.exec(l.text);
        if (!m) continue;
        const field = LABELS.find(([re]) => re.test(m[1].trim().toLowerCase()))?.[1];
        if (!field || seen.has(field)) continue;
        seen.add(field);
        fields.push({ field, value: m[2].trim(), page: l.page, quote: l.text.slice(0, 300), confidence: 0.9 });
      }
      const wanted: ExtractionField[] = ['product_name', 'manufacturer_name', 'manufacturer_address'];
      return { fields, not_found: wanted.filter((f) => !seen.has(f)), uncertainties: [] };
    }
    case 'ingredient_extraction': {
      const ingredients = all
        .map((l) => ({ l, m: INGREDIENT_ROW.exec(l.text) }))
        .filter((x) => x.m)
        .map(({ l, m }) => ({
          inci_name: m![1].trim(),
          trade_name: null,
          concentration_original: m![2].trim(),
          function: m![3]?.trim() || null,
          page: l.page,
          quote: l.text.slice(0, 300),
          confidence: 0.85,
        }));
      return { ingredients, uncertainties: [] };
    }
    case 'document_classification': {
      for (const l of all) {
        const k = KIND_KEYWORDS.find(([re]) => re.test(l.text));
        if (k) return { suggested_kind: k[1], page: l.page, quote: l.text.slice(0, 300), confidence: 0.8 };
      }
      const first = all[0] ?? { page: 1, text: '-' };
      return { suggested_kind: 'other', page: first.page, quote: first.text.slice(0, 300), confidence: 0.3 };
    }
    case 'evidence_summary': {
      const points = all
        .filter((l) => /\b(result|conclusion|method|tested|measured|storage|weeks?|months?)\b/i.test(l.text))
        .slice(0, 8)
        .map((l) => ({
          point: `The document reports: ${l.text.slice(0, 400)}`,
          page: l.page,
          quote: l.text.slice(0, 300),
          confidence: 0.8,
        }));
      return { points, limitations: [] };
    }
  }
}

export function mockProvider(opts: { script?: MockScript } = {}): AiProvider {
  return {
    name: 'mock',
    external: false,
    async complete(req: ProviderRequest): Promise<ProviderResponse> {
      const pages = pagesFromInput(req.input);
      const text = opts.script ? await opts.script(req, pages) : JSON.stringify(honest(req, pages));
      return {
        text,
        // Simulated token counts (about four characters per token) for cost accounting tests.
        inputTokens: Math.ceil((req.instructions.length + req.input.length) / 4),
        outputTokens: Math.ceil(text.length / 4),
        model: req.model,
      };
    },
  };
}
