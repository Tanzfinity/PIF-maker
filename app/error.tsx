'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { buttonClass } from '@/components/ui/form';

/**
 * Error page for any route segment without its own. Shows a calm, customer-friendly message and
 * recovery actions. Only the error digest (an opaque identifier that our server logs can be
 * searched by) is shown or logged: never the message, stack, path, document or personal data.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('page error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 px-6 py-24">
      <p className="font-semibold tracking-tight text-xl text-plum-700">PIF Studio</p>
      <h1 className="text-3xl sm:text-4xl">Something went wrong</h1>
      <p className="text-muted">
        We could not show this page. Nothing you saved has been lost. Please try again; if the problem continues, sign
        in again or come back a little later.
      </p>
      {error.digest && (
        <p className="text-sm text-muted">
          Reference: <code className="rounded bg-plum-50 px-1.5 py-0.5 text-ink">{error.digest}</code>
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => reset()} className={buttonClass('primary')}>
          Try again
        </button>
        <Link href="/dashboard" className={buttonClass('secondary')}>
          Go to the dashboard
        </Link>
        <Link href="/" className={buttonClass('ghost')}>
          Home page
        </Link>
      </div>
    </main>
  );
}
