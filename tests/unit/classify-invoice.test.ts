/**
 * Stage 7.4a §A.1 and §H.3.13: classification of paid subscription invoices against the stored
 * terms. Table-driven: every condition and every reason; `stripe_tax` skips only the amount check.
 */
import { describe, expect, it } from 'vitest';
import { classifyInvoice, type StoredTerms } from '@/lib/payments/webhook';
import type { Invoice } from '@/lib/payments/stripe';

const T0 = 1_800_000_000;
const MONTH = 2_592_000;
const terms: StoredTerms = {
  product_key: 'plan_starter',
  stripe_price_id: 'price_starter',
  amount_minor: 500,
  currency: 'GBP',
  interval: 'month',
  credits_per_period: 5,
};
type Line = { price: string; amount: number; start?: number; end?: number; proration?: boolean; kind?: 'invoice_item' };
function inv(lines: Line[], extra: Partial<{ total: number; currency: string }> = {}): Invoice {
  return {
    id: 'in_1',
    currency: extra.currency ?? 'gbp',
    total: extra.total ?? lines.reduce((s, l) => s + l.amount, 0),
    period_start: T0 - 10,
    period_end: T0 - 5,
    lines: {
      data: lines.map((l) => ({
        amount: l.amount,
        pricing: { price_details: { price: l.price } },
        period: { start: l.start ?? T0, end: l.end ?? T0 + MONTH },
        parent:
          l.proration === undefined
            ? null
            : l.kind === 'invoice_item'
              ? { invoice_item_details: { proration: l.proration } }
              : { subscription_item_details: { proration: l.proration } },
      })),
    },
  } as unknown as Invoice;
}

const regular = [{ price: 'price_starter', amount: 500 }];
const cases: [string, Invoice, boolean, 'off' | 'stripe_tax', string][] = [
  ['regular', inv(regular), false, 'off', 'regular'],
  ['regular with explicit non-proration parent', inv([{ ...regular[0], proration: false }]), false, 'off', 'regular'],
  [
    'proration (subscription item)',
    inv([{ price: 'price_starter', amount: 120, proration: true }]),
    false,
    'off',
    'proration',
  ],
  [
    'proration (invoice item)',
    inv([{ price: 'price_starter', amount: 120, proration: true, kind: 'invoice_item' }]),
    false,
    'off',
    'proration',
  ],
  [
    'proration wins over a pending change',
    inv([{ price: 'price_starter', amount: 120, proration: true }]),
    true,
    'off',
    'proration',
  ],
  ['change pending', inv(regular), true, 'off', 'change_pending'],
  ['no lines', inv([]), false, 'off', 'multiple_or_missing_lines'],
  ['two lines', inv([regular[0], { price: 'price_starter', amount: 0 }]), false, 'off', 'multiple_or_missing_lines'],
  ['other price (C5)', inv([{ price: 'price_business', amount: 1400 }]), false, 'off', 'price_not_stored_product'],
  ['currency', inv(regular, { currency: 'eur' }), false, 'off', 'currency_mismatch'],
  ['amount', inv(regular, { total: 499 }), false, 'off', 'amount_mismatch'],
  ['amount ignored with stripe_tax', inv(regular, { total: 600 }), false, 'stripe_tax', 'regular'],
  [
    'currency still checked with stripe_tax',
    inv(regular, { currency: 'usd' }),
    false,
    'stripe_tax',
    'currency_mismatch',
  ],
];

describe('classifyInvoice', () => {
  it.each(cases)('%s', (_name, invoice, held, taxMode, expected) => {
    const c = classifyInvoice(invoice, terms, held, taxMode);
    expect(c.regular ? 'regular' : c.reason).toBe(expected);
  });

  it('a stored product without a Stripe price is never regular', () => {
    expect(classifyInvoice(inv(regular), { ...terms, stripe_price_id: null }, false, 'off')).toMatchObject({
      regular: false,
      reason: 'price_not_stored_product',
    });
  });

  it('uses the stored price’s non-proration line for the period, else the first line, else the invoice', () => {
    const p = classifyInvoice(
      inv([
        { price: 'price_starter', amount: -100, start: T0 + 5, end: T0 + 9, proration: true },
        { price: 'price_starter', amount: 500, start: T0 + 10, end: T0 + 20, proration: false },
      ]),
      terms,
      false,
      'off',
    );
    expect(p).toEqual({ regular: false, reason: 'proration', period: { start: T0 + 10, end: T0 + 20 } });
    const q = classifyInvoice(
      inv([{ price: 'price_other', amount: 1, start: T0 + 1, end: T0 + 2 }]),
      terms,
      false,
      'off',
    );
    expect(q.period).toEqual({ start: T0 + 1, end: T0 + 2 });
    expect(classifyInvoice(inv([]), terms, false, 'off').period).toEqual({ start: T0 - 10, end: T0 - 5 });
  });

  it('never reads anything but the invoice and the stored terms (pure)', () => {
    const invoice = inv(regular);
    const snapshot = JSON.stringify(invoice);
    classifyInvoice(invoice, terms, false, 'off');
    expect(JSON.stringify(invoice)).toBe(snapshot);
  });
});

describe('job registry', () => {
  it('registers the daily subscription check (R-opt)', async () => {
    const { handlers } = await import('@/lib/jobs/handlers');
    expect(typeof handlers.billing_subscription_check).toBe('function');
  });
});
