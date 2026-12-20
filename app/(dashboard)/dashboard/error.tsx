'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { buttonClass } from '@/components/ui/form';

/**
 * Error inside the dashboard: the navigation stays usable. Only the digest is shown or logged.
 */
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('dashboard error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <div className="flex max-w-xl flex-col gap-5">
      <h1 className="text-3xl">This page could not be loaded</h1>
      <p className="text-muted">
        Nothing you saved has been lost. Try again, or go back to the overview. If you belong to several organisations,
        check that the right one is selected.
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
          Back to the overview
        </Link>
      </div>
    </div>
  );
}
