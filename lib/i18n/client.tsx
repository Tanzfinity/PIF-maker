'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Locale } from './locales';
import { createT, type Messages } from './translate';

const I18nContext = createContext(createT('en', {}));

/** Mounted once in the root layout with the messages client components need. */
export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Messages;
  children: ReactNode;
}) {
  const t = useMemo(() => createT(locale, messages), [locale, messages]);
  return <I18nContext value={t}>{children}</I18nContext>;
}

/** Translation function for client components. Server components use getT() from ./server. */
export const useT = () => useContext(I18nContext);
