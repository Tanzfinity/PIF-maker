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

/** Intl locale for dates and numbers; British English stays the default format. */
export const intlLocale = (l: Locale) => (l === 'en' ? 'en-GB' : l);
