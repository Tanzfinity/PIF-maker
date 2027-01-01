/**
 * Which language and country to use (docs/architecture/i18n.md §2). Pure. Cookies and headers are
 * untrusted: every value is matched against the fixed lists, and nothing else is ever returned.
 */
import { isCountry, languagesOf, type Country } from './countries';
import { isLocale, type Locale } from './locales';

const MAX_HEADER = 1000;

/** The supported languages of an Accept-Language header, most wanted first. Regions are ignored. */
export function acceptedLocales(header: string | null | undefined): Locale[] {
  const ranked = (header ?? '')
    .slice(0, MAX_HEADER)
    .split(',')
    .flatMap((part) => {
      const [tag, ...params] = part.split(';').map((s) => s.trim().toLowerCase());
      const q = params.find((p) => p.startsWith('q='))?.slice(2) ?? '1';
      const locale = tag.split('-')[0];
      // RFC 9110: 0 to 1 with up to three decimals; 0 means "not acceptable".
      if (!isLocale(locale) || !/^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(q) || Number(q) === 0) return [];
      return [{ locale, q: Number(q) }];
    })
    .sort((a, b) => b.q - a.q); // stable: equal values keep the header's order
  return [...new Set(ranked.map((r) => r.locale))];
}

export type LanguageSelection = {
  locale: Locale;
  /** The country the visitor chose and saved. */
  country: Country | null;
  /** From the hosting header, only to preselect the switcher. Never stored. */
  suggestedCountry: Country | null;
};

export function resolveLanguage(input: {
  savedLocale?: string | null;
  savedCountry?: string | null;
  acceptLanguage?: string | null;
  ipCountry?: string | null;
}): LanguageSelection {
  const country = isCountry(input.savedCountry) ? input.savedCountry : null;
  const suggestedCountry = !country && isCountry(input.ipCountry) ? input.ipCountry : null;
  if (isLocale(input.savedLocale)) return { locale: input.savedLocale, country, suggestedCountry };

  const accepted = acceptedLocales(input.acceptLanguage);
  const near = country ?? suggestedCountry;
  const local = near ? accepted.find((l) => languagesOf(near).includes(l)) : undefined;
  return { locale: local ?? accepted[0] ?? 'en', country, suggestedCountry };
}
