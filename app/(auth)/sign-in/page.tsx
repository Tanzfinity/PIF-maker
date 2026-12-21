import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { signIn } from '../actions';

export const metadata: Metadata = { title: 'Sign in' };

async function LinkError({ searchParams }: { searchParams: PageProps<'/sign-in'>['searchParams'] }) {
  const { error } = await searchParams;
  if (error !== 'link') return null;
  return (
    <p role="alert" data-testid="link-error" className="text-sm text-red-700">
      That link is invalid, has already been used or has expired. Sign in, or ask for a new link.
    </p>
  );
}

export default function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  return (
    <>
      <header className="flex flex-col gap-2 text-center">
        <h1 className="text-3xl leading-tight">Welcome back</h1>
        <p className="text-sm text-muted">Sign in to your PIF Studio workspace.</p>
      </header>
      <Suspense fallback={null}>
        <LinkError searchParams={searchParams} />
      </Suspense>
      <AuthForm
        action={signIn}
        submitLabel="Sign in"
        fields={[
          { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
          { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
        ]}
        afterFields={
          <p className="-mt-1 text-right text-sm">
            <Link
              className="font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:text-plum-800 hover:decoration-plum-700"
              href="/forgot-password"
            >
              Forgot password?
            </Link>
          </p>
        }
      />
      <p className="border-t border-line pt-6 text-center text-sm text-muted">
        Don&rsquo;t have an account?{' '}
        <Link
          className="font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:text-plum-800 hover:decoration-plum-700"
          href="/register"
        >
          Create one
        </Link>
      </p>
    </>
  );
}
