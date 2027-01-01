/**
 * Country and language names in their own language ("Deutschland", "Ελληνικά"). Used on the server
 * only: browsers ship fewer Intl languages (Irish and Maltese are often missing), so names made in
 * the browser could differ from the page the server sent.
 */
import { COUNTRIES, languagesOf, type Country } from './countries';
import { intlLocale, LOCALES, type Locale } from './locales';

export type LanguageOption = { code: Locale; name: string };
export type CountryOption = { code: Country; name: string; languages: readonly Locale[] };

const own = (locale: Locale, type: 'language' | 'region', code: string) => {
  const name = new Intl.DisplayNames(intlLocale(locale), { type }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
};

/** A country with several languages shows each different name: "België / Belgique / Belgien". */
const countryName = (c: Country) => [...new Set(languagesOf(c).map((l) => own(l, 'region', c)))].join(' / ');

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en');

export const LANGUAGE_OPTIONS: LanguageOption[] = LOCALES.map((code) => ({
  code,
  name: own(code, 'language', code),
})).sort(byName);

export const COUNTRY_OPTIONS: CountryOption[] = COUNTRIES.map((code) => ({
  code,
  name: countryName(code),
  languages: languagesOf(code),
})).sort(byName);
