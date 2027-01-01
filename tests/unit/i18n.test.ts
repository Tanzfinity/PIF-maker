import { planText } from '@/lib/i18n/pinned-strings';
import { planLabel, PRODUCT_KEYS } from '@/lib/payments/pricing';
import { describe, expect, it } from 'vitest';
import { COUNTRIES, COUNTRY_LANGUAGES, isCountry, languagesOf } from '@/lib/i18n/countries';
import { htmlLang, intlLocale, isLocale, LOCALES } from '@/lib/i18n/locales';
import { COUNTRY_OPTIONS, LANGUAGE_OPTIONS } from '@/lib/i18n/names';
import { acceptedLocales, resolveLanguage } from '@/lib/i18n/resolve';
import { createT } from '@/lib/i18n/translate';

describe('translate', () => {
  it('uses the English source when there is no translation, and fills placeholders', () => {
    const t = createT('de', { Save: 'Speichern', 'Updated {date}': 'Geändert am {date}' });
    expect(t('Save')).toBe('Speichern');
    expect(t('Cancel')).toBe('Cancel');
    expect(t('Updated {date}', { date: '$& 1' })).toBe('Geändert am $& 1');
    expect(t('Updated {date}')).toBe('Geändert am {date}');
    expect(t('{a}', { a: '{b}', b: 'x' })).toBe('{b}'); // values are not filled again
  });

  it('never returns inherited object properties', () => {
    const t = createT('de', {});
    expect(t('constructor')).toBe('constructor');
    expect(t('{toString}', {})).toBe('{toString}');
  });

  it('chooses the plural form of the language and formats the count', () => {
    const files = { one: '{count} plik', few: '{count} pliki', many: '{count} plików', other: '{count} pliku' };
    const pl = createT('pl', { '{count} files': files });
    const say = (n: number) => pl.n(n, '{count} file', '{count} files');
    expect([1, 2, 5, 22].map(say)).toEqual(['1 plik', '2 pliki', '5 plików', '22 pliki']);

    const en = createT('en', {});
    expect([0, 1, 1200].map((n) => en.n(n, '{count} file', '{count} files'))).toEqual([
      '0 files',
      '1 file',
      '1,200 files',
    ]);
  });
});

describe('countries', () => {
  it('has the 27 EU member states and the United Kingdom', () => {
    expect([...COUNTRIES].sort().join(' ')).toBe(
      'AT BE BG CY CZ DE DK EE ES FI FR GB GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK',
    );
  });

  it('gives every country supported languages, and every language a country', () => {
    const used = COUNTRIES.flatMap((c) => [...languagesOf(c)]);
    expect(used.every(isLocale)).toBe(true);
    expect([...new Set(used)].sort()).toEqual([...LOCALES].sort());
    expect(LOCALES).toHaveLength(24);
  });

  it('lists the countries with more than one official EU language', () => {
    const several = Object.entries(COUNTRY_LANGUAGES).filter(([, l]) => l.length > 1);
    expect(Object.fromEntries(several)).toEqual({
      BE: ['nl', 'fr', 'de'],
      FI: ['fi', 'sv'],
      IE: ['en', 'ga'],
      LU: ['fr', 'de'],
      MT: ['mt', 'en'],
    });
  });

  it('names countries and languages in their own language', () => {
    const country = Object.fromEntries(COUNTRY_OPTIONS.map((c) => [c.code, c.name]));
    expect(country).toMatchObject({ DE: 'Deutschland', GR: 'Ελλάδα', BE: 'België / Belgique / Belgien', MT: 'Malta' });
    const language = Object.fromEntries(LANGUAGE_OPTIONS.map((l) => [l.code, l.name]));
    expect(language).toMatchObject({ en: 'English', fr: 'Français', ga: 'Gaeilge', mt: 'Malti', bg: 'Български' });
    expect(new Set(Object.values(language)).size).toBe(24);
  });

  it('rejects anything that is not a listed code', () => {
    for (const v of ['de', 'XX', 'constructor', '', null, undefined, ['DE']]) expect(isCountry(v)).toBe(false);
  });
});

describe('Accept-Language', () => {
  it('orders by q-value, then by position, and ignores regions', () => {
    expect(acceptedLocales('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.95, *;q=0.5')).toEqual(['fr', 'de', 'en']);
    expect(acceptedLocales('sv ; q=0.5 , FI;Q=0.5')).toEqual(['sv', 'fi']);
  });

  it('drops unsupported languages, q=0 and malformed values', () => {
    expect(acceptedLocales('nb, ja;q=0.9, pl;q=0.1')).toEqual(['pl']);
    expect(acceptedLocales('de;q=0, fr;q=2, it;q=x, es;q=-1, pt;q=0.1234')).toEqual([]);
    for (const v of [null, undefined, '', ',,;;', '<script>', '../de', 'x'.repeat(100_000)])
      expect(acceptedLocales(v)).toEqual([]);
  });
});

describe('first language', () => {
  const none = { country: null, suggestedCountry: null };

  it('always keeps a saved choice', () => {
    expect(resolveLanguage({ savedLocale: 'pl', savedCountry: 'PL', acceptLanguage: 'de', ipCountry: 'DE' })).toEqual({
      locale: 'pl',
      country: 'PL',
      suggestedCountry: null,
    });
    expect(resolveLanguage({ savedLocale: 'en', acceptLanguage: 'de', ipCountry: 'DE' })).toEqual({
      locale: 'en',
      country: null,
      suggestedCountry: 'DE',
    });
  });

  it('follows the browser, otherwise English', () => {
    expect(resolveLanguage({ acceptLanguage: 'ja, it;q=0.8' })).toEqual({ locale: 'it', ...none });
    expect(resolveLanguage({ acceptLanguage: 'ja' })).toEqual({ locale: 'en', ...none });
    expect(resolveLanguage({})).toEqual({ locale: 'en', ...none });
  });

  it('prefers a browser language that is official in the country', () => {
    const acceptLanguage = 'en, fr;q=0.8, nl;q=0.7';
    expect(resolveLanguage({ acceptLanguage, ipCountry: 'BE' })).toEqual({
      locale: 'fr',
      country: null,
      suggestedCountry: 'BE',
    });
    expect(resolveLanguage({ acceptLanguage, ipCountry: 'PL' }).locale).toBe('en');
    // The country alone never chooses a language the browser did not ask for.
    expect(resolveLanguage({ ipCountry: 'PL' }).locale).toBe('en');
  });

  it('ignores cookies and headers that are not listed values', () => {
    expect(
      resolveLanguage({ savedLocale: '../../etc', savedCountry: 'toString', acceptLanguage: 'de', ipCountry: 'US' }),
    ).toEqual({ locale: 'de', ...none });
  });
});

it('uses British English for the html language and dates', () => {
  expect([htmlLang('en'), htmlLang('el'), htmlLang('ga')]).toEqual(['en-GB', 'el', 'ga']);
  expect([intlLocale('en'), intlLocale('el')]).toEqual(['en-GB', 'el']);
});

it('formats numbers the same in Irish and Maltese when the browser only has the English fallback', () => {
  for (const locale of ['ga', 'mt'] as const)
    for (const options of [{}, { style: 'currency', currency: 'GBP' }] as const)
      expect(new Intl.NumberFormat(intlLocale(locale), options).format(1234.5)).toBe(
        new Intl.NumberFormat('en-GB', options).format(1234.5),
      );
});

describe('texts in pinned files', () => {
  it('lists the plan texts to translate, and keeps the plan names as they are', () => {
    const t = Object.assign((x: string) => `[${x}]`, { n: () => '', locale: 'de' as const });
    expect(
      PRODUCT_KEYS.filter((k) => k.startsWith('plan_'))
        .map((k) => planText(t, planLabel(k)))
        .sort(),
    ).toEqual(['Basic', 'Business', 'Professional', 'Starter', '[Annual (legacy)]', '[Monthly (legacy)]']);
    expect(planText(t, planLabel(null))).toBe('[Subscription]');
  });
});
