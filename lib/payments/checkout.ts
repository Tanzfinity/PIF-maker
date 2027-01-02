/**
 * Server-side Checkout and Customer Portal (docs/billing/credit-engine.md §9).
 *
 * The browser sends only a product key. The server resolves the Stripe price from configuration,
 * confirms that the price in Stripe matches the approved amount (`sync_stripe_prices`), creates
 * or reuses the organisation's Stripe customer and opens a Stripe-hosted Checkout. Nothing here
 * grants credits: only the verified webhook does.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { livePaymentsAllowed, serverEnv, type ServerEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { loadPricing, type PriceEntry, type ProductKey } from './pricing';
import { checkoutTaxParams } from './tax';
import { BillingError, toBillingError } from './errors';
import { createStripeApi, type StripeApi } from './stripe';
import type { WebhookDeps } from './webhook';

let api: StripeApi | undefined;

/** The Stripe API, or BILLING_UNAVAILABLE when billing is not configured in this environment. */
export function stripe(): StripeApi {
  const env = serverEnv();
  if (!env.STRIPE_SECRET_KEY) throw new BillingError('BILLING_UNAVAILABLE');
  api ??= createStripeApi(env.STRIPE_SECRET_KEY);
  return api;
}

export function webhookDeps(): WebhookDeps {
  const env = serverEnv();
  if (!env.STRIPE_WEBHOOK_SECRET) throw new BillingError('BILLING_UNAVAILABLE');
  return {
    api: stripe(),
    db: serviceClient(),
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    taxMode: env.TAX_MODE,
    allowLive: livePaymentsAllowed(),
  };
}

export function billingConfigured(): boolean {
  const env = serverEnv();
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

export type CheckoutDeps = {
  api: StripeApi;
  db: SupabaseClient;
  env: Pick<
    ServerEnv,
    | 'APP_URL'
    | 'TAX_MODE'
    | 'TAX_ID_COLLECTION'
    | 'TAX_REQUIRE_BILLING_ADDRESS'
    | 'CHECKOUT_EXPIRY_MINUTES'
    | 'STRIPE_PORTAL_CONFIGURATION'
  >;
  prices: PriceEntry[];
};

function defaultDeps(): CheckoutDeps {
  if (!billingConfigured()) throw new BillingError('BILLING_UNAVAILABLE');
  return { api: stripe(), db: serviceClient(), env: serverEnv(), prices: loadPricing() };
}

// ---------------------------------------------------------------------------
// Price confirmation. Each configured Stripe price is read from Stripe and must match the
// approved amount, currency, interval and tax behaviour, or checkout for it is refused.
// ---------------------------------------------------------------------------
const CONFIRM_TTL_MS = 10 * 60 * 1000;
const confirmed = new Map<string, number>();

export async function confirmStripePrice(entry: PriceEntry, deps: Pick<CheckoutDeps, 'api' | 'db'>) {
  if (!entry.stripePriceId) throw new BillingError('PRODUCT_UNAVAILABLE');
  // Stage 7.3b: the cache is keyed by product, price and amount, so a product configured with another
  // product's (already confirmed) price is still checked against Stripe and sync_stripe_prices.
  const cacheKey = `${entry.key}:${entry.stripePriceId}:${entry.amountMinor}`;
  const at = confirmed.get(cacheKey);
  if (at && Date.now() - at < CONFIRM_TTL_MS) return;
  const price = await deps.api.retrievePrice(entry.stripePriceId);
  if (price.livemode && !livePaymentsAllowed()) throw new BillingError('BILLING_UNAVAILABLE');
  if (price.unit_amount !== entry.amountMinor) throw new BillingError('PRICING_MISMATCH');
  const { error } = await deps.db.rpc('sync_stripe_prices', {
    p_prices: [
      {
        key: entry.key,
        stripe_price_id: price.id,
        amount_minor: price.unit_amount,
        currency: price.currency,
        interval: price.recurring?.interval ?? null,
        tax_behavior: price.tax_behavior,
        active: price.active,
        livemode: price.livemode,
      },
    ],
  });
  if (error?.message.startsWith('PRICE_LINKED')) throw new BillingError('PRODUCT_UNAVAILABLE'); // Stage 7.3c (F2)
  if (error) throw toBillingError(error.message.startsWith('PRICING_MISMATCH') ? 'PRICING_MISMATCH' : 'UNEXPECTED');
  confirmed.set(cacheKey, Date.now());
}

// ---------------------------------------------------------------------------
// Customer
// ---------------------------------------------------------------------------
export async function customerFor(
  organisationId: string,
  actorId: string,
  deps: Pick<CheckoutDeps, 'api' | 'db'>,
): Promise<string> {
  const db = deps.db;
  const { data: org, error } = await db
    .from('organisations')
    .select('id, name, stripe_customer_id, billing_country')
    .eq('id', organisationId)
    .single();
  if (error || !org) throw new BillingError('UNEXPECTED');
  if (org.stripe_customer_id) return org.stripe_customer_id as string;
  // The idempotency key makes concurrent first purchases create one customer.
  const created = await deps.api.createCustomer(
    {
      name: org.name as string,
      metadata: { organisation_id: organisationId },
      ...(org.billing_country ? { address: { country: org.billing_country as string } } : {}),
    },
    `customer:${organisationId}`,
  );
  const { data: linked, error: linkError } = await db.rpc('link_stripe_customer', {
    p_org: organisationId,
    p_actor: actorId,
    p_customer: created.id,
  });
  if (linkError) throw toBillingError(linkError.message);
  return linked as string;
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------
export type CheckoutRequest = {
  organisationId: string;
  actorId: string;
  productKey: ProductKey;
  /** A value generated when the page was rendered, so a double click opens one session. */
  nonce: string;
  ipCountry: string | null;
};

/** Checkout attempts per organisation per hour (a reused open session also counts). */
export const CHECKOUT_ATTEMPTS_PER_HOUR = 20;

export async function createCheckout(r: CheckoutRequest, deps: CheckoutDeps = defaultDeps()): Promise<string> {
  const { env, db } = deps;
  const entry = deps.prices.find((p) => p.key === r.productKey);
  if (!entry) throw new BillingError('PRODUCT_UNAVAILABLE');
  // Stage 7.3a: only an active and sellable product may start a new checkout. Checked before any
  // Stripe call; record_checkout_session checks again authoritatively.
  // The plans by number of products replace the credit plans and packs wherever they are on sale.
  const { data: replaced, error: replacedError } = await db.rpc('product_plans_on');
  if (replacedError) throw new BillingError('UNEXPECTED');
  if (replaced === true) throw new BillingError('PRODUCT_UNAVAILABLE');
  const { data: offered, error: offeredError } = await db.rpc('product_offered', { p_key: entry.key });
  if (offeredError) throw new BillingError('UNEXPECTED');
  if (offered !== true) throw new BillingError('PRODUCT_UNAVAILABLE');
  // Before any Stripe call: limits abuse of the Stripe API through one organisation.
  const { data: allowed, error: limitError } = await db.rpc('consume_rate_limit', {
    p_key: `checkout:${r.organisationId}`,
    p_window_seconds: 3600,
    p_max: CHECKOUT_ATTEMPTS_PER_HOUR,
  });
  if (limitError) throw new BillingError('UNEXPECTED');
  if (allowed !== true) throw new BillingError('RATE_LIMITED');
  await confirmStripePrice(entry, deps);

  if (entry.kind === 'subscription') {
    const { data, error } = await db.rpc('subscription_checkout_allowed', {
      p_org: r.organisationId,
      p_actor: r.actorId,
    });
    if (error) throw toBillingError(error.message);
    const allowed = data as { allowed: boolean; reason?: string; stripe_checkout_session_id?: string };
    if (!allowed.allowed && allowed.reason === 'CHECKOUT_OPEN' && allowed.stripe_checkout_session_id) {
      // Send the customer back to the checkout that is already open (for example a double click).
      const open = await deps.api.retrieveCheckoutSession(allowed.stripe_checkout_session_id);
      if (open.status === 'open' && open.url) return open.url;
    }
    if (!allowed.allowed) throw toBillingError(allowed.reason);
  }

  const customer = await customerFor(r.organisationId, r.actorId, deps);
  if (entry.kind === 'subscription') {
    // D28: Stripe is asked as well, so a subscription the application has not recorded yet (for
    // example a webhook still in flight) also blocks a second checkout.
    const live = await deps.api.listLiveSubscriptions(customer);
    if (live.length > 0) throw new BillingError('SUBSCRIPTION_EXISTS');
  }
  const { data: org } = await db.from('organisations').select('customer_type').eq('id', r.organisationId).single();
  const metadata = {
    organisation_id: r.organisationId,
    product_key: entry.key,
    initiated_by: r.actorId,
    customer_type: (org?.customer_type as string | undefined) ?? 'consumer',
    ...(r.ipCountry && /^[A-Z]{2}$/.test(r.ipCountry) ? { ip_country: r.ipCountry } : {}),
  };
  const session = await deps.api.createCheckoutSession(
    buildCheckoutParams({ entry, customer, organisationId: r.organisationId, metadata, env }),
    `checkout:${r.organisationId}:${entry.key}:${r.nonce}`,
  );
  if (session.livemode && !livePaymentsAllowed()) throw new BillingError('BILLING_UNAVAILABLE');
  const { error } = await db.rpc('record_checkout_session', {
    p_org: r.organisationId,
    p_actor: r.actorId,
    p_session: session.id,
    p_mode: entry.kind === 'subscription' ? 'subscription' : 'payment',
    p_product_key: entry.key,
    p_livemode: session.livemode,
    p_expires_at: new Date(session.expires_at * 1000).toISOString(),
  });
  if (error && /PRODUCT_UNAVAILABLE/.test(error.message)) {
    // Stage 7.3a, retirement race: the product stopped being sellable after the pre-check. The
    // session was not recorded and its link is never returned; it is expired at Stripe as well, so
    // it can never be completed. If expiring fails, the link still stays undisclosed and the session
    // expires by itself at expires_at.
    await deps.api.expireCheckoutSession(session.id).catch(() => undefined);
    throw new BillingError('PRODUCT_UNAVAILABLE');
  }
  // A replayed idempotent request returns the same session, which is already recorded.
  if (error && !/duplicate key|CHECKOUT_OPEN/.test(error.message)) throw toBillingError(error.message);
  if (!session.url) throw new BillingError('UNEXPECTED');
  return session.url;
}

/** The Checkout Session parameters, built only from server configuration. */
export function buildCheckoutParams(a: {
  entry: PriceEntry;
  customer: string;
  organisationId: string;
  metadata: Record<string, string>;
  env: CheckoutDeps['env'];
  now?: number;
}): Stripe.Checkout.SessionCreateParams {
  const { entry, env } = a;
  const base = env.APP_URL.replace(/\/$/, '');
  return {
    mode: entry.kind === 'subscription' ? 'subscription' : 'payment',
    customer: a.customer,
    client_reference_id: a.organisationId,
    line_items: [{ price: entry.stripePriceId as string, quantity: 1 }],
    // Cards (including wallets) confirm synchronously, so "paid" is known when checkout completes.
    allowed_payment_method_types: ['card'],
    customer_update: { address: 'auto', name: 'auto' },
    ...checkoutTaxParams({
      mode: env.TAX_MODE,
      collectTaxId: env.TAX_ID_COLLECTION,
      requireBillingAddress: env.TAX_REQUIRE_BILLING_ADDRESS,
    }),
    metadata: a.metadata,
    ...(entry.kind === 'subscription'
      ? { subscription_data: { metadata: { organisation_id: a.organisationId } } }
      : { payment_intent_data: { metadata: { organisation_id: a.organisationId, product_key: entry.key } } }),
    expires_at: Math.floor((a.now ?? Date.now()) / 1000) + env.CHECKOUT_EXPIRY_MINUTES * 60,
    success_url: `${base}/dashboard/credits?checkout=success`,
    cancel_url: `${base}/dashboard/credits?checkout=cancelled`,
  };
}

export async function createPortal(organisationId: string, deps: CheckoutDeps = defaultDeps()): Promise<string> {
  const { env } = deps;
  const { data: org } = await deps.db
    .from('organisations')
    .select('stripe_customer_id')
    .eq('id', organisationId)
    .single();
  if (!org?.stripe_customer_id) throw new BillingError('NO_CUSTOMER');
  const portal = await deps.api.createPortalSession({
    customer: org.stripe_customer_id as string,
    return_url: `${env.APP_URL.replace(/\/$/, '')}/dashboard/credits`,
    ...(env.STRIPE_PORTAL_CONFIGURATION ? { configuration: env.STRIPE_PORTAL_CONFIGURATION } : {}),
  });
  return portal.url;
}
