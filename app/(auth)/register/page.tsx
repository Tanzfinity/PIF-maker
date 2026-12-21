import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { register } from '../actions';

export const metadata: Metadata = { title: 'Create your account' };

export default function RegisterPage() {
  return (
    <>
      <header className="flex flex-col gap-2 text-center">
        <h1 className="text-3xl leading-tight">Create your account</h1>
        <p className="text-sm text-muted">
          Set up a PIF Studio workspace for your business. We will send you an email to confirm your address.
        </p>
      </header>
      <AuthForm
        action={register}
        submitLabel="Create account"
        fields={[
          { name: 'organisationName', label: 'Business name', type: 'text', autoComplete: 'organization' },
          { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
          {
            name: 'password',
            label: 'Password (at least 12 characters)',
            type: 'password',
            autoComplete: 'new-password',
          },
        ]}
      />
      <p className="border-t border-line pt-6 text-center text-sm text-muted">
        Already registered?{' '}
        <Link
          className="font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:text-plum-800 hover:decoration-plum-700"
          href="/sign-in"
        >
          Sign in
        </Link>
      </p>
    </>
  );
}
