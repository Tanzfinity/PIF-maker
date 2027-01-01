'use client';

import { useEffect } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import { Button } from '@/components/ui/form';
import { Logo } from '@/components/ui/logo';
import { useT } from '@/lib/i18n/client';

/**
 * Error page for any route segment without its own. Shows a calm, customer-friendly message and
 * recovery actions. Only the error digest (an opaque identifier that our server logs can be
 * searched by) is shown or logged: never the message, stack, path, document or personal data.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  useEffect(() => {
    console.error('page error', error.digest ?? 'no-digest');
  }, [error.digest]);
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 px-5 py-20">
      <Logo className="mb-6 h-11 w-auto self-start" />
      <h1 className="text-[2rem] leading-tight sm:text-4xl">{t('Something went wrong')}</h1>
      <p className="text-muted">
        {t(
          'We could not show this page. Nothing you saved has been lost. Please try again; if the problem continues, sign in again or come back a little later.',
        )}
      </p>
      {error.digest && (
        <p className="text-sm text-muted">
          {t('Reference:')} <code className="rounded bg-plum-50 px-1.5 py-0.5 text-ink">{error.digest}</code>
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="button" onClick={() => reset()}>
          {t('Try again')}
        </Button>
        <ButtonLink href="/dashboard" variant="secondary">
          {t('Go to the dashboard')}
        </ButtonLink>
        <ButtonLink href="/" variant="ghost">
          {t('Home page')}
        </ButtonLink>
      </div>
    </main>
  );
}
