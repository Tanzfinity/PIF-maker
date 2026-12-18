/**
 * Stage 7.4b Option O-1 (spec revision 6, §13 O-T6): reference copy of the 3850 invoice path.
 *
 * Test support only; never imported by application code. Every declaration between the COPIED
 * markers is byte-identical to `lib/payments/webhook.ts` at 39e04be (checked by the O-T14 pin
 * test). `handleStripeWebhook` is the 39e04be handler with the single substitution
 * `dispatch(` -> `referenceDispatch(`. The only new code is `referenceDispatch` and
 * `referenceReconcileInvoices` (the 39e04be invoice loop of `applyReconcileBatch`).
 */
/* eslint-disable */
import type { SupabaseClient } from '@supabase/supabase-js';
import { queueBillingEmail } from '@/lib/payments/emails';
import { idOf, isoFromUnix, type Invoice, type StripeEvent } from '@/lib/payments/stripe';
import {
  classifyInvoice,
  dispatch,
  observeSubscription,
  paymentJsonFromInvoice,
  type EventContext,
  type Outcome,
  type StoredTerms,
  type WebhookDeps,
} from '@/lib/payments/webhook';

// ---- COPIED (39e04be) ----
const NO_EVENT: EventContext = { eventId: null, source: 'reconciliation' };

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

type OpenPlanChange = {
  id: string;
  organisation_id: string;
  stripe_schedule_id: string | null;
  to_stripe_price_id: string;
  effective_at: string;
};

function singleOpen(c: { open_request: OpenPlanChange | null; open_request_count: number }): OpenPlanChange | null {
  if (c.open_request_count > 1) throw new Error('plan_change_requests: multiple open requests');
  return c.open_request;
}

function invoiceSubscriptionId(inv: Invoice): string | null {
  return idOf((inv.parent?.subscription_details?.subscription ?? null) as string | { id: string } | null);
}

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

export const DEFERRAL_WINDOW_MS = 24 * 3600 * 1000;

type InvoiceContext = {
  period_line: number | null;
  period_start: string;
  open_request: OpenPlanChange | null;
  open_request_count: number;
  terms: StoredTerms | null;
};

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

function deferIfAwaitingAcceptance(deps: WebhookDeps, open: OpenPlanChange | null, periodStart: number) {
  if (!open) return;
  const boundary = new Date(open.effective_at).getTime();
  const now = (deps.now?.() ?? new Date()).getTime();
  if (boundary <= periodStart * 1000 && now < boundary + DEFERRAL_WINDOW_MS) {
    throw new Error('PLAN_CHANGE_IN_TRANSITION: invoice deferred until the plan change is accepted');
  }
}

async function billedProductKey(db: SupabaseClient, inv: Invoice): Promise<string | null> {
  for (const l of inv.lines?.data ?? []) {
    const price = linePrice(l);
    if (!price || (l.amount ?? 0) < 0) continue;
    const key = await rpc<string | null>(db, 'product_for_stripe_price', { p_price: price });
    if (key && key.startsWith('plan_')) return key;
  }
  return null;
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

// ---- HANDLER (39e04be, one substitution) ----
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
    const outcome = await referenceDispatch(event, deps);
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

// ---- NEW (reference dispatcher and reconciliation driver) ----
export { handleStripeWebhook as referenceHandleStripeWebhook };

/** Invoice events go to the 3850 reference path; every other event to production `dispatch`. */
export async function referenceDispatch(event: StripeEvent, deps: WebhookDeps): Promise<Outcome> {
  const obj = event.data.object as { id: string };
  const ctx: EventContext = { eventId: event.id, source: 'webhook' };
  switch (event.type) {
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      return applyInvoicePaid(obj.id, deps, ctx);
    case 'invoice.payment_failed':
      return applyInvoiceFailed(obj.id, deps, ctx);
    default:
      return dispatch(event, deps);
  }
}

/** The invoice part of `applyReconcileBatch` at 39e04be (no sessions), on the reference path. */
export async function referenceReconcileInvoices(deps: WebhookDeps, invoices: string[]) {
  const result = { checked: invoices.length, applied: 0, review: 0, failed: 0 };
  for (const id of invoices) {
    await tally(deps, result, id, () => applyInvoicePaid(id, deps));
  }
  return result;
}

/** The 3850 helpers, exposed for the O-T5 comparisons (C-2 period, billed product, deferral). */
export const reference = { invoiceContext, deferIfAwaitingAcceptance, billedProductKey, linePrice };
export const REFERENCE_COPIED = [
  'NO_EVENT',
  'review',
  'processed',
  'rpc',
  'alertReview',
  'DUPLICATE_SUBSCRIPTION',
  'OpenPlanChange',
  'singleOpen',
  'invoiceSubscriptionId',
  'InvoiceLine',
  'linePrice',
  'isProration',
  'DEFERRAL_WINDOW_MS',
  'InvoiceContext',
  'invoiceContext',
  'deferIfAwaitingAcceptance',
  'billedProductKey',
  'applyInvoicePaid',
  'applyInvoiceFailed',
  'tally',
] as const;
