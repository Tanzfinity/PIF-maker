/**
 * Per-request Supabase client acting as the signed-in user (RLS applies). Create a new one for
 * every request: the library's cache headers are delivered only with the first cookie write.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { io } from 'next/cache';
import { createServerClient } from '@supabase/ssr';
import { serverEnv } from '@/lib/config';
import { AUTH_COOKIE_OPTIONS } from '@/lib/database/cookie-options';

export async function userClient() {
  const env = serverEnv();
  const store = await cookies();
  // The auth client reads the clock (token expiry): mark request-time work for Cache Components.
  await io();
  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (toSet) => {
        try {
          toSet.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          // Called from a Server Component: cookies are read-only there. proxy.ts refreshes them.
        }
      },
    },
  });
}
