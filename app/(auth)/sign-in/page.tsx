import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AuthForm, AuthHeading } from '@/components/forms/auth-form';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';
import { signIn } from '../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Sign in') };
}

async function LinkNotice({ searchParams }: { searchParams: PageProps<'/sign-in'>['searchParams'] }) {
  const { error, notice } = await searchParams;
  const t = await getT();
  if (notice === 'invitation') {
    return (
      <p role="status" data-testid="invitation-notice" className="rounded-lg bg-lavender-100 px-4 py-3 text-ink">
        {t('Sign in with the e-mail address that was invited, then open the invitation link again.')}
      </p>
    );
  }
  if (error !== 'link') return null;
  return (
    <p role="alert" data-testid="link-error" className="text-red-800">
      {t('That link is invalid, has already been used or has expired. Sign in, or ask for a new link.')}
    </p>
  );
}

export default async function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  const t = await getT();
  return (
    <>
      <AuthHeading title={t('Welcome back')}>{t('Sign in to your PIF Studio workspace.')}</AuthHeading>
      <Suspense fallback={null}>
        <LinkNotice searchParams={searchParams} />
      </Suspense>
      <AuthForm
        action={signIn}
        submitLabel={t('Sign in')}
        fields={[
          { name: 'email', label: t('Email'), type: 'email', autoComplete: 'email' },
          { name: 'password', label: t('Password'), type: 'password', autoComplete: 'current-password' },
        ]}
        afterFields={
          <p className="-mt-1">
            <TextLink href="/forgot-password">{t('Forgot password?')}</TextLink>
          </p>
        }
      />
      <p className="flex flex-wrap gap-x-2">
        <span className="text-muted">{t('Don’t have an account?')}</span>
        <TextLink href="/register">{t('Create one')}</TextLink>
      </p>
    </>
  );
}
