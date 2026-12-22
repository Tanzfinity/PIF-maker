/**
 * What the public pricing page shows (Batch 2). Prices, credits and intervals come from the
 * central pricing configuration (lib/payments/pricing.ts, including any per-environment
 * override); this module only chooses which products are advertised. The advertised set is the
 * D64-A monthly tiers and the D64-C packs. The legacy plans (D61, £2/month and £18/year) are never
 * advertised. Whether a product can actually be bought is decided by the database
 * (credit_products.sellable), not here. tests/unit/marketing-pricing.test.ts checks these keys and
 * the default values against the catalogue migrations.
 */
import { loadPricing, planLabel, type PriceEntry, type ProductKey } from '@/lib/payments/pricing';

export const ADVERTISED_PLAN_KEYS = ['plan_starter', 'plan_basic', 'plan_professional', 'plan_business'] as const;
export const ADVERTISED_PACK_KEYS = ['credits_1', 'credits_5', 'credits_10', 'credits_25'] as const;

export type AdvertisedPlan = PriceEntry & { name: string };

export function advertisedPricing(env: Record<string, string | undefined> = process.env): {
  plans: AdvertisedPlan[];
  packs: PriceEntry[];
} {
  const all = loadPricing(env);
  const pick = (keys: readonly ProductKey[]) =>
    keys.map((k) => {
      const p = all.find((e) => e.key === k);
      if (!p) throw new Error(`Unknown product: ${k}`);
      return p;
    });
  return {
    plans: pick(ADVERTISED_PLAN_KEYS).map((p) => ({ ...p, name: planLabel(p.key) })),
    packs: pick(ADVERTISED_PACK_KEYS),
  };
}

/**
 * Price of one included credit for a subscription plan, in minor units, derived from the plan's
 * own price and credits (Batch 2A, owner decision Q4). Rounded to the nearest penny; the D64-A
 * tiers divide exactly (500/5, 700/10, 1000/20, 1400/40).
 */
export function perCreditMinor(entry: Pick<PriceEntry, 'amountMinor' | 'credits'>): number {
  if (!Number.isInteger(entry.credits) || entry.credits <= 0) throw new Error('A plan must include credits');
  return Math.round(entry.amountMinor / entry.credits);
}
