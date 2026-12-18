/**
 * Stage 7.4b Option O-1 (spec revision 6, §5.2, §13 O-T4, O-T5): Stripe-shaped invoices, the
 * extraction-inclusive SQL classification and the comparison with the unchanged TypeScript oracle
 * (`classifyInvoice`). Synthetic data only.
 */
import type { Pool } from 'pg';
import { classifyInvoice, extractInvoiceInput, type NonStandardReason, type StoredTerms } from '@/lib/payments/webhook';
import type { Invoice } from '@/lib/payments/stripe';

export type LineSpec = {
  id?: string;
  /** A string id, an expanded `{ id }`, null, or '' (kept as ''). */
  price: string | { id: string } | null;
  start: number;
  end: number;
  /** none, a subscription-item proration or an invoice-item proration. */
  proration?: 'none' | 'sub' | 'item';
  /** undefined is Stripe's missing amount (`?? 0`). */
  amount?: number | null;
};

let seq = 0;
export function line(l: LineSpec) {
  const proration = l.proration ?? 'none';
  const parent =
    proration === 'item'
      ? { type: 'invoice_item_details', invoice_item_details: { proration: true, invoice_item: 'ii_x' } }
      : {
          type: 'subscription_item_details',
          subscription_item_details: { proration: proration === 'sub', subscription_item: 'si_x' },
        };
  return {
    id: l.id ?? `il_o1_${++seq}`,
    object: 'line_item',
    ...(l.amount === undefined ? {} : { amount: l.amount }),
    parent,
    pricing: { type: 'price_details', price_details: { price: l.price } },
    period: { start: l.start, end: l.end },
  };
}

export function invoice(o: {
  id?: string;
  lines: ReturnType<typeof line>[];
  hasMore?: boolean;
  currency?: string | null;
  total?: number | null;
  periodStart?: number;
  periodEnd?: number;
  subscription?: string;
}): Invoice {
  return {
    id: o.id ?? `in_o1_${++seq}`,
    object: 'invoice',
    status: 'paid',
    currency: o.currency,
    total: o.total,
    period_start: o.periodStart ?? 1_893_456_000,
    period_end: o.periodEnd ?? 1_896_134_400,
    lines: { object: 'list', data: o.lines, has_more: o.hasMore ?? false },
    parent: o.subscription
      ? { type: 'subscription_details', subscription_details: { subscription: o.subscription } }
      : null,
  } as unknown as Invoice;
}

export const terms = (t: Partial<StoredTerms> = {}): StoredTerms => ({
  product_key: 'plan_starter',
  stripe_price_id: 'price_o1_stored',
  amount_minor: 500,
  currency: 'GBP',
  interval: 'month',
  credits_per_period: 5,
  ...t,
});

export type Cls = { regular: boolean; reason: NonStandardReason | null; start: number | null; end: number | null };

const unixOf = (x: string | null) => (x === null ? null : Math.floor(new Date(x).getTime() / 1000));

/** The SQL classifier on the extracted input (owner connection: app. is not callable by API roles). */
export async function sqlClassify(
  pool: Pool,
  inv: Invoice,
  t: StoredTerms | Record<string, unknown>,
  held: boolean,
  taxMode: 'off' | 'stripe_tax',
  lines = inv.lines?.data ?? [],
  complete = true,
): Promise<Cls> {
  const input = extractInvoiceInput(inv, lines, complete);
  const r = await pool.query(`select app.classify_subscription_invoice($1::jsonb, $2::jsonb, $3::jsonb, $4, $5) as v`, [
    JSON.stringify(input.p_lines),
    JSON.stringify(input.p_invoice),
    JSON.stringify(t),
    held,
    taxMode,
  ]);
  const v = r.rows[0].v as {
    regular: boolean;
    reason: NonStandardReason | null;
    period_start: string | null;
    period_end: string | null;
  };
  return { regular: v.regular, reason: v.reason, start: unixOf(v.period_start), end: unixOf(v.period_end) };
}

/** The oracle on the same (completed) invoice. */
export function oracle(inv: Invoice, t: StoredTerms, held: boolean, taxMode: 'off' | 'stripe_tax'): Cls {
  const c = classifyInvoice(inv, t, held, taxMode);
  return {
    regular: c.regular,
    reason: c.regular ? null : c.reason,
    start: c.period.start ?? null,
    end: c.period.end ?? null,
  };
}

/** The invoice as the client completed it (§5.2 `complete(inv)`). */
export const completed = (inv: Invoice, lines: unknown[]): Invoice =>
  ({ ...inv, lines: { ...(inv.lines as object), data: lines } }) as unknown as Invoice;
