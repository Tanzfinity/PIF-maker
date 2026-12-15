import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthForm } from '@/components/forms/auth-form';
import { register } from '../actions';

export const metadata: Metadata = { title: 'Create your account' };

export default function RegisterPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Create your free account</h1>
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
      <p className="text-sm">
        Already registered?{' '}
        <Link className="underline" href="/sign-in">
          Sign in
        </Link>
      </p>
    </>
  );
}
