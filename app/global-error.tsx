'use client';

import Link from 'next/link';
import { useEffect } from 'react';

/**
 * Last-resort error page, used when the root layout itself fails. It replaces the whole document,
 * so it carries its own minimal styling (no app CSS or fonts are guaranteed to load) and is always in
 * English (the translations come from the root layout). Only the error digest is shown or logged.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('root error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <html lang="en-GB">
      <body style={{ margin: 0, background: '#faf9fb', color: '#3a2e3d', fontFamily: 'system-ui, sans-serif' }}>
        <main id="main-content" style={{ maxWidth: '36rem', margin: '0 auto', padding: '6rem 1.5rem' }}>
          <h1 style={{ color: '#2a1b2c', fontWeight: 650, letterSpacing: '-0.02em' }}>Something went wrong</h1>
          <p style={{ color: '#6a5f6e', lineHeight: 1.6 }}>
            PIF Studio could not load. Nothing you saved has been lost. Please try again.
          </p>
          {error.digest && (
            <p style={{ color: '#6a5f6e', fontSize: '0.875rem' }}>
              Reference: <code>{error.digest}</code>
            </p>
          )}
          <p style={{ display: 'flex', gap: '0.75rem' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                background: '#593a59',
                color: '#fff',
                border: 0,
                borderRadius: '0.625rem',
                padding: '0.625rem 1.125rem',
                font: 'inherit',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
            <Link href="/" style={{ color: '#593a59', padding: '0.625rem 0' }}>
              Home page
            </Link>
          </p>
        </main>
      </body>
    </html>
  );
}
