import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { requestPasswordReset } from '../actions';

export const metadata: Metadata = { title: 'Reset your password' };

async function LinkError({ searchParams }: { searchParams: PageProps<'/forgot-password'>['searchParams'] }) {
  const { error } = await searchParams;
  if (error !== 'link') return null;
  return (
    <p role="alert" data-testid="link-error" className="text-sm text-red-700">
      That reset link is invalid, has already been used or has expired. Ask for a new one below.
    </p>
  );
}

export default function ForgotPasswordPage({ searchParams }: PageProps<'/forgot-password'>) {
  return (
    <>
      <h1 className="text-2xl font-semibold">Reset your password</h1>
      <Suspense fallback={null}>
        <LinkError searchParams={searchParams} />
      </Suspense>
      <p className="text-sm text-ink/70">
        Enter the email address of your account. We will send a link to choose a new password.
      </p>
      <AuthForm
        action={requestPasswordReset}
        submitLabel="Send reset link"
        fields={[{ name: 'email', label: 'Email', type: 'email', autoComplete: 'email' }]}
      />
      <p className="text-sm">
        <Link className="underline" href="/sign-in">
          Back to sign in
        </Link>
      </p>
    </>
  );
}
