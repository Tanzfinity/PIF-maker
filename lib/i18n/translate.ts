/**
 * Small translation core (no dependency). The key is the English source text, so the code stays
 * readable and a missing translation falls back to English.
 *
 *   t('Create PIF')
 *   t('Updated {date}', { date })
 *   t.n(count, '{count} item', '{count} items')     // plural; catalogue value is keyed by plural category
 */
import { intlLocale, type Locale } from './locales';

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
/** English source → translation. Plural entries use the English "other" text as the key. */
export type Messages = Record<string, string | PluralForms>;
export type Vars = Record<string, string | number>;
export type Translate = {
  (source: string, vars?: Vars): string;
  n(count: number, one: string, other: string, vars?: Vars): string;
  locale: Locale;
};

const fill = (text: string, vars?: Vars) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? String(vars[k]) : m)) : text;

export function createT(locale: Locale, messages: Messages): Translate {
  const get = (key: string) => (Object.hasOwn(messages, key) ? messages[key] : undefined);
  const t = (source: string, vars?: Vars) => {
    const m = get(source);
    return fill(typeof m === 'string' ? m : (m?.other ?? source), vars);
  };
  const plural = new Intl.PluralRules(intlLocale(locale));
  const number = new Intl.NumberFormat(intlLocale(locale));
  const n = (count: number, one: string, other: string, vars?: Vars) => {
    const all = { count: number.format(count), ...vars };
    const m = get(other);
    if (m === undefined) return fill(count === 1 ? one : other, all);
    return fill(typeof m === 'string' ? m : (m[plural.select(count)] ?? m.other), all);
  };
  return Object.assign(t, { n, locale });
}
