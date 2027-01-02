/** Migration 20270102004010 and lib/plans: buying, changing and ending the plans by number of products. */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckout } from '@/lib/payments/checkout';
import { loadPricing } from '@/lib/payments/pricing';
import { handleBillingWebhook, reconcilePayments } from '@/lib/plans/webhook';
import {
  changePlan,
  changeTiming,
  keepPlan,
  planOverview,
  quoteChange,
  startPlan,
  type PlanDeps,
} from '@/lib/plans/billing';
import { planAmount, planOf, PLANS, type PaidPlanKey, type PlanInterval } from '@/lib/plans/catalogue';
import { lookupKey, type PlanApi } from '@/lib/plans/stripe';
import { FakeStripe, rid } from '../../support/fake-stripe';
import { addMember, asAnon, asUser, balance, createUser, errorOf, one, pool, sql, svc } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const UP = readFileSync('supabase/migrations/20270102004010_product_plans.sql', 'utf8');
const DOWN = readFileSync('supabase/rollback/20270102004010_product_plans.down.sql', 'utf8');
const priceId = (p: PaidPlanKey, i: PlanInterval) => `price_t${p}${i}`;
const limits = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);

type FakeSub = Record<string, unknown> & {
  id: string;
  status: string;
  items: { data: { id: string; price: { id: string }; current_period_end: number }[] };
};
const stripe = new FakeStripe();
/** The calls of PlanApi on the in-memory Stripe. The sums are Stripe's work and are checked in real test mode. */
const planApi: PlanApi = {
  findPrice: async (key) => {
    for (const p of ['maker', 'studio', 'brand'] as const)
      for (const i of ['month', 'year'] as const)
        if (lookupKey(p, i) === key) {
          const price = stripe.prices.get(priceId(p, i));
          return price ? ({ ...price, recurring: { interval: i, interval_count: 1 } } as never) : null;
        }
    return null;
  },
  openCheckouts: async (customer) =>
    [...stripe.sessions.values()]
      .filter((s) => s.customer === customer && s.status === 'open')
      .map((s) => ({
        id: s.id as string,
        url: s.url as string,
        metadata: (stripe.createdSessions.find((c) => (c.params as { __id?: string }).__id === s.id)?.params.metadata ??
          {}) as Record<string, string>,
      })),
  previewChange: async () => ({ total: 800 }),
  changeNow: async (id, _item, price) => {
    (stripe.subscriptions.get(id) as FakeSub).items.data[0].price.id = price;
    return { payUrl: null };
  },
  changeAtRenewal: async (sub, price, _interval, org) => {
    const schedule = {
      id: rid('sub_sched'),
      object: 'subscription_schedule',
      status: 'active',
      subscription: sub.id,
      customer: sub.customer,
      livemode: false,
      metadata: { family: 'products', organisation_id: org },
      released_subscription: null,
      phases: [
        { start_date: 1, items: [{ price: sub.items.data[0].price.id }] },
        { start_date: sub.items.data[0].current_period_end, items: [{ price }] },
      ],
    };
    stripe.schedules.set(schedule.id, schedule);
    stripe.subscriptions.get(sub.id)!.schedule = schedule.id;
  },
};
const deps: PlanDeps = {
  api: Object.assign(stripe, planApi),
  db,
  env: {
    APP_URL: 'http://localhost:3000',
    TAX_MODE: 'off',
    TAX_ID_COLLECTION: false,
    TAX_REQUIRE_BILLING_ADDRESS: false,
    CHECKOUT_EXPIRY_MINUTES: 30,
  } as PlanDeps['env'],
  allowLive: false,
};
const send = (type: string, object: Record<string, unknown>) => {
  const d = stripe.delivery(type, object);
  return handleBillingWebhook(d.payload, d.signature, {
    api: stripe,
    db,
    webhookSecret: stripe.webhookSecret,
    taxMode: 'off',
    allowLive: false,
  });
};

async function shop(name = 'Plan shop') {
  const u = await createUser(name);
  const customer = rid('cus');
  await svc('link_stripe_customer', [u.orgId, u.userId, customer]);
  return { ...u, customer, who: { organisationId: u.orgId, actorId: u.userId } };
}
type Shop = Awaited<ReturnType<typeof shop>>;
function subscription(s: Shop, plan: PaidPlanKey, interval: PlanInterval = 'month', org = s.orgId) {
  const sub = stripe.subscription({
    customer: s.customer,
    org,
    priceId: priceId(plan, interval),
    anchor: new Date().toISOString(),
    periodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });
  Object.assign(sub, { metadata: { family: 'products', organisation_id: org }, livemode: false });
  return sub as unknown as FakeSub;
}
function invoice(s: Shop, sub: FakeSub, amount: number) {
  const now = new Date().toISOString();
  const inv = stripe.invoice({
    subscription: sub.id,
    priceId: sub.items.data[0].price.id,
    start: now,
    end: now,
    customer: s.customer,
    amount,
  } as never) as Record<string, unknown>;
  const parent = inv.parent as { subscription_details: Record<string, unknown> };
  parent.subscription_details.metadata = { family: 'products' };
  return Object.assign(inv, { livemode: false });
}
const planNow = async (org: string) =>
  (
    await sql<{ plan: string; source: string }>(
      `select plan, source from app.organisation_plans where organisation_id = $1`,
      [org],
    )
  )[0] ?? null;
const overview = (s: Shop) => planOverview(s.orgId, s.userId, db);
const target = (s: Shop, plan: PaidPlanKey, interval: PlanInterval = 'month') => ({
  ...s.who,
  plan,
  interval,
  nonce: randomUUID(),
  ipCountry: null,
});
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'no error',
    (e: Error) => e.message,
  );

const clean = () =>
  pool.query(`delete from app.plan_payments; delete from app.plan_subscriptions;
    delete from app.organisation_plans where source = 'subscription'; update app.plan_prices set stripe_price_id = null`);

beforeAll(async () => {
  await clean();
  await limits(true);
  for (const p of PLANS.filter((x) => x.key !== 'free'))
    for (const i of ['month', 'year'] as const) {
      const key = p.key as PaidPlanKey;
      stripe.addPrice(priceId(key, i), { unit_amount: planAmount(p, i), interval: i });
      await svc('link_plan_price', [key, i, priceId(key, i), planAmount(p, i)]);
    }
});
afterAll(async () => {
  await limits(false);
  await clean();
  await pool.end();
});

describe('prices', () => {
  it('the page and the database have the same six amounts', async () => {
    const rows = await sql<{ plan: PaidPlanKey; period: PlanInterval; amount_minor: number }>(
      `select plan, period, amount_minor from app.plan_prices`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) expect(r.amount_minor).toBe(planAmount(planOf(r.plan), r.period));
    const products = await one<{ m: number; s: number; b: number }>(
      `select app.plan_products('maker') m, app.plan_products('studio') s, app.plan_products('brand') b`,
    );
    expect(products).toEqual({
      m: planOf('maker').products,
      s: planOf('studio').products,
      b: planOf('brand').products,
    });
  });
  it('another amount is refused, and a used price is not replaced', async () => {
    expect(await errorOf(svc('link_plan_price', ['maker', 'month', 'price_other', 699]))).toContain('PRICING_MISMATCH');
    const s = await shop();
    await send('customer.subscription.created', subscription(s, 'maker'));
    expect(await errorOf(svc('link_plan_price', ['maker', 'month', 'price_other', 700]))).toContain('PRICE_LINKED');
  });
  it('when each change happens', () => {
    const at = (a: [PaidPlanKey, PlanInterval], b: [PaidPlanKey, PlanInterval]) =>
      changeTiming({ plan: a[0], period: a[1] }, { plan: b[0], period: b[1] });
    expect(at(['maker', 'month'], ['studio', 'month'])).toBe('now');
    expect(at(['maker', 'month'], ['maker', 'year'])).toBe('now');
    expect(at(['studio', 'month'], ['maker', 'month'])).toBe('renewal');
    expect(at(['studio', 'month'], ['maker', 'year'])).toBe('renewal');
    expect(at(['maker', 'year'], ['studio', 'month'])).toBe('renewal');
    expect(at(['maker', 'year'], ['maker', 'year'])).toBe('none');
  });
});

describe('who may do what', () => {
  it('no customer role can call the functions or read the tables', async () => {
    const s = await shop();
    for (const as of [(f: never) => asUser(s.userId, f), (f: never) => asAnon(f)]) {
      for (const q of [
        `select * from app.plan_payments`,
        `select * from app.plan_subscriptions`,
        `select public.product_plans_on()`,
        `select public.product_plan_overview('${s.orgId}', '${s.userId}')`,
        `select public.sync_plan_subscription('${s.orgId}', 'sub_x', 'price_x', 'active', now(), null, null, null, null, false, now())`,
      ])
        expect(await errorOf(as(((c: { query: (q: string) => Promise<unknown> }) => c.query(q)) as never))).toMatch(
          /permission denied/,
        );
    }
  });
  it('members see the plan, only administrators see payments, others nothing', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    await send('invoice.paid', invoice(s, sub, 700));
    const viewer = await createUser();
    await addMember(s.orgId, viewer.userId, 'viewer');
    expect((await overview(s)).payments).toHaveLength(1);
    const seen = await planOverview(s.orgId, viewer.userId, db);
    expect(seen.subscription?.plan).toBe('maker');
    expect(seen.payments).toBeNull();
    expect(await code(planOverview(s.orgId, (await createUser()).userId, db))).toBe('FORBIDDEN');
  });
});

describe('buying', () => {
  it('opens one checkout at a time and gives nothing before the payment', async () => {
    const s = await shop();
    const a = await startPlan(target(s, 'maker'), deps);
    expect(await startPlan(target(s, 'maker'), deps)).toBe(a);
    const b = await startPlan(target(s, 'brand', 'year'), deps);
    expect(b).not.toBe(a);
    expect((await planApi.openCheckouts(s.customer)).map((o) => o.url)).toEqual([b]);
    const sent = stripe.createdSessions.at(-1)!.params;
    expect(sent.line_items).toEqual([{ price: priceId('brand', 'year'), quantity: 1 }]);
    expect(sent.subscription_data?.metadata).toEqual({ family: 'products', organisation_id: s.orgId });
    expect(await planNow(s.orgId)).toBeNull();
  });
  it('is refused with a live subscription, a wrong price at Stripe, and while the switch is off', async () => {
    const s = await shop();
    const real = stripe.prices.get(priceId('studio', 'month'))!;
    stripe.prices.set(priceId('studio', 'month'), { ...real, unit_amount: 1 });
    expect(await code(startPlan(target(s, 'studio'), deps))).toBe('PRICING_MISMATCH');
    stripe.prices.set(priceId('studio', 'month'), real);
    await limits(false);
    expect(await code(startPlan(target(s, 'maker'), deps))).toBe('PRODUCT_UNAVAILABLE');
    await limits(true);
    subscription(s, 'maker');
    expect(await code(startPlan(target(s, 'maker'), deps))).toBe('SUBSCRIPTION_EXISTS');
  });
  it('credit packs and credit plans are not sold beside them', async () => {
    const s = await shop();
    const r = createCheckout({ ...s.who, productKey: 'credits_1', nonce: randomUUID(), ipCountry: null }, {
      api: stripe,
      db,
      allowLive: false,
      env: deps.env,
      prices: loadPricing({ STRIPE_PRICE_CREDITS_1: 'price_tcredits1' } as never),
    } as never);
    expect(await code(r)).toBe('PRODUCT_UNAVAILABLE');
  });
  it('the completed checkout, the subscription and the invoice in any order and repeated give one plan and one payment', async () => {
    const s = await shop();
    const sub = subscription(s, 'studio');
    const inv = invoice(s, sub, 1500);
    const session = {
      ...stripe.subscriptionSession({ customer: s.customer, org: s.orgId, subscription: sub.id }),
      metadata: { family: 'products', organisation_id: s.orgId },
    };
    stripe.sessions.set(session.id as string, session);
    for (let i = 0; i < 2; i++) {
      await send('invoice.paid', inv);
      await send('checkout.session.completed', session);
      await send('customer.subscription.created', sub);
    }
    expect(await planNow(s.orgId)).toEqual({ plan: 'studio', source: 'subscription' });
    expect((await overview(s)).payments).toMatchObject([{ amount: 1500, plan: 'studio', period: 'month' }]);
    // The credit engine is not involved.
    expect(await balance(s.orgId)).toMatchObject({ purchased_available: 0 });
    expect(await sql(`select 1 from public.credit_transactions where organisation_id = $1`, [s.orgId])).toHaveLength(0);
    expect(await sql(`select 1 from public.subscriptions where organisation_id = $1`, [s.orgId])).toHaveLength(0);
  });
});

describe('what Stripe reports', () => {
  it('a subscription marked for another organisation than its customer gives nothing', async () => {
    const [a, b] = [await shop(), await shop()];
    await send('customer.subscription.created', subscription(a, 'brand', 'month', b.orgId));
    expect([await planNow(a.orgId), await planNow(b.orgId)]).toEqual([null, null]);
  });
  it('an unknown price gives nothing', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    sub.items.data[0].price.id = 'price_tforeign';
    await send('customer.subscription.created', sub);
    expect(await planNow(s.orgId)).toBeNull();
  });
  it('an older answer never replaces a newer one', async () => {
    const s = await shop();
    const sync = (plan: PaidPlanKey, at: string) =>
      one<{ r: string }>(
        `select public.sync_plan_subscription($1, $2, $3, 'active', now(), null, null, null, null, false, $4) r`,
        [s.orgId, `sub_${s.orgId}`, priceId(plan, 'month'), at],
      );
    expect((await sync('studio', '2027-01-02T12:00:00Z')).r).toBe('synced');
    expect((await sync('maker', '2027-01-02T11:59:59Z')).r).toBe('old');
    expect((await planNow(s.orgId))?.plan).toBe('studio');
  });
  it('a failed renewal keeps the plan while Stripe tries again; unpaid and ended take it away', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    for (const [status, plan] of [
      ['active', 'maker'],
      ['past_due', 'maker'],
      ['unpaid', undefined],
      ['active', 'maker'],
      ['canceled', undefined],
    ] as const) {
      sub.status = status;
      await send('customer.subscription.updated', sub);
      expect((await planNow(s.orgId))?.plan, status).toBe(plan);
    }
    expect((await overview(s)).subscription).toBeNull();
  });
  it('a plan given by staff comes back to free only by staff, and a subscription takes its place', async () => {
    const s = await shop();
    await pool.query(`insert into app.organisation_plans (organisation_id, plan) values ($1, 'brand')`, [s.orgId]);
    const sub = subscription(s, 'maker');
    sub.status = 'incomplete';
    await send('customer.subscription.created', sub);
    expect(await planNow(s.orgId)).toEqual({ plan: 'brand', source: 'staff' });
    sub.status = 'active';
    await send('customer.subscription.updated', sub);
    expect(await planNow(s.orgId)).toEqual({ plan: 'maker', source: 'subscription' });
  });
  it('a new subscription is accepted when the earlier one has just ended and its event is still missing', async () => {
    const s = await shop();
    const old = subscription(s, 'maker');
    await send('customer.subscription.created', old);
    const next = subscription(s, 'studio');
    await send('customer.subscription.created', next);
    expect((await planNow(s.orgId))?.plan).toBe('maker');
    old.status = 'canceled';
    await send('customer.subscription.updated', next);
    expect((await overview(s)).subscription).toMatchObject({ id: next.id, plan: 'studio' });
  });
  it('refunds and disputes are recorded and change no plan', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    await send('invoice.paid', invoice(s, sub, 700));
    const { payment_intent } = await one<{ payment_intent: string }>(
      `select payment_intent from app.plan_payments where organisation_id = $1`,
      [s.orgId],
    );
    const charge = stripe.charge({ paymentIntent: payment_intent, amountRefunded: 300, customer: s.customer });
    await send('charge.refunded', charge);
    await send(
      'charge.dispute.created',
      stripe.dispute({ paymentIntent: payment_intent, charge: charge.id, status: 'needs_response' }),
    );
    expect((await overview(s)).payments).toMatchObject([{ amount: 700, refunded: 300, disputed: true }]);
    await send(
      'charge.dispute.closed',
      stripe.dispute({ paymentIntent: payment_intent, charge: charge.id, status: 'won' }),
    );
    expect((await overview(s)).payments).toMatchObject([{ disputed: false }]);
    expect((await planNow(s.orgId))?.plan).toBe('maker');
  });
});

describe('beside the credit billing', () => {
  const both = { api: stripe, db, webhookSecret: stripe.webhookSecret, taxMode: 'off' as const, allowLive: false };
  it('a missed payment is found by the daily check, once', async () => {
    const s = await shop();
    const inv = invoice(s, subscription(s, 'maker'), 700);
    for (let i = 0; i < 2; i++)
      expect(await reconcilePayments(both, [], [inv.id as string])).toEqual({
        checked: 1,
        applied: 1,
        review: 0,
        failed: 0,
      });
    expect((await overview(s)).payments).toHaveLength(1);
    expect((await planNow(s.orgId))?.plan).toBe('maker');
  });
  it('a schedule event without our mark is still recognised, and no other event is', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    await send('customer.subscription.created', sub);
    sub.status = 'past_due';
    const schedule = { id: rid('sub_sched'), subscription: sub.id, metadata: {} };
    await send('subscription_schedule.created', schedule);
    expect((await overview(s)).subscription?.status).toBe('past_due');
    const other = stripe.charge({ paymentIntent: rid('pi'), amountRefunded: 1, customer: rid('cus') });
    const r = await send('charge.refunded', other);
    expect(r.body.outcome).toBe('needs_review');
  });
  it('a refund that arrives before its payment is tried again by Stripe', async () => {
    const s = await shop();
    const inv = invoice(s, subscription(s, 'maker'), 700);
    const intent = (inv.payments as { data: { payment: { payment_intent: string } }[] }).data[0].payment.payment_intent;
    const d = stripe.delivery(
      'charge.refunded',
      stripe.charge({ paymentIntent: intent, amountRefunded: 700, customer: s.customer }),
    );
    expect((await handleBillingWebhook(d.payload, d.signature, both)).status).toBe(500);
    await send('invoice.paid', inv);
    expect((await handleBillingWebhook(d.payload, d.signature, both)).status).toBe(200);
    expect((await overview(s)).payments).toMatchObject([{ refunded: 700 }]);
  });
  it('a wrong signature and a live event are refused', async () => {
    const d = stripe.delivery('invoice.paid', { id: 'in_x', metadata: { family: 'products' } }, { livemode: true });
    expect((await handleBillingWebhook(d.payload, d.signature, both)).status).toBe(400);
    expect((await handleBillingWebhook(d.payload, 'nonsense', both)).status).toBe(400);
    expect((await handleBillingWebhook(d.payload, null, both)).status).toBe(400);
  });
});

describe('two at once', () => {
  it('two tabs give one checkout; the lock is released afterwards and runs out by itself', async () => {
    const s = await shop();
    const r = await Promise.all([code(startPlan(target(s, 'maker'), deps)), code(startPlan(target(s, 'brand'), deps))]);
    expect(r.sort()).toEqual(['PROCESSING', 'no error']);
    expect(await planApi.openCheckouts(s.customer)).toHaveLength(1);
    expect(await code(startPlan(target(s, 'brand'), deps))).toBe('no error');
    expect(await planApi.openCheckouts(s.customer)).toHaveLength(1);
    await pool.query(`insert into app.plan_locks values ($1, gen_random_uuid(), now() + interval '1 minute')`, [
      s.orgId,
    ]);
    expect(await code(startPlan(target(s, 'maker'), deps))).toBe('PROCESSING');
    await pool.query(`update app.plan_locks set until = now() - interval '1 second' where organisation_id = $1`, [
      s.orgId,
    ]);
    expect(await code(startPlan(target(s, 'maker'), deps))).toBe('no error');
  });
  it('a second paid subscription: the payment is recorded, and its plan counts once the first one ends', async () => {
    const s = await shop();
    const a = subscription(s, 'maker');
    await send('invoice.paid', invoice(s, a, 700));
    const b = subscription(s, 'studio');
    expect((await send('invoice.paid', invoice(s, b, 1500))).body.outcome).toBe('needs_review');
    expect((await overview(s)).payments?.map((p) => [p.plan, p.amount]).sort()).toEqual([
      ['maker', 700],
      ['studio', 1500],
    ]);
    expect((await planNow(s.orgId))?.plan).toBe('maker');
    a.status = 'canceled';
    await send('customer.subscription.deleted', a);
    expect((await overview(s)).subscription).toMatchObject({ id: b.id, plan: 'studio' });
    expect((await planNow(s.orgId))?.plan).toBe('studio');
  });
});

describe('changing', () => {
  it('a payment is stored with the plan it was for, also when the plan changed since', async () => {
    const s = await shop();
    const sub = subscription(s, 'maker');
    const inv = invoice(s, sub, 700);
    sub.items.data[0].price.id = priceId('studio', 'month');
    await send('invoice.paid', inv);
    expect((await overview(s)).payments).toMatchObject([{ plan: 'maker', amount: 700 }]);
    expect((await planNow(s.orgId))?.plan).toBe('studio');
  });
  it('a change that waits for its payment is shown, changes nothing, and blocks a planned change', async () => {
    const s = await shop();
    const sub = subscription(s, 'studio');
    const inv = stripe.invoice({
      subscription: sub.id,
      priceId: priceId('brand', 'month'),
      start: new Date().toISOString(),
      end: new Date().toISOString(),
      amount: 1400,
      status: 'open',
    });
    Object.assign(inv, { hosted_invoice_url: 'https://invoice.stripe.test/x' });
    Object.assign(sub, { pending_update: { expires_at: 1 }, latest_invoice: inv.id });
    await send('customer.subscription.updated', sub);
    expect((await overview(s)).subscription).toMatchObject({
      plan: 'studio',
      pay_url: 'https://invoice.stripe.test/x',
    });
    expect(await code(quoteChange(target(s, 'maker'), deps))).toBe('CHANGE_UNPAID');
    Object.assign(sub, { pending_update: null });
    await send('customer.subscription.updated', sub);
    expect((await overview(s)).subscription?.pay_url).toBeNull();
  });
  it('shows the price first and changes only for that price', async () => {
    const s = await shop();
    await send('customer.subscription.created', subscription(s, 'maker'));
    const t = target(s, 'studio');
    const q = await quoteChange(t, deps);
    expect(q).toMatchObject({ timing: 'now', total: 800 });
    expect(await code(changePlan({ ...t, at: q.at, total: 1 }, deps))).toBe('QUOTE_CHANGED');
    expect(await code(changePlan({ ...t, at: q.at - 7200, total: 800 }, deps))).toBe('QUOTE_CHANGED');
    expect((await planNow(s.orgId))?.plan).toBe('maker');
    await changePlan({ ...t, at: q.at, total: q.total }, deps);
    expect((await planNow(s.orgId))?.plan).toBe('studio');
    expect(await code(quoteChange(t, deps))).toBe('SAME_PLAN');
  });
  it('plans a smaller plan for the renewal, can take it back, and finishes it', async () => {
    const s = await shop();
    const sub = subscription(s, 'studio');
    await send('customer.subscription.created', sub);
    const down = async () => {
      const t = target(s, 'maker');
      const q = await quoteChange(t, deps);
      expect(q).toMatchObject({ timing: 'renewal', total: 0 });
      await changePlan({ ...t, at: q.at, total: q.total }, deps);
    };
    await down();
    expect((await overview(s)).subscription).toMatchObject({
      plan: 'studio',
      next_plan: 'maker',
      next_period: 'month',
    });
    await keepPlan({ ...s.who, nonce: randomUUID() }, deps);
    expect((await overview(s)).subscription).toMatchObject({ plan: 'studio', next_plan: null });
    await down();
    sub.items.data[0].price.id = priceId('maker', 'month');
    await send('customer.subscription.updated', sub);
    expect((await overview(s)).subscription).toMatchObject({ plan: 'maker', next_plan: null });
    expect(sub.schedule).toBeNull();
  });
  it('is refused without a subscription, after cancelling and while a payment is missing', async () => {
    const s = await shop();
    expect(await code(quoteChange(target(s, 'maker'), deps))).toBe('NOT_ACTIVE');
    const sub = subscription(s, 'maker');
    await send('customer.subscription.created', sub);
    sub.cancel_at_period_end = true;
    expect(await code(quoteChange(target(s, 'studio'), deps))).toBe('CANCELLATION_SCHEDULED');
    sub.cancel_at_period_end = false;
    sub.status = 'past_due';
    expect(await code(quoteChange(target(s, 'studio'), deps))).toBe('NOT_ACTIVE');
  });
});

describe('rollback', () => {
  it('refuses while subscriptions are stored, and is complete without them', async () => {
    expect(await errorOf(pool.query(DOWN))).toContain('M4010_ROLLBACK');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('delete from app.plan_payments; delete from app.plan_subscriptions');
      await c.query(DOWN);
      await c.query(UP);
      expect((await c.query('select 1 from app.plan_prices')).rowCount).toBe(6);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
