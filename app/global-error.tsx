'use client';

import Link from 'next/link';
import { useEffect } from 'react';

/**
 * Last-resort error page, used when the root layout itself fails. It replaces the whole document,
 * so it carries its own minimal styling (no app CSS or fonts are guaranteed to load). Only the
 * error digest is shown or logged.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('root error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <html lang="en-GB">
      <body style={{ margin: 0, background: '#f6f1ef', color: '#2e2330', fontFamily: 'Georgia, serif' }}>
        <main id="main-content" style={{ maxWidth: '36rem', margin: '0 auto', padding: '6rem 1.5rem' }}>
          <h1 style={{ color: '#3a2639', fontWeight: 500 }}>Something went wrong</h1>
          <p style={{ fontFamily: 'system-ui, sans-serif', color: '#6b5b68', lineHeight: 1.6 }}>
            PIF Studio could not load. Nothing you saved has been lost. Please try again.
          </p>
          {error.digest && (
            <p style={{ fontFamily: 'system-ui, sans-serif', color: '#6b5b68', fontSize: '0.875rem' }}>
              Reference: <code>{error.digest}</code>
            </p>
          )}
          <p style={{ display: 'flex', gap: '0.75rem', fontFamily: 'system-ui, sans-serif' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                background: '#593a59',
                color: '#fff',
                border: 0,
                borderRadius: '0.375rem',
                padding: '0.5rem 1rem',
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
            <Link href="/" style={{ color: '#593a59', padding: '0.5rem 0' }}>
              Home page
            </Link>
          </p>
        </main>
      </body>
    </html>
  );
}
