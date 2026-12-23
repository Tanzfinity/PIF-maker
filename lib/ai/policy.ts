/**
 * AI input policy (ADR 0003, Amendment 1 to §3). Pure and deterministic: no database, no provider.
 *
 *  - A customer document, or text taken from one by the software, is never sent to an AI provider.
 *  - Formulation information is protected by its content, not by the field it is in.
 *  - Text is not protected merely because a person copied it from a document. Software cannot tell,
 *    and nothing here claims that it can.
 *  - "Not protected" does not mean "permitted": a field must be on AI_PERMITTED_FIELDS, which is
 *    empty. Adding a field needs the owner decisions that the amendment lists for future AI.
 *
 * The answer is the same for every provider (mock or live) and every environment, so neither is an
 * input. Consent is not an input either: it cannot open a prohibited category.
 */

/** Fields approved for AI, as `<table>.<column>` or `step<n>.<field>`. None is approved. */
export const AI_PERMITTED_FIELDS: readonly string[] = Object.freeze([]);

/** Fields that hold formulation information. Protected whatever their value. */
export const PROTECTED_FORMULATION_FIELDS: readonly string[] = Object.freeze([
  'ingredients.inci_name',
  'ingredients.trade_name',
  'ingredients.cas_no',
  'ingredients.concentration_value',
  'ingredients.concentration_unit',
  'ingredients.concentration_original',
  'ingredients.function',
  'ingredients.supplier_name',
  'product_formulations.version_no',
  'product_formulations.version_label',
  'product_formulations.notes',
  'step3.formulation_id',
  'step3.formula_notes',
]);

/** The formulation values recorded for the product: names, CAS numbers, functions, suppliers, versions, notes. */
export type FormulationTerms = readonly (string | null | undefined)[];

export type AiInput =
  | { source: 'document' }
  | {
      source: 'field';
      field: string;
      text: string;
      /** null when the product's formulation could not be read: the text is then refused. */
      formulation: FormulationTerms | null;
    };

export type AiPolicyReason = 'CUSTOMER_DOCUMENT' | 'PROTECTED_FIELD' | 'PROTECTED_CONTENT' | 'FIELD_NOT_APPROVED';
export type AiPolicyDecision = { allowed: true } | { allowed: false; reason: AiPolicyReason };

const canonical = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '') // soft hyphens, zero-width characters
    .replace(/[\p{Pd}\u2212]/gu, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const PATTERNS: readonly RegExp[] = [
  /(?<!\d)\d{2,7}-\d{2}-\d(?!\d)/, // CAS number
  /\d\s*(?:%|‰|ppm\b|ppb\b|(?:mg|µg|μg|ug|g|ml)\s*\/\s*(?:k?g|m?l|100\s*m?[gl])\b|per ?cent\b)/, // concentration
  /\b(?:w\/w|w\/v|v\/v|q\.?\s?s\.?(?=\s|$|[,;)]))/, // concentration basis
  /\b(?:inci|cas)\b/,
  /\bingredients?(?: list)?\s*[:=]/,
  /\b(?:formula|formulation|recipe)\s*(?:version|ver\.?|v\.?|no\.?|number|code|ref(?:erence)?)\s*[:#=]?\s*\S*\d/,
  /\b(?:aqua|parfum)\b/, // INCI names that open or close almost every ingredient list
];

/**
 * Looks for formulation information in free text: the product's own recorded formulation values,
 * then general patterns. It fails towards refusing (for example "100 % recycled" is refused).
 *
 * It is a safeguard, not a guarantee: a misspelt, translated or abbreviated ingredient, or one that
 * is not recorded for the product, can go undetected.
 */
export function containsProtectedFormulation(text: string, terms: FormulationTerms): boolean {
  const t = canonical(text);
  if (PATTERNS.some((p) => p.test(t))) return true;
  return terms.some((term) => {
    const v = canonical(term ?? '');
    if (v.length < 2) return false;
    // Whole words only, so "PEG" does not match "pegboard".
    for (let i = t.indexOf(v); i !== -1; i = t.indexOf(v, i + 1)) {
      const before = t[i - 1] ?? ' ';
      const after = t[i + v.length] ?? ' ';
      if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    }
    return false;
  });
}

/** The only decision on whether an input may go to an AI provider. */
export function decideAiInput(input: AiInput, permitted: readonly string[] = AI_PERMITTED_FIELDS): AiPolicyDecision {
  if (input.source !== 'field') return { allowed: false, reason: 'CUSTOMER_DOCUMENT' };
  if (PROTECTED_FORMULATION_FIELDS.includes(input.field) || /^(ingredients|product_formulations)\./.test(input.field)) {
    return { allowed: false, reason: 'PROTECTED_FIELD' };
  }
  if (input.formulation === null || containsProtectedFormulation(input.text, input.formulation)) {
    return { allowed: false, reason: 'PROTECTED_CONTENT' };
  }
  if (!permitted.includes(input.field)) return { allowed: false, reason: 'FIELD_NOT_APPROVED' };
  return { allowed: true };
}
