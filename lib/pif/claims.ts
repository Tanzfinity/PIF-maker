/**
 * Claim categories (provisional list, decision D33 — awaiting owner confirmation).
 *
 * Claim categories are material under the materiality rules (credit-engine.md §5.2): adding or
 * removing a category is a material change. The free-text claims wording stays non-material.
 * The categories organise claims and their evidence; they say nothing about whether a claim is
 * substantiated. Stored in pif_sections (step 6) as a comma-separated list of keys.
 */
export const CLAIM_CATEGORIES = /* i18n */ [
  { key: 'moisturising', label: 'Moisturising or hydrating' },
  { key: 'cleansing', label: 'Cleansing' },
  { key: 'anti_ageing', label: 'Anti-ageing or appearance of skin' },
  { key: 'sun_protection', label: 'Sun protection (SPF or UVA)' },
  { key: 'hair', label: 'Hair care or styling' },
  { key: 'deodorant', label: 'Deodorant or antiperspirant' },
  { key: 'free_from', label: '"Free from" claims' },
  { key: 'natural_organic', label: 'Natural or organic' },
  { key: 'tested', label: 'Tested claims (for example dermatologically tested)' },
  { key: 'other', label: 'Other claims' },
] as const;

export type ClaimCategory = (typeof CLAIM_CATEGORIES)[number]['key'];

const KEYS = new Set<string>(CLAIM_CATEGORIES.map((c) => c.key));
export const CLAIM_LABEL: Record<string, string> = Object.fromEntries(CLAIM_CATEGORIES.map((c) => [c.key, c.label]));

/** Parses the stored value: known keys only, de-duplicated, in the fixed list order. */
export function parseClaimCategories(value: unknown): ClaimCategory[] {
  if (typeof value !== 'string' || !value) return [];
  const chosen = new Set(
    value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => KEYS.has(s)),
  );
  return CLAIM_CATEGORIES.filter((c) => chosen.has(c.key)).map((c) => c.key);
}

export function serialiseClaimCategories(keys: readonly string[]): string {
  return parseClaimCategories(keys.join(',')).join(',');
}

/** True when every entry is a known key (used to validate step 6 input). */
export function isValidClaimCategories(value: string): boolean {
  return value === '' || value.split(',').every((s) => KEYS.has(s.trim()));
}
