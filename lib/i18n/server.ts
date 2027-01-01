import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { isLocale, LOCALE_COOKIE, type Locale } from './locales';
import { createT, type Messages } from './translate';

/** The visitor's interface language: their saved choice, otherwise English. */
export const getLocale = cache(async (): Promise<Locale> => {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(saved) ? saved : 'en';
});

const load = cache(async (locale: Locale): Promise<Messages> => {
  if (locale === 'en') return {};
  return (await import(`./messages/${locale}.json`)).default as Messages;
});

/** Translation function for server components and actions. */
export const getT = cache(async () => {
  const locale = await getLocale();
  return createT(locale, await load(locale));
});

/** The messages sent to the browser for client components. */
export const clientMessages = (locale: Locale) => load(locale);
