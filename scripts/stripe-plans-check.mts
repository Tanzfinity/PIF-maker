/**
 * Checks the plans by number of products against the real Stripe TEST environment and the LOCAL database.
 * Usage: STRIPE_SECRET_KEY=sk_test_... npx tsx --conditions=react-server scripts/stripe-plans-check.mts
 *
 * Every scenario has its own invented customer on a Stripe test clock, so a month or a year passes in seconds. The events
 * Stripe wrote are then delivered, signed, to the real webhook handler: newest first and twice, to show that order and
 * repetition do not matter. All test clocks (and with them the customers) are deleted at the end.
 * The checkout page itself belongs to Stripe and is not filled in here; its session is created and checked.
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { createStripeApi, createStripeClient, type Subscription } from '../lib/payments/stripe';
import { handleBillingWebhook } from '../lib/plans/webhook';
import { changePlan, keepPlan, planOverview, quoteChange, startPlan, type PlanDeps } from '../lib/plans/billing';
import type { PaidPlanKey, PlanInterval } from '../lib/plans/catalogue';
import { createPlanApi, lookupKey, PLAN_FAMILY } from '../lib/plans/stripe';
import { createUser, one, pool } from '../tests/integration/db/helpers';

const secret = process.env.STRIPE_SECRET_KEY ?? '';
if (!/^(sk|rk)_test_/.test(secret)) throw new Error('A Stripe test-mode key is required.');
const stripe = createStripeClient(secret);
if ((await stripe.balance.retrieve()).livemode) throw new Error('This is a live account: refused.');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
if (!/127\.0\.0\.1|localhost/.test(process.env.NEXT_PUBLIC_SUPABASE_URL!)) throw new Error('Local database only.');
const deps: PlanDeps = {
  api: { ...createStripeApi(secret), ...createPlanApi(secret) },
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
const WEBHOOK = 'whsec_plans_check';
const started = Math.floor(Date.now() / 1000) - 5;
const clocks: string[] = [];
let failures = 0;
function expect(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`,
  );
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function customer(name: string, card = 'pm_card_visa') {
  const user = await createUser(name);
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000) });
  clocks.push(clock.id);
  const c = await stripe.customers.create({
    name,
    test_clock: clock.id,
    payment_method: card,
    invoice_settings: { default_payment_method: card },
    metadata: { organisation_id: user.orgId },
  });
  const { error } = await db.rpc('link_stripe_customer', { p_org: user.orgId, p_actor: user.userId, p_customer: c.id });
  if (error) throw error;
  const who = { organisationId: user.orgId, actorId: user.userId };
  return { ...who, who, customer: c.id, clock: clock.id, name };
}
type C = Awaited<ReturnType<typeof customer>>;

/** What a completed checkout leaves behind: the same price and the same marks. */
async function subscribe(c: C, plan: PaidPlanKey, interval: PlanInterval) {
  const price = (await deps.api.findPrice(lookupKey(plan, interval)))!;
  const linked = await db.rpc('link_plan_price', {
    p_plan: plan,
    p_period: interval,
    p_price: price.id,
    p_amount: price.unit_amount,
  });
  if (linked.error) throw linked.error;
  return stripe.subscriptions.create({
    customer: c.customer,
    items: [{ price: price.id }],
    metadata: { family: PLAN_FAMILY, organisation_id: c.organisationId },
  });
}

/** Stripe moves a clock at most two billing months at a time. */
async function advance(c: C, to: number) {
  const step = 58 * 86400;
  let at = (await stripe.testHelpers.testClocks.retrieve(c.clock)).frozen_time;
  while (at < to) {
    at = Math.min(at + step, to);
    await advanceOnce(c, at);
  }
}
async function advanceOnce(c: C, to: number) {
  await stripe.testHelpers.testClocks.advance(c.clock, { frozen_time: to });
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    if ((await stripe.testHelpers.testClocks.retrieve(c.clock)).status === 'ready') return;
  }
  throw new Error('the test clock did not become ready');
}

/** Delivers what Stripe wrote for this customer: newest first, and everything a second time. */
async function deliver(c: C) {
  await sleep(2500);
  const mine: Stripe.Event[] = [];
  for await (const e of stripe.events.list({ created: { gte: started }, limit: 100 })) {
    const o = e.data.object as { id: string; customer?: string };
    if (o.customer === c.customer) mine.push(e);
  }
  for (const round of [1, 2]) {
    for (const e of mine) {
      const payload = JSON.stringify(round === 1 ? e : { ...e, id: `${e.id}r` });
      const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK });
      const r = await handleBillingWebhook(payload, signature, {
        api: deps.api,
        db,
        webhookSecret: WEBHOOK,
        taxMode: 'off',
        allowLive: false,
      });
      if (r.status !== 200) expect(`${c.name}: ${e.type} is accepted`, r, 200);
    }
  }
  return mine.length;
}

async function state(c: C) {
  const o = await planOverview(c.organisationId, c.actorId, db);
  const plan = await one<{ plan: string | null }>(
    `select (select plan from app.organisation_plans where organisation_id = $1) plan`,
    [c.organisationId],
  );
  return {
    plan: plan.plan ?? 'free',
    sub: o.subscription && `${o.subscription.plan}/${o.subscription.period}/${o.subscription.status}`,
    next: o.subscription?.next_plan ? `${o.subscription.next_plan}/${o.subscription.next_period}` : null,
    paid: (o.payments ?? []).map((p) => p.amount).sort((a, b) => a - b),
  };
}
const change = async (c: C, plan: PaidPlanKey, interval: PlanInterval) => {
  const t = { ...c.who, plan, interval };
  const q = await quoteChange(t, deps);
  const r = await changePlan({ ...t, nonce: randomUUID(), at: q.at, total: q.total }, deps);
  return { q, r };
};
const end = (s: Subscription | Stripe.Subscription) => s.items.data[0].current_period_end;

const scenarios: Record<string, () => Promise<void>> = {
  async monthly() {
    const c = await customer('Plans check: monthly');
    const s = await subscribe(c, 'maker', 'month');
    await deliver(c);
    expect('first payment gives the plan', await state(c), {
      plan: 'maker',
      sub: 'maker/month/active',
      next: null,
      paid: [700],
    });
    const up = await change(c, 'studio', 'month');
    expect('moving up at once costs the difference', [up.q.timing, up.q.total, up.r.payUrl], ['now', 800, null]);
    await deliver(c);
    expect('moved up and paid', await state(c), {
      plan: 'studio',
      sub: 'studio/month/active',
      next: null,
      paid: [700, 800],
    });
    const down = await change(c, 'maker', 'month');
    expect('moving down costs nothing now', [down.q.timing, down.q.total], ['renewal', 0]);
    expect('moving down is planned', await state(c), {
      plan: 'studio',
      sub: 'studio/month/active',
      next: 'maker/month',
      paid: [700, 800],
    });
    await keepPlan({ ...c.who, nonce: randomUUID() }, deps);
    expect('a planned change can be taken back', (await state(c)).next, null);
    await change(c, 'brand', 'month').then(({ q }) => expect('from Studio to Brand', q.total, 1400));
    await change(c, 'studio', 'month');
    await change(c, 'maker', 'month');
    expect('the last choice counts', (await state(c)).next, 'maker/month');
    await advance(c, end(s) + 7200);
    await deliver(c);
    expect('renewed on the smaller plan', await state(c), {
      plan: 'maker',
      sub: 'maker/month/active',
      next: null,
      paid: [700, 700, 800, 1400],
    });
    expect('the schedule is finished', (await stripe.subscriptions.retrieve(s.id)).schedule, null);
    await stripe.subscriptions.update(s.id, { cancel_at_period_end: true });
    await deliver(c);
    expect('cancelled: the plan stays for now', (await state(c)).plan, 'maker');
    await advance(c, end(await stripe.subscriptions.retrieve(s.id)) + 7200);
    await deliver(c);
    expect('ended: back to free', await state(c), { plan: 'free', sub: null, next: null, paid: [700, 700, 800, 1400] });
  },
  async yearly() {
    const c = await customer('Plans check: yearly');
    await subscribe(c, 'maker', 'month');
    await deliver(c);
    const { q } = await change(c, 'studio', 'year');
    expect('monthly to yearly: the year less what was paid', [q.timing, q.total], ['now', 14300]);
    await deliver(c);
    expect('yearly plan', await state(c), {
      plan: 'studio',
      sub: 'studio/year/active',
      next: null,
      paid: [700, 14300],
    });
    const s = (await stripe.subscriptions.list({ customer: c.customer })).data[0];
    await change(c, 'studio', 'month');
    await advance(c, end(s) + 7200);
    await deliver(c);
    expect('back to monthly after the year', await state(c), {
      plan: 'studio',
      sub: 'studio/month/active',
      next: null,
      paid: [700, 1500, 14300],
    });
  },
  async refused() {
    const c = await customer('Plans check: refused card');
    await subscribe(c, 'maker', 'month');
    await deliver(c);
    const bad = await stripe.paymentMethods.attach('pm_card_chargeCustomerFail', { customer: c.customer });
    await stripe.customers.update(c.customer, { invoice_settings: { default_payment_method: bad.id } });
    const { r } = await change(c, 'brand', 'month');
    expect(
      'refused card: the customer is sent to pay',
      Boolean(r.payUrl?.startsWith('https://invoice.stripe.com/')),
      true,
    );
    await deliver(c);
    expect('refused card: nothing changes', await state(c), {
      plan: 'maker',
      sub: 'maker/month/active',
      next: null,
      paid: [700],
    });
    const again = await change(c, 'brand', 'month').then(
      () => 'changed',
      (e: Error) => e.message,
    );
    expect('refused card: a second try is possible', again, 'changed');
    const open = await stripe.invoices.list({ customer: c.customer, status: 'open' });
    expect('refused card: only the last try can be paid', open.data.length, 1);
    await change(c, 'maker', 'year');
    const waiting = (await planOverview(c.organisationId, c.actorId, db)).subscription?.pay_url;
    expect(
      'refused card: the page links to the payment',
      Boolean(waiting?.startsWith('https://invoice.stripe.com/')),
      true,
    );
    expect('still unchanged', (await state(c)).plan, 'maker');
    const fixed = await stripe.paymentMethods.attach('pm_card_visa', { customer: c.customer });
    const [last] = (await stripe.invoices.list({ customer: c.customer, status: 'open' })).data;
    await stripe.invoices.pay(last.id!, { payment_method: fixed.id });
    await deliver(c);
    expect('paid on that page: the change happens', await state(c), {
      plan: 'maker',
      sub: 'maker/year/active',
      next: null,
      paid: [700, 6300],
    });
  },
  async renewal() {
    const c = await customer('Plans check: unpaid renewal');
    const s = await subscribe(c, 'maker', 'month');
    await deliver(c);
    const bad = await stripe.paymentMethods.attach('pm_card_chargeCustomerFail', { customer: c.customer });
    await stripe.customers.update(c.customer, { invoice_settings: { default_payment_method: bad.id } });
    await advance(c, end(s) + 7200);
    await deliver(c);
    expect('unpaid renewal: the plan stays while Stripe tries again', await state(c), {
      plan: 'maker',
      sub: 'maker/month/past_due',
      next: null,
      paid: [700],
    });
    const good = await stripe.paymentMethods.attach('pm_card_visa', { customer: c.customer });
    await stripe.customers.update(c.customer, { invoice_settings: { default_payment_method: good.id } });
    const open = (await stripe.invoices.list({ customer: c.customer, status: 'open' })).data;
    for (const i of open) await stripe.invoices.pay(i.id!).catch((e) => console.log('     pay:', e.message));
    await deliver(c);
    const st = await state(c);
    console.log('     after paying the open invoices:', JSON.stringify(st));
    expect('paid later: active again', st.sub?.endsWith('/active'), true);
  },
  async checkout() {
    const c = await customer('Plans check: checkout');
    const go = (plan: PaidPlanKey, interval: PlanInterval) =>
      startPlan({ ...c.who, plan, interval, nonce: randomUUID(), ipCountry: 'GB' }, deps);
    const a = await go('maker', 'month');
    expect('checkout page', a.startsWith('https://checkout.stripe.com/'), true);
    expect('the same choice opens the same page', (await go('maker', 'month')) === a, true);
    const b = await go('brand', 'year');
    const open = await deps.api.openCheckouts(c.customer);
    expect('another choice closes the first page', [open.length, open[0]?.url === b], [1, true]);
    const session = await stripe.checkout.sessions.retrieve(open[0].id);
    expect('price on the page', [session.amount_total, session.currency, session.mode], [29000, 'gbp', 'subscription']);
    expect('nothing before payment', (await state(c)).plan, 'free');
    await stripe.checkout.sessions.expire(open[0].id);
    await subscribe(c, 'maker', 'month');
    expect('no second subscription', await go('studio', 'month').catch((e: Error) => e.message), 'SUBSCRIPTION_EXISTS');
  },
};

// The local database may hold the made-up prices of the automated tests.
const clean = () =>
  pool.query(`delete from app.plan_payments; delete from app.plan_subscriptions;
    delete from app.organisation_plans where source = 'subscription'; update app.plan_prices set stripe_price_id = null`);
await clean();
const before = await one<{ enabled: boolean }>(`select enabled from app.feature_flags where key = 'product_limits'`);
await pool.query(`update app.feature_flags set enabled = true where key = 'product_limits'`);
try {
  const only = process.argv[2];
  const run = Object.entries(scenarios).filter(([k]) => !only || k === only);
  for (const [i, r] of (await Promise.allSettled(run.map(([, f]) => f()))).entries()) {
    if (r.status === 'rejected') {
      failures++;
      console.log(`FAIL ${run[i][0]}:`, (r.reason as Error).message, (r.reason as Error).stack?.split('\n')[1]);
    }
  }
} finally {
  await clean();
  await pool.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [before.enabled]);
  for (const id of clocks)
    await stripe.testHelpers.testClocks.del(id).catch((e) => console.log('not deleted:', id, e.message));
  await pool.end();
}
console.log(failures ? `${failures} failure(s)` : 'All checks passed.');
process.exitCode = failures ? 1 : 0;
