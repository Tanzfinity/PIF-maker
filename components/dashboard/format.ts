import { intlLocale, type Locale } from '@/lib/i18n/locales';

/** Dates (UK time) and GBP amounts in the reader's interface language. */
export const formatDate = (locale: Locale, iso: string, dateStyle: 'medium' | 'long' = 'medium') =>
  new Intl.DateTimeFormat(intlLocale(locale), { dateStyle, timeZone: 'Europe/London' }).format(new Date(iso));

export const formatDateTime = (locale: Locale, iso: string) =>
  new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/London',
  }).format(new Date(iso));

export const formatMoney = (locale: Locale, amountMinor: number) =>
  new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency: 'GBP' }).format(amountMinor / 100);
