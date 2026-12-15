/**
 * Browser side of an upload: sends the file straight to the one-time quarantine upload URL the
 * server issued. The browser never holds a storage credential beyond that single-use token, and
 * the file lands in the private quarantine bucket until the server-side scan promotes it.
 */
import { createBrowserClient } from '@supabase/ssr';

export async function uploadToQuarantine(path: string, token: string, file: File): Promise<boolean> {
  const client = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  const { error } = await client.storage
    .from('quarantine')
    .uploadToSignedUrl(path, token, file, { contentType: file.type, upsert: false });
  return !error;
}
