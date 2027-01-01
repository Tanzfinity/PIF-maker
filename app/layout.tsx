import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Hanken_Grotesk, Manrope } from 'next/font/google';
import { I18nProvider } from '@/lib/i18n/client';
import { htmlLang } from '@/lib/i18n/locales';
import { COUNTRY_OPTIONS, LANGUAGE_OPTIONS } from '@/lib/i18n/names';
import { clientMessages, getLanguageSelection, getT } from '@/lib/i18n/server';
import './globals.css';

// Hanken Grotesk for everything; Manrope only for Greek and Cyrillic, which Hanken Grotesk does not
// cover (docs/design/visual-identity.md). Self-hosted by next/font at build.
const hanken = Hanken_Grotesk({ variable: '--font-hanken', subsets: ['latin', 'latin-ext'], display: 'swap' });
const manrope = Manrope({
  variable: '--font-manrope',
  subsets: ['greek', 'cyrillic'],
  display: 'swap',
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return {
    title: { default: 'PIF Studio', template: '%s · PIF Studio' },
    description: t('Prepare and organise cosmetic Product Information File documentation for GB, NI and EU.'),
    // D81: no page may be indexed before public launch. A page that sets its own robots replaces this.
    robots: { index: false, follow: false },
  };
}

/**
 * Every page is rendered per request (decision D49): Next.js adds the request's CSP nonce only to
 * HTML rendered for that request, so no page may be served from a build-time or prerendered shell.
 * Cache Components / partial prerendering are therefore off (next.config.ts). Measured in the
 * Milestone 6 Stage 1 follow-up report.
 */
export default async function RootLayout({ children }: LayoutProps<'/'>) {
  await connection();
  const [{ locale, ...selection }, t] = await Promise.all([getLanguageSelection(), getT()]);
  return (
    <html lang={htmlLang(locale)} className={`${hanken.variable} ${manrope.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        {/* Every layout gives its main region id="main-content". */}
        <a
          href="#main-content"
          className="sr-only z-50 rounded-md bg-plum-700 px-4 py-2 text-sm text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          {t('Skip to main content')}
        </a>
        <I18nProvider
          locale={locale}
          messages={await clientMessages(locale)}
          choice={{ ...selection, countries: COUNTRY_OPTIONS, languages: LANGUAGE_OPTIONS }}
        >
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
