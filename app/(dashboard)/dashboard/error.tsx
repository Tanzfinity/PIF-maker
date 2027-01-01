'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { buttonClass, PageTitle } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';

/**
 * Error inside the dashboard: the navigation stays usable. Only the digest is shown or logged.
 */
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  useEffect(() => {
    console.error('dashboard error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageTitle>{t('This page could not be loaded')}</PageTitle>
      <p className="max-w-[70ch] text-muted">
        {t(
          'Nothing you saved has been lost. Try again, or go back to the dashboard. If you belong to several organisations, check that the right one is selected.',
        )}
      </p>
      {error.digest && <p className="text-sm text-muted">{t('Reference: {code}', { code: error.digest })}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => reset()} className={buttonClass('primary')}>
          {t('Try again')}
        </button>
        <Link href="/dashboard" className={buttonClass('secondary')}>
          {t('Back to the dashboard')}
        </Link>
      </div>
    </div>
  );
}
