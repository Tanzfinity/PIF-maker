/**
 * What Stripe tells about the plans by number of products. The webhook (lib/payments/webhook.ts) hands over every object
 * that carries our family mark. The organisation is always found through its Stripe customer, never through the mark.
 *
 * A subscription is read, and the stored copy replaced. Repeated, late and swapped events therefore do no harm.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { idOf, isoFromUnix, type Invoice, type StripeApi, type Subscription } from '@/lib/payments/stripe';
import type { Outcome } from '@/lib/payments/webhook';

type Deps = {
  api: Pick<StripeApi, 'retrieveSubscription' | 'retrieveSubscriptionSchedule' | 'releaseSchedule'>;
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

/** `readAt`: a moment before Stripe was asked, so that an older answer never replaces a newer one. */
export async function syncPlanSubscription(sub: Subscription, deps: Deps, readAt: Date): Promise<Outcome> {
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
      p_livemode: sub.livemode,
      p_read_at: readAt.toISOString(),
    });
  let result = await store();
  if (result.startsWith('second:')) {
    // The other one may have ended just now, and Stripe's message about it is still on its way.
    const other = await deps.api.retrieveSubscription(result.slice('second:'.length));
    if (other.status === 'canceled') {
      await syncPlanSubscription(other, deps, new Date());
      result = await store();
    }
  }
  if (result === 'unknown_price') return review('price is not one of our plans', org);
  if (result.startsWith('second:')) return review('organisation already has another live subscription', org);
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
  if (o.status !== 'processed' || inv.status !== 'paid') return o;
  const known = await rpc<boolean>(deps.db, 'record_plan_payment', {
    p_org: o.organisationId,
    p_invoice: inv.id,
    p_subscription: subscription,
    p_amount: payment.amount_total_minor,
    p_currency: payment.currency,
    p_payment_intent: payment.payment_intent,
    p_tax: payment,
    p_livemode: inv.livemode,
    p_paid_at: payment.paid_at ?? new Date().toISOString(),
  });
  return known ? o : review('invoice of an unknown subscription', o.organisationId);
}
