/**
 * Central pricing configuration (CLAUDE.md §3). Amounts are integer minor units (pence), GBP,
 * tax-inclusive list prices. Defaults are the approved prices; each can be overridden per
 * environment (PRICE_<KEY>_MINOR, STRIPE_PRICE_<KEY>). The database table credit_products is
 * the server-side source of truth used when granting credits; this module renders prices and
 * builds Checkout requests and must agree with it (checked at startup in Milestone 4).
 */
import { z } from 'zod';

export type ProductKey = 'plan_monthly' | 'plan_annual' | 'credits_1' | 'credits_5' | 'credits_10' | 'credits_25';

export type PriceEntry = {
  key: ProductKey;
  kind: 'subscription' | 'credit_pack';
  credits: number;
  amountMinor: number;
  currency: 'GBP';
  interval: 'month' | 'year' | null;
  stripePriceId: string | null;
};

const DEFAULTS: ReadonlyArray<Omit<PriceEntry, 'stripePriceId'>> = [
  { key: 'plan_monthly', kind: 'subscription', credits: 5, amountMinor: 200, currency: 'GBP', interval: 'month' },
  { key: 'plan_annual', kind: 'subscription', credits: 5, amountMinor: 1800, currency: 'GBP', interval: 'year' },
  { key: 'credits_1', kind: 'credit_pack', credits: 1, amountMinor: 129, currency: 'GBP', interval: null },
  { key: 'credits_5', kind: 'credit_pack', credits: 5, amountMinor: 645, currency: 'GBP', interval: null },
  { key: 'credits_10', kind: 'credit_pack', credits: 10, amountMinor: 1290, currency: 'GBP', interval: null },
  { key: 'credits_25', kind: 'credit_pack', credits: 25, amountMinor: 3225, currency: 'GBP', interval: null },
];

const minor = z.coerce.number().int().min(0).max(1_000_000);

export function loadPricing(env: Record<string, string | undefined> = process.env): PriceEntry[] {
  return DEFAULTS.map((d) => {
    const upper = d.key.toUpperCase();
    const override = env[`PRICE_${upper}_MINOR`];
    return {
      ...d,
      amountMinor: override === undefined ? d.amountMinor : minor.parse(override),
      stripePriceId: env[`STRIPE_PRICE_${upper}`] || null,
    };
  });
}

export function getPrice(key: string, env?: Record<string, string | undefined>): PriceEntry {
  const p = loadPricing(env).find((e) => e.key === key);
  if (!p) throw new Error(`Unknown product: ${key}`);
  return p;
}

/** Formats minor units as a GBP amount, e.g. 645 -> "£6.45". */
export function formatGBP(amountMinor: number): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(amountMinor / 100);
}
