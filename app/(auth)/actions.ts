'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { userClient } from '@/lib/database/server';

export type AuthState = { error?: string; message?: string } | undefined;

const email = z.email().max(254);

const registerSchema = z.object({
  email,
  password: z.string().min(12, 'Use at least 12 characters.').max(128),
  organisationName: z.string().trim().min(1, 'Enter your business name.').max(200),
});

const signInSchema = z.object({ email, password: z.string().min(1).max(128) });

export async function register(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = registerSchema.safeParse({
    email: form.get('email'),
    password: form.get('password'),
    organisationName: form.get('organisationName'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the form.' };
  const db = await userClient();
  const { data, error } = await db.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: { data: { organisation_name: parsed.data.organisationName } },
  });
  // Same message whether or not the address exists (no account enumeration).
  if (error) return { error: 'We could not create the account. Please check your details and try again.' };
  if (!data.session) return { message: 'Check your email to confirm your account.' };
  redirect('/dashboard');
}

export async function signIn(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = signInSchema.safeParse({ email: form.get('email'), password: form.get('password') });
  if (!parsed.success) return { error: 'Enter your email and password.' };
  const db = await userClient();
  const { error } = await db.auth.signInWithPassword(parsed.data);
  if (error) return { error: 'Incorrect email or password.' };
  redirect('/dashboard');
}

export async function signOut() {
  const db = await userClient();
  await db.auth.signOut();
  redirect('/sign-in');
}
