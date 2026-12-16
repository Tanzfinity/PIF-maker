import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] });
const geistMono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] });

export const metadata: Metadata = {
  title: { default: 'PIF Studio', template: '%s · PIF Studio' },
  description: 'Prepare and organise cosmetic Product Information File documentation for GB, NI and EU.',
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
    <html lang="en-GB" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">{children}</body>
    </html>
  );
}
