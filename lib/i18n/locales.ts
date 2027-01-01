/**
 * Interface languages: English and the 24 official EU languages' codes (English is one of them).
 * Only the interface is translated. Customer data and generated PIF documents are never translated.
 */
export const LOCALES = [
  'en',
  'bg',
  'cs',
  'da',
  'de',
  'el',
  'es',
  'et',
  'fi',
  'fr',
  'ga',
  'hr',
  'hu',
  'it',
  'lt',
  'lv',
  'mt',
  'nl',
  'pl',
  'pt',
  'ro',
  'sk',
  'sl',
  'sv',
] as const;
export type Locale = (typeof LOCALES)[number];

export const LOCALE_COOKIE = 'pif_locale';
export const COUNTRY_COOKIE = 'pif_country';

export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

/** The page's lang attribute; the English text is British English. */
export const htmlLang = (l: Locale) => (l === 'en' ? 'en-GB' : l);

/**
 * Intl locale for dates and numbers. Chromium has no Irish or Maltese formats and would use the
 * browser's own language instead, so these two name an English fallback with the same number format.
 * Written dates can then differ between server and browser: format those in server components.
 */
export const intlLocale = (l: Locale): string | string[] =>
  l === 'ga' ? ['ga', 'en-GB'] : l === 'mt' ? ['mt', 'en-GB'] : l === 'pt' ? 'pt-PT' : htmlLang(l);
