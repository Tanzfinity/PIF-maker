/**
 * R5: how many monthly allowances the synthetic history really has. scale.ts reports the PLANNED months; a lost
 * dispute about a yearly invoice ends the paid time (docs/billing/stripe.md, D8), so later months give nothing.
 * The rule is checked against the real billing functions in tests/migration/r5-expected-allowances.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { allowanceMonths, historyPlan } from '../../scripts/wp3-perf-2/core.mjs';

const plan = historyPlan(5000);
type Sub = {
  interval: 'month' | 'year';
  start: number;
  months: number;
  invoiceDispute: string | null;
  allowances: number;
};
const subs = plan.subscriptions as unknown as Sub[];

describe('R5 at 5,000 organisations', () => {
  it('has 32,273 planned months and 32,236 allowances; five lost yearly disputes explain the 37', () => {
    expect([plan.planned, plan.allowances]).toEqual([32_273, 32_236]);
    const fewer = subs.filter((s) => s.allowances !== s.months);
    expect(fewer.map((s) => [s.interval, s.invoiceDispute, s.months, s.allowances]).sort()).toEqual(
      [
        ['year', 'lost', 9, 1],
        ['year', 'lost', 2, 1],
        ['year', 'lost', 12, 1],
        ['year', 'lost', 7, 1],
        ['year', 'lost', 12, 1],
      ].sort(),
    );
  });

  it('counts every other subscription in full', () => {
    const others = subs.filter((s) => !(s.interval === 'year' && s.invoiceDispute === 'lost'));
    expect(others.length).toBe(subs.length - 5);
    for (const s of others) expect(s.allowances).toBe(s.months);
    // The history does contain lost monthly disputes and open and won ones, so the line above says something.
    const seen = new Set(others.map((s) => `${s.interval} ${s.invoiceDispute}`));
    for (const x of ['month lost', 'month won', 'month needs_response', 'year needs_response'])
      expect(seen).toContain(x);
  });
});

describe('allowances of one subscription, for every length and dispute', () => {
  for (const interval of ['month', 'year'] as const)
    for (const invoiceDispute of [null, 'needs_response', 'won', 'lost'] as const)
      it(`${interval}, ${invoiceDispute ?? 'no dispute'}`, () => {
        for (let months = 1; months <= 24; months++) {
          const n = allowanceMonths({ interval, months, invoiceDispute } as never).length;
          // Only the first year is lost, except its first month: never below one, never more than planned.
          const lost = interval === 'year' && invoiceDispute === 'lost' ? Math.min(12, months) - 1 : 0;
          expect([months, n]).toEqual([months, months - lost]);
          expect(n).toBeGreaterThanOrEqual(1);
        }
      });
});
