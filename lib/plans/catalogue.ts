/**
 * The plans by number of products (owner approval of 2 January 2027; docs/architecture/product-places.md).
 *
 * Amounts are GBP pence, tax included. The database table app.plan_prices holds the same amounts and is what a payment
 * is checked against. lib/payments/pricing.ts stays the list of the earlier credit plans and packs.
 */
export type PlanKey = 'free' | 'maker' | 'studio' | 'brand';
export type PaidPlanKey = Exclude<PlanKey, 'free'>;
export type PlanInterval = 'month' | 'year';

export type Plan = {
  key: PlanKey;
  /** A product name: not translated. */
  name: string;
  /** Products kept at one time. For the free account: PIFs in total, and the same number of labels. */
  products: number;
  monthMinor: number;
  yearMinor: number;
};

export const PLANS: readonly Plan[] = [
  { key: 'free', name: 'Free', products: 5, monthMinor: 0, yearMinor: 0 },
  { key: 'maker', name: 'Maker', products: 30, monthMinor: 700, yearMinor: 7000 },
  { key: 'studio', name: 'Studio', products: 70, monthMinor: 1500, yearMinor: 15000 },
  { key: 'brand', name: 'Brand', products: 300, monthMinor: 2900, yearMinor: 29000 },
];

/** Scents that one product may have, each with its own PIF and label. */
export const SCENTS_PER_PRODUCT = 20;

export const planOf = (key: PlanKey): Plan => PLANS.find((p) => p.key === key)!;

/** What a plan costs for one month or one year, in pence. */
export const planAmount = (plan: Plan, interval: PlanInterval): number =>
  interval === 'year' ? plan.yearMinor : plan.monthMinor;
