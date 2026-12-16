/**
 * Email transport (D31). Only two transports exist:
 *   none    - nothing is sent; the job records that the email would have been sent.
 *   mailpit - test delivery to the local Supabase mailbox (development and CI only; refused on
 *             Vercel and for non-local URLs by lib/config.ts).
 * A real provider (Resend or Stripe's own emails) needs the owner's approval before it is added.
 */
import type { RenderedEmail } from './templates';

export type EmailTransportConfig = { transport: 'none' | 'mailpit'; testUrl: string; from: string };

export type Delivery = { recipients: number; providerMessageId: string | null };

/**
 * Sends one e-mail. `deliveryKey` (email:<template>:<object>, at most 256 characters) identifies
 * the e-mail across retries. Mailpit has no idempotency, so it is only carried as a header for
 * tracing; a real provider must send it as its idempotency key (Resend: `Idempotency-Key`, kept
 * 24 hours; a retry with the same key and body returns the first response). Adding a provider
 * needs the owner's approval (D31).
 */
export async function deliver(
  cfg: EmailTransportConfig,
  to: string[],
  email: RenderedEmail,
  deliveryKey: string,
): Promise<Delivery> {
  if (cfg.transport === 'none' || to.length === 0) return { recipients: 0, providerMessageId: null };
  const res = await fetch(new URL('/api/v1/send', cfg.testUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      From: { Email: cfg.from, Name: 'PIF Studio' },
      To: to.map((Email) => ({ Email })),
      Subject: email.subject,
      Text: email.text,
      HTML: email.html,
      Headers: { 'X-PIF-Delivery-Key': deliveryKey },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // Never include the response body or addresses in the error.
  if (!res.ok) throw new Error(`test mailbox refused the message (HTTP ${res.status})`);
  const body = (await res.json().catch(() => null)) as { ID?: unknown } | null;
  return { recipients: to.length, providerMessageId: typeof body?.ID === 'string' ? body.ID : null };
}
