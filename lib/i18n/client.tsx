'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Locale } from './locales';
import type { CountryOption, LanguageOption } from './names';
import type { LanguageSelection } from './resolve';
import { createT, type Messages } from './translate';

/** What the language switcher needs; the names come from the server (lib/i18n/names.ts). */
export type LanguageChoice = Omit<LanguageSelection, 'locale'> & {
  countries: CountryOption[];
  languages: LanguageOption[];
};

const I18nContext = createContext(createT('en', {}));
const ChoiceContext = createContext<LanguageChoice | null>(null);

/** Mounted once in the root layout with the messages client components need. */
export function I18nProvider({
  locale,
  messages,
  choice,
  children,
}: {
  locale: Locale;
  messages: Messages;
  choice: LanguageChoice;
  children: ReactNode;
}) {
  const t = useMemo(() => createT(locale, messages), [locale, messages]);
  return (
    <I18nContext value={t}>
      <ChoiceContext value={choice}>{children}</ChoiceContext>
    </I18nContext>
  );
}

/** Translation function for client components. Server components use getT() from ./server. */
export const useT = () => useContext(I18nContext);

export const useLanguageChoice = () => useContext(ChoiceContext);
