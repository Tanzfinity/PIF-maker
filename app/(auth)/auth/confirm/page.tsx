/**
 * E-mail link landing page (closure finding N1, decision D50). Opening the link shows this page and
 * changes nothing: the token is not verified and nobody is signed in or out. Mail scanners that
 * follow links therefore cannot use them up, and a link sent by someone else cannot silently sign a
 * person in to another account (login CSRF): the person must press the button, after reading which
 * account they are currently signed in to and what the button does.
 */
import { Suspense } from 'react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isOtpType, safeNext } from '@/lib/auth/redirect';
import { getUser } from '@/lib/auth/session';
import { AuthHeading } from '@/components/forms/auth-form';
import { Button } from '@/components/ui/form';
import { getT } from '@/lib/i18n/server';
import { confirmLink } from './actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Confirm'), referrer: 'no-referrer', robots: { index: false, follow: false } };
}

const TOKEN_HASH = /^[A-Za-z0-9_-]{8,128}$/;

async function ConfirmForm({ searchParams }: { searchParams: PageProps<'/auth/confirm'>['searchParams'] }) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');
  const tokenHash = one(params.token_hash);
  const type = one(params.type);
  if (!TOKEN_HASH.test(tokenHash) || !isOtpType(type)) {
    redirect(type === 'recovery' ? '/forgot-password?error=link' : '/sign-in?error=link');
  }
  const recovery = type === 'recovery';
  const next = safeNext(one(params.next), recovery ? '/reset-password' : '/dashboard');
  const current = await getUser();
  const t = await getT();

  return (
    <>
      <AuthHeading title={recovery ? t('Reset your password') : t('Confirm your email address')} />
      <p className="text-muted" data-testid="confirm-explanation">
        {recovery
          ? t('Continue to choose a new password for the account this link was sent to.')
          : t('Confirm the email address of the account this link was sent to and sign in to it.')}{' '}
        {t('Only continue if you asked for this email yourself. If you did not, close this page: nothing has changed.')}
      </p>
      {current && (
        <p role="alert" data-testid="confirm-signed-in-warning" className="text-red-800">
          {t(
            'You are signed in as {email}. Continuing signs you out of that account and into the account this link was sent to.',
            { email: current.email ?? '' },
          )}
        </p>
      )}
      <form action={confirmLink} className="flex flex-col gap-4">
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="next" value={next} />
        <Button>{recovery ? t('Continue to reset password') : t('Confirm and sign in')}</Button>
      </form>
    </>
  );
}

export default async function ConfirmPage({ searchParams }: PageProps<'/auth/confirm'>) {
  const t = await getT();
  return (
    <Suspense fallback={<p className="text-muted">{t('Loading…')}</p>}>
      <ConfirmForm searchParams={searchParams} />
    </Suspense>
  );
}
