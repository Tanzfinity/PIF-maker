/**
 * The public pricing page (Batch 2) must show exactly the D64-A tiers and D64-C packs, monthly
 * only, and never the legacy D61 plans. The values come from lib/payments/pricing.ts; this test
 * ties them to the catalogue rows seeded by the migrations.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { advertisedPricing, perCreditMinor } from '@/lib/marketing/pricing';
import { formatGBP } from '@/lib/payments/pricing';

const root = path.resolve(import.meta.dirname, '../..');
const sql = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

/** Rows of the form ('key', 'kind', credits, amount, 'GBP', 'month'|null ...) */
function seeded(rel: string) {
  const rows = new Map<string, { credits: number; amountMinor: number; interval: string | null }>();
  for (const m of sql(rel).matchAll(/\('([a-z0-9_]+)',\s*'[a-z_]+',\s*(\d+),\s*(\d+),\s*'GBP',\s*(null|'[a-z]+')/g)) {
    rows.set(m[1], {
      credits: Number(m[2]),
      amountMinor: Number(m[3]),
      interval: m[4] === 'null' ? null : m[4].slice(1, -1),
    });
  }
  return rows;
}

describe('advertised pricing', () => {
  const { plans, packs } = advertisedPricing({});
  const tiers = seeded('supabase/migrations/20261217003500_catalogue_tiers.sql');
  const base = seeded('supabase/migrations/20261215001700_billing_stripe.sql');

  it('shows the four D64-A monthly tiers with the values seeded by migration 3500', () => {
    expect(plans.map((p) => [p.name, p.amountMinor, p.credits, p.interval])).toEqual([
      ['Starter', 500, 5, 'month'],
      ['Basic', 700, 10, 'month'],
      ['Professional', 1000, 20, 'month'],
      ['Business', 1400, 40, 'month'],
    ]);
    for (const p of plans) {
      expect(tiers.get(p.key), p.key).toEqual({ credits: p.credits, amountMinor: p.amountMinor, interval: p.interval });
    }
  });

  it('shows the four packs with the values seeded by migration 1700', () => {
    expect(packs.map((p) => [p.credits, p.amountMinor])).toEqual([
      [1, 129],
      [5, 645],
      [10, 1290],
      [25, 3225],
    ]);
    for (const p of packs) {
      expect(base.get(p.key), p.key).toEqual({ credits: p.credits, amountMinor: p.amountMinor, interval: null });
    }
  });

  it('never advertises the legacy plans or an annual price', () => {
    const keys = [...plans, ...packs].map((p) => p.key as string);
    expect(keys).not.toContain('plan_monthly');
    expect(keys).not.toContain('plan_annual');
    expect([...plans, ...packs].some((p) => p.interval === 'year')).toBe(false);
  });

  it('derives the per-credit figures of the plan cards from the same entries (Batch 2A, Q4)', () => {
    expect(plans.map((p) => [p.name, formatGBP(perCreditMinor(p))])).toEqual([
      ['Starter', '£1.00'],
      ['Basic', '£0.70'],
      ['Professional', '£0.50'],
      ['Business', '£0.35'],
    ]);
    for (const p of packs) expect(formatGBP(perCreditMinor(p)), p.key).toBe('£1.29');
    expect(() => perCreditMinor({ amountMinor: 500, credits: 0 })).toThrow();
  });
});
