/** The Stripe calls of the plans by number of products that lib/payments/stripe.ts does not have. */
import type Stripe from 'stripe';
import { BillingError } from '@/lib/payments/errors';
import { createStripeClient, idOf, type Price, type StripeApi, type Subscription } from '@/lib/payments/stripe';
import type { PaidPlanKey, PlanInterval } from './catalogue';

/** Written on our checkouts, subscriptions and schedules: says which code handles them, never who they belong to. */
export const PLAN_FAMILY = 'products';
export const isPlanFamily = (meta: Record<string, string> | null | undefined) => meta?.family === PLAN_FAMILY;
export const lookupKey = (plan: PaidPlanKey, interval: PlanInterval) => `pif_products_${plan}_${interval}`;

export interface PlanApi {
  findPrice(lookupKey: string): Promise<Price | null>;
  /** Checkouts for a subscription that the customer could still complete. */
  openCheckouts(customer: string): Promise<{ id: string; url: string | null; metadata: Record<string, string> }[]>;
  /** What would be charged for a change now, without doing it. */
  previewChange(subscription: string, item: string, price: string, at: number): Promise<{ total: number }>;
  /** Changes the plan now. It takes effect only when the difference is paid (pending_if_incomplete). */
  changeNow(
    subscription: string,
    item: string,
    price: string,
    at: number,
    key: string,
  ): Promise<{ payUrl: string | null }>;
  /** Changes the plan when the paid period ends. */
  changeAtRenewal(sub: Subscription, price: string, interval: PlanInterval, org: string, key: string): Promise<void>;
}
export type PlanStripe = StripeApi & PlanApi;

export function createPlanApi(secretKey: string, options?: Parameters<typeof createStripeClient>[1]): PlanApi {
  const client = createStripeClient(secretKey, options);
  return {
    findPrice: async (key) =>
      (await client.prices.list({ lookup_keys: [key], active: true, limit: 1 })).data[0] ?? null,
    openCheckouts: async (customer) =>
      (await client.checkout.sessions.list({ customer, status: 'open', limit: 100 })).data
        .filter((s) => s.mode === 'subscription')
        .map((s) => ({ id: s.id, url: s.url, metadata: s.metadata ?? {} })),
    previewChange: async (subscription, item, price, at) => {
      const inv = await client.invoices.createPreview({
        subscription,
        subscription_details: {
          items: [{ id: item, price, quantity: 1 }],
          proration_behavior: 'always_invoice',
          proration_date: at,
        },
      });
      return { total: inv.amount_due };
    },
    changeNow: async (subscription, item, price, at, key) => {
      const sub = await client.subscriptions.update(
        subscription,
        {
          items: [{ id: item, price, quantity: 1 }],
          proration_behavior: 'always_invoice',
          proration_date: at,
          payment_behavior: 'pending_if_incomplete',
          expand: ['latest_invoice'],
        },
        { idempotencyKey: key },
      );
      const inv = sub.latest_invoice as Stripe.Invoice | null;
      return { payUrl: sub.pending_update && inv?.status === 'open' ? (inv.hosted_invoice_url ?? null) : null };
    },
    changeAtRenewal: async (sub, price, interval, org, key) => {
      const metadata = { family: PLAN_FAMILY, organisation_id: org };
      const existing = typeof sub.schedule === 'string' ? sub.schedule : sub.schedule?.id;
      const schedule = existing
        ? await client.subscriptionSchedules.retrieve(existing)
        : await client.subscriptionSchedules.create({ from_subscription: sub.id }, { idempotencyKey: `${key}:create` });
      const item = sub.items.data[0];
      // The first phase is what the customer has now. Never write another price there.
      if (idOf(schedule.phases[0].items[0]?.price as string | { id: string }) !== item.price.id) {
        throw new BillingError('PROCESSING');
      }
      try {
        await client.subscriptionSchedules.update(
          schedule.id,
          {
            metadata,
            end_behavior: 'release',
            proration_behavior: 'none',
            phases: [
              {
                start_date: schedule.phases[0].start_date,
                end_date: item.current_period_end,
                items: [{ price: item.price.id, quantity: 1 }],
              },
              {
                items: [{ price, quantity: 1 }],
                duration: { interval, interval_count: 1 },
                proration_behavior: 'none',
              },
            ],
          },
          { idempotencyKey: `${key}:update` },
        );
      } catch (e) {
        // A schedule without the change would only be in the way.
        if (!existing) await client.subscriptionSchedules.release(schedule.id).catch(() => undefined);
        throw e;
      }
    },
  };
}
