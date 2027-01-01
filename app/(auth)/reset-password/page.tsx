import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AuthForm, AuthHeading } from '@/components/forms/auth-form';
import { TextLink } from '@/components/ui/text-link';
import { getUser } from '@/lib/auth/session';
import { inRecoverySession } from '@/lib/auth/password-change';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { updatePassword } from '../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Choose a new password'), referrer: 'no-referrer' };
}

/**
 * Reached through /auth/confirm (type=recovery), or by a signed-in user changing their password.
 * Closure finding N2: only a recovery session from the last 15 minutes may skip the current
 * password; every other session is asked for it (enforced again in updatePassword).
 */
async function ResetForm() {
  const t = await getT();
  const user = await getUser();
  if (!user) {
    return (
      <p data-testid="reset-link-expired" className="flex flex-wrap gap-x-2">
        <span>{t('This reset link is invalid or has expired.')}</span>
        <TextLink href="/forgot-password">{t('Ask for a new link')}</TextLink>
      </p>
    );
  }
  const recovery = await inRecoverySession(await userClient());
  return (
    <>
      <p className="text-muted" data-testid={recovery ? 'reset-recovery' : 'reset-current-required'}>
        {t('Choose a new password for {email}. Every other session on this account will be signed out.', {
          email: user.email ?? '',
        })}
      </p>
      <AuthForm
        action={updatePassword}
        submitLabel={t('Change password')}
        fields={[
          ...(recovery
            ? []
            : [
                {
                  name: 'current',
                  label: t('Current password'),
                  type: 'password',
                  autoComplete: 'current-password',
                },
              ]),
          {
            name: 'password',
            label: t('New password (at least 12 characters)'),
            type: 'password',
            autoComplete: 'new-password',
          },
          { name: 'confirm', label: t('Repeat the new password'), type: 'password', autoComplete: 'new-password' },
        ]}
      />
    </>
  );
}

export default async function ResetPasswordPage() {
  const t = await getT();
  return (
    <>
      <AuthHeading title={t('Choose a new password')} />
      <Suspense fallback={<p className="text-muted">{t('Loading…')}</p>}>
        <ResetForm />
      </Suspense>
    </>
  );
}
