import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import clientKeys from './client-keys.json';
import { COUNTRY_COOKIE, LOCALE_COOKIE, type Locale } from './locales';
import { resolveLanguage } from './resolve';
import { createT, type Messages } from './translate';

/** The visitor's saved choice, otherwise what their browser asks for, otherwise English. */
export const getLanguageSelection = cache(async () => {
  const [jar, head] = await Promise.all([cookies(), headers()]);
  return resolveLanguage({
    savedLocale: jar.get(LOCALE_COOKIE)?.value,
    savedCountry: jar.get(COUNTRY_COOKIE)?.value,
    acceptLanguage: head.get('accept-language'),
    ipCountry: head.get('x-vercel-ip-country'),
  });
});

export const getLocale = async (): Promise<Locale> => (await getLanguageSelection()).locale;

const load = cache(async (locale: Locale): Promise<Messages> => {
  if (locale === 'en') return {};
  return (await import(`./messages/${locale}.json`)).default as Messages;
});

/** Translation function for server components and actions. */
export const getT = cache(async () => {
  const locale = await getLocale();
  return createT(locale, await load(locale));
});

/**
 * The messages sent to the browser: only the strings client components use (client-keys.json, from
 * scripts/i18n-extract.mjs). In development all are sent, so a new string works before the script
 * has run again.
 */
export async function clientMessages(locale: Locale): Promise<Messages> {
  const all = await load(locale);
  if (process.env.NODE_ENV === 'development') return all;
  return Object.fromEntries(clientKeys.filter((k) => Object.hasOwn(all, k)).map((k) => [k, all[k]]));
}
