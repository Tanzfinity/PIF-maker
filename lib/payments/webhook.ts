/**
 * Stripe webhook processing (docs/billing/credit-engine.md §9, docs/billing/stripe.md).
 *
 *   1. Verify the signature on the raw body (and the timestamp tolerance). Refuse live events
 *      unless live payments were approved.
 *   2. Record the event id (`begin_stripe_event`). A processed event is never processed again.
 *   3. Fetch the current object from Stripe instead of trusting the payload (fetch-on-event), so
 *      the order and repetition of events do not matter.
 *   4. Apply it through idempotent SQL functions keyed on Stripe object ids.
 *   5. Anything that cannot be attributed safely (unknown session, organisation mismatch, a price
 *      that is not ours, a second live subscription, an unexpected amount) changes no balance and
 *      is marked `needs_review` for an administrator. Errors return 500 so Stripe retries.
 *
 * Credits are only ever granted here (and by reconciliation, which calls the same functions),
 * never from the browser or the Checkout success page.
 */
import { queueBillingEmail } from './emails';
import type { SupabaseClient } from '@supabase/supabase-js';
import { idOf, isoFromUnix, type CheckoutSession, type Invoice, type StripeApi, type StripeEvent } from './stripe';

export type WebhookDeps = {
  api: StripeApi;
  db: SupabaseClient;
  webhookSecret: string;
  taxMode: 'off' | 'stripe_tax';
  allowLive: boolean;
};

export type Outcome = { status: 'processed' | 'needs_review'; organisationId?: string | null; note?: string };

export class BillingConflict extends Error {}

const review = (note: string, organisationId?: string | null): Outcome => ({
  status: 'needs_review',
  organisationId,
  note,
});
const processed = (organisationId?: string | null, note?: string): Outcome => ({
  status: 'processed',
  organisationId,
  note,
});

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export async function handleStripeWebhook(
  rawBody: string,
  signature: string | null,
  deps: WebhookDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!signature) return { status: 400, body: { error: 'missing signature' } };
  let event: StripeEvent;
  try {
    event = deps.api.constructEvent(rawBody, signature, deps.webhookSecret);
  } catch {
    return { status: 400, body: { error: 'invalid signature' } };
  }
  if (event.livemode && !deps.allowLive) {
    // A live event at a test-mode endpoint is a configuration error, never processed.
    return { status: 400, body: { error: 'live events are not accepted' } };
  }
  const objectId = (event.data.object as { id?: string }).id ?? null;
  const begin = await rpc<string>(deps.db, 'begin_stripe_event', {
    p_id: event.id,
    p_type: event.type,
    p_livemode: event.livemode,
    p_api_version: event.api_version ?? null,
    p_object_id: objectId,
  });
  if (begin === 'duplicate') return { status: 200, body: { received: true, duplicate: true } };

  try {
    const outcome = await dispatch(event, deps);
    if (outcome.status === 'needs_review') await alertReview(deps, outcome, objectId ?? event.id);
    await rpc(deps.db, 'finish_stripe_event', {
      p_id: event.id,
      p_status: outcome.status,
      p_org: outcome.organisationId ?? null,
      p_error: outcome.note ?? null,
    });
    return { status: 200, body: { received: true, outcome: outcome.status } };
  } catch (e) {
    // Error text comes from our own code and database codes, never from payload content.
    const message = e instanceof Error ? e.message : 'unexpected error';
    await rpc(deps.db, 'finish_stripe_event', { p_id: event.id, p_status: 'failed', p_org: null, p_error: message });
    return { status: 500, body: { error: 'processing failed' } };
  }
}

/** Every review outcome notifies PIF Studio staff; a duplicate subscription also tells the customer. */
async function alertReview(deps: WebhookDeps, o: Outcome, objectId: string) {
  const reason = o.note ?? 'needs review';
  await queueBillingEmail(deps.db, o.organisationId ?? null, {
    template: 'billing_review_alert',
    object: objectId,
    reason,
  });
  if (o.organisationId && reason === DUPLICATE_SUBSCRIPTION) {
    await queueBillingEmail(deps.db, o.organisationId, { template: 'duplicate_subscription', object: objectId });
  }
}

const DUPLICATE_SUBSCRIPTION = 'organisation already has another live subscription';

export async function dispatch(event: StripeEvent, deps: WebhookDeps): Promise<Outcome> {
  const obj = event.data.object as { id: string; object?: string; charge?: unknown; payment_intent?: unknown };
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.expired':
      return applyCheckoutSession(obj.id, deps, { asyncFailed: false });
    case 'checkout.session.async_payment_failed':
      return applyCheckoutSession(obj.id, deps, { asyncFailed: true });
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      return applySubscription(obj.id, deps);
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      return applyInvoicePaid(obj.id, deps);
    case 'invoice.payment_failed':
      return applyInvoiceFailed(obj.id, deps);
    case 'charge.refunded':
      return applyChargeRefund(obj.id, deps);
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
      return applyDispute(obj.id, deps);
    default:
      return processed(null, 'ignored event type');
  }
}

// ---------------------------------------------------------------------------
// Organisation attribution: the Stripe customer is created by this server for one organisation
// and stored on it, so the customer id is the trusted link. Metadata is cross-checked, never
// trusted on its own.
// ---------------------------------------------------------------------------
async function orgForCustomer(db: SupabaseClient, customer: string | null): Promise<string | null> {
  if (!customer) return null;
  return rpc<string | null>(db, 'org_for_stripe_customer', { p_customer: customer });
}

function metadataOrg(meta: Record<string, string> | null | undefined): string | null {
  return meta?.organisation_id ?? null;
}

// ---------------------------------------------------------------------------
// Checkout sessions
// ---------------------------------------------------------------------------
export function paymentJsonFromSession(s: CheckoutSession, taxMode: WebhookDeps['taxMode']) {
  const meta = s.metadata ?? {};
  return {
    payment_intent: idOf(s.payment_intent as string | { id: string } | null),
    charge: null,
    amount_subtotal_minor: s.amount_subtotal ?? 0,
    amount_tax_minor: s.total_details?.amount_tax ?? 0,
    amount_total_minor: s.amount_total ?? 0,
    currency: (s.currency ?? 'gbp').toUpperCase(),
    tax_mode: taxMode,
    tax_behavior: 'inclusive',
    customer_country: s.customer_details?.address?.country ?? null,
    customer_type:
      meta.customer_type === 'business' ? 'business' : meta.customer_type === 'consumer' ? 'consumer' : null,
    customer_vat_number: s.customer_details?.tax_ids?.[0]?.value ?? null,
    tax_breakdown: [],
    location_evidence: {
      billing_country: s.customer_details?.address?.country ?? null,
      ip_country: meta.ip_country ?? null,
    },
  };
}

async function applyCheckoutSession(id: string, deps: WebhookDeps, opts: { asyncFailed: boolean }): Promise<Outcome> {
  const s = await deps.api.retrieveCheckoutSession(id);
  const customerOrg = await orgForCustomer(deps.db, idOf(s.customer as string | { id: string } | null));
  const claimed = s.client_reference_id ?? null;
  if (!customerOrg || customerOrg !== claimed || (metadataOrg(s.metadata) && metadataOrg(s.metadata) !== customerOrg)) {
    return review('checkout session cannot be attributed to an organisation', customerOrg);
  }
  const org = customerOrg;

  if (s.status === 'expired') {
    await rpc(deps.db, 'close_checkout_session', { p_session: s.id, p_status: 'expired' });
    return processed(org, 'checkout expired');
  }
  if (s.status !== 'complete') return processed(org, 'checkout still open');

  const known = await rpc<{ id: string | null; product_key?: string } | null>(deps.db, 'close_checkout_session', {
    p_session: s.id,
    p_status: 'complete',
  });
  if (!known?.id) return review('checkout session was not created by this application', org);
  if (!opts.asyncFailed) await flagIfRetired(deps, org, s.id, known.product_key);

  if (s.mode === 'subscription') {
    const sub = idOf(s.subscription as string | { id: string } | null);
    if (!sub) return review('subscription checkout without a subscription', org);
    return applySubscription(sub, deps);
  }
  if (s.mode !== 'payment') return review(`unexpected checkout mode ${s.mode}`, org);

  // Credits come from the line item's price, matched to our products: never from metadata.
  const items = s.line_items?.data ?? [];
  if (items.length !== 1 || (items[0].quantity ?? 0) !== 1) return review('unexpected line items', org);
  const priceId = idOf(items[0].price as string | { id: string } | null);
  const productKey = priceId
    ? await rpc<string | null>(deps.db, 'product_for_stripe_price', { p_price: priceId })
    : null;
  if (!productKey || !productKey.startsWith('credits_')) return review('price is not one of our credit packs', org);

  const payment = paymentJsonFromSession(s, deps.taxMode);
  if (opts.asyncFailed) {
    await rpc(deps.db, 'record_pack_payment_failed', {
      p_org: org,
      p_product_key: productKey,
      p_checkout_session_id: s.id,
      p_payment: payment,
    });
    return processed(org, 'payment failed');
  }
  if (s.payment_status === 'unpaid') {
    await rpc(deps.db, 'record_pack_payment_pending', {
      p_org: org,
      p_product_key: productKey,
      p_checkout_session_id: s.id,
      p_payment: payment,
    });
    return processed(org, 'payment pending');
  }
  if (s.payment_status !== 'paid') return review(`unexpected payment status ${s.payment_status}`, org);

  try {
    const res = await rpc<{ payment_id: string; credits: number }>(deps.db, 'grant_purchased_credits', {
      p_org: org,
      p_product_key: productKey,
      p_checkout_session_id: s.id,
      p_payment: payment,
    });
    await rpc(deps.db, 'link_payment_charge', {
      p_payment: res.payment_id,
      p_payment_intent: payment.payment_intent,
      p_charge: null,
    });
    await queueBillingEmail(deps.db, org, {
      template: 'pack_purchased',
      object: s.id,
      amount_minor: payment.amount_total_minor,
      credits: res.credits,
    });
  } catch (e) {
    if (e instanceof Error && /AMOUNT_MISMATCH/.test(e.message)) return review('amount does not match the price', org);
    throw e;
  }
  return processed(org);
}

/**
 * Stage 7.3a, retirement race: the checkout was recorded while its product was sellable, and the
 * product stopped being sellable before the customer completed it. The customer has paid and the
 * product is still recognised (active), so processing continues unchanged (credits, subscription
 * sync, invoices). The session is recorded once for administrator review (`billing.review_required`,
 * idempotent per session) and staff are alerted once. The event itself is still marked processed.
 */
export const RETIRED_DURING_CHECKOUT = 'product was retired from sale while this checkout was open';
async function flagIfRetired(deps: WebhookDeps, org: string | null, session: string, key: string | undefined) {
  if (!key) return;
  if (await rpc<boolean>(deps.db, 'product_offered', { p_key: key })) return;
  const first = await rpc<boolean>(deps.db, 'record_billing_review', {
    p_org: org,
    p_object: session,
    p_reason: `${RETIRED_DURING_CHECKOUT} (${key})`,
  });
  if (first) await alertReview(deps, review(RETIRED_DURING_CHECKOUT, org), session);
}

// ---------------------------------------------------------------------------
// Subscriptions. State only: never grants credits (only paid invoices do).
// ---------------------------------------------------------------------------
const TERMINAL = new Set(['canceled', 'incomplete_expired']);

async function applySubscription(id: string, deps: WebhookDeps): Promise<Outcome> {
  const sub = await deps.api.retrieveSubscription(id);
  const org = await orgForCustomer(deps.db, idOf(sub.customer as string | { id: string }));
  if (!org || (metadataOrg(sub.metadata) && metadataOrg(sub.metadata) !== org)) {
    return review('subscription cannot be attributed to an organisation', org);
  }
  const items = sub.items?.data ?? [];
  if (items.length !== 1 || (items[0].quantity ?? 1) !== 1) return review('unexpected subscription items', org);
  const item = items[0];
  const productKey = await rpc<string | null>(deps.db, 'product_for_stripe_price', { p_price: item.price.id });
  if (!productKey || !productKey.startsWith('plan_')) return review('price is not one of our plans', org);

  if (!TERMINAL.has(sub.status)) {
    const conflict = await rpc<boolean>(deps.db, 'live_subscription_conflict', {
      p_org: org,
      p_stripe_subscription_id: sub.id,
    });
    // Never merged or cancelled automatically: an administrator decides (and refunds).
    if (conflict) return review(DUPLICATE_SUBSCRIPTION, org);
  }

  await rpc(deps.db, 'sync_subscription', {
    p_org: org,
    p_stripe_subscription_id: sub.id,
    p_product_key: productKey,
    p_status: sub.status,
    p_billing_cycle_anchor: isoFromUnix(sub.billing_cycle_anchor),
    p_current_period_start: isoFromUnix(item.current_period_start),
    p_current_period_end: isoFromUnix(item.current_period_end),
    p_cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at !== null,
    p_canceled_at: isoFromUnix(sub.canceled_at),
  });
  if (sub.status === 'canceled') {
    await queueBillingEmail(deps.db, org, { template: 'subscription_ended', object: sub.id, plan: productKey });
  } else if (sub.cancel_at_period_end || sub.cancel_at !== null) {
    const endsAt = sub.cancel_at ?? item.current_period_end;
    await queueBillingEmail(deps.db, org, {
      template: 'cancellation_scheduled',
      object: `${sub.id}:${endsAt}`,
      plan: productKey,
      period_end: isoFromUnix(endsAt),
    });
  }
  return processed(org);
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------
function invoiceSubscriptionId(inv: Invoice): string | null {
  return idOf((inv.parent?.subscription_details?.subscription ?? null) as string | { id: string } | null);
}

export function paymentJsonFromInvoice(inv: Invoice, taxMode: WebhookDeps['taxMode']) {
  const pay = inv.payments?.data?.find((p) => p.status === 'paid') ?? inv.payments?.data?.[0];
  const tax = (inv.total_taxes ?? []).reduce((sum, t) => sum + (t.amount ?? 0), 0);
  return {
    payment_intent: idOf((pay?.payment?.payment_intent ?? null) as string | { id: string } | null),
    charge: idOf((pay?.payment?.charge ?? null) as string | { id: string } | null),
    amount_subtotal_minor: inv.subtotal ?? 0,
    amount_tax_minor: tax,
    amount_total_minor: inv.total ?? 0,
    currency: (inv.currency ?? 'gbp').toUpperCase(),
    tax_mode: taxMode,
    tax_behavior: 'inclusive',
    customer_country: inv.customer_address?.country ?? null,
    customer_type: null,
    customer_vat_number: inv.customer_tax_ids?.[0]?.value ?? null,
    tax_breakdown: [],
    location_evidence: { billing_country: inv.customer_address?.country ?? null },
    paid_at: isoFromUnix(inv.status_transitions?.paid_at ?? null),
  };
}

async function applyInvoicePaid(id: string, deps: WebhookDeps): Promise<Outcome> {
  const inv = await deps.api.retrieveInvoice(id);
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return processed(null, 'not a subscription invoice');
  if (inv.status !== 'paid') return processed(null, `invoice status ${inv.status}`);

  // Make sure the subscription is synced first: events may arrive in any order.
  const synced = await applySubscription(subId, deps);
  if (synced.status !== 'processed') return synced;
  const org = synced.organisationId as string;

  const sub = await deps.api.retrieveSubscription(subId);
  const priceId = sub.items.data[0].price.id;
  const line = inv.lines?.data?.find(
    (l) => idOf((l.pricing?.price_details?.price ?? null) as string | { id: string } | null) === priceId,
  );
  if (!line) return review('invoice has no line for the subscription price', org);

  const payment = paymentJsonFromInvoice(inv, deps.taxMode);
  const product = await expectedAmount(deps.db, priceId);
  if (deps.taxMode === 'off' && product !== null && payment.amount_total_minor !== product) {
    // Prorations, coupons or manual invoices are not part of v1: an administrator reviews them.
    return review('invoice amount does not match the plan price', org);
  }

  const res = await rpc<{ payment_id: string }>(deps.db, 'record_invoice_paid', {
    p_org: org,
    p_stripe_subscription_id: subId,
    p_stripe_invoice_id: inv.id,
    p_period_start: isoFromUnix(line.period.start),
    p_period_end: isoFromUnix(line.period.end),
    p_payment: payment,
  });
  await rpc(deps.db, 'link_payment_charge', {
    p_payment: res.payment_id,
    p_payment_intent: payment.payment_intent,
    p_charge: payment.charge,
  });
  // First invoice: the subscription has started. Renewals: only the regular billing cycle.
  const template =
    inv.billing_reason === 'subscription_create'
      ? 'subscription_started'
      : inv.billing_reason === 'subscription_cycle'
        ? 'subscription_renewed'
        : null;
  if (template) {
    await queueBillingEmail(deps.db, org, {
      template,
      object: inv.id,
      plan: (await rpc<string | null>(deps.db, 'product_for_stripe_price', { p_price: priceId })) ?? undefined,
      amount_minor: payment.amount_total_minor,
      period_start: isoFromUnix(line.period.start),
      period_end: isoFromUnix(line.period.end),
    });
  }
  return processed(org);
}

async function expectedAmount(db: SupabaseClient, priceId: string): Promise<number | null> {
  const { data, error } = await db
    .from('credit_products')
    .select('amount_minor')
    .eq('stripe_price_id', priceId)
    .maybeSingle();
  if (error) throw new Error(`credit_products: ${error.message}`);
  return (data?.amount_minor as number | undefined) ?? null;
}

async function applyInvoiceFailed(id: string, deps: WebhookDeps): Promise<Outcome> {
  const inv = await deps.api.retrieveInvoice(id);
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return processed(null, 'not a subscription invoice');
  if (inv.status === 'paid') return processed(null, 'invoice already paid');
  const synced = await applySubscription(subId, deps);
  if (synced.status !== 'processed') return synced;
  const org = synced.organisationId as string;
  // Recorded, never grants credits, never moves paid_through. A paid invoice later replaces it.
  await rpc(deps.db, 'record_payment_failed', {
    p_org: org,
    p_stripe_subscription_id: subId,
    p_stripe_invoice_id: inv.id,
    p_payment: paymentJsonFromInvoice(inv, deps.taxMode),
  });
  const sub = await deps.api.retrieveSubscription(subId);
  await queueBillingEmail(deps.db, org, {
    template: 'renewal_failed',
    object: inv.id,
    plan:
      (await rpc<string | null>(deps.db, 'product_for_stripe_price', { p_price: sub.items.data[0].price.id })) ??
      undefined,
    amount_minor: inv.amount_due ?? inv.total ?? 0,
  });
  return processed(org, 'payment failed');
}

// ---------------------------------------------------------------------------
// Refunds and disputes
// ---------------------------------------------------------------------------
async function applyChargeRefund(id: string, deps: WebhookDeps): Promise<Outcome> {
  const ch = await deps.api.retrieveCharge(id);
  const res = await rpc<{ status: string; organisation_id?: string; removed?: number; voided?: number }>(
    deps.db,
    'record_charge_refund',
    {
      p_payment_intent: idOf(ch.payment_intent as string | { id: string } | null),
      p_charge: ch.id,
      p_amount_refunded_total: ch.amount_refunded,
      p_reason: 'Stripe refund',
    },
  );
  if (res.status === 'unknown_payment') {
    await notRecordedYet(ch, deps);
    return review('refund for a payment this application did not record');
  }
  if (res.status === 'applied' && res.organisation_id) {
    await queueBillingEmail(deps.db, res.organisation_id, {
      template: 'refund_confirmed',
      object: `${ch.id}:${ch.amount_refunded}`,
      amount_minor: ch.amount_refunded,
      credits_removed: res.removed ?? res.voided ?? 0,
    });
  }
  return processed(res.organisation_id ?? null);
}

/**
 * Stripe does not order events: a refund or dispute can arrive before the payment it belongs to
 * is recorded (the real test-mode run showed `charge.dispute.created` created before
 * `invoice.paid`). If the charge belongs to a customer of one of our organisations, the event
 * fails with 500 so Stripe retries it once the payment is recorded (or reconciliation has
 * recorded it). A charge of a customer we do not know goes to review instead.
 */
async function notRecordedYet(ch: { customer?: unknown }, deps: WebhookDeps): Promise<void> {
  const customer = idOf((ch.customer ?? null) as string | { id: string } | null);
  if (customer && (await orgForCustomer(deps.db, customer))) {
    throw new Error('PAYMENT_NOT_YET_RECORDED');
  }
}

async function applyDispute(id: string, deps: WebhookDeps): Promise<Outcome> {
  const d = await deps.api.retrieveDispute(id);
  const res = await rpc<{ status: string; organisation_id?: string; dispute?: string }>(deps.db, 'record_dispute', {
    p_payment_intent: idOf(d.payment_intent as string | { id: string } | null),
    p_charge: idOf(d.charge as string | { id: string }),
    p_dispute: d.id,
    p_stripe_status: d.status,
  });
  if (res.status === 'unknown_payment') {
    await notRecordedYet(await deps.api.retrieveCharge(idOf(d.charge as string | { id: string })!), deps);
    return review('dispute for a payment this application did not record');
  }
  if (res.status === 'review') return review('second dispute on one payment', res.organisation_id ?? null);
  if (res.status === 'applied') {
    await queueBillingEmail(deps.db, res.organisation_id ?? null, {
      template: 'billing_review_alert',
      object: `${d.id}:${res.dispute}`,
      reason: `payment dispute ${res.dispute === 'open' ? 'opened' : res.dispute}`,
    });
  }
  return processed(res.organisation_id ?? null);
}

// ---------------------------------------------------------------------------
// Reconciliation: re-apply recent paid sessions and invoices that have no recorded payment.
// Safe because every handler is idempotent. Heals missed or failed webhook deliveries.
// ---------------------------------------------------------------------------
export async function reconcileRecentPayments(deps: WebhookDeps, sinceSeconds = 72 * 3600) {
  const found = await findUnreconciledPayments(deps, sinceSeconds);
  const r = await applyReconcileBatch(deps, found.sessions, found.invoices);
  return { ...r, checked: found.checked };
}

/**
 * Lists paid checkout sessions and subscription invoices of the window that have no recorded
 * payment (missed or failed webhooks). Stripe ids only; sorted, so batches are deterministic.
 */
export async function findUnreconciledPayments(deps: WebhookDeps, sinceSeconds = 72 * 3600) {
  const createdAfter = Math.floor(Date.now() / 1000) - sinceSeconds;
  const [sessions, invoices] = await Promise.all([
    deps.api.listCompletedCheckoutSessions(createdAfter),
    deps.api.listPaidInvoices(createdAfter),
  ]);
  const ours = sessions.filter((s) => s.mode === 'payment' && s.payment_status === 'paid');
  const subscriptionInvoices = invoices.filter((i) => invoiceSubscriptionId(i));
  const known = new Set(
    await rpc<string[]>(deps.db, 'known_stripe_payments', {
      p_sessions: ours.map((s) => s.id),
      p_invoices: subscriptionInvoices.map((i) => i.id),
    }),
  );
  return {
    checked: ours.length + subscriptionInvoices.length,
    sessions: ours
      .map((s) => s.id)
      .filter((id) => !known.has(id))
      .sort(),
    invoices: subscriptionInvoices
      .map((i) => i.id)
      .filter((id) => !known.has(id))
      .sort(),
  };
}

/** Applies missed payments by id. Idempotent: an object applied meanwhile is recognised and skipped. */
export async function applyReconcileBatch(deps: WebhookDeps, sessions: string[], invoices: string[]) {
  const result = { checked: sessions.length + invoices.length, applied: 0, review: 0, failed: 0 };
  for (const id of sessions) {
    await tally(deps, result, id, () => applyCheckoutSession(id, deps, { asyncFailed: false }));
  }
  for (const id of invoices) {
    await tally(deps, result, id, () => applyInvoicePaid(id, deps));
  }
  return result;
}

async function tally(
  deps: WebhookDeps,
  r: { applied: number; review: number; failed: number },
  objectId: string,
  fn: () => Promise<Outcome>,
) {
  try {
    const o = await fn();
    if (o.status === 'processed') {
      r.applied++;
    } else {
      r.review++;
      await rpc(deps.db, 'record_billing_review', {
        p_org: o.organisationId ?? null,
        p_object: objectId,
        p_reason: o.note ?? 'needs review',
      });
      await alertReview(deps, o, objectId);
    }
  } catch {
    r.failed++;
  }
}
