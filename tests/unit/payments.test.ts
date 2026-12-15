import { describe, expect, it } from 'vitest';
import { formatGBP, getPrice, loadPricing } from '@/lib/payments/pricing';
import { buildTaxRecord } from '@/lib/payments/tax';

describe('pricing configuration', () => {
  it('defaults to the approved prices in pence', () => {
    const p = Object.fromEntries(loadPricing({}).map((e) => [e.key, [e.amountMinor, e.credits, e.interval]]));
    expect(p).toEqual({
      plan_monthly: [200, 5, 'month'],
      plan_annual: [1800, 5, 'year'],
      credits_1: [129, 1, null],
      credits_5: [645, 5, null],
      credits_10: [1290, 10, null],
      credits_25: [3225, 25, null],
    });
  });

  it('allows environment overrides and Stripe price IDs, validated as integers', () => {
    const env = { PRICE_CREDITS_1_MINOR: '150', STRIPE_PRICE_CREDITS_1: 'price_123' };
    expect(getPrice('credits_1', env)).toMatchObject({ amountMinor: 150, stripePriceId: 'price_123' });
    expect(() => loadPricing({ PRICE_CREDITS_1_MINOR: '1.5' })).toThrow();
    expect(() => getPrice('credits_2', {})).toThrow(/Unknown product/);
  });

  it('formats GBP', () => {
    expect(formatGBP(645)).toBe('£6.45');
    expect(formatGBP(1800)).toBe('£18.00');
  });
});

describe('tax', () => {
  it('TAX_MODE=off charges the list price, records no tax but keeps customer details', () => {
    expect(buildTaxRecord('off', 200, { country: 'gb', type: 'consumer' })).toEqual({
      tax_mode: 'off',
      tax_behavior: 'inclusive',
      amount_subtotal_minor: 200,
      amount_tax_minor: 0,
      amount_total_minor: 200,
      customer_country: 'GB',
      customer_type: 'consumer',
      customer_vat_number: null,
    });
  });

  it('stripe_tax is inclusive: total must equal the advertised price', () => {
    expect(
      buildTaxRecord('stripe_tax', 200, { country: 'GB' }, { subtotal: 167, tax: 33, total: 200 }).amount_tax_minor,
    ).toBe(33);
    expect(() => buildTaxRecord('stripe_tax', 200, {}, { subtotal: 200, tax: 40, total: 240 })).toThrow(/Inclusive/);
    expect(() => buildTaxRecord('stripe_tax', 200, {})).toThrow();
  });
});
