'use server';
/**
 * Billing actions (Milestone 4, Stripe test mode only). The browser sends a product key and the
 * organisation the page was rendered for; prices, credits and Stripe ids are resolved on the server.
 * Only owners and administrators may buy or manage billing. Nothing here grants credits.
 */
import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';
import type { ActionState } from '@/components/forms/action-form';
import { userMessage } from '@/lib/documents/errors';
import { createCheckout, createPortal } from '@/lib/payments/checkout';
import { BILLING_ERROR_MESSAGES, BillingError } from '@/lib/payments/errors';
import type { ProductKey } from '@/lib/payments/pricing';
import { str } from '@/lib/pif/action';
import { aiActor } from '@/lib/pif/context';

const PRODUCT_KEYS: ProductKey[] = [
  'plan_monthly',
  'plan_annual',
  'credits_1',
  'credits_5',
  'credits_10',
  'credits_25',
];

async function billing(fn: () => Promise<string>): Promise<ActionState> {
  let url: string;
  try {
    url = await fn();
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof BillingError) return { error: BILLING_ERROR_MESSAGES[e.code] };
    if (e instanceof Error && e.message === 'FORBIDDEN') return { error: BILLING_ERROR_MESSAGES.FORBIDDEN };
    console.error('billing action failed', e instanceof Error ? e.name : 'unknown');
    return { error: userMessage(e) };
  }
  redirect(url);
}

export async function startCheckout(_: ActionState, form: FormData): Promise<ActionState> {
  return billing(async () => {
    const key = str(form, 'product_key') as ProductKey | null;
    const nonce = str(form, 'nonce');
    if (!key || !PRODUCT_KEYS.includes(key) || !nonce || !/^[0-9a-f-]{36}$/.test(nonce)) {
      throw new BillingError('PRODUCT_UNAVAILABLE');
    }
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const h = await headers();
    return createCheckout({
      organisationId,
      actorId: user.id,
      productKey: key,
      nonce,
      ipCountry: h.get('x-vercel-ip-country'),
    });
  });
}

export async function openBillingPortal(_: ActionState, form: FormData): Promise<ActionState> {
  return billing(async () => {
    const { organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    return createPortal(organisationId);
  });
}
