import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { AuthForm } from '@/components/forms/auth-form';
import { Button, Card, Field, Input, PageTitle } from '@/components/ui/form';
import { TabLinks } from '@/components/ui/tabs';
import { inRecoverySession } from '@/lib/auth/password-change';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { updatePassword } from '@/app/(auth)/actions';
import { updateProfile } from '../../_actions/account';

export const metadata: Metadata = {
  title: 'Account',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

/**
 * The signed-in person's own account: display name and password. The password change reuses the
 * existing updatePassword action (closure finding N2): the current password is required unless
 * this is a recent recovery session; every other session is signed out afterwards. No MFA here.
 */
export default async function AccountPage() {
  const user = await requireUser();
  const db = await userClient();
  const [{ data: profile }, recovery] = await Promise.all([
    db.from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    inRecoverySession(db),
  ]);
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <PageTitle
        breadcrumbs={[{ label: 'Settings', href: '/dashboard/settings' }, { label: 'Account' }]}
        description="Your own sign-in details. These apply to every organisation you belong to."
      >
        Account
      </PageTitle>
      <TabLinks
        label="Settings sections"
        items={[
          { label: 'Organisation settings', href: '/dashboard/settings' },
          { label: 'Your account', href: '/dashboard/settings/account', current: true },
        ]}
      />

      <Card title="Profile">
        <ActionForm action={updateProfile} testId="profile-form">
          <Field label="E-mail address" hint="Your sign-in address. Changing it is not available in the app yet.">
            <Input value={user.email ?? ''} readOnly aria-readonly="true" />
          </Field>
          <Field label="Your name" hint="Shown to other members of your organisations. Optional.">
            <Input
              name="full_name"
              defaultValue={(profile?.full_name as string | null | undefined) ?? ''}
              maxLength={200}
              autoComplete="name"
            />
          </Field>
          <div>
            <Button>Save name</Button>
          </div>
        </ActionForm>
      </Card>

      <Card title="Password">
        <p className="mb-4 text-sm text-muted" data-testid={recovery ? 'account-recovery' : 'account-current-required'}>
          Choose a new password of at least 12 characters. Every other session on this account will be signed out, and
          you will return to the overview.
        </p>
        <AuthForm
          action={updatePassword}
          submitLabel="Change password"
          fields={[
            ...(recovery
              ? []
              : [{ name: 'current', label: 'Current password', type: 'password', autoComplete: 'current-password' }]),
            {
              name: 'password',
              label: 'New password (at least 12 characters)',
              type: 'password',
              autoComplete: 'new-password',
            },
            { name: 'confirm', label: 'Repeat the new password', type: 'password', autoComplete: 'new-password' },
          ]}
        />
      </Card>
    </div>
  );
}
