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
  /** Stage 7.4b: the clock for the invoice deferral window (tests inject one). */
  now?: () => Date;
};

/**
 * `reviewRecorded`: the database already recorded this review (Stage 7.4a: a subscription change
 * writes its own `billing.review_required` per change), so reconciliation does not record a second
 * one.
 */
export type Outcome = {
  status: 'processed' | 'needs_review';
  organisationId?: string | null;
  note?: string;
  reviewRecorded?: boolean;
};

/** Stage 7.4a (§C.1): where a subscription or invoice read comes from. */
export type EventContext = { eventId: string | null; source: 'webhook' | 'invoice' | 'reconciliation' };
const NO_EVENT: EventContext = { eventId: null, source: 'reconciliation' };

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
  const ctx: EventContext = { eventId: event.id, source: 'webhook' };
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.expired':
      return applyCheckoutSession(obj.id, deps, { asyncFailed: false }, ctx);
    case 'checkout.session.async_payment_failed':
      return applyCheckoutSession(obj.id, deps, { asyncFailed: true }, ctx);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      return applySubscription(obj.id, deps, ctx);
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      return applyInvoicePaid(obj.id, deps, ctx);
    case 'invoice.payment_failed':
      return applyInvoiceFailed(obj.id, deps, ctx);
    case 'charge.refunded':
      return applyChargeRefund(obj.id, deps);
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
      return applyDispute(obj.id, deps);
    case 'subscription_schedule.created':
    case 'subscription_schedule.updated':
    case 'subscription_schedule.released':
    case 'subscription_schedule.canceled':
    case 'subscription_schedule.aborted':
      return applySchedule(obj.id, event.type, deps, ctx);
    case 'subscription_schedule.completed':
    case 'subscription_schedule.expiring':
      return processed(null, 'informational schedule event');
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

async function applyCheckoutSession(
  id: string,
  deps: WebhookDeps,
  opts: { asyncFailed: boolean },
  ctx: EventContext = NO_EVENT,
): Promise<Outcome> {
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
    return applySubscription(sub, deps, ctx);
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
//
// Stage 7.4a (docs/reviews/milestone-7-stage-4a-specification.md §C.2): the subscription is read
// from Stripe and handed to `observe_subscription`, which compares Stripe's terms (price, plan,
// interval, credits, billing anchor) with the stored ones. A difference never overwrites the
// stored terms (D76-A): it is recorded once for review and the subscription is held, so no new
// period's credits are granted until staff resolve it. Status, period and cancellation still
// follow Stripe.
// ---------------------------------------------------------------------------
const TERMINAL = new Set(['canceled', 'incomplete_expired']);

/** The stored terms invoices are classified against (never Stripe's current price). */
export type StoredTerms = {
  product_key: string;
  stripe_price_id: string | null;
  amount_minor: number;
  currency: string;
  interval: 'month' | 'year';
  credits_per_period: number;
};

export type Observation = {
  outcome: Outcome;
  /** A change of terms awaits review: no regular invoice is recorded. */
  held: boolean;
  /** Null when nothing was stored or synced (attribution, items, unknown price, duplicate). */
  terms: StoredTerms | null;
  /**
   * Stage 7.4b (§5.2 step 11): Stripe already reports the plan-change target but its period has
   * not advanced. Nothing was written; an invoice defers, a subscription event is acknowledged.
   */
  inTransition?: boolean;
};

/** Stage 7.4b (§8.3, L-4): the note of a subscription event acknowledged during a transition. */
export const PLAN_CHANGE_IN_TRANSITION_NOTE = 'plan change in transition; reconciliation follows';

/** Stage 7.4b: the open plan-change request of a subscription (one indexed read). */
type OpenPlanChange = {
  id: string;
  organisation_id: string;
  stripe_schedule_id: string | null;
  to_stripe_price_id: string;
  effective_at: string;
};

/**
 * Stage 7.4b performance correction (migration 3850; spec §C.1, §G.1): the reads that observation
 * makes before observe_subscription, in one request (public.subscription_observation_context).
 */
type ObservationContext = {
  product_key: string | null;
  stored: boolean;
  conflict: boolean;
  open_request: OpenPlanChange | null;
  open_request_count: number;
};

/** Spec §C.2, §G.1: the invoice's own period, its open request and its terms (one request). */
type InvoiceContext = {
  period_line: number | null;
  period_start: string;
  open_request: OpenPlanChange | null;
  open_request_count: number;
  terms: StoredTerms | null;
};

/** The single open request; more than one is an error, as the former maybeSingle() read raised. */
function singleOpen(c: { open_request: OpenPlanChange | null; open_request_count: number }): OpenPlanChange | null {
  if (c.open_request_count > 1) throw new Error('plan_change_requests: multiple open requests');
  return c.open_request;
}

const unixOfIso = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

/**
 * Stage 7.4b step E (§5.2): the subscription reports the target price but no schedule (already
 * released). The request's own schedule is passed as evidence only if Stripe shows it released
 * from this subscription with the request's target and boundary; otherwise null, and acceptance
 * fails closed at step 4.
 */
async function releasedScheduleEvidence(
  deps: WebhookDeps,
  r: OpenPlanChange,
  subscriptionId: string,
): Promise<string | null> {
  if (!r.stripe_schedule_id) return null;
  const sched = await deps.api.retrieveSubscriptionSchedule(r.stripe_schedule_id);
  if (sched.livemode && !deps.allowLive) return null;
  const last = sched.phases?.[sched.phases.length - 1];
  const lastPrice = idOf((last?.items?.[0]?.price ?? null) as string | { id: string } | null);
  const ok =
    ['released', 'completed'].includes(sched.status) &&
    idOf(sched.released_subscription as string | { id: string } | null) === subscriptionId &&
    lastPrice === r.to_stripe_price_id &&
    last?.start_date === unixOfIso(r.effective_at);
  return ok ? sched.id : null;
}

/** Enqueues the release of a schedule its request still owns (idempotent per request). */
export async function enqueueScheduleRelease(db: SupabaseClient, org: string | null, requestId: string) {
  const { error } = await db.rpc('enqueue_job', {
    p_kind: 'billing_schedule_release',
    p_org: org,
    p_payload: { request_id: requestId },
    p_key: `schedule_release:${requestId}`,
  });
  if (error) throw new Error(`enqueue_job: ${error.message}`);
}

export const TERMS_CHANGED = 'subscription terms changed in Stripe; stored terms kept';

export async function observeSubscription(
  id: string,
  deps: WebhookDeps,
  ctx: EventContext = NO_EVENT,
): Promise<Observation> {
  const none = (outcome: Outcome): Observation => ({ outcome, held: false, terms: null });
  const sub = await deps.api.retrieveSubscription(id);
  const org = await orgForCustomer(deps.db, idOf(sub.customer as string | { id: string }));
  if (!org || (metadataOrg(sub.metadata) && metadataOrg(sub.metadata) !== org)) {
    return none(review('subscription cannot be attributed to an organisation', org));
  }
  const items = sub.items?.data ?? [];
  if (items.length !== 1 || (items[0].quantity ?? 1) !== 1) return none(review('unexpected subscription items', org));
  const item = items[0];
  // Spec §G.2: price recognition, stored subscription, live duplicate and open request in one
  // read-only request, evaluated in the same order as the separate reads it replaces.
  const c = await rpc<ObservationContext>(deps.db, 'subscription_observation_context', {
    p_org: org,
    p_stripe_subscription_id: sub.id,
    p_price: item.price.id,
  });
  const found = c.product_key;
  const productKey = found && found.startsWith('plan_') ? found : null;
  // A price that is no plan: reviewed as today unless the subscription is already stored, in which
  // case it is recorded as a `price` change and status and cancellation still sync (C6).
  if (!productKey && !c.stored) {
    return none(review('price is not one of our plans', org));
  }

  // Never merged or cancelled automatically: an administrator decides (and refunds).
  if (!TERMINAL.has(sub.status) && c.conflict) return none(review(DUPLICATE_SUBSCRIPTION, org));

  // Stage 7.4b: the live schedule, or the released-schedule evidence of the open request (step E).
  const liveSchedule = idOf((sub.schedule ?? null) as string | { id: string } | null);
  const open = singleOpen(c);
  let scheduleParam = liveSchedule;
  if (open && !liveSchedule && item.price.id === open.to_stripe_price_id) {
    scheduleParam = await releasedScheduleEvidence(deps, open, sub.id);
  }

  const res = await rpc<{ status: 'synced' | 'held' | 'in_transition'; new_changes: string[]; terms: StoredTerms }>(
    deps.db,
    'observe_subscription',
    {
      p_org: org,
      p_stripe_subscription_id: sub.id,
      p_price_id: item.price.id,
      p_product_key: productKey,
      p_status: sub.status,
      p_billing_cycle_anchor: isoFromUnix(sub.billing_cycle_anchor),
      p_current_period_start: isoFromUnix(item.current_period_start),
      p_current_period_end: isoFromUnix(item.current_period_end),
      p_cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at !== null,
      p_canceled_at: isoFromUnix(sub.canceled_at),
      p_source: ctx.source,
      p_event_id: ctx.eventId,
      p_stripe_schedule_id: scheduleParam,
    },
  );
  // Stage 7.4b (§8.3, L-4): nothing was written; no e-mail; the event is acknowledged and the
  // next observation (event, hourly sweep, R-opt) re-reads Stripe and captures the state.
  if (res.status === 'in_transition') {
    return {
      outcome: processed(org, PLAN_CHANGE_IN_TRANSITION_NOTE),
      held: true,
      terms: res.terms,
      inTransition: true,
    };
  }
  // Stage 7.4b reconciliation R (§8.3): the open request's schedule is no longer attached before
  // the boundary, so the change will not happen. Withdrawn (system); the release is confirmed by
  // the release job, which finds the schedule released or releases a schedule it still owns.
  if (open && scheduleParam !== open.stripe_schedule_id && item.current_period_start < unixOfIso(open.effective_at)) {
    const w = await rpc<{ outcome?: string }>(deps.db, 'withdraw_plan_change', {
      p_request: open.id,
      p_reason: 'schedule_detached',
      p_actor: null,
      p_stripe_event: ctx.eventId,
    });
    if (w.outcome === 'withdrawn') await enqueueScheduleRelease(deps.db, org, open.id);
  }
  // E-mails name the stored plan: a pending change is not the customer's plan until reviewed.
  const plan = res.terms.product_key;
  if (sub.status === 'canceled') {
    await queueBillingEmail(deps.db, org, { template: 'subscription_ended', object: sub.id, plan });
  } else if (sub.cancel_at_period_end || sub.cancel_at !== null) {
    const endsAt = sub.cancel_at ?? item.current_period_end;
    await queueBillingEmail(deps.db, org, {
      template: 'cancellation_scheduled',
      object: `${sub.id}:${endsAt}`,
      plan,
      period_end: isoFromUnix(endsAt),
    });
  }
  if (res.status === 'synced') return { outcome: processed(org), held: false, terms: res.terms };
  const outcome =
    res.new_changes.length > 0
      ? { ...review(TERMS_CHANGED, org), reviewRecorded: true }
      : processed(org, 'change pending review');
  return { outcome, held: true, terms: res.terms };
}

async function applySubscription(id: string, deps: WebhookDeps, ctx: EventContext = NO_EVENT): Promise<Outcome> {
  return (await observeSubscription(id, deps, ctx)).outcome;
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

export type NonStandardReason =
  | 'proration'
  | 'change_pending'
  | 'multiple_or_missing_lines'
  | 'price_not_stored_product'
  | 'currency_mismatch'
  | 'amount_mismatch';

type InvoiceLine = NonNullable<Invoice['lines']>['data'][number];

const linePrice = (l: InvoiceLine) => idOf((l.pricing?.price_details?.price ?? null) as string | { id: string } | null);

function isProration(l: InvoiceLine): boolean {
  const parent = l.parent as
    | {
        subscription_item_details?: { proration?: boolean } | null;
        invoice_item_details?: { proration?: boolean } | null;
      }
    | null
    | undefined;
  return parent?.subscription_item_details?.proration === true || parent?.invoice_item_details?.proration === true;
}

export type InvoiceClass =
  | { regular: true; period: { start: number; end: number } }
  | { regular: false; reason: NonStandardReason; period: { start: number; end: number } };

/**
 * Stage 7.4a (§A.1): a paid subscription invoice is regular only if no change is pending, it has
 * exactly one line, priced at the **stored** product's price, that line is no proration, and its
 * currency and (with tax off) total match the stored product. Anything else is non-standard.
 * Pure: reads only the invoice and the stored terms, never Stripe's current price (C5).
 */
export function classifyInvoice(
  inv: Invoice,
  terms: StoredTerms,
  held: boolean,
  taxMode: WebhookDeps['taxMode'],
): InvoiceClass {
  const lines = inv.lines?.data ?? [];
  const ownLine = lines.find((l) => !isProration(l) && linePrice(l) === terms.stripe_price_id);
  const ref = ownLine ?? lines[0];
  const period = ref
    ? { start: ref.period.start, end: ref.period.end }
    : { start: inv.period_start, end: inv.period_end };
  const non = (reason: NonStandardReason): InvoiceClass => ({ regular: false, reason, period });
  if (lines.some(isProration)) return non('proration');
  if (held) return non('change_pending');
  if (lines.length !== 1) return non('multiple_or_missing_lines');
  if (!terms.stripe_price_id || linePrice(lines[0]) !== terms.stripe_price_id) return non('price_not_stored_product');
  if ((inv.currency ?? '').toUpperCase() !== terms.currency.toUpperCase()) return non('currency_mismatch');
  if (taxMode === 'off' && (inv.total ?? 0) !== terms.amount_minor) return non('amount_mismatch');
  return { regular: true, period };
}

/** The plan actually billed: the first charged line whose price is one of our plans. */
async function billedProductKey(db: SupabaseClient, inv: Invoice): Promise<string | null> {
  for (const l of inv.lines?.data ?? []) {
    const price = linePrice(l);
    if (!price || (l.amount ?? 0) < 0) continue;
    const key = await rpc<string | null>(db, 'product_for_stripe_price', { p_price: price });
    if (key && key.startsWith('plan_')) return key;
  }
  return null;
}

/**
 * Stage 7.4b (§9.1) with the performance correction (migration 3850; spec §C.2, §G.3; U-1): one
 * request for the invoice's own period (the line priced at one of our plans, else the first line,
 * else the invoice period), the open request and the stored terms of that period (terms history).
 * Called only after observe_subscription has returned, so an acceptance it made is seen; never
 * replaced by the observation's earlier open-request read. Shared by paid and failed invoices.
 */
async function invoiceContext(
  deps: WebhookDeps,
  org: string,
  subId: string,
  inv: Invoice,
  fallback: StoredTerms,
): Promise<{ periodStart: number; open: OpenPlanChange | null; terms: StoredTerms }> {
  const lines = inv.lines?.data ?? [];
  const fallbackStart = lines[0]?.period.start ?? inv.period_start;
  const c = await rpc<InvoiceContext>(deps.db, 'invoice_classification_context', {
    p_org: org,
    p_stripe_subscription_id: subId,
    p_line_prices: lines.map((l) => linePrice(l)),
    p_line_starts: lines.map((l) => isoFromUnix(l.period.start)),
    p_fallback_start: isoFromUnix(fallbackStart),
  });
  const periodStart = c.period_line === null ? fallbackStart : lines[c.period_line - 1].period.start;
  return { periodStart, open: singleOpen(c), terms: c.terms ?? fallback };
}

/** Stage 7.4b (§5.4, OD-5): the deferral window after the boundary while acceptance is outstanding. */
export const DEFERRAL_WINDOW_MS = 24 * 3600 * 1000;

/**
 * Stage 7.4b (§5.4 step 3): an invoice for a period at or after an open request's boundary is not
 * classified until the change is accepted, for at most 24 hours after the boundary. The error
 * makes the webhook answer 500 (Stripe retries) and reconciliation retry later; nothing is recorded.
 */
function deferIfAwaitingAcceptance(deps: WebhookDeps, open: OpenPlanChange | null, periodStart: number) {
  if (!open) return;
  const boundary = new Date(open.effective_at).getTime();
  const now = (deps.now?.() ?? new Date()).getTime();
  if (boundary <= periodStart * 1000 && now < boundary + DEFERRAL_WINDOW_MS) {
    throw new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted');
  }
}

async function applyInvoicePaid(id: string, deps: WebhookDeps, ctx: EventContext = NO_EVENT): Promise<Outcome> {
  const inv = await deps.api.retrieveInvoice(id);
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return processed(null, 'not a subscription invoice');
  if (inv.status !== 'paid') return processed(null, `invoice status ${inv.status}`);

  // Make sure the subscription is observed first: events may arrive in any order.
  const o = await observeSubscription(subId, deps, { ...ctx, source: 'invoice' });
  if (o.inTransition) throw new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted');
  if (!o.terms) return o.outcome; // nothing stored: no payment row, as before
  const org = o.outcome.organisationId as string;
  // A change this read detected is alerted on its own; the invoice gets its own outcome below.
  if (o.outcome.status === 'needs_review') await alertReview(deps, o.outcome, subId);

  // Stage 7.4b (§9): classified against the terms of the invoice's own period.
  const { periodStart, open, terms } = await invoiceContext(deps, org, subId, inv, o.terms);
  deferIfAwaitingAcceptance(deps, open, periodStart);

  const payment = paymentJsonFromInvoice(inv, deps.taxMode);
  let cls = classifyInvoice(inv, terms, o.held, deps.taxMode);
  if (cls.regular) {
    try {
      const res = await rpc<{ payment_id: string }>(deps.db, 'record_invoice_paid', {
        p_org: org,
        p_stripe_subscription_id: subId,
        p_stripe_invoice_id: inv.id,
        p_period_start: isoFromUnix(cls.period.start),
        p_period_end: isoFromUnix(cls.period.end),
        p_payment: payment,
        p_product_key: terms.product_key,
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
          plan: terms.product_key,
          amount_minor: payment.amount_total_minor,
          period_start: isoFromUnix(cls.period.start),
          period_end: isoFromUnix(cls.period.end),
        });
      }
      return processed(org);
    } catch (e) {
      // Defence in depth: a change recorded between the read and the write holds the invoice.
      if (!(e instanceof Error && /CHANGE_PENDING/.test(e.message))) throw e;
      cls = { regular: false, reason: 'change_pending', period: cls.period };
    }
  }

  // Non-standard (§E): recorded and linked for refunds and disputes, never grants, never extends
  // paid_through. Amounts are clamped to zero for credit invoices (payments amounts are >= 0).
  const res = await rpc<{ status: 'recorded' | 'duplicate'; billing_class?: string; payment_id: string }>(
    deps.db,
    'record_invoice_non_standard',
    {
      p_org: org,
      p_stripe_subscription_id: subId,
      p_stripe_invoice_id: inv.id,
      p_period_start: isoFromUnix(cls.period.start),
      p_period_end: isoFromUnix(cls.period.end),
      p_payment: {
        ...payment,
        amount_subtotal_minor: Math.max(payment.amount_subtotal_minor, 0),
        amount_tax_minor: Math.max(payment.amount_tax_minor, 0),
        amount_total_minor: Math.max(payment.amount_total_minor, 0),
      },
      p_billed_product_key: await billedProductKey(deps.db, inv),
      p_reason: cls.reason,
      p_product_key: terms.product_key,
    },
  );
  await rpc(deps.db, 'link_payment_charge', {
    p_payment: res.payment_id,
    p_payment_intent: payment.payment_intent,
    p_charge: payment.charge,
  });
  // A repeat (invoice.paid and invoice.payment_succeeded, or reconciliation) raises no second review.
  if (res.status === 'duplicate') return processed(org, 'invoice already recorded');
  return review(`non-standard subscription invoice: ${cls.reason}`, org);
}

async function applyInvoiceFailed(id: string, deps: WebhookDeps, ctx: EventContext = NO_EVENT): Promise<Outcome> {
  const inv = await deps.api.retrieveInvoice(id);
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return processed(null, 'not a subscription invoice');
  if (inv.status === 'paid') return processed(null, 'invoice already paid');
  const o = await observeSubscription(subId, deps, { ...ctx, source: 'invoice' });
  if (o.inTransition) throw new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted');
  if (!o.terms) return o.outcome;
  const org = o.outcome.organisationId as string;
  if (o.outcome.status === 'needs_review') await alertReview(deps, o.outcome, subId);
  // Stage 7.4b (§9.2): the failed payment names the product of its own period.
  const { periodStart, open, terms } = await invoiceContext(deps, org, subId, inv, o.terms);
  deferIfAwaitingAcceptance(deps, open, periodStart);
  // Recorded, never grants credits, never moves paid_through. A paid invoice later replaces it.
  await rpc(deps.db, 'record_payment_failed', {
    p_org: org,
    p_stripe_subscription_id: subId,
    p_stripe_invoice_id: inv.id,
    p_payment: paymentJsonFromInvoice(inv, deps.taxMode),
    p_product_key: terms.product_key,
  });
  await queueBillingEmail(deps.db, org, {
    template: 'renewal_failed',
    object: inv.id,
    plan: terms.product_key,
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
  r: { applied: number; review: number; failed: number; errors?: { id: string; error: string }[] },
  objectId: string,
  fn: () => Promise<Outcome>,
) {
  try {
    const o = await fn();
    if (o.status === 'processed') {
      r.applied++;
    } else {
      r.review++;
      // Stage 7.4a: a review the database already recorded is not recorded a second time.
      if (!o.reviewRecorded) {
        await rpc(deps.db, 'record_billing_review', {
          p_org: o.organisationId ?? null,
          p_object: objectId,
          p_reason: o.note ?? 'needs review',
        });
      }
      await alertReview(deps, o, objectId);
    }
  } catch (e) {
    r.failed++;
    // Our own error codes and Stripe object ids only, never payload content.
    r.errors?.push({ id: objectId, error: (e instanceof Error ? e.message : 'unexpected error').slice(0, 200) });
  }
}

// ---------------------------------------------------------------------------
// Stage 7.4a R-opt: daily subscription reconciliation. Re-reads stored live subscriptions from
// Stripe (read-only) and observes them, so a missed `customer.subscription.updated` is still
// detected. It modifies nothing in Stripe, accepts no change, and records no payment. The only
// database writes are those of `observe_subscription`: status, period and cancellation, a change
// record and its review (once per difference), and the current-period top-up that every
// subscription read and the daily allowance batch already perform (`ensure_allowance_locked`,
// which grants only periods already paid by regular invoices).
// ---------------------------------------------------------------------------
export type SubscriptionCheckResult = {
  checked: number;
  applied: number;
  review: number;
  failed: number;
  errors: { id: string; error: string }[];
};

export async function checkSubscriptions(
  deps: WebhookDeps,
  stripeSubscriptionIds: string[],
  opts: { beforeEach?: () => void; pauseMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<SubscriptionCheckResult> {
  const r: SubscriptionCheckResult = { checked: 0, applied: 0, review: 0, failed: 0, errors: [] };
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (const [i, id] of stripeSubscriptionIds.entries()) {
    opts.beforeEach?.(); // the job deadline: throws, and the retry re-checks the batch (idempotent)
    if (i > 0 && opts.pauseMs) await sleep(opts.pauseMs); // paced Stripe reads
    r.checked++;
    await tally(deps, r, id, async () => (await observeSubscription(id, deps, NO_EVENT)).outcome);
  }
  return r;
}

// ---------------------------------------------------------------------------
// Stage 7.4b: subscription schedule events (§8.4). The schedule is fetched, never trusted from the
// payload. Ownership is looked up by schedule id: only the current owner (open ownership interval)
// is ever changed; superseded and other historical rows never are; metadata never confers
// ownership (only the resolver adopts, after its checks). The subscription is observed first, so
// acceptance always precedes the completion-versus-withdrawal decision. Credit-free.
// ---------------------------------------------------------------------------
type ScheduleOwnerRow = {
  id: string;
  organisation_id: string;
  status: string;
  stripe_subscription_id: string;
  to_stripe_price_id: string;
  effective_at: string;
  supersedes_request_id: string | null;
  schedule_owned_from: string | null;
  schedule_owned_until: string | null;
};

const WITHDRAW_REASON: Record<string, string> = {
  'subscription_schedule.released': 'schedule_released',
  'subscription_schedule.canceled': 'schedule_canceled',
  'subscription_schedule.aborted': 'subscription_ended',
};

async function applySchedule(id: string, type: string, deps: WebhookDeps, ctx: EventContext): Promise<Outcome> {
  const sched = await deps.api.retrieveSubscriptionSchedule(id);
  if (sched.livemode && !deps.allowLive) return review('live schedule at a test-mode endpoint');
  const customer = idOf(sched.customer as string | { id: string });
  const org = await orgForCustomer(deps.db, customer);
  const subId =
    idOf(sched.subscription as string | { id: string } | null) ??
    idOf(sched.released_subscription as string | { id: string } | null);

  // Observe the subscription first (acceptance before any request decision).
  if (org && subId) {
    const o = await observeSubscription(subId, deps, ctx);
    if (o.outcome.status === 'needs_review') await alertReview(deps, o.outcome, subId);
  }

  const { data, error } = await deps.db
    .from('plan_change_requests')
    .select(
      'id, organisation_id, status, stripe_subscription_id, to_stripe_price_id, effective_at, supersedes_request_id, schedule_owned_from, schedule_owned_until',
    )
    .eq('stripe_schedule_id', sched.id);
  if (error) throw new Error(`plan_change_requests: ${error.message}`);
  const rows = (data ?? []) as ScheduleOwnerRow[];
  const owner = rows.find((r) => r.schedule_owned_from !== null && r.schedule_owned_until === null) ?? null;
  const attached = sched.status === 'active' || sched.status === 'not_started';

  if (!owner) {
    if (rows.length > 0) {
      // History only: ownership ended when a release was confirmed. No request changes.
      if (!attached) {
        await rpc(deps.db, 'mark_plan_change_released', { p_request: rows[0].id, p_stripe_event: ctx.eventId });
        return processed(rows[0].organisation_id, 'schedule event for an ended ownership');
      }
      return review('schedule attached to a subscription with no current owning request', rows[0].organisation_id);
    }
    // No row carries the schedule: the creation window (resolver), or a foreign schedule.
    const named = (sched.metadata as Record<string, string> | null)?.pif_request_id;
    if (named && /^[0-9a-f-]{36}$/.test(named)) {
      const { data: p } = await deps.db
        .from('plan_change_requests')
        .select('id, organisation_id, status, stripe_schedule_id, supersedes_request_id')
        .eq('id', named)
        .maybeSingle();
      if (
        p &&
        p.status === 'pending' &&
        !p.stripe_schedule_id &&
        !p.supersedes_request_id &&
        p.organisation_id === org
      ) {
        await enqueueResolve(deps.db, p.organisation_id as string, p.id as string);
        return processed(org, 'creation window: resolver enqueued');
      }
    }
    if (type === 'subscription_schedule.created' || attached) {
      return review('schedule not created by PIF Studio', org);
    }
    return processed(org, 'informational schedule event');
  }

  switch (type) {
    case 'subscription_schedule.created':
      return processed(owner.organisation_id);
    case 'subscription_schedule.updated': {
      if (owner.status !== 'open' || !attached) return processed(owner.organisation_id);
      const last = sched.phases?.[sched.phases.length - 1];
      const target = idOf((last?.items?.[0]?.price ?? null) as string | { id: string } | null);
      if (target === owner.to_stripe_price_id) return processed(owner.organisation_id);
      const { data: repl } = await deps.db
        .from('plan_change_requests')
        .select('to_stripe_price_id')
        .eq('supersedes_request_id', owner.id)
        .eq('status', 'pending')
        .maybeSingle();
      if (repl && repl.to_stripe_price_id === target) return processed(owner.organisation_id);
      // Edited in Stripe: review; the request stays open (acceptance fails closed on a mismatch).
      await rpc(deps.db, 'audit_plan_change_schedule', {
        p_request: owner.id,
        p_event: 'mismatch',
        p_stripe_event: ctx.eventId,
      });
      return { ...review('plan change schedule edited in Stripe', owner.organisation_id), reviewRecorded: true };
    }
    default: {
      // released / canceled / aborted. Re-read the owner after the observation (it may be applied).
      const { data: cur, error: e2 } = await deps.db
        .from('plan_change_requests')
        .select('status')
        .eq('id', owner.id)
        .single();
      if (e2) throw new Error(`plan_change_requests: ${e2.message}`);
      const status = cur.status as string;
      if (status === 'pending') {
        await enqueueResolve(deps.db, owner.organisation_id, owner.id);
        return processed(owner.organisation_id, 'pending request: resolver enqueued');
      }
      if (status === 'open') {
        const live = await deps.api.retrieveSubscription(owner.stripe_subscription_id);
        const start = live.items?.data?.[0]?.current_period_start ?? 0;
        if (start >= unixOfIso(owner.effective_at)) {
          // At or after the boundary: awaiting acceptance; the sweep stalls it after 24 hours.
          return processed(owner.organisation_id, 'schedule ended at the boundary; awaiting acceptance');
        }
        await rpc(deps.db, 'withdraw_plan_change', {
          p_request: owner.id,
          p_reason: WITHDRAW_REASON[type],
          p_actor: null,
          p_stripe_event: ctx.eventId,
        });
      }
      if (attached) return processed(owner.organisation_id, 'schedule still attached');
      await rpc(deps.db, 'mark_plan_change_released', { p_request: owner.id, p_stripe_event: ctx.eventId });
      return processed(owner.organisation_id);
    }
  }
}

/**
 * Enqueues the resolver for a pending request (idempotent per request). From an event it runs
 * 15 minutes later, so it never races the request that is still being processed (§6.4: the
 * resolver settles requests pending for more than 15 minutes); the sweep enqueues it with no delay.
 */
export const RESOLVE_DELAY_MS = 15 * 60 * 1000;
export async function enqueueResolve(
  db: SupabaseClient,
  org: string | null,
  requestId: string,
  delayMs = RESOLVE_DELAY_MS,
) {
  const { error } = await db.rpc('enqueue_job', {
    p_kind: 'billing_plan_change_resolve',
    p_org: org,
    p_payload: { request_id: requestId },
    p_key: `plan_change_resolve:${requestId}`,
    p_run_after: new Date(Date.now() + delayMs).toISOString(),
  });
  if (error) throw new Error(`enqueue_job: ${error.message}`);
}
