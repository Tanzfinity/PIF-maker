import type { Metadata } from 'next';
import { AuthForm, AuthHeading } from '@/components/forms/auth-form';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';
import { register } from '../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Create your account') };
}

export default async function RegisterPage() {
  const t = await getT();
  return (
    <>
      <AuthHeading title={t('Create your account')}>
        {t('Set up a PIF Studio workspace for your business. We will send you an email to confirm your address.')}
      </AuthHeading>
      <AuthForm
        action={register}
        submitLabel={t('Create account')}
        fields={[
          { name: 'organisationName', label: t('Business name'), type: 'text', autoComplete: 'organization' },
          { name: 'email', label: t('Email'), type: 'email', autoComplete: 'email' },
          {
            name: 'password',
            label: t('Password (at least 12 characters)'),
            type: 'password',
            autoComplete: 'new-password',
          },
        ]}
      />
      <p className="flex flex-wrap gap-x-2">
        <span className="text-muted">{t('Already registered?')}</span>
        <TextLink href="/sign-in">{t('Sign in')}</TextLink>
      </p>
    </>
  );
}
