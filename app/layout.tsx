import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Inter, Playfair_Display } from 'next/font/google';
import './globals.css';

// Editorial Luxury typography (docs/design/visual-identity.md): Inter for the interface and body
// text, Playfair Display for page titles and section headings. Self-hosted by next/font at build.
const inter = Inter({ variable: '--font-inter', subsets: ['latin', 'latin-ext'], display: 'swap' });
const playfair = Playfair_Display({
  variable: '--font-playfair',
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600'],
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'PIF Studio', template: '%s · PIF Studio' },
  description: 'Prepare and organise cosmetic Product Information File documentation for GB, NI and EU.',
  // D81: no page may be indexed before public launch. A page that sets its own robots replaces this.
  robots: { index: false, follow: false },
};

/**
 * Every page is rendered per request (decision D49): Next.js adds the request's CSP nonce only to
 * HTML rendered for that request, so no page may be served from a build-time or prerendered shell.
 * Cache Components / partial prerendering are therefore off (next.config.ts). Measured in the
 * Milestone 6 Stage 1 follow-up report.
 */
export default async function RootLayout({ children }: LayoutProps<'/'>) {
  await connection();
  return (
    <html lang="en-GB" className={`${inter.variable} ${playfair.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        {/* Every layout gives its main region id="main-content". */}
        <a
          href="#main-content"
          className="sr-only z-50 rounded-md bg-plum-700 px-4 py-2 text-sm text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
