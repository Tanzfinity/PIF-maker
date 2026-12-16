import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { getUser } from '@/lib/auth/session';
import { inRecoverySession } from '@/lib/auth/password-change';
import { userClient } from '@/lib/database/server';
import { updatePassword } from '../actions';

export const metadata: Metadata = { title: 'Choose a new password', referrer: 'no-referrer' };

/**
 * Reached through /auth/confirm (type=recovery), or by a signed-in user changing their password.
 * Closure finding N2: only a recovery session from the last 15 minutes may skip the current
 * password; every other session is asked for it (enforced again in updatePassword).
 */
async function ResetForm() {
  const user = await getUser();
  if (!user) {
    return (
      <p data-testid="reset-link-expired" className="text-sm">
        This reset link is invalid or has expired.{' '}
        <Link className="underline" href="/forgot-password">
          Ask for a new link
        </Link>
        .
      </p>
    );
  }
  const recovery = await inRecoverySession(await userClient());
  return (
    <>
      <p className="text-sm text-ink/70" data-testid={recovery ? 'reset-recovery' : 'reset-current-required'}>
        Choose a new password for {user.email}. Every other session on this account will be signed out.
      </p>
      <AuthForm
        action={updatePassword}
        submitLabel="Change password"
        fields={[
          ...(recovery
            ? []
            : [
                {
                  name: 'current',
                  label: 'Current password',
                  type: 'password',
                  autoComplete: 'current-password',
                },
              ]),
          {
            name: 'password',
            label: 'New password (at least 12 characters)',
            type: 'password',
            autoComplete: 'new-password',
          },
          { name: 'confirm', label: 'Repeat the new password', type: 'password', autoComplete: 'new-password' },
        ]}
      />
    </>
  );
}

export default function ResetPasswordPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      <Suspense fallback={<p className="text-sm text-ink/60">Loading…</p>}>
        <ResetForm />
      </Suspense>
    </>
  );
}
