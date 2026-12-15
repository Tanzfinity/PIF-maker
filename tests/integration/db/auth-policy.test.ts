/**
 * The Auth server enforces the password policy even when called directly with the public anon
 * key (bypassing the register form). Runs against the local stack only.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('auth tests need the local stack (.env.local)');
const anon = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });

describe('Auth password policy', () => {
  it('rejects passwords shorter than 12 characters at the Auth API', async () => {
    const { error } = await anon.auth.signUp({ email: `short-${randomUUID()}@example.test`, password: 'short-pass1' });
    expect(error?.message ?? '').toMatch(/password/i);
  });

  it('accepts a 12+ character password', async () => {
    const { error } = await anon.auth.signUp({ email: `ok-${randomUUID()}@example.test`, password: 'twelve chars ok' });
    expect(error).toBeNull();
  });
});
