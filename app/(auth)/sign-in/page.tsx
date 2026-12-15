import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { signIn } from '../actions';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <AuthForm
        action={signIn}
        submitLabel="Sign in"
        fields={[
          { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
          { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
        ]}
      />
      <p className="text-sm">
        No account?{' '}
        <Link className="underline" href="/register">
          Create one
        </Link>
      </p>
    </>
  );
}
