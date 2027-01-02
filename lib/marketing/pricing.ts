/**
 * How the public pages write a price. The plans themselves are lib/plans/catalogue.ts; whether one can
 * be bought is decided by the server and the database, not here.
 */
import { intlLocale, type Locale } from '@/lib/i18n/locales';

/** A GBP amount written the way the visitor's language writes it: 700 -> "£7" or "7 £", 645 -> "£6.45". */
export const formatPrice = (amountMinor: number, locale: Locale) =>
  new Intl.NumberFormat(intlLocale(locale), {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
  }).format(amountMinor / 100);
