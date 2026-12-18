/**
 * Stage 7.4b performance correction (migration 3850): webhook-level tests through the real handlers,
 * against the local database and the in-memory Stripe
 * (docs/reviews/milestone-7-stage-4b-performance-correction-specification.md §D, §G, §H T-10, T-11,
 * T-14, T-17; owner decision U-1).
 *
 * The Supabase client counts every PostgREST request, so the request sequence of each webhook
 * delivery is asserted exactly. No real Stripe call is made. The `plan_changes` switch is turned on
 * per test inside the local database only and turned off again afterwards.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleStripeWebhook, DEFERRAL_WINDOW_MS, type WebhookDeps } from '@/lib/payments/webhook';
import { LEGACY_CONFIRMATION_VERSION, requestPlanChange, type PlanChangeDeps } from '@/lib/payments/plan-changes';
import { FakeStripe, rid } from '../../support/fake-stripe';
import { addMonths, createUser, one, pool, setClock, sql, svc } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');

/** Every PostgREST request the webhook makes, as `rpc/<name>` or the table path. */
let trace: string[] = [];
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
  global: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
      trace.push(path.replace(/^\/rest\/v1\//, ''));
      return fetch(input, init);
    },
  },
});

const PRICE = {
  plan_starter: 'price_tplanstarter',
  plan_basic: 'price_tplanbasic',
  plan_professional: 'price_tplanprofessional',
  plan_business: 'price_tplanbusiness',
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
} as const;
type Key = keyof typeof PRICE;
const AMOUNT: Record<Key, number> = {
  plan_starter: 500,
  plan_basic: 700,
  plan_professional: 1000,
  plan_business: 1400,
  plan_monthly: 200,
  plan_annual: 1800,
};

let stripe: FakeStripe;
let deps: WebhookDeps;
let pdeps: PlanChangeDeps;
let clock = new Date();
const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
const ms = (iso: string, n: number) => new Date(new Date(iso).getTime() + n).toISOString();
async function at(iso: string) {
  clock = new Date(iso);
  await setClock(iso);
}
const setSwitch = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'plan_changes'`, [on]);

async function send(type: string, object: Record<string, unknown>) {
  const d = stripe.delivery(type, object);
  trace = [];
  const res = await handleStripeWebhook(d.payload, d.signature, deps);
  return { ...res, trace: [...trace], eventId: (JSON.parse(d.payload) as { id: string }).id };
}

async function started(key: Key, anchor: string) {
  await at(hour(anchor));
  const u = await createUser();
  const customer = rid('cus');
  await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
  const end = addMonths(anchor, key === 'plan_annual' ? 12 : 1);
  const sub = stripe.subscription({ customer, org: u.orgId, priceId: PRICE[key], anchor, periodEnd: end });
  await send('customer.subscription.created', sub);
  const first = stripe.invoice({
    subscription: sub.id,
    priceId: PRICE[key],
    start: anchor,
    end,
    amount: AMOUNT[key],
    billingReason: 'subscription_create',
  });
  expect((await send('invoice.paid', first)).body).toMatchObject({ outcome: 'processed' });
  return { org: u, sub, end };
}

async function openChange(from: Key, to: Key, anchor: string) {
  const s = await started(from, anchor);
  await at(hour(anchor, 24));
  const r = await requestPlanChange(pdeps, {
    organisationId: s.org.orgId,
    actorId: s.org.userId,
    targetKey: to,
    legacyConfirmationVersion: from === 'plan_annual' || from === 'plan_monthly' ? LEGACY_CONFIRMATION_VERSION : null,
    idempotencyKey: randomUUID(),
  });
  expect(r.status).toBe('open');
  created.push({ id: r.request_id, userId: s.org.userId });
  return { ...s, r };
}

function boundary(subId: string, newKey: Key) {
  const renewed = stripe.renew(subId) as unknown as {
    items: { data: { current_period_start: number; current_period_end: number }[] };
  };
  const it = renewed.items.data[0];
  const start = new Date(it.current_period_start * 1000).toISOString();
  const end = new Date(it.current_period_end * 1000).toISOString();
  return {
    start,
    end,
    inv: stripe.invoice({ subscription: subId, priceId: PRICE[newKey], start, end, amount: AMOUNT[newKey] }),
  };
}

const payment = (invoiceId: string) =>
  sql<{ billing_class: string; status: string; key: string | null }>(
    `select y.billing_class, y.status::text, p.key from public.payments y
       left join public.credit_products p on p.id = y.credit_product_id where y.stripe_invoice_id = $1`,
    [invoiceId],
  );
const reqStatus = async (id: string) =>
  (await one<{ status: string }>(`select status from public.plan_change_requests where id = $1`, [id])).status;
const eventError = async (eventId: string) =>
  (await one<{ error: string | null }>(`select error from public.stripe_events where id = $1`, [eventId])).error;

// Option O-1 (migration 3860, O1-D11): the C-2 read, the classification and the write are one call.
const REGULAR_PAID = [
  'rpc/begin_stripe_event',
  'rpc/org_for_stripe_customer',
  'rpc/subscription_observation_context',
  'rpc/observe_subscription',
  'rpc/record_subscription_invoice_paid',
  'rpc/link_payment_charge',
  'rpc/enqueue_job',
  'rpc/finish_stripe_event',
];

beforeAll(async () => {
  stripe = new FakeStripe();
  deps = { api: stripe, db, webhookSecret: stripe.webhookSecret, taxMode: 'off', allowLive: false, now: () => clock };
  pdeps = { api: stripe, db, allowLive: false, now: () => clock };
  stripe.clock = () => Math.floor(clock.getTime() / 1000);
  for (const [key, id] of Object.entries(PRICE)) {
    stripe.addPrice(id, { unit_amount: AMOUNT[key as Key], interval: key === 'plan_annual' ? 'year' : 'month' });
  }
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key as Key],
        currency: 'gbp',
        interval: key === 'plan_annual' ? 'year' : 'month',
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
});
beforeEach(async () => {
  await setSwitch(true);
});
afterEach(async () => {
  await setSwitch(false);
  await setClock(null);
  clock = new Date();
});
/**
 * Requests this file created, withdrawn at the end if still open or pending, so that later files'
 * sweeps (which act on every overdue request in the shared test database) never see them.
 */
const created: { id: string; userId: string }[] = [];
async function withdrawLeftovers() {
  await pool.query(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
  for (const r of created) {
    const { rows } = await pool.query(`select status from public.plan_change_requests where id = $1`, [r.id]);
    if (rows[0]?.status === 'open') await svc('withdraw_plan_change', [r.id, 'customer', r.userId, null]);
  }
  await pool.query(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
}

afterAll(async () => {
  await withdrawLeftovers();
  await sql(`update public.jobs set status = 'cancelled', updated_at = now()
              where status in ('queued', 'retry_scheduled')
                and kind in ('billing_schedule_release', 'billing_plan_change_resolve', 'billing_plan_change_sweep')`);
  await pool.end();
});

// ---------------------------------------------------------------------------
describe('request sequence (T-17 functional part)', () => {
  it('a regular invoice.paid makes exactly eight PostgREST requests (O-1), in this order (renewal and first sight)', async () => {
    const A = '2030-01-03T09:00:00.000Z';
    // First sight: the invoice arrives before any subscription event.
    await at(hour(A));
    const u = await createUser();
    const customer = rid('cus');
    await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
    const sub = stripe.subscription({
      customer,
      org: u.orgId,
      priceId: PRICE.plan_basic,
      anchor: A,
      periodEnd: addMonths(A, 1),
    });
    const first = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_basic,
      start: A,
      end: addMonths(A, 1),
      amount: 700,
      billingReason: 'subscription_create',
    });
    const f = await send('invoice.paid', first);
    expect(f.body).toMatchObject({ outcome: 'processed' });
    expect(f.trace).toEqual(REGULAR_PAID);
    // Renewal.
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    const r = await send('invoice.paid', inv);
    expect(r.body).toMatchObject({ outcome: 'processed' });
    expect(r.trace).toEqual(REGULAR_PAID);
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'paid', key: 'plan_basic' }]);
    // None of the replaced reads is made any more.
    for (const old of [
      'plan_change_requests',
      'subscriptions',
      'rpc/product_for_stripe_price',
      'rpc/live_subscription_conflict',
      'rpc/subscription_terms_for_invoice',
    ]) {
      expect([...f.trace, ...r.trace]).not.toContain(old);
    }
  });

  it('invoice.payment_failed (U-1) uses the same context: seven requests (O-1), product of its own period', async () => {
    const A = '2030-01-05T09:00:00.000Z';
    const { sub } = await started('plan_starter', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_starter');
    (stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'open';
    const res = await send('invoice.payment_failed', inv);
    expect(res.body).toMatchObject({ outcome: 'processed' });
    expect(res.trace).toEqual([
      'rpc/begin_stripe_event',
      'rpc/org_for_stripe_customer',
      'rpc/subscription_observation_context',
      'rpc/observe_subscription',
      'rpc/record_subscription_invoice_failed',
      'rpc/enqueue_job',
      'rpc/finish_stripe_event',
    ]);
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'failed', key: 'plan_starter' }]);
  });
});

// ---------------------------------------------------------------------------
describe('acceptance ordering and historical terms (T-10, T-14 under U-1)', () => {
  it('the invoice observation accepts the change; the later context sees it — no deferral, new terms, once', async () => {
    const A = '2030-02-03T09:00:00.000Z';
    const { org, sub, r } = await openChange('plan_starter', 'plan_business', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_business');
    const res = await send('invoice.paid', inv);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: 'processed' });
    // The context (inside the O-1 call since 3860) is read after observe_subscription (spec §D.2).
    expect(res.trace.indexOf('rpc/record_subscription_invoice_paid')).toBeGreaterThan(
      res.trace.indexOf('rpc/observe_subscription'),
    );
    expect(res.trace.indexOf('rpc/subscription_observation_context')).toBeLessThan(
      res.trace.indexOf('rpc/observe_subscription'),
    );
    expect(await reqStatus(r.request_id)).toBe('applied');
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'paid', key: 'plan_business' }]);
    expect(
      await sql(
        `select period_index, granted from public.subscription_allowances where organisation_id = $1 order by 1`,
        [org.orgId],
      ),
    ).toEqual([
      { period_index: 0, granted: 5 },
      { period_index: 1, granted: 40 },
    ]);
  });

  it('a failed old-period invoice after acceptance names the old product; a failed new-period one the new (U-1)', async () => {
    const A = '2030-02-05T09:00:00.000Z';
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    await at(hour(addMonths(A, 1)));
    const { inv } = boundary(sub.id, 'plan_basic');
    (stripe.invoices.get(inv.id) as Record<string, unknown>).status = 'open';
    await send('invoice.payment_failed', inv);
    expect(await reqStatus(r.request_id)).toBe('applied');
    expect(await payment(inv.id)).toEqual([{ billing_class: 'regular', status: 'failed', key: 'plan_basic' }]);
    const old = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_starter,
      start: A,
      end: addMonths(A, 1),
      amount: 500,
      status: 'open',
    });
    await send('invoice.payment_failed', old);
    expect(await payment(old.id)).toEqual([{ billing_class: 'regular', status: 'failed', key: 'plan_starter' }]);
  });
});

// ---------------------------------------------------------------------------
describe('24-hour deferral boundary (T-11), paid and failed (U-1)', () => {
  /**
   * An open request whose boundary has passed while Stripe still reports the old price and period
   * (the change not yet accepted), and an invoice for the period starting at `periodStart`.
   */
  async function awaiting(A: string, periodOffsetMs: number, now: (boundaryIso: string) => string, failed = false) {
    const { sub, r } = await openChange('plan_starter', 'plan_basic', A);
    const B = addMonths(A, 1);
    await at(now(B));
    const start = ms(B, periodOffsetMs);
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: PRICE.plan_basic,
      start,
      end: addMonths(start, 1),
      amount: 700,
      status: failed ? 'open' : 'paid',
    });
    const res = await send(failed ? 'invoice.payment_failed' : 'invoice.paid', inv);
    return { res, inv, r };
  }
  const W = DEFERRAL_WINDOW_MS;

  it('period at the boundary, now = boundary + 24 h − 1 ms: deferred (500), nothing recorded, request open', async () => {
    const { res, inv, r } = await awaiting('2030-03-03T09:00:00.000Z', 0, (B) => ms(B, W - 1));
    expect(res.status).toBe(500);
    expect(await eventError(res.eventId)).toMatch(/PLAN_CHANGE_IN_TRANSITION: invoice deferred/);
    expect(await payment(inv.id)).toEqual([]);
    expect(await reqStatus(r.request_id)).toBe('open');
  });

  it('the same for invoice.payment_failed (shared helper, U-1)', async () => {
    const { res, inv } = await awaiting('2030-03-05T09:00:00.000Z', 0, (B) => ms(B, W - 1), true);
    expect(res.status).toBe(500);
    expect(await eventError(res.eventId)).toMatch(/PLAN_CHANGE_IN_TRANSITION: invoice deferred/);
    expect(await payment(inv.id)).toEqual([]);
  });

  it('period at the boundary, now = boundary + 24 h exactly: no longer deferred; classified against the stored terms', async () => {
    const { res, inv } = await awaiting('2030-03-07T09:00:00.000Z', 0, (B) => ms(B, W));
    expect(res.status).toBe(200);
    expect(await eventError(res.eventId)).toBe('non-standard subscription invoice: price_not_stored_product');
    // Not accepted: the period's terms are still the initial ones, so the target-priced invoice is
    // non-standard (no grant); the payment row names the billed product (billedProductKey, unchanged).
    expect(await payment(inv.id)).toEqual([{ billing_class: 'non_standard', status: 'paid', key: 'plan_basic' }]);
  });

  it('period starting 1 s before the boundary, inside the window: not deferred', async () => {
    const { res, inv } = await awaiting('2030-03-09T09:00:00.000Z', -1000, (B) => hour(B));
    expect(res.status).toBe(200);
    expect(await payment(inv.id)).toHaveLength(1);
  });
});
