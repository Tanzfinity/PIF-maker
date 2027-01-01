/**
 * The 27 EU member states and the United Kingdom, each with its official languages that are also
 * among the 24 official EU languages (lib/i18n/locales.ts), in the order the switcher offers them.
 *
 * Not listed, because they are not EU official languages: Luxembourgish (Luxembourg) and Turkish
 * (Cyprus). Regional languages and languages official only in part of a country (for example German
 * in South Tyrol) are not listed either; every language can be chosen for every country.
 *
 * Sources (consulted through search results on 2027-01-01; the pages could not be opened from the
 * build environment, so check them again in the native review, docs/architecture/i18n.md):
 * - https://european-union.europa.eu/principles-countries-history/eu-countries_en (country profiles)
 * - https://translation.ec.europa.eu/languages-eu-why-multilingualism-matters/linguistic-diversity-eu_en
 * - https://curia.europa.eu/site/jcms/p1_1000003738/en/the-official-languages-of-the-european-union-and-the-official-languages-of-the-member-states
 */
import type { Locale } from './locales';

export const COUNTRY_LANGUAGES = {
  AT: ['de'],
  BE: ['nl', 'fr', 'de'],
  BG: ['bg'],
  CY: ['el'],
  CZ: ['cs'],
  DE: ['de'],
  DK: ['da'],
  EE: ['et'],
  ES: ['es'],
  FI: ['fi', 'sv'],
  FR: ['fr'],
  GB: ['en'],
  GR: ['el'],
  HR: ['hr'],
  HU: ['hu'],
  IE: ['en', 'ga'],
  IT: ['it'],
  LT: ['lt'],
  LU: ['fr', 'de'],
  LV: ['lv'],
  MT: ['mt', 'en'],
  NL: ['nl'],
  PL: ['pl'],
  PT: ['pt'],
  RO: ['ro'],
  SE: ['sv'],
  SI: ['sl'],
  SK: ['sk'],
} as const satisfies Record<string, readonly [Locale, ...Locale[]]>;

export type Country = keyof typeof COUNTRY_LANGUAGES;
export const COUNTRIES = Object.keys(COUNTRY_LANGUAGES) as Country[];

export const isCountry = (v: unknown): v is Country => typeof v === 'string' && Object.hasOwn(COUNTRY_LANGUAGES, v);

export const languagesOf = (country: Country): readonly Locale[] => COUNTRY_LANGUAGES[country];
