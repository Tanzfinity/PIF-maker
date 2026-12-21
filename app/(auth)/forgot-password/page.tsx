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
      <header className="flex flex-col gap-2 text-center">
        <h1 className="text-3xl leading-tight">Reset your password</h1>
        <p className="text-sm text-muted">
          Enter the email address of your account. We will send a link to choose a new password.
        </p>
      </header>
      <Suspense fallback={null}>
        <LinkError searchParams={searchParams} />
      </Suspense>
      <AuthForm
        action={requestPasswordReset}
        submitLabel="Send reset link"
        fields={[{ name: 'email', label: 'Email', type: 'email', autoComplete: 'email' }]}
      />
      <p className="border-t border-line pt-6 text-center text-sm">
        <Link
          className="font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:text-plum-800 hover:decoration-plum-700"
          href="/sign-in"
        >
          Back to sign in
        </Link>
      </p>
    </>
  );
}
