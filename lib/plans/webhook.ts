/**
 * The entrance for Stripe's messages. Those about the plans by number of products are handled here; every other one goes
 * unchanged to the credit billing (lib/payments/webhook.ts), which does not know these plans.
 */
import { queueBillingEmail } from '@/lib/payments/emails';
import { idOf, type StripeEvent } from '@/lib/payments/stripe';
import {
  applyReconcileBatch,
  handleStripeWebhook,
  paymentJsonFromInvoice,
  type Outcome,
  type SubscriptionCheckResult,
  type WebhookDeps,
} from '@/lib/payments/webhook';
import { applyPlanInvoice, refreshPlanSubscription } from './events';
import { isPlanFamily } from './stripe';

type Ref = string | { id: string } | null | undefined;
type EventObject = {
  id: string;
  metadata?: Record<string, string> | null;
  parent?: { subscription_details?: { metadata?: Record<string, string> | null } | null } | null;
  subscription?: Ref;
  released_subscription?: Ref;
  payment_intent?: Ref;
};

async function rpc<T>(deps: WebhookDeps, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await deps.db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}
const id = (ref: Ref) => idOf(ref ?? null);
const ignored: Outcome = { status: 'processed', note: 'nothing to do for a plan by number of products' };

/** Our mark, or for objects that cannot carry it, the subscription or payment we stored. */
async function isPlanEvent(event: StripeEvent, deps: WebhookDeps): Promise<boolean> {
  const o = event.data.object as unknown as EventObject;
  if (isPlanFamily(o.metadata) || isPlanFamily(o.parent?.subscription_details?.metadata)) return true;
  const schedule = event.type.startsWith('subscription_schedule.');
  if (!schedule && event.type !== 'charge.refunded' && !event.type.startsWith('charge.dispute.')) return false;
  const subscription = schedule ? (id(o.subscription) ?? id(o.released_subscription)) : null;
  const intent = schedule ? null : id(o.payment_intent);
  if (!subscription && !intent) return false;
  return rpc<boolean>(deps, 'is_product_plan_object', { p_subscription: subscription, p_payment_intent: intent });
}

async function applyPlanEvent(event: StripeEvent, deps: WebhookDeps): Promise<Outcome> {
  const o = event.data.object as unknown as EventObject;
  const kind = event.type.split('.')[0];
  if (event.type.startsWith('customer.subscription.')) return refreshPlanSubscription(o.id, deps);
  if (event.type.startsWith('checkout.session.') || kind === 'subscription_schedule') {
    const subscription = id(o.subscription) ?? id(o.released_subscription);
    return subscription ? refreshPlanSubscription(subscription, deps) : ignored;
  }
  if (['invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed'].includes(event.type)) {
    return applyInvoice(o.id, deps);
  }
  if (event.type === 'charge.refunded') {
    const charge = await deps.api.retrieveCharge(o.id);
    const org = await record(deps, id(charge.payment_intent as Ref), charge.amount_refunded, null);
    return { status: 'processed', organisationId: org, note: 'refund of a plan payment recorded' };
  }
  if (event.type.startsWith('charge.dispute.')) {
    const d = await deps.api.retrieveDispute(o.id);
    const over = d.status === 'won' || d.status === 'warning_closed';
    const org = await record(deps, id(d.payment_intent as Ref), null, !over);
    return { status: 'needs_review', organisationId: org, note: `dispute of a plan payment: ${d.status}` };
  }
  return ignored;
}

const record = (deps: WebhookDeps, intent: string | null, refunded: number | null, disputed: boolean | null) =>
  rpc<string | null>(deps, 'record_plan_payment_event', {
    p_payment_intent: intent,
    p_refunded: refunded,
    p_disputed: disputed,
  });

async function applyInvoice(invoiceId: string, deps: WebhookDeps): Promise<Outcome> {
  const inv = await deps.api.retrieveInvoice(invoiceId);
  const subscription = id(inv.parent?.subscription_details?.subscription as Ref);
  return subscription ? applyPlanInvoice(inv, subscription, paymentJsonFromInvoice(inv, deps.taxMode), deps) : ignored;
}

const alertStaff = (deps: WebhookDeps, o: Outcome, object: string) =>
  queueBillingEmail(deps.db, o.organisationId ?? null, {
    template: 'billing_review_alert',
    object,
    reason: o.note ?? 'needs review',
  });

export async function handleBillingWebhook(
  rawBody: string,
  signature: string | null,
  deps: WebhookDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let event: StripeEvent | null = null;
  try {
    if (signature) event = deps.api.constructEvent(rawBody, signature, deps.webhookSecret);
  } catch {
    // Refused below, with the same answer as always.
  }
  if (!event || (event.livemode && !deps.allowLive) || !(await isPlanEvent(event, deps))) {
    return handleStripeWebhook(rawBody, signature, deps);
  }
  const objectId = (event.data.object as { id?: string }).id ?? event.id;
  const begin = await rpc<string>(deps, 'begin_stripe_event', {
    p_id: event.id,
    p_type: event.type,
    p_livemode: event.livemode,
    p_api_version: event.api_version ?? null,
    p_object_id: objectId,
  });
  if (begin === 'duplicate') return { status: 200, body: { received: true, duplicate: true } };
  const finish = (status: string, org: string | null, note: string | null) =>
    rpc(deps, 'finish_stripe_event', { p_id: event.id, p_status: status, p_org: org, p_error: note });
  try {
    const o = await applyPlanEvent(event, deps);
    if (o.status === 'needs_review') await alertStaff(deps, o, objectId);
    await finish(o.status, o.organisationId ?? null, o.note ?? null);
    return { status: 200, body: { received: true, outcome: o.status } };
  } catch (e) {
    // Stripe sends it again. The text comes from our own code and the database, never from the event.
    await finish('failed', null, e instanceof Error ? e.message : 'unexpected error');
    return { status: 500, body: { error: 'processing failed' } };
  }
}

type Tally = { applied: number; review: number; failed: number };
async function tally(deps: WebhookDeps, r: Tally, object: string, fn: () => Promise<Outcome>): Promise<string | null> {
  try {
    const o = await fn();
    if (o.status === 'processed') {
      r.applied++;
      return null;
    }
    r.review++;
    await rpc(deps, 'record_billing_review', {
      p_org: o.organisationId ?? null,
      p_object: object,
      p_reason: o.note ?? 'needs review',
    });
    await alertStaff(deps, o, object);
    return null;
  } catch (e) {
    r.failed++;
    return (e instanceof Error ? e.message : 'unexpected error').slice(0, 200);
  }
}

/** Applies payments whose message was missed: invoices of our plans here, everything else as before. */
export async function reconcilePayments(deps: WebhookDeps, sessions: string[], invoices: string[]) {
  const mine: Tally = { applied: 0, review: 0, failed: 0 };
  const others: string[] = [];
  for (const invoice of invoices) {
    const inv = await deps.api.retrieveInvoice(invoice).catch(() => null);
    if (inv && isPlanFamily(inv.parent?.subscription_details?.metadata)) {
      await tally(deps, mine, invoice, () => applyInvoice(invoice, deps));
    } else {
      others.push(invoice);
    }
  }
  const r = await applyReconcileBatch(deps, sessions, others);
  return {
    checked: sessions.length + invoices.length,
    applied: r.applied + mine.applied,
    review: r.review + mine.review,
    failed: r.failed + mine.failed,
  };
}

/** The daily reading of the stored subscriptions, for messages that never arrived. */
export async function checkPlanSubscriptions(
  deps: WebhookDeps,
  subscriptions: string[],
  opts: { beforeEach?: () => void; pauseMs?: number } = {},
): Promise<SubscriptionCheckResult> {
  const r: SubscriptionCheckResult = { checked: 0, applied: 0, review: 0, failed: 0, errors: [] };
  for (const [i, subscription] of subscriptions.entries()) {
    opts.beforeEach?.();
    if (i > 0 && opts.pauseMs) await new Promise((done) => setTimeout(done, opts.pauseMs));
    r.checked++;
    const error = await tally(deps, r, subscription, () => refreshPlanSubscription(subscription, deps));
    if (error) r.errors.push({ id: subscription, error });
  }
  return r;
}
