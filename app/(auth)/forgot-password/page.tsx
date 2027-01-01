import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AuthForm, AuthHeading } from '@/components/forms/auth-form';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';
import { requestPasswordReset } from '../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Reset your password') };
}

async function LinkError({ searchParams }: { searchParams: PageProps<'/forgot-password'>['searchParams'] }) {
  const { error } = await searchParams;
  if (error !== 'link') return null;
  const t = await getT();
  return (
    <p role="alert" data-testid="link-error" className="text-red-800">
      {t('That reset link is invalid, has already been used or has expired. Ask for a new one below.')}
    </p>
  );
}

export default async function ForgotPasswordPage({ searchParams }: PageProps<'/forgot-password'>) {
  const t = await getT();
  return (
    <>
      <AuthHeading title={t('Reset your password')}>
        {t('Enter the email address of your account. We will send a link to choose a new password.')}
      </AuthHeading>
      <Suspense fallback={null}>
        <LinkError searchParams={searchParams} />
      </Suspense>
      <AuthForm
        action={requestPasswordReset}
        submitLabel={t('Send reset link')}
        fields={[{ name: 'email', label: t('Email'), type: 'email', autoComplete: 'email' }]}
      />
      <p>
        <TextLink href="/sign-in">{t('Back to sign in')}</TextLink>
      </p>
    </>
  );
}
