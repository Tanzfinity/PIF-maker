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
import { serviceClient } from '@/lib/database/service';
import { livePaymentsAllowed } from '@/lib/config';
import { billingConfigured, createCheckout, createPortal, stripe } from '@/lib/payments/checkout';
import {
  LEGACY_CONFIRMATION_VERSION,
  planChangesEnabled,
  requestPlanChange as requestChange,
  withdrawPlanChange as withdrawChange,
} from '@/lib/payments/plan-changes';
import { BILLING_ERROR_MESSAGES, BillingError } from '@/lib/payments/errors';
import { PRODUCT_KEYS, type ProductKey } from '@/lib/payments/pricing';
import { PLANS, type PaidPlanKey, type PlanInterval } from '@/lib/plans/catalogue';
import { changePlan, keepPlan, startPlan } from '@/lib/plans/billing';
import { getT } from '@/lib/i18n/server';
import { str } from '@/lib/pif/action';
import { aiActor } from '@/lib/pif/context';

async function billing(fn: () => Promise<string>): Promise<ActionState> {
  let url: string;
  try {
    url = await fn();
  } catch (e) {
    unstable_rethrow(e);
    const t = await getT();
    if (e instanceof BillingError) return { error: t(BILLING_ERROR_MESSAGES[e.code]) };
    if (e instanceof Error && e.message === 'FORBIDDEN') return { error: t(BILLING_ERROR_MESSAGES.FORBIDDEN) };
    if ((e as { type?: string }).type === 'StripeCardError') return { error: t(BILLING_ERROR_MESSAGES.CARD_REFUSED) };
    console.error('billing action failed', e instanceof Error ? e.name : 'unknown');
    return { error: t(userMessage(e)) };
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

// ---------------------------------------------------------------------------
// Plans by number of products (docs/billing/product-plans.md).
// ---------------------------------------------------------------------------
function planTarget(form: FormData): { plan: PaidPlanKey; interval: PlanInterval; nonce: string } {
  const plan = PLANS.find((p) => p.key === str(form, 'plan') && p.key !== 'free');
  const interval = str(form, 'period');
  const nonce = str(form, 'nonce');
  if (!plan || (interval !== 'month' && interval !== 'year') || !nonce || !/^[0-9a-f-]{36}$/.test(nonce)) {
    throw new BillingError('PRODUCT_UNAVAILABLE');
  }
  return { plan: plan.key as PaidPlanKey, interval, nonce };
}

export async function buyPlan(_: ActionState, form: FormData): Promise<ActionState> {
  return billing(async () => {
    const target = planTarget(form);
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const ipCountry = (await headers()).get('x-vercel-ip-country');
    return startPlan({ ...target, organisationId, actorId: user.id, ipCountry });
  });
}

export async function confirmPlan(_: ActionState, form: FormData): Promise<ActionState> {
  return billing(async () => {
    const target = planTarget(form);
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const r = await changePlan({
      ...target,
      organisationId,
      actorId: user.id,
      at: Number(str(form, 'at')),
      total: Number(str(form, 'total')),
    });
    return r.payUrl ?? `/dashboard/credits?changed=${r.timing}`;
  });
}

export async function keepCurrentPlan(_: ActionState, form: FormData): Promise<ActionState> {
  return billing(async () => {
    const nonce = str(form, 'nonce');
    if (!nonce || !/^[0-9a-f-]{36}$/.test(nonce)) throw new BillingError('UNEXPECTED');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    await keepPlan({ organisationId, actorId: user.id, nonce });
    return '/dashboard/credits?changed=kept';
  });
}

// ---------------------------------------------------------------------------
// Stage 7.4b plan changes at renewal. The `plan_changes` switch is read first, before the role
// check and before any Stripe call; the database refusal stays authoritative (spec §6.5). The
// switch is off: these actions refuse with FEATURE_DISABLED and the controls are not rendered.
// ---------------------------------------------------------------------------
async function planChange(fn: () => Promise<string>): Promise<ActionState> {
  try {
    return { message: await fn() };
  } catch (e) {
    unstable_rethrow(e);
    const t = await getT();
    if (e instanceof BillingError) return { error: t(BILLING_ERROR_MESSAGES[e.code]) };
    if (e instanceof Error && e.message === 'FORBIDDEN') return { error: t(BILLING_ERROR_MESSAGES.FORBIDDEN) };
    console.error('plan change action failed', e instanceof Error ? e.name : 'unknown');
    return { error: t(BILLING_ERROR_MESSAGES.UNEXPECTED) };
  }
}

async function planChangeDeps() {
  const db = serviceClient();
  if (!(await planChangesEnabled(db))) throw new BillingError('FEATURE_DISABLED');
  if (!billingConfigured()) throw new BillingError('BILLING_UNAVAILABLE');
  return { db, api: stripe(), allowLive: livePaymentsAllowed() };
}

export async function requestPlanChange(_: ActionState, form: FormData): Promise<ActionState> {
  return planChange(async () => {
    const deps = await planChangeDeps();
    const key = str(form, 'target_key') as ProductKey | null;
    const nonce = str(form, 'nonce');
    if (!key || !PRODUCT_KEYS.includes(key) || !key.startsWith('plan_') || !nonce || !/^[0-9a-f-]{36}$/.test(nonce)) {
      throw new BillingError('PRODUCT_UNAVAILABLE');
    }
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    const r = await requestChange(deps, {
      organisationId,
      actorId: user.id,
      targetKey: key,
      legacyConfirmationVersion: form.get('legacy_confirmation') === 'yes' ? LEGACY_CONFIRMATION_VERSION : null,
      idempotencyKey: nonce,
    });
    const t = await getT();
    return r.status === 'open'
      ? t('Your plan change is scheduled for your next renewal.')
      : t('Your plan change request is being processed.');
  });
}

export async function withdrawPlanChange(_: ActionState, form: FormData): Promise<ActionState> {
  return planChange(async () => {
    const deps = await planChangeDeps();
    const requestId = str(form, 'request_id');
    if (!requestId || !/^[0-9a-f-]{36}$/.test(requestId)) throw new BillingError('RECONCILING');
    const { user, organisationId } = await aiActor(str(form, 'organisation_id'), 'admin');
    await withdrawChange(deps, { organisationId, actorId: user.id, requestId });
    return (await getT())('Your plan change has been withdrawn. Your current plan continues.');
  });
}
