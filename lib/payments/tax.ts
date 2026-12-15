/**
 * Tax handling, kept separate from pricing (ADR 0002). With TAX_MODE=off (the default until
 * the UK/EU treatment is professionally confirmed) list prices are charged as they are, no tax
 * is calculated, and every payment still records the tax mode and customer details.
 */
export type TaxMode = 'off' | 'stripe_tax';

export type TaxRecord = {
  tax_mode: TaxMode;
  tax_behavior: 'inclusive';
  amount_subtotal_minor: number;
  amount_tax_minor: number;
  amount_total_minor: number;
  customer_country: string | null;
  customer_type: 'consumer' | 'business' | null;
  customer_vat_number: string | null;
};

export type StripeTaxAmounts = { subtotal: number; tax: number; total: number };

export function buildTaxRecord(
  mode: TaxMode,
  listPriceMinor: number,
  customer: { country?: string | null; type?: 'consumer' | 'business' | null; vatNumber?: string | null },
  stripeAmounts?: StripeTaxAmounts,
): TaxRecord {
  const base = {
    tax_behavior: 'inclusive' as const,
    customer_country: customer.country?.toUpperCase() ?? null,
    customer_type: customer.type ?? null,
    customer_vat_number: customer.vatNumber ?? null,
  };
  if (mode === 'off') {
    return {
      ...base,
      tax_mode: 'off',
      amount_subtotal_minor: listPriceMinor,
      amount_tax_minor: 0,
      amount_total_minor: listPriceMinor,
    };
  }
  if (!stripeAmounts) throw new Error('Stripe Tax amounts are required when TAX_MODE=stripe_tax');
  // Inclusive pricing: the customer pays the list price; tax is carved out of it.
  if (stripeAmounts.total !== listPriceMinor) {
    throw new Error('Inclusive pricing: Stripe total must equal the list price');
  }
  return {
    ...base,
    tax_mode: 'stripe_tax',
    amount_subtotal_minor: stripeAmounts.subtotal,
    amount_tax_minor: stripeAmounts.tax,
    amount_total_minor: stripeAmounts.total,
  };
}

/**
 * Tax parameters for a Checkout Session, from configuration only. With TAX_MODE=off Stripe
 * calculates no tax and the list price is charged as it is.
 */
export function checkoutTaxParams(cfg: { mode: TaxMode; collectTaxId: boolean; requireBillingAddress: boolean }) {
  return {
    automatic_tax: { enabled: cfg.mode === 'stripe_tax' },
    tax_id_collection: { enabled: cfg.collectTaxId },
    billing_address_collection: cfg.requireBillingAddress ? ('required' as const) : ('auto' as const),
  };
}
