'use server';

import { cookies } from 'next/headers';
import { isCountry } from '@/lib/i18n/countries';
import { COUNTRY_COOKIE, isLocale, LOCALE_COOKIE } from '@/lib/i18n/locales';

const COOKIE = {
  // Not a secret and never used for access; HttpOnly is not needed.
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV !== 'development',
  path: '/',
  maxAge: 365 * 24 * 60 * 60,
};

/**
 * Saves the visitor's language and country on this device (no sign-in needed). Only listed values are
 * stored; anything else changes nothing. Setting a cookie here makes Next.js send the current page
 * again in the new language, while the browser keeps what was typed.
 */
export async function saveLanguage(form: FormData): Promise<void> {
  const locale = form.get('locale');
  const country = form.get('country');
  if (!isLocale(locale) || (country !== '' && !isCountry(country))) return;

  const jar = await cookies();
  jar.set(LOCALE_COOKIE, locale, COOKIE);
  // A country that was only suggested from the IP address and not changed is not the visitor's
  // choice, so it is not stored.
  if (country === '') jar.delete(COUNTRY_COOKIE);
  else if (country !== form.get('suggestedCountry')) jar.set(COUNTRY_COOKIE, country, COOKIE);
}
