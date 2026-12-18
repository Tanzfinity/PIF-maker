/**
 * Stage 7.4b Option O-1 (docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-
 * specification.md, revision 6, §13): a webhook test environment bound to one LOCAL database and
 * the PostgREST that serves it. The db project uses the local stack's own database; the migration
 * project (O-T6) binds one environment per throwaway twin (R at 3850, N at 3860).
 *
 * Every PostgREST request is traced as `rpc/<name>` or the table path. Fake Stripe only; no real
 * Stripe call. Synthetic data only.
 */
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { handleStripeWebhook, type WebhookDeps } from '@/lib/payments/webhook';
import { FakeStripe, rid } from './fake-stripe';

export const PRICE = {
  plan_starter: 'price_tplanstarter',
  plan_basic: 'price_tplanbasic',
  plan_professional: 'price_tplanprofessional',
  plan_business: 'price_tplanbusiness',
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
} as const;
export type Key = keyof typeof PRICE;
export const AMOUNT: Record<Key, number> = {
  plan_starter: 500,
  plan_basic: 700,
  plan_professional: 1000,
  plan_business: 1400,
  plan_monthly: 200,
  plan_annual: 1800,
};

export const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
export const ms = (iso: string, n: number) => new Date(new Date(iso).getTime() + n).toISOString();
export const addMonths = (iso: string, n: number) => {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString();
};

export type Handler = typeof handleStripeWebhook;
export type Sent = { status: number; body: Record<string, unknown>; trace: string[]; eventId: string };

export function o1Env(o: {
  pool: Pool;
  restUrl: string;
  serviceKey: string;
  handler?: Handler;
  stripe?: FakeStripe;
  taxMode?: WebhookDeps['taxMode'];
}) {
  let trace: string[] = [];
  /**
   * Optional interleaving points (O-T9b): `before` runs before a traced request is sent, `after`
   * once its response has arrived and before the caller sees it. Test code only.
   */
  const hooks: { before?: (p: string) => Promise<void>; after?: (p: string) => Promise<void> } = {};
  const db: SupabaseClient = createClient(o.restUrl, o.serviceKey, {
    auth: { persistSession: false },
    global: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
          .pathname;
        const p = path.replace(/^\/rest\/v1\//, '').replace(/^\//, '');
        trace.push(p);
        if (hooks.before) await hooks.before(p);
        const res = await fetch(input, init);
        if (hooks.after) await hooks.after(p);
        return res;
      },
    },
  });
  const stripe = o.stripe ?? new FakeStripe();
  const env = {
    hooks,
    pool: o.pool,
    db,
    stripe,
    clock: new Date(),
    handler: o.handler ?? handleStripeWebhook,
    deps: undefined as unknown as WebhookDeps,
    sql: async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
      (await o.pool.query(text, params)).rows as T[],
    async one<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const rows = await env.sql<T>(text, params);
      if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}: ${text}`);
      return rows[0];
    },
    /** Calls a public function as service_role, as PostgREST does. */
    async svc<T = unknown>(fn: string, args: unknown[], client?: PoolClient): Promise<T> {
      const c = client ?? (await o.pool.connect());
      try {
        await c.query('begin');
        await c.query(`set local role service_role`);
        await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        const r = await c.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args);
        await c.query('commit');
        return r.rows[0].v as T;
      } catch (e) {
        await c.query('rollback').catch(() => undefined);
        throw e;
      } finally {
        if (!client) c.release();
      }
    },
    async setClock(iso: string | null) {
      if (iso === null) await o.pool.query('delete from app.clock_override');
      else
        await o.pool.query(
          `insert into app.clock_override (singleton, fixed_now) values (true, $1)
           on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
          [iso],
        );
    },
    async at(iso: string) {
      env.clock = new Date(iso);
      await env.setClock(iso);
    },
    setSwitch: (on: boolean) =>
      o.pool.query(`update app.feature_flags set enabled = $1 where key = 'plan_changes'`, [on]),
    async createUser() {
      const userId = randomUUID();
      await o.pool.query(
        `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
         values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
        [userId, `o1-${userId}@example.test`],
      );
      const { organisation_id } = await env.one<{ organisation_id: string }>(
        `select organisation_id from public.organisation_members where user_id = $1`,
        [userId],
      );
      return { userId, orgId: organisation_id };
    },
    /** One signed delivery through the handler; returns status, body and the request trace. */
    async send(type: string, object: Record<string, unknown>, opts: { eventId?: string } = {}): Promise<Sent> {
      const d = stripe.delivery(type, object, { eventId: opts.eventId });
      trace = [];
      const res = await env.handler(d.payload, d.signature, env.deps);
      return { ...res, trace: [...trace], eventId: (JSON.parse(d.payload) as { id: string }).id };
    },
    takeTrace() {
      const t = [...trace];
      trace = [];
      return t;
    },
    async syncPrices() {
      for (const [key, id] of Object.entries(PRICE)) {
        stripe.addPrice(id, { unit_amount: AMOUNT[key as Key], interval: key === 'plan_annual' ? 'year' : 'month' });
      }
      await env.svc('sync_stripe_prices', [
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
    },
    /** An organisation with a Stripe customer and a Stripe subscription (not yet observed). */
    async customerWith(key: Key, anchor: string, opts: { id?: string } = {}) {
      const u = await env.createUser();
      const customer = rid('cus');
      await env.svc('link_stripe_customer', [u.orgId, u.userId, customer]);
      const end = addMonths(anchor, key === 'plan_annual' ? 12 : 1);
      const sub = stripe.subscription({
        customer,
        org: u.orgId,
        priceId: PRICE[key],
        anchor,
        periodEnd: end,
        id: opts.id,
      });
      return { org: u, customer, sub, end };
    },
    /** A subscription observed and paid for its first period (two deliveries). */
    async started(key: Key, anchor: string) {
      await env.at(hour(anchor));
      const c = await env.customerWith(key, anchor);
      await env.send('customer.subscription.created', c.sub);
      const first = stripe.invoice({
        subscription: c.sub.id,
        priceId: PRICE[key],
        start: anchor,
        end: c.end,
        amount: AMOUNT[key],
        billingReason: 'subscription_create',
      });
      const r = await env.send('invoice.paid', first);
      if (r.body.outcome !== 'processed') throw new Error(`started: ${JSON.stringify(r.body)}`);
      return { ...c, first };
    },
    /** Stripe renews the subscription; an invoice for the new period at `key`'s price. */
    renewal(subId: string, key: Key, extra: { amount?: number } = {}) {
      const renewed = stripe.renew(subId) as unknown as {
        items: { data: { current_period_start: number; current_period_end: number }[] };
      };
      const it = renewed.items.data[0];
      const start = new Date(it.current_period_start * 1000).toISOString();
      const end = new Date(it.current_period_end * 1000).toISOString();
      return {
        start,
        end,
        inv: stripe.invoice({
          subscription: subId,
          priceId: PRICE[key],
          start,
          end,
          amount: extra.amount ?? AMOUNT[key],
        }),
      };
    },
    payment: (invoiceId: string) =>
      env.sql<{
        billing_class: string;
        status: string;
        key: string | null;
        reason: string | null;
        period_start: Date | null;
        period_end: Date | null;
      }>(
        `select y.billing_class, y.status::text, p.key, y.non_standard_reason as reason, y.period_start, y.period_end
           from public.payments y left join public.credit_products p on p.id = y.credit_product_id
          where y.stripe_invoice_id = $1`,
        [invoiceId],
      ),
    eventError: async (eventId: string) =>
      (await env.one<{ error: string | null }>(`select error from public.stripe_events where id = $1`, [eventId]))
        .error,
  };
  env.deps = {
    api: stripe,
    db,
    webhookSecret: stripe.webhookSecret,
    taxMode: o.taxMode ?? 'off',
    allowLive: false,
    now: () => env.clock,
  };
  stripe.clock = () => Math.floor(env.clock.getTime() / 1000);
  return env;
}
export type O1Env = ReturnType<typeof o1Env>;
