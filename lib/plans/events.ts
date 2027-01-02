/**
 * What Stripe tells about the plans by number of products. lib/plans/webhook.ts hands over every object
 * that carries our family mark. The organisation is always found through its Stripe customer, never through the mark.
 *
 * A subscription is read, and the stored copy replaced. Repeated, late and swapped events therefore do no harm.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isPlanFamily } from './stripe';
import { idOf, isoFromUnix, type Invoice, type StripeApi, type Subscription } from '@/lib/payments/stripe';
import type { Outcome } from '@/lib/payments/webhook';

type Deps = {
  api: Pick<
    StripeApi,
    | 'retrieveSubscription'
    | 'retrieveSubscriptionSchedule'
    | 'releaseSchedule'
    | 'retrieveInvoice'
    | 'listLiveSubscriptions'
  >;
  db: SupabaseClient;
  allowLive: boolean;
};

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}
const review = (note: string, organisationId?: string | null): Outcome => ({
  status: 'needs_review',
  organisationId,
  note,
});

/**
 * `readAt`: a moment before Stripe was asked. An answer to an earlier question never replaces that to a later one; what
 * is left of the overlap is healed by the next event or the daily check, which read again.
 */
export async function syncPlanSubscription(
  sub: Subscription,
  deps: Deps,
  readAt: Date,
  lookFurther = true,
): Promise<Outcome> {
  if (sub.livemode && !deps.allowLive) return review('live subscription in test mode');
  const org = await rpc<string | null>(deps.db, 'org_for_stripe_customer', {
    p_customer: idOf(sub.customer as string | { id: string }),
  });
  if (!org || sub.metadata?.organisation_id !== org) {
    return review('subscription cannot be attributed to an organisation', org);
  }
  const items = sub.items?.data ?? [];
  if (items.length !== 1 || (items[0].quantity ?? 1) !== 1) return review('unexpected subscription items', org);
  const item = items[0];

  let next: { price: string; at: number } | null = null;
  const scheduleId = idOf((sub.schedule ?? null) as string | { id: string } | null);
  if (scheduleId) {
    const schedule = await deps.api.retrieveSubscriptionSchedule(scheduleId);
    const last = schedule.phases[schedule.phases.length - 1];
    const price = idOf((last?.items[0]?.price ?? null) as string | { id: string } | null);
    if (price && price !== item.price.id) {
      next = { price, at: last.start_date };
    } else if (schedule.status === 'active' && schedule.phases.length > 1) {
      // The change has happened: the subscription goes on without the schedule.
      await deps.api.releaseSchedule(scheduleId, `plan-done:${scheduleId}`);
    }
  }
  // A change that waits for its payment. The plan stays as it is until then.
  const latest = idOf((sub.latest_invoice ?? null) as string | { id: string } | null);
  const unpaid = sub.pending_update && latest ? await deps.api.retrieveInvoice(latest) : null;
  const store = () =>
    rpc<string>(deps.db, 'sync_plan_subscription', {
      p_org: org,
      p_subscription: sub.id,
      p_price: item.price.id,
      p_status: sub.status,
      p_period_end: isoFromUnix(item.current_period_end),
      p_cancels_at: isoFromUnix(sub.cancel_at ?? (sub.cancel_at_period_end ? item.current_period_end : null)),
      p_next_price: next?.price ?? null,
      p_next_at: isoFromUnix(next?.at ?? null),
      p_pay_url: unpaid?.status === 'open' ? (unpaid.hosted_invoice_url ?? null) : null,
      p_livemode: sub.livemode,
      p_read_at: readAt.toISOString(),
    });
  let result = await store();
  if (result.startsWith('second:')) {
    // The other one may have ended just now, and Stripe's message about it is still on its way.
    const other = await deps.api.retrieveSubscription(result.slice('second:'.length));
    if (other.status === 'canceled') {
      await syncPlanSubscription(other, deps, new Date(), false);
      result = await store();
    }
  }
  if (result === 'unknown_price') return review('price is not one of our plans', org);
  if (result.startsWith('second:')) return review('organisation already has another live subscription', org);
  // It ended. If the customer pays for another one that had to wait, that one counts from now on.
  if (sub.status === 'canceled' && lookFurther) {
    for (const live of await deps.api.listLiveSubscriptions(idOf(sub.customer as string | { id: string })!)) {
      const readOther = new Date();
      const other = await deps.api.retrieveSubscription(live.id);
      if (isPlanFamily(other.metadata)) await syncPlanSubscription(other, deps, readOther, false);
    }
  }
  return { status: 'processed', organisationId: org };
}

/** Reads a subscription again and stores it. */
export async function refreshPlanSubscription(id: string, deps: Deps): Promise<Outcome> {
  const readAt = new Date();
  return syncPlanSubscription(await deps.api.retrieveSubscription(id), deps, readAt);
}

/** A paid or failed invoice: the subscription first, then the payment. */
export async function applyPlanInvoice(
  inv: Invoice,
  subscription: string,
  payment: { payment_intent: string | null; amount_total_minor: number; currency: string; paid_at: string | null },
  deps: Deps,
): Promise<Outcome> {
  const o = await refreshPlanSubscription(subscription, deps);
  if (inv.status !== 'paid' || !o.organisationId) return o;
  await rpc(deps.db, 'record_plan_payment', {
    p_org: o.organisationId,
    p_invoice: inv.id,
    p_subscription: subscription,
    p_price: invoicedPrice(inv),
    p_amount: payment.amount_total_minor,
    p_currency: payment.currency,
    p_payment_intent: payment.payment_intent,
    p_tax: payment,
    p_livemode: inv.livemode,
    p_paid_at: payment.paid_at ?? new Date().toISOString(),
  });
  return o;
}

/** What the invoice was for. After a change it also takes back the old plan, so the largest amount tells. */
function invoicedPrice(inv: Invoice): string | null {
  const [line] = [...inv.lines.data].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
  return idOf((line?.pricing?.price_details?.price ?? null) as string | { id: string } | null);
}
