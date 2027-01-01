/**
 * What the public pricing page shows (Batch 2). Prices, credits and intervals come from the
 * central pricing configuration (lib/payments/pricing.ts, including any per-environment
 * override); this module only chooses which products are advertised. The advertised set is the
 * D64-A monthly tiers and the D64-C packs. The legacy plans (D61, £2/month and £18/year) are never
 * advertised. Whether a product can actually be bought is decided by the database
 * (credit_products.sellable), not here. tests/unit/marketing-pricing.test.ts checks these keys and
 * the default values against the catalogue migrations.
 */
import { intlLocale, type Locale } from '@/lib/i18n/locales';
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

/** A GBP amount written the way the visitor's language writes it, e.g. 645 -> "£6.45" or "6,45 £". */
export const formatPrice = (amountMinor: number, locale: Locale) =>
  new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency: 'GBP' }).format(amountMinor / 100);
