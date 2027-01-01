import type { Metadata } from 'next';
import { Section } from '@/components/dashboard/section';
import { ActionForm } from '@/components/forms/action-form';
import { AuthForm } from '@/components/forms/auth-form';
import { Button, Field, Input, PageTitle } from '@/components/ui/form';
import { inRecoverySession } from '@/lib/auth/password-change';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { updatePassword } from '@/app/(auth)/actions';
import { updateProfile } from '../../_actions/account';
import { SettingsTabs } from '../settings-tabs';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('Your account'),
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
  };
}

/**
 * The signed-in person's own account: display name and password. The password change reuses the
 * existing updatePassword action (closure finding N2): the current password is required unless
 * this is a recent recovery session; every other session is signed out afterwards. No MFA here.
 */
export default async function AccountPage() {
  const [user, db, t] = await Promise.all([requireUser(), userClient(), getT()]);
  const [{ data: profile }, recovery] = await Promise.all([
    db.from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    inRecoverySession(db),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <PageTitle description={t('Your own sign-in details. They apply to every organisation you belong to.')}>
        {t('Your account')}
      </PageTitle>
      <SettingsTabs current="account" />

      <Section title={t('Profile')} split className="border-t-0 pt-0!">
        <ActionForm action={updateProfile} testId="profile-form" className="flex max-w-xl flex-col gap-4">
          <Field
            label={t('E-mail address')}
            hint={t('Your sign-in address. Changing it is not available in the app yet.')}
          >
            <Input value={user.email ?? ''} readOnly aria-readonly="true" />
          </Field>
          <Field label={t('Your name')} hint={t('Shown to other members of your organisations. Optional.')}>
            <Input
              name="full_name"
              defaultValue={(profile?.full_name as string | null | undefined) ?? ''}
              maxLength={200}
              autoComplete="name"
            />
          </Field>
          <div>
            <Button>{t('Save name')}</Button>
          </div>
        </ActionForm>
      </Section>

      <Section title={t('Password')} split>
        <div className="flex max-w-xl flex-col gap-4">
          <p data-testid={recovery ? 'account-recovery' : 'account-current-required'}>
            {t('Every other session on this account will be signed out, and you will return to the dashboard.')}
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
              {
                name: 'confirm',
                label: t('Repeat the new password'),
                type: 'password',
                autoComplete: 'new-password',
              },
            ]}
          />
        </div>
      </Section>
    </div>
  );
}
