import { billingConfigured, webhookDeps } from '@/lib/payments/checkout';
import { handleStripeWebhook } from '@/lib/payments/webhook';

export const maxDuration = 30;

/**
 * Stripe webhook endpoint. The signature is verified on the raw body before anything is read;
 * processing is idempotent per event and per Stripe object (lib/payments/webhook.ts).
 */
export async function POST(request: Request) {
  if (!billingConfigured()) return Response.json({ error: 'billing not configured' }, { status: 503 });
  const raw = await request.text();
  const result = await handleStripeWebhook(raw, request.headers.get('stripe-signature'), webhookDeps());
  return Response.json(result.body, { status: result.status });
}
