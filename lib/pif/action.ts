/**
 * Runs a server action body and turns any failure into a safe customer message. Database and
 * internal error text is never shown; Next.js redirects and refreshes pass through.
 */
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { refresh } from 'next/cache';
import { getT } from '@/lib/i18n/server';
import type { ActionState } from '@/components/forms/action-form';
import { DocumentError, toDocumentError, userMessage } from '@/lib/documents/errors';

export async function runAction(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const message = await fn();
    refresh();
    return message ? { message } : {};
  } catch (e) {
    unstable_rethrow(e);
    if (!(e instanceof DocumentError) && !(e instanceof Error && e.message === 'FORBIDDEN')) {
      console.error('action failed', e instanceof Error ? e.name : 'unknown');
    }
    return { error: (await getT())(userMessage(e)) };
  }
}

/** Throws the mapped error for a supabase-js error result. */
export function check<T>(res: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (res.error) throw toDocumentError(res.error.message);
  if (res.data === null || res.data === undefined) throw new DocumentError('NOT_FOUND');
  return res.data;
}

/** A form field as a trimmed string or null. */
export function str(form: FormData, name: string): string | null {
  const v = form.get(name);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}
