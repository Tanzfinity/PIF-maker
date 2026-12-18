/**
 * Stage 7.4b Option O-1, O-T6 scenarios (spec revision 6, §13): the invoice cases that the existing
 * suites do not already cover, replayed on R (3850 + reference code) and N (3860 + O-1 code) by
 * tests/migration/o1-differential.test.ts. Every assertion here is SIDE-AGNOSTIC: it must hold on
 * both sides, and the orchestrator then compares the complete normalised state table by table.
 *
 * Name markers read by the orchestrator (each an expected difference listed in §13 O-T6):
 *   [prefix]   `stripe_events.error` is compared after removing the leading `<rpc name>: ` (the
 *              "prefix only" rows of §12.3);
 *   [has_more] an invoice with `has_more = true` where N may complete the line list: the
 *              non-standard reason, period and billed product may differ (never the class).
 * P-1, P-2, P-4 and P-5 carry no marker: N uses the embedded lines there, so R and N must match.
 *
 * Not here (spec R4-02): a Stripe error during line pagination (O-T10, N only).
 * Synthetic data, local twins and fake Stripe only. The `plan_changes` switch stays off.
 */
import { existsSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { applyReconcileBatch } from '@/lib/payments/webhook';
import { lineFaultPager, rid } from '../support/fake-stripe';
import { AMOUNT, PRICE, addMonths, hour, o1Env, type Key, type O1Env } from '../support/o1-env';
import { E, gen, rng } from '../support/o1-gen';
import { makePlatformAdmin, pool } from '../integration/db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('local stack only');

/** Returned webhook results and reconciliation objects, compared by the orchestrator. */
const returned: unknown[] = [];
(globalThis as { __o1Returned?: unknown[] }).__o1Returned = returned;

let env: O1Env;
type Inv = Record<string, unknown> & { id: string };
type Line = { id: string; [k: string]: unknown };

const send = async (type: string, inv: Inv, opts: { eventId?: string } = {}) => {
  const r = await env.send(type, inv, opts);
  returned.push({ type, status: r.status, body: r.body });
  return r;
};
const stored = (id: string) => env.stripe.invoices.get(id) as Inv;
const allowances = async (org: string) =>
  (
    await env.one<{ n: number }>(
      `select count(*)::int as n from public.subscription_allowances where organisation_id = $1`,
      [org],
    )
  ).n;
const paidThrough = async (subId: string) =>
  (
    await env.one<{ p: string | null }>(
      `select paid_through::text as p from public.subscriptions where stripe_subscription_id = $1`,
      [subId],
    )
  ).p;

/** A started subscription and its next renewal invoice (stored in the fake, not yet delivered). */
async function renewalOf(key: Key, A: string) {
  const s = await env.started(key, A);
  await env.at(hour(addMonths(A, key === 'plan_annual' ? 12 : 1)));
  const { inv, start, end } = env.renewal(s.sub.id, key);
  // Stripe invoices always carry their period (the fake's do not): the fallback start (§4.1 S7).
  const st = env.stripe.invoices.get(inv.id) as Inv;
  st.period_start = Math.floor(new Date(start).getTime() / 1000);
  st.period_end = Math.floor(new Date(end).getTime() / 1000);
  return { s, inv: inv as unknown as Inv, start, end };
}
/** Replaces the stored invoice's lines (all of them; the fake embeds at most `E`). */
function setLines(inv: Inv, lines: Line[]) {
  const st = stored(inv.id);
  (st.lines as { data: Line[] }).data = lines;
}
const lineOf = (o: {
  price: string | { id: string } | null;
  start: string;
  end: string;
  amount?: number | null;
  proration?: 'none' | 'sub' | 'item';
}): Line => ({
  id: rid('il'),
  object: 'line_item',
  ...(o.amount === undefined ? {} : { amount: o.amount }),
  parent:
    o.proration === 'item'
      ? { type: 'invoice_item_details', invoice_item_details: { proration: true, invoice_item: 'ii_x' } }
      : {
          type: 'subscription_item_details',
          subscription_item_details: { proration: o.proration === 'sub', subscription_item: 'si_x' },
        },
  pricing: { type: 'price_details', price_details: { price: o.price } },
  period: { start: Math.floor(new Date(o.start).getTime() / 1000), end: Math.floor(new Date(o.end).getTime() / 1000) },
});
/** Review alerts queued for an object (the handler's `alertReview`: a `billing_review_alert` e-mail job). */
const reviewAlerts = async (objectId: string) =>
  (
    await env.one<{ n: number }>(
      `select count(*)::int as n from public.jobs
        where payload->>'template' = 'billing_review_alert' and payload->>'object' = $1`,
      [objectId],
    )
  ).n;
const classOf = async (invoiceId: string) => env.payment(invoiceId);

beforeAll(async () => {
  env = o1Env({ pool, restUrl: url, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY! });
  await env.syncPrices();
  await env.setSwitch(false);
});
afterEach(async () => {
  env.deps.taxMode = 'off';
  env.stripe.linePagers.clear();
  env.stripe.embeddedLineLimit = E;
  await env.setClock(null);
  env.clock = new Date();
});
afterAll(async () => {
  await env.setSwitch(false);
});

// ---------------------------------------------------------------------------------------------
// O-T4 named cases at webhook level (the classifier-level set is in o1-classify.test.ts)
// ---------------------------------------------------------------------------------------------
describe('O-T4 named cases, webhook level', () => {
  type Named = {
    name: string;
    tax?: 'off' | 'stripe_tax';
    lines?: (start: string, end: string) => Line[];
    currency?: string | null;
    total?: number | null;
    expect: { billing_class: string; reason: string | null } | { status: 500 };
    /** Allowances added (default: 1 for regular, 0 otherwise). */
    grants?: number;
    noPeriod?: boolean;
    marker?: string;
  };
  const one =
    (price: Line['pricing'] | string | { id: string } | null, extra: Partial<Parameters<typeof lineOf>[0]> = {}) =>
    (start: string, end: string) => [lineOf({ price: price as string, start, end, amount: 500, ...extra })];
  const cases: Named[] = [
    { name: 'regular renewal', expect: { billing_class: 'regular', reason: null } },
    {
      name: 'expanded price object {id} of the stored price',
      lines: one({ id: PRICE.plan_starter }),
      expect: { billing_class: 'regular', reason: null },
    },
    {
      name: 'one line, null price',
      lines: one(null),
      expect: { billing_class: 'non_standard', reason: 'price_not_stored_product' },
    },
    {
      name: "one line, '' price",
      lines: one(''),
      expect: { billing_class: 'non_standard', reason: 'price_not_stored_product' },
    },
    {
      name: "another plan's price",
      lines: one(PRICE.plan_basic),
      expect: { billing_class: 'non_standard', reason: 'price_not_stored_product' },
    },
    {
      name: 'a non-plan price',
      lines: one('price_tcredits5'),
      expect: { billing_class: 'non_standard', reason: 'price_not_stored_product' },
    },
    {
      name: 'a subscription-item proration',
      lines: one(PRICE.plan_starter, { proration: 'sub' }),
      expect: { billing_class: 'non_standard', reason: 'proration' },
    },
    {
      name: 'an invoice-item proration',
      lines: one(PRICE.plan_starter, { proration: 'item' }),
      expect: { billing_class: 'non_standard', reason: 'proration' },
    },
    {
      name: 'zero lines (the invoice period is the fallback)',
      lines: () => [],
      expect: { billing_class: 'non_standard', reason: 'multiple_or_missing_lines' },
    },
    {
      name: 'zero lines and no invoice period: S7, 500',
      lines: () => [],
      noPeriod: true,
      expect: { status: 500 },
      marker: '[prefix]',
    },
    {
      name: 'two lines',
      lines: (s, e) => [
        lineOf({ price: PRICE.plan_starter, start: s, end: e, amount: 500 }),
        lineOf({ price: 'price_tcredits5', start: s, end: e, amount: 0 }),
      ],
      expect: { billing_class: 'non_standard', reason: 'multiple_or_missing_lines' },
    },
    {
      name: 'a negative-amount line (line amounts are not compared)',
      lines: one(PRICE.plan_starter, { amount: -100 }),
      expect: { billing_class: 'regular', reason: null },
    },
    {
      name: 'a line period different from the invoice (the earlier, already granted period)',
      lines: (s) => [lineOf({ price: PRICE.plan_starter, start: addMonths(s, -1), end: s, amount: 500 })],
      expect: { billing_class: 'regular', reason: null },
      grants: 0,
    },
    { name: "currency 'GBP'", currency: 'GBP', expect: { billing_class: 'regular', reason: null } },
    { name: "currency 'gBp'", currency: 'gBp', expect: { billing_class: 'regular', reason: null } },
    { name: "currency 'eur'", currency: 'eur', expect: { billing_class: 'non_standard', reason: 'currency_mismatch' } },
    { name: "currency ''", currency: '', expect: { billing_class: 'non_standard', reason: 'currency_mismatch' } },
    { name: 'currency null', currency: null, expect: { billing_class: 'non_standard', reason: 'currency_mismatch' } },
    {
      name: "currency 'gbр' (Cyrillic er)",
      currency: 'gbр',
      expect: { billing_class: 'non_standard', reason: 'currency_mismatch' },
    },
    {
      name: "currency 'ß' (upper case 'SS')",
      currency: 'ß',
      expect: { billing_class: 'non_standard', reason: 'currency_mismatch' },
    },
    {
      name: "currency 'ſek' (upper case 'SEK')",
      currency: 'ſek',
      expect: { billing_class: 'non_standard', reason: 'currency_mismatch' },
    },
    { name: 'total null, tax off', total: null, expect: { billing_class: 'non_standard', reason: 'amount_mismatch' } },
    { name: 'total 0, tax off', total: 0, expect: { billing_class: 'non_standard', reason: 'amount_mismatch' } },
    { name: 'total 999, tax off', total: 999, expect: { billing_class: 'non_standard', reason: 'amount_mismatch' } },
    {
      name: 'total 999, stripe_tax (amount not compared)',
      total: 999,
      tax: 'stripe_tax',
      expect: { billing_class: 'regular', reason: null },
    },
  ];
  cases.forEach((c, i) => {
    it(`${c.name}${c.marker ? ` ${c.marker}` : ''}`, async () => {
      const A = new Date(Date.UTC(2033, 0, 1 + i, 9)).toISOString();
      const { s, inv, start, end } = await renewalOf('plan_starter', A);
      const st = stored(inv.id);
      if (c.lines) setLines(inv, c.lines(start, end));
      if ('currency' in c) st.currency = c.currency;
      if (c.noPeriod) {
        delete st.period_start;
        delete st.period_end;
      }
      if ('total' in c) {
        st.total = c.total;
        st.subtotal = c.total;
      }
      env.deps.taxMode = c.tax ?? 'off';
      const before = await allowances(s.org.orgId);
      const r = await send('invoice.paid', st);
      if ('status' in c.expect) {
        expect(r.status).toBe(500);
        expect(await classOf(inv.id)).toEqual([]);
        expect(await allowances(s.org.orgId)).toBe(before);
        return;
      }
      expect(r.status).toBe(200);
      const p = await classOf(inv.id);
      expect(p).toMatchObject([{ billing_class: c.expect.billing_class, reason: c.expect.reason }]);
      expect(await allowances(s.org.orgId)).toBe(before + (c.grants ?? (c.expect.billing_class === 'regular' ? 1 : 0)));
    });
  });

  it('held: Stripe reports another price without a request → change_pending, no grant', async () => {
    const { s, inv } = await renewalOf('plan_starter', '2033-03-01T09:00:00.000Z');
    const item = (env.stripe.subscriptions.get(s.sub.id) as { items: { data: { price: { id: string } }[] } }).items
      .data[0];
    item.price = { id: PRICE.plan_basic };
    const before = await allowances(s.org.orgId);
    const r = await send('invoice.paid', stored(inv.id));
    expect(r.status).toBe(200);
    expect(await classOf(inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
    expect(await allowances(s.org.orgId)).toBe(before);
  });

  it('failed path: regular and non-standard failures record the payment, never grant', async () => {
    const { s, inv } = await renewalOf('plan_basic', '2033-03-03T09:00:00.000Z');
    stored(inv.id).status = 'open';
    const before = await allowances(s.org.orgId);
    expect((await send('invoice.payment_failed', stored(inv.id))).status).toBe(200);
    const ns = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_basic,
      start: addMonths('2033-03-03T09:00:00.000Z', 1),
      end: addMonths('2033-03-03T09:00:00.000Z', 2),
      amount: 123,
      status: 'open',
    }) as unknown as Inv;
    expect((await send('invoice.payment_failed', ns)).status).toBe(200);
    expect(await allowances(s.org.orgId)).toBe(before);
    expect((await classOf(inv.id))[0]).toMatchObject({ status: 'failed' });
    expect((await classOf(ns.id))[0]).toMatchObject({ status: 'failed' });
  });
});

// ---------------------------------------------------------------------------------------------
// O-T11 W1–W5 and the clamp (N-07), on both sides: 500, nothing written, same text after the prefix
// ---------------------------------------------------------------------------------------------
describe('O-T11 W1–W5 and the clamp, both sides', () => {
  type W = { name: string; path: 'paid' | 'failed'; tax?: 'off' | 'stripe_tax'; two?: boolean; set: (st: Inv) => void };
  const ws: W[] = [
    {
      name: 'W1 non-integer total, regular paid path (stripe_tax)',
      path: 'paid',
      tax: 'stripe_tax',
      set: (st) => ((st.total = 500.5), (st.subtotal = 500)),
    },
    { name: 'W1 non-integer subtotal, failed path', path: 'failed', set: (st) => (st.subtotal = 499.5) },
    {
      name: 'W1 positive non-integer total, non-standard path',
      path: 'paid',
      two: true,
      set: (st) => (st.total = 500.5),
    },
    {
      name: 'W2 amount beyond integer, regular paid path (stripe_tax)',
      path: 'paid',
      tax: 'stripe_tax',
      set: (st) => (st.total = 3_000_000_000),
    },
    { name: "W3 currency 'eurx'", path: 'paid', set: (st) => (st.currency = 'eurx') },
    { name: "W3 currency 'eßß' (upper case 'ESSSS')", path: 'paid', set: (st) => (st.currency = 'eßß') },
    { name: "W3 currency 'eurx', failed path", path: 'failed', set: (st) => (st.currency = 'eurx') },
    {
      name: 'W4 negative total, regular stripe_tax path',
      path: 'paid',
      tax: 'stripe_tax',
      set: (st) => (st.total = -1),
    },
    { name: 'W4 negative subtotal, regular path (tax off)', path: 'paid', set: (st) => (st.subtotal = -1) },
    { name: 'W4 negative total, failed path', path: 'failed', set: (st) => (st.total = -1) },
    { name: "W5 customer_country 'GBR'", path: 'paid', set: (st) => (st.customer_address = { country: 'GBR' }) },
    {
      name: "W5 customer_country 'GBR', failed path",
      path: 'failed',
      set: (st) => (st.customer_address = { country: 'GBR' }),
    },
  ];
  ws.forEach((w, i) => {
    it(`${w.name} → 500, nothing written [prefix]`, async () => {
      const A = new Date(Date.UTC(2033, 4, 1 + i, 9)).toISOString();
      const { s, inv, start, end } = await renewalOf('plan_starter', A);
      const st = stored(inv.id);
      if (w.two)
        setLines(inv, [
          lineOf({ price: PRICE.plan_starter, start, end, amount: 500 }),
          lineOf({ price: 'price_tcredits5', start, end, amount: 0 }),
        ]);
      if (w.path === 'failed') st.status = 'open';
      w.set(st);
      env.deps.taxMode = w.tax ?? 'off';
      const pt = await paidThrough(s.sub.id);
      const before = await allowances(s.org.orgId);
      const r = await send(w.path === 'paid' ? 'invoice.paid' : 'invoice.payment_failed', st);
      expect(r.status).toBe(500);
      expect(await classOf(inv.id)).toEqual([]);
      expect(await allowances(s.org.orgId)).toBe(before);
      expect(await paidThrough(s.sub.id)).toBe(pt);
      const err = await env.eventError(r.eventId);
      expect(err).toMatch(/^record_[a-z_]+: /);
    });
  });

  it('clamp (N-07): a non-standard invoice with −0.5 subtotal, tax and total is recorded with 0', async () => {
    const { inv, start, end } = await renewalOf('plan_starter', '2033-06-01T09:00:00.000Z');
    setLines(inv, [
      lineOf({ price: PRICE.plan_starter, start, end, amount: 500 }),
      lineOf({ price: 'price_tcredits5', start, end, amount: 0 }),
    ]);
    const st = stored(inv.id);
    st.subtotal = -0.5;
    st.total = -0.5;
    st.total_taxes = [{ amount: -0.5 }];
    expect((await send('invoice.paid', st)).status).toBe(200);
    const p = await env.one<Record<string, unknown>>(
      `select billing_class, amount_subtotal_minor, amount_tax_minor, amount_total_minor from public.payments where stripe_invoice_id = $1`,
      [inv.id],
    );
    expect(p).toEqual({
      billing_class: 'non_standard',
      amount_subtotal_minor: 0,
      amount_tax_minor: 0,
      amount_total_minor: 0,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// O-T12 sequences, both sides (F-13 and F-14 pinned: characterisation, not endorsement)
// ---------------------------------------------------------------------------------------------
describe('O-T12 sequences, both sides', () => {
  it('invoice.paid, invoice.payment_succeeded, the same event again: one payment, one allowance', async () => {
    const { s, inv } = await renewalOf('plan_starter', '2033-07-01T09:00:00.000Z');
    const a = await send('invoice.paid', stored(inv.id));
    await send('invoice.payment_succeeded', stored(inv.id));
    await send('invoice.paid', stored(inv.id), { eventId: a.eventId });
    expect(await classOf(inv.id)).toHaveLength(1);
    expect(await allowances(s.org.orgId)).toBe(2);
  });

  it('reconciliation replay of a regular and a non-standard invoice; a non-standard duplicate gets no second review', async () => {
    const A = '2033-07-03T09:00:00.000Z';
    const { s, inv } = await renewalOf('plan_starter', A);
    const ns = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: addMonths(A, 1),
      end: addMonths(A, 2),
      amount: 999,
    }) as unknown as Inv;
    expect((await send('invoice.paid', ns)).body).toMatchObject({ outcome: 'needs_review' });
    expect((await send('invoice.paid', ns)).body).toMatchObject({ outcome: 'processed' });
    const out = await applyReconcileBatch(env.deps, [], [ns.id, inv.id, s.first.id]);
    returned.push({ reconcile: out });
    expect(out).toMatchObject({ checked: 3, failed: 0, review: 0 });
    expect(await reviewAlerts(ns.id)).toBe(1);
  });

  it('reconciliation of an unrecorded non-standard invoice records it once', async () => {
    const A = '2033-07-05T09:00:00.000Z';
    const { s } = await renewalOf('plan_basic', A);
    const ns = env.stripe.invoice({
      subscription: s.sub.id,
      priceId: PRICE.plan_starter,
      start: addMonths(A, 1),
      end: addMonths(A, 2),
      amount: 700,
    }) as unknown as Inv;
    const out = await applyReconcileBatch(env.deps, [], [ns.id]);
    returned.push({ reconcile: out });
    expect(await classOf(ns.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'price_not_stored_product' }]);
  });

  it('F-13 pinned: failed then paid regular keeps the failed row (period null, its product)', async () => {
    const { inv } = await renewalOf('plan_starter', '2033-07-07T09:00:00.000Z');
    stored(inv.id).status = 'open';
    await send('invoice.payment_failed', stored(inv.id));
    stored(inv.id).status = 'paid';
    await send('invoice.paid', stored(inv.id));
    expect(await classOf(inv.id)).toMatchObject([
      { billing_class: 'regular', status: 'paid', key: 'plan_starter', period_start: null, period_end: null },
    ]);
  });

  it('F-14 pinned: change_pending re-delivered after the hold clears extends paid_through and grants; row stays non-standard', async () => {
    const { s, inv } = await renewalOf('plan_starter', '2033-07-09T09:00:00.000Z');
    const item = (env.stripe.subscriptions.get(s.sub.id) as { items: { data: { price: { id: string } }[] } }).items
      .data[0];
    item.price = { id: PRICE.plan_basic };
    expect((await send('invoice.paid', stored(inv.id))).status).toBe(200);
    expect(await classOf(inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
    const before = { a: await allowances(s.org.orgId), pt: await paidThrough(s.sub.id) };
    // The hold clears: Stripe's price is back and staff resolve the recorded change.
    item.price = { id: PRICE.plan_starter };
    const staff = await env.createUser();
    await makePlatformAdmin(staff.userId);
    const changes = await env.sql<{ id: string }>(
      `select c.id from public.subscription_changes c join public.subscriptions s on s.id = c.subscription_id
        where s.stripe_subscription_id = $1 order by c.field`,
      [s.sub.id],
    );
    expect(changes.length).toBeGreaterThan(0);
    for (const ch of changes) {
      await env.svc('resolve_subscription_change', [ch.id, staff.userId, 'stripe_reverted', 'Reverted in Stripe']);
    }
    const r = await send('invoice.paid', stored(inv.id));
    expect(r.status).toBe(200);
    expect(await classOf(inv.id)).toMatchObject([{ billing_class: 'non_standard', reason: 'change_pending' }]);
    expect(await allowances(s.org.orgId)).toBe(before.a + 1);
    expect(await paidThrough(s.sub.id)).not.toBe(before.pt);
  });
});

// ---------------------------------------------------------------------------------------------
// §12.5 has_more cases, both sides (P-1, P-2, P-4, P-5 strict; P-3 and completed lists marked)
// ---------------------------------------------------------------------------------------------
describe('§12.5 has_more invoices, both sides', () => {
  const MODES = [
    ['P-1', 'short', ''],
    ['P-2', 'equal', ''],
    ['P-4', 'empty_page', ''],
    ['P-5', 'inconsistent', ''],
    ['P-3 completed listing', null, ' [has_more]'],
    ['guard (d) repeated page', 'repeat_page', ' [has_more]'],
    ['guard (e) repeated id', 'repeat_id', ' [has_more]'],
    ['guard (f) oversized page', 'oversized', ' [has_more]'],
    ['page bound', 'endless', ' [has_more]'],
  ] as const;
  MODES.forEach(([label, mode, marker], i) => {
    it(`${label}: recorded non-standard, never regular, no grant${marker}`, async () => {
      const A = new Date(Date.UTC(2033, 8, 1 + 2 * i, 9)).toISOString();
      const { s, inv, start, end } = await renewalOf('plan_starter', A);
      const n = mode === 'oversized' ? 150 : mode === null ? 25 : 120;
      const lines = Array.from({ length: n }, (_, k) =>
        lineOf({
          price: k === 0 ? PRICE.plan_starter : k === 1 ? PRICE.plan_basic : `price_o1_x${k}`,
          start,
          end,
          amount: k === 0 ? 500 : 1,
        }),
      );
      setLines(inv, lines);
      stored(inv.id).total = 500 + n - 1;
      if (mode) env.stripe.linePagers.set(inv.id, lineFaultPager(mode, lines, E));
      const before = await allowances(s.org.orgId);
      const r = await send('invoice.paid', stored(inv.id));
      expect(r.status).toBe(200);
      const p = await classOf(inv.id);
      expect(p).toHaveLength(1);
      expect(p[0].billing_class).toBe('non_standard');
      expect(await allowances(s.org.orgId)).toBe(before);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// 500 generated cases at webhook level (§13 O-T5 dimensions; the O-T6 payment-amount dimension)
// ---------------------------------------------------------------------------------------------
const SEED = Number(process.env.O1_SCEN_SEED ?? 74860601);
const COUNT = Number(process.env.O1_SCEN_CASES ?? 500);
describe(`O-T6 generated cases (seed ${SEED}, ${COUNT} cases)`, () => {
  const r = rng(SEED);
  const plan = Array.from({ length: COUNT }, (_, i) => {
    // The generator's draws are consumed here so the plan is identical on R and N.
    const anchor = new Date(Date.UTC(2034, 0, 1, 9) + i * 3_600_000).toISOString();
    const g = gen(r);
    const negative = g.all.length >= 2 && r() < 0.1;
    return { i, anchor, g, negative };
  });
  for (const c of plan) {
    const hasMore = c.g.all.length > E;
    const name = `case ${String(c.i).padStart(3, '0')}: ${c.g.all.length} lines, ${c.g.mode}, tax ${c.g.tax}${c.g.held ? ', held' : ''}${c.negative ? ', negative amounts' : ''} [prefix]${hasMore ? ' [has_more]' : ''}`;
    it(name, async () => {
      const { s, inv, start, end } = await renewalOf('plan_starter', c.anchor);
      const ps = Math.floor(new Date(start).getTime() / 1000);
      const shift = ps - Math.floor(new Date('2032-02-05T09:00:00.000Z').getTime() / 1000);
      void end;
      // The generated lines, moved to this subscription's renewal period, with seeded ids.
      const lines = c.g.all.map((l) => {
        const x = structuredClone(l) as unknown as Line & { period: { start: number; end: number } };
        x.id = rid('il');
        x.period = { start: x.period.start + shift, end: x.period.end + shift };
        return x;
      });
      setLines(inv, lines);
      const st = stored(inv.id);
      const gi = c.g.inv as unknown as { currency: string | null; total: number | null };
      st.currency = gi.currency;
      const total = gi.total === null ? null : Math.round(gi.total) === gi.total ? gi.total : AMOUNT.plan_starter;
      st.total = total;
      st.subtotal = total;
      if (c.negative) {
        st.subtotal = -0.5;
        st.total = -0.5;
        st.total_taxes = [{ amount: -0.5 }];
      }
      if (c.g.held) {
        const item = (env.stripe.subscriptions.get(s.sub.id) as { items: { data: { price: { id: string } }[] } }).items
          .data[0];
        item.price = { id: PRICE.plan_basic };
      }
      if (c.g.mode !== 'embedded' && c.g.mode !== 'paged')
        env.stripe.linePagers.set(inv.id, lineFaultPager(c.g.mode, lines, E));
      env.deps.taxMode = c.g.tax;
      const before = await allowances(s.org.orgId);
      const res = await send('invoice.paid', st);
      expect([200, 500]).toContain(res.status);
      const p = await classOf(inv.id);
      if (res.status === 500) {
        expect(p).toEqual([]);
        expect(await allowances(s.org.orgId)).toBe(before);
        return;
      }
      expect(p).toHaveLength(1);
      if (hasMore || c.g.held || lines.length !== 1) expect(p[0].billing_class).toBe('non_standard');
      // A regular invoice grants at most one allowance (none when its period is already granted).
      const added = (await allowances(s.org.orgId)) - before;
      expect(added).toBe(p[0].billing_class === 'regular' ? Math.min(added, 1) : 0);
      expect(added).toBeGreaterThanOrEqual(0);
    });
  }
});
