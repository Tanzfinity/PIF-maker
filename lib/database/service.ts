/**
 * Service-role client. Bypasses RLS: use only in server code for operations that must not be
 * done with the user's own permissions (credit functions, jobs, webhooks), always after the
 * caller's identity and role were checked. Never import from client components.
 */
import 'server-only';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { serverEnv } from '@/lib/config';

let client: SupabaseClient | undefined;

export function serviceClient(): SupabaseClient {
  if (!client) {
    const env = serverEnv();
    client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return client;
}
