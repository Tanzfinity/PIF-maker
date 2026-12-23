/** ADR 0003, Amendment 1 to §3: the AI input policy, and proof that nothing in the product bypasses it. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATELESS_AI_OPTIONS } from '@/lib/ai/gate';
import {
  AI_PERMITTED_FIELDS,
  containsProtectedFormulation,
  decideAiInput,
  PROTECTED_FORMULATION_FIELDS,
} from '@/lib/ai/policy';

const FORMULA = [
  'Glycerin', // INCI name
  'Butyrospermum Parkii Butter',
  'SheaSoft 40', // trade name
  '56-81-5', // CAS number
  'Humectant', // function
  'Example Botanicals Ltd', // supplier
  'Formula B-7', // version label
  'Cool below forty degrees before adding the active blend', // notes
];
const text = (t: string, permitted?: string[], field = 'step1.description') =>
  decideAiInput({ source: 'field', field, text: t, formulation: FORMULA }, permitted);
const OPEN = ['step1.description'];

describe('AI input policy', () => {
  it('approves no field', () => {
    expect(AI_PERMITTED_FIELDS).toEqual([]);
    expect(Object.isFrozen(AI_PERMITTED_FIELDS)).toBe(true);
  });

  it('refuses customer documents, even with a permitted-field list', () => {
    expect(decideAiInput({ source: 'document' }, OPEN)).toEqual({ allowed: false, reason: 'CUSTOMER_DOCUMENT' });
  });

  it('protects every formulation field, including notes, even if it were put on the permitted list', () => {
    for (const field of [...PROTECTED_FORMULATION_FIELDS, 'ingredients.any_future_column']) {
      expect(text('plain words', [field], field), field).toEqual({ allowed: false, reason: 'PROTECTED_FIELD' });
    }
    // Every category of the owner's definition has a field, and the columns exist in the schema.
    const schema = readFileSync('supabase/migrations/20261215000300_products_pif.sql', 'utf8');
    for (const f of PROTECTED_FORMULATION_FIELDS.filter((x) => !x.startsWith('step'))) {
      expect(schema, f).toMatch(new RegExp(`\\b${f.split('.')[1]}\\b`));
    }
    expect(readFileSync('lib/pif/steps.ts', 'utf8')).toMatch(/formula_notes/);
  });

  it('formulation information stays protected when pasted into an ordinary field', () => {
    for (const t of [
      'A cream with glycerin for dry skin',
      'GLYCERIN',
      'made with Butyrospermum\n parkii   butter',
      'Gly\u00adcerin and gly\u200bcerin', // soft hyphen, zero-width space
      'uses SheaSoft 40',
      'contains 56-81-5',
      'contains 56\u201181\u20115', // non-breaking hyphens
      'it acts as a humectant',
      'from Example Botanicals Ltd.',
      'this is formula B-7',
      'Cool below forty degrees before adding the active blend',
      // Not recorded for this product: general patterns.
      'CAS 122-99-6',
      '122-99-6',
      '0.5 % w/w',
      '2,5% of something',
      '200 ppm',
      '5 mg/g',
      'preservative q.s.',
      'Ingredients: water, oil',
      'INCI list below',
      'Aqua, Unknownium Extract, Parfum',
      'Formulation version 3',
    ]) {
      expect(text(t, OPEN), t).toEqual({ allowed: false, reason: 'PROTECTED_CONTENT' });
    }
  });

  it('fails closed when the formulation could not be read', () => {
    expect(decideAiInput({ source: 'field', field: OPEN[0]!, text: 'plain', formulation: null }, OPEN)).toEqual({
      allowed: false,
      reason: 'PROTECTED_CONTENT',
    });
  });

  it('ordinary text is not protected because of where it came from, but is still not approved', () => {
    // The kind of sentence a customer may copy from a supplier leaflet. The policy takes no origin.
    for (const t of [
      'A light daily moisturiser for dry skin.',
      'Mix gently, then fill into clean jars and label each batch.',
      'Apply morning and evening to clean skin.',
    ]) {
      expect(containsProtectedFormulation(t, FORMULA), t).toBe(false);
      expect(text(t)).toEqual({ allowed: false, reason: 'FIELD_NOT_APPROVED' });
      expect(text(t, OPEN)).toEqual({ allowed: true });
    }
  });

  it('matches whole words only, and detection has known limits', () => {
    expect(containsProtectedFormulation('a pegboard', ['PEG'])).toBe(false);
    expect(containsProtectedFormulation('with PEG inside', ['PEG'])).toBe(true);
    // Documented limits: a misspelling or an unrecorded ingredient is not detected.
    expect(containsProtectedFormulation('with glycerine-like softness, glicerin', ['Glycerin'])).toBe(false);
    expect(containsProtectedFormulation('with rosehip', FORMULA)).toBe(false);
  });

  it('AI calls, if any ever exist, are stateless', () => {
    expect(STATELESS_AI_OPTIONS).toEqual({ store: false });
  });
});

describe('no route from the product to an AI provider', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : [];
    });
  const product = [...files('app'), ...files('components'), ...files('lib')];
  const outside = product.filter((f) => !f.startsWith('lib/ai/'));
  const read = (f: string) => readFileSync(f, 'utf8');

  it('outside lib/ai, only the consent titles are imported', () => {
    const imports = outside.flatMap((f) =>
      [...read(f).matchAll(/['"](@\/lib\/ai\/[^'"]+|(?:\.\.?\/)+(?:lib\/)?ai\/[^'"]+)['"]/g)].map((m) => m[1]),
    );
    expect([...new Set(imports)]).toEqual(['@/lib/ai/disclosure']);
  });

  it('no product file imports a provider implementation, and only the adapter names an AI host or SDK', () => {
    for (const f of product) {
      expect(read(f), f).not.toMatch(/from ['"][^'"]*providers\/(mock|openai)['"]/);
      if (f !== 'lib/ai/providers/openai.ts') {
        expect(read(f), f).not.toMatch(
          /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis|OPENAI_API_KEY/,
        );
      }
      expect(read(f), f).not.toMatch(/from ['"](openai|@anthropic-ai\/|@ai-sdk\/|ai|@google\/genai)['"/]/);
    }
  });

  it('there is no assistant page or link, and the only AI server action withdraws a consent', () => {
    expect(existsSync('app/(dashboard)/dashboard/pifs/[recordId]/assistant')).toBe(false);
    for (const f of outside) expect(read(f), f).not.toMatch(/\/assistant\b/);
    const actions = [...read('app/(dashboard)/dashboard/_actions/ai.ts').matchAll(/export async function (\w+)/g)];
    expect(actions.map((m) => m[1])).toEqual(['withdrawAiConsent']);
    for (const f of outside) {
      expect(read(f), f).not.toMatch(
        /['"](begin_ai_run|store_ai_result|ai_authorise|record_ai_consent|decide_ai_suggestion)['"]/,
      );
    }
  });

  it('CI and local set-up never open the AI switch', () => {
    for (const f of [
      ...readdirSync('.github/workflows').map((n) => `.github/workflows/${n}`),
      'scripts/local-env.sh',
      '.env.example',
    ]) {
      expect(read(f), f).not.toMatch(/AI_EXTERNAL_PROCESSING_ENABLED=(?!false\b)|LOCAL_AI_MOCK|AI_EVAL|OPENAI_API_KEY/);
    }
  });

  it('evaluation uses synthetic fixtures and the in-process mock only', () => {
    const e = read('tests/eval/model-eval.test.ts').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ''); // code only
    expect(e).not.toMatch(/providers\/openai|process\.env\.OPENAI|supabase|database|fetch\(/i);
    expect(e).toMatch(/const DIR = 'tests\/fixtures\/ai\/eval'/);
  });
});
