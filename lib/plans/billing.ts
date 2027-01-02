/**
 * Buying and changing the plans by number of products (docs/billing/product-plans.md). Stripe test mode only.
 *
 * Stripe holds the truth about a subscription. Here the customer is sent to Stripe or Stripe is told to change something,
 * and then the subscription is read again and stored (lib/plans/events.ts). Nothing is given before Stripe has the money.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { livePaymentsAllowed, serverEnv, type ServerEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { billingConfigured, CHECKOUT_ATTEMPTS_PER_HOUR, customerFor, stripe } from '@/lib/payments/checkout';
import { BillingError, toBillingError } from '@/lib/payments/errors';
import { idOf, type Subscription } from '@/lib/payments/stripe';
import { checkoutTaxParams } from '@/lib/payments/tax';
import { planAmount, planOf, type PaidPlanKey, type PlanInterval } from './catalogue';
import { syncPlanSubscription } from './events';
import { createPlanApi, lookupKey, PLAN_FAMILY, type PlanApi, type PlanStripe } from './stripe';

export type PlanOverview = {
  subscription: {
    id: string;
    plan: PaidPlanKey;
    period: PlanInterval;
    status: string;
    period_end: string;
    cancels_at: string | null;
    next_plan: PaidPlanKey | null;
    next_period: PlanInterval | null;
    next_at: string | null;
  } | null;
  /** Null for members who may not see payments. */
  payments:
    | {
        id: string;
        plan: PaidPlanKey;
        period: PlanInterval;
        amount: number;
        refunded: number;
        disputed: boolean;
        paid_at: string;
      }[]
    | null;
};

export type PlanDeps = {
  api: PlanStripe;
  db: SupabaseClient;
  env: Pick<
    ServerEnv,
    'APP_URL' | 'TAX_MODE' | 'TAX_ID_COLLECTION' | 'TAX_REQUIRE_BILLING_ADDRESS' | 'CHECKOUT_EXPIRY_MINUTES'
  >;
  allowLive: boolean;
};

let extra: PlanApi | undefined;
export function planDeps(): PlanDeps {
  const env = serverEnv();
  if (!billingConfigured() || !env.STRIPE_SECRET_KEY) throw new BillingError('BILLING_UNAVAILABLE');
  extra ??= createPlanApi(env.STRIPE_SECRET_KEY);
  return { api: { ...stripe(), ...extra }, db: serviceClient(), env, allowLive: livePaymentsAllowed() };
}

export async function productPlansOn(db: SupabaseClient = serviceClient()): Promise<boolean> {
  const { data, error } = await db.rpc('product_plans_on');
  if (error) throw new BillingError('UNEXPECTED');
  return data === true;
}

export async function planOverview(org: string, actor: string, db = serviceClient()): Promise<PlanOverview> {
  const { data, error } = await db.rpc('product_plan_overview', { p_org: org, p_actor: actor });
  if (error) throw toBillingError(error.message);
  return data as PlanOverview;
}

export type Change = 'now' | 'renewal' | 'none';
/** More products: now, and the difference is paid. Fewer, or from yearly to monthly: when the paid time ends. */
export function changeTiming(
  from: { plan: PaidPlanKey; period: PlanInterval },
  to: { plan: PaidPlanKey; period: PlanInterval },
): Change {
  if (from.plan === to.plan && from.period === to.period) return 'none';
  const fewer = planOf(to.plan).products < planOf(from.plan).products;
  return fewer || (from.period === 'year' && to.period === 'month') ? 'renewal' : 'now';
}

type Target = { organisationId: string; actorId: string; plan: PaidPlanKey; interval: PlanInterval };

/** Looking at a price is cheaper than buying, so it has its own, wider limit. */
const QUOTES_PER_HOUR = 60;

/** Checks that the plan is on sale and returns its Stripe price. */
async function begin(t: Target, deps: PlanDeps, use: 'checkout' | 'plan-quote'): Promise<string> {
  if (!(await productPlansOn(deps.db))) throw new BillingError('PRODUCT_UNAVAILABLE');
  const { data: allowed, error } = await deps.db.rpc('consume_rate_limit', {
    p_key: `${use}:${t.organisationId}`,
    p_window_seconds: 3600,
    p_max: use === 'checkout' ? CHECKOUT_ATTEMPTS_PER_HOUR : QUOTES_PER_HOUR,
  });
  if (error) throw new BillingError('UNEXPECTED');
  if (allowed !== true) throw new BillingError('RATE_LIMITED');
  // The price as Stripe has it must be the approved one.
  const price = await deps.api.findPrice(lookupKey(t.plan, t.interval));
  if (!price) throw new BillingError('PRODUCT_UNAVAILABLE');
  if (price.livemode && !deps.allowLive) throw new BillingError('BILLING_UNAVAILABLE');
  const ok =
    price.active &&
    price.unit_amount === planAmount(planOf(t.plan), t.interval) &&
    price.currency === 'gbp' &&
    price.recurring?.interval === t.interval &&
    price.recurring.interval_count === 1 &&
    price.tax_behavior === 'inclusive';
  if (!ok) throw new BillingError('PRICING_MISMATCH');
  const linked = await deps.db.rpc('link_plan_price', {
    p_plan: t.plan,
    p_period: t.interval,
    p_price: price.id,
    p_amount: price.unit_amount,
  });
  if (linked.error) throw toBillingError(linked.error.message.replace('PRICE_LINKED', 'PRODUCT_UNAVAILABLE'));
  return price.id;
}

/** Opens a Stripe checkout for a first plan. Returns its address. */
export async function startPlan(t: Target & { nonce: string; ipCountry: string | null }, deps = planDeps()) {
  const price = await begin(t, deps, 'checkout');
  const customer = await customerFor(t.organisationId, t.actorId, deps);
  if ((await deps.api.listLiveSubscriptions(customer)).some((s) => s.status !== 'incomplete'))
    throw new BillingError('SUBSCRIPTION_EXISTS');
  const metadata = { family: PLAN_FAMILY, organisation_id: t.organisationId };
  // Only one checkout can be completed: the same one is opened again, another choice closes the earlier one.
  for (const open of await deps.api.openCheckouts(customer)) {
    if (open.metadata.family === PLAN_FAMILY && open.metadata.price === price && open.url) return open.url;
    await deps.api.expireCheckoutSession(open.id);
  }
  const { data: org } = await deps.db.from('organisations').select('customer_type').eq('id', t.organisationId).single();
  const base = deps.env.APP_URL.replace(/\/$/, '');
  const session = await deps.api.createCheckoutSession(
    {
      mode: 'subscription',
      customer,
      client_reference_id: t.organisationId,
      line_items: [{ price, quantity: 1 }],
      allowed_payment_method_types: ['card'],
      customer_update: { address: 'auto', name: 'auto' },
      ...checkoutTaxParams({
        mode: deps.env.TAX_MODE,
        collectTaxId: deps.env.TAX_ID_COLLECTION,
        requireBillingAddress: deps.env.TAX_REQUIRE_BILLING_ADDRESS,
      }),
      metadata: {
        ...metadata,
        price,
        customer_type: (org?.customer_type as string | undefined) ?? 'consumer',
        ...(t.ipCountry && /^[A-Z]{2}$/.test(t.ipCountry) ? { ip_country: t.ipCountry } : {}),
      },
      subscription_data: { metadata },
      expires_at: Math.floor(Date.now() / 1000) + deps.env.CHECKOUT_EXPIRY_MINUTES * 60,
      success_url: `${base}/dashboard/credits?checkout=success`,
      cancel_url: `${base}/dashboard/credits?checkout=cancelled`,
    },
    `plan:${t.organisationId}:${t.plan}:${t.interval}:${t.nonce}`,
  );
  if (session.livemode && !deps.allowLive) throw new BillingError('BILLING_UNAVAILABLE');
  if (!session.url) throw new BillingError('UNEXPECTED');
  return session.url;
}

/** The subscription as Stripe has it now, when the customer may change it. */
async function changeable(t: Target, deps: PlanDeps) {
  const stored = (await planOverview(t.organisationId, t.actorId, deps.db)).subscription;
  if (!stored) throw new BillingError('NOT_ACTIVE');
  const sub = await readAndStore(stored.id, deps);
  const fresh = (await planOverview(t.organisationId, t.actorId, deps.db)).subscription;
  if (!fresh || sub.status !== 'active') throw new BillingError('NOT_ACTIVE');
  if (fresh.cancels_at) throw new BillingError('CANCELLATION_SCHEDULED');
  return { sub, current: { plan: fresh.plan, period: fresh.period } };
}

async function readAndStore(id: string, deps: PlanDeps): Promise<Subscription> {
  const readAt = new Date();
  const sub = await deps.api.retrieveSubscription(id);
  const o = await syncPlanSubscription(sub, deps, readAt);
  if (o.status !== 'processed') throw new BillingError('UNEXPECTED');
  return sub;
}

export type Quote = { timing: 'now' | 'renewal'; total: number; at: number; periodEnd: string };

async function quote(
  t: Target,
  price: string,
  deps: PlanDeps,
  at: number,
): Promise<{ sub: Subscription; quote: Quote }> {
  const { sub, current } = await changeable(t, deps);
  const timing = changeTiming(current, { plan: t.plan, period: t.interval });
  if (timing === 'none') throw new BillingError('SAME_PLAN');
  const item = sub.items.data[0];
  const total = timing === 'now' ? (await deps.api.previewChange(sub.id, item.id, price, at)).total : 0;
  return { sub, quote: { timing, total, at, periodEnd: new Date(item.current_period_end * 1000).toISOString() } };
}

/** What the change costs now and when it happens. Changes nothing. */
export async function quoteChange(t: Target, deps = planDeps()): Promise<Quote> {
  const price = await begin(t, deps, 'plan-quote');
  return (await quote(t, price, deps, Math.floor(Date.now() / 1000))).quote;
}

/** Quotes are honoured for this long. */
export const QUOTE_SECONDS = 1800;

/** Does what the customer saw in the quote. Returns an address when the payment needs the customer. */
export async function changePlan(
  t: Target & { nonce: string; at: number; total: number },
  deps = planDeps(),
): Promise<{ timing: 'now' | 'renewal'; payUrl: string | null }> {
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(t.at) || t.at > now + 5 || t.at < now - QUOTE_SECONDS) throw new BillingError('QUOTE_CHANGED');
  const price = await begin(t, deps, 'checkout');
  const { sub, quote: q } = await quote(t, price, deps, t.at);
  if (q.total !== t.total) throw new BillingError('QUOTE_CHANGED');
  const key = `plan-change:${t.organisationId}:${t.nonce}`;
  let payUrl: string | null = null;
  if (q.timing === 'now') {
    // A change that was planned for the renewal no longer applies.
    await dropPlanned(sub, deps, key);
    ({ payUrl } = await deps.api.changeNow(sub.id, sub.items.data[0].id, price, t.at, key));
  } else {
    await deps.api.changeAtRenewal(sub, price, t.interval, t.organisationId, key);
  }
  await readAndStore(sub.id, deps);
  return { timing: q.timing, payUrl };
}

async function dropPlanned(sub: Subscription, deps: PlanDeps, key: string) {
  const schedule = idOf(sub.schedule as string | { id: string } | null);
  if (schedule) await deps.api.releaseSchedule(schedule, `${key}:release`);
}

/** Keeps the present plan: a change planned for the renewal is taken back. */
export async function keepPlan(t: Pick<Target, 'organisationId' | 'actorId'> & { nonce: string }, deps = planDeps()) {
  const stored = (await planOverview(t.organisationId, t.actorId, deps.db)).subscription;
  if (!stored) throw new BillingError('NOT_ACTIVE');
  await dropPlanned(await readAndStore(stored.id, deps), deps, `plan-keep:${t.organisationId}:${t.nonce}`);
  await readAndStore(stored.id, deps);
}
