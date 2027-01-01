import type { Translate } from './translate';

/**
 * Interface texts that live in files the O-T6 pin keeps byte-identical (tests/unit/o1-static.test.ts),
 * listed here so the extraction script finds them. tests/unit/i18n.test.ts checks them.
 */
export const PINNED_STRINGS: string[] = [
  /* i18n */
  'Monthly (legacy)',
  'Annual (legacy)',
  'Subscription',
];

/** A plan's name in the interface language: the names themselves (Starter, Business…) are the same in every language. */
export const planText = (t: Translate, label: string) => (PINNED_STRINGS.includes(label) ? t(label) : label);
