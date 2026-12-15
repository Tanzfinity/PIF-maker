/**
 * Email transport (D31). Only two transports exist:
 *   none    - nothing is sent; the job records that the email would have been sent.
 *   mailpit - test delivery to the local Supabase mailbox (development and CI only; refused on
 *             Vercel and for non-local URLs by lib/config.ts).
 * A real provider (Resend or Stripe's own emails) needs the owner's approval before it is added.
 */
import type { RenderedEmail } from './templates';

export type EmailTransportConfig = { transport: 'none' | 'mailpit'; testUrl: string; from: string };

export async function deliver(cfg: EmailTransportConfig, to: string[], email: RenderedEmail): Promise<number> {
  if (cfg.transport === 'none' || to.length === 0) return 0;
  const res = await fetch(new URL('/api/v1/send', cfg.testUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      From: { Email: cfg.from, Name: 'PIF Studio' },
      To: to.map((Email) => ({ Email })),
      Subject: email.subject,
      Text: email.text,
      HTML: email.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // Never include the response body or addresses in the error.
  if (!res.ok) throw new Error(`test mailbox refused the message (HTTP ${res.status})`);
  return to.length;
}
