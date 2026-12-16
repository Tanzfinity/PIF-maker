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
import { confirmLink } from './actions';

export const metadata: Metadata = {
  title: 'Confirm',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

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

  return (
    <>
      <h1 className="text-2xl font-semibold">{recovery ? 'Reset your password' : 'Confirm your email address'}</h1>
      <p className="text-sm text-ink/70" data-testid="confirm-explanation">
        {recovery
          ? 'Continue to choose a new password for the account this link was sent to.'
          : 'Confirm the email address of the account this link was sent to and sign in to it.'}{' '}
        Only continue if you asked for this email yourself. If you did not, close this page: nothing has changed.
      </p>
      {current && (
        <p role="alert" data-testid="confirm-signed-in-warning" className="text-sm text-red-700">
          You are signed in as {current.email}. Continuing signs you out of that account and into the account this link
          was sent to.
        </p>
      )}
      <form action={confirmLink} className="flex flex-col gap-4">
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="next" value={next} />
        <button type="submit" className="rounded-md bg-ink px-4 py-2 text-paper hover:bg-ink/90">
          {recovery ? 'Continue to reset password' : 'Confirm and sign in'}
        </button>
      </form>
    </>
  );
}

export default function ConfirmPage({ searchParams }: PageProps<'/auth/confirm'>) {
  return (
    <Suspense fallback={<p className="text-sm text-ink/60">Loading…</p>}>
      <ConfirmForm searchParams={searchParams} />
    </Suspense>
  );
}
