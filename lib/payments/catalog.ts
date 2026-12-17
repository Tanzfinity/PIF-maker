/**
 * Creates the approved Stripe catalogue (docs/billing/stripe.md §2): one Product and one Price per
 * product key, in GBP, tax-inclusive, with the approved amounts from lib/payments/pricing.ts, and a
 * Customer Portal configuration (cancel at period end, no plan switching).
 *
 * Idempotent: prices are found by lookup key `pif_<key>`. An existing price with a different
 * amount, currency, interval or tax behaviour is never changed (Stripe prices are immutable and a
 * price change is the owner's decision): the run stops with an error instead.
 *
 * Test mode only unless live payments were approved (they have not been).
 */
import type Stripe from 'stripe';
import { loadPricing, planLabel, type PriceEntry } from './pricing';

export const PORTAL_METADATA_KEY = 'pif_studio_portal';

export type CatalogResult = {
  livemode: boolean;
  prices: Record<string, string>;
  portalConfiguration: string;
  created: string[];
};

const lookupKey = (key: string) => `pif_${key}`;

function matches(price: Stripe.Price, entry: PriceEntry): boolean {
  return (
    price.unit_amount === entry.amountMinor &&
    price.currency === entry.currency.toLowerCase() &&
    (price.recurring?.interval ?? null) === entry.interval &&
    price.tax_behavior === 'inclusive' &&
    price.active
  );
}

function productName(e: PriceEntry): string {
  // Legacy plans keep the names they were created with (Stage 7.3b creates only the tiers).
  if (e.key === 'plan_monthly' || e.key === 'plan_annual') {
    return `PIF Studio ${e.interval === 'year' ? 'annual' : 'monthly'} plan`;
  }
  if (e.kind === 'subscription') return `PIF Studio ${planLabel(e.key)} plan`;
  return `${e.credits} PIF credit${e.credits > 1 ? 's' : ''}`;
}

export async function ensureCatalog(
  client: Stripe,
  opts: { allowLive: boolean; returnUrl: string; entries?: PriceEntry[] },
): Promise<CatalogResult> {
  const balance = await client.balance.retrieve();
  if (balance.livemode && !opts.allowLive) {
    throw new Error('Refusing to create a live-mode catalogue: live payments are not approved.');
  }
  const entries = opts.entries ?? loadPricing({});
  const created: string[] = [];
  const existing = await client.prices.list({ lookup_keys: entries.map((e) => lookupKey(e.key)), limit: 100 });
  const prices: Record<string, string> = {};

  for (const e of entries) {
    const found = existing.data.find((p) => p.lookup_key === lookupKey(e.key));
    if (found) {
      if (!matches(found, e)) {
        throw new Error(`Stripe price ${found.id} for ${e.key} does not match the approved price; not changed.`);
      }
      prices[e.key] = found.id;
      continue;
    }
    const product = await client.products.create(
      { name: productName(e), metadata: { product_key: e.key } },
      { idempotencyKey: `catalog:product:${e.key}:${e.amountMinor}` },
    );
    const price = await client.prices.create(
      {
        product: product.id,
        currency: e.currency.toLowerCase(),
        unit_amount: e.amountMinor,
        tax_behavior: 'inclusive',
        lookup_key: lookupKey(e.key),
        metadata: { product_key: e.key },
        ...(e.interval ? { recurring: { interval: e.interval } } : {}),
      },
      { idempotencyKey: `catalog:price:${e.key}:${e.amountMinor}` },
    );
    prices[e.key] = price.id;
    created.push(price.id);
  }

  // Customer Portal: card updates, invoices, billing details and cancellation at period end.
  // Plan switching stays off in v1 (monthly <-> annual changes take effect at renewal).
  const configs = await client.billingPortal.configurations.list({ limit: 100, active: true });
  let portal = configs.data.find((c) => c.metadata?.[PORTAL_METADATA_KEY] === 'v1');
  if (!portal) {
    portal = await client.billingPortal.configurations.create(
      {
        default_return_url: opts.returnUrl,
        metadata: { [PORTAL_METADATA_KEY]: 'v1' },
        features: {
          customer_update: { enabled: true, allowed_updates: ['address', 'name', 'tax_id'] },
          invoice_history: { enabled: true },
          payment_method_update: { enabled: true },
          subscription_cancel: {
            enabled: true,
            mode: 'at_period_end',
            proration_behavior: 'none',
            cancellation_reason: {
              enabled: true,
              options: ['too_expensive', 'unused', 'switched_service', 'other'],
            },
          },
          subscription_update: { enabled: false },
        },
      },
      { idempotencyKey: 'catalog:portal:v1' },
    );
    created.push(portal.id);
  }

  return { livemode: balance.livemode, prices, portalConfiguration: portal.id, created };
}
