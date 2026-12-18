/**
 * Stage 7.4b Option O-1 (spec revision 6, §13): the cases that need a DISPOSABLE database, run on
 * throwaway twins (R at 3850 with the reference invoice path, N at 3860 with the O-1 code), each
 * with its own PostgREST:
 *   O-T9b  the C1 race: a plan-change acceptance committed between the invoice's context read and
 *          its write. Reproduced on R first (3850 classifies with the pre-acceptance terms), then
 *          on N (the read is under the same lock: the accepted terms are used), at webhook level
 *          and at function level in both lock orders (the balance lock is the barrier);
 *   O-T10  failure atomicity with test-created triggers (payments insert, allowance insert) and
 *          the Stripe error during line pagination (N only; variants (a) and (b));
 *   O-T11  more than one open request: 500, the exact current text, nothing written (R and N; the
 *          unique index is dropped in the twin only).
 * Local stack, synthetic data, fake Stripe only. Switches: `plan_changes` on in the twins only
 * where a request is needed, off again afterwards; the others stay off.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleStripeWebhook, paymentJsonFromInvoice } from '@/lib/payments/webhook';
import { requestPlanChange, type PlanChangeDeps } from '@/lib/payments/plan-changes';
import { referenceHandleStripeWebhook } from '../support/reference/invoice-path-3850';
import { PRICE, addMonths, hour, o1Env, type Key, type O1Env } from '../support/o1-env';
import { canonicalSnapshot } from '../o1diff/snapshot';
import { bind, closeHarness, dropDb } from './harness';
import { buildTwin, docker, startProxy, startRest, waitReady } from './o1-twins';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const SIDES = {
  R: { db: 'm7_o1_xr', container: 'pif-o1x-rest-r', port: 54383, proxy: 54393 },
  N: { db: 'm7_o1_xn', container: 'pif-o1x-rest-n', port: 54384, proxy: 54394 },
} as const;
type Side = keyof typeof SIDES;

const work = mkdtempSync(path.join(tmpdir(), 'o1-twin-'));
const servers: http.Server[] = [];
const pools: Partial<Record<Side, Pool>> = {};
const envs: Partial<Record<Side, O1Env>> = {};
const pdeps: Partial<Record<Side, PlanChangeDeps>> = {};
const E = (s: Side) => envs[s]!;

beforeAll(async () => {
  for (const side of ['R', 'N'] as Side[]) {
    const s = SIDES[side];
    const db = await buildTwin(s.db.replace(/^m7_/, ''), side === 'N');
    await db.close();
    startRest(s, work);
    await waitReady(s.port);
    servers.push(await startProxy(s.proxy, s.port));
    pools[side] = new Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:54322/${s.db}`, max: 12 });
    pools[side]!.on('error', () => {});
    envs[side] = o1Env({
      pool: pools[side]!,
      restUrl: `http://127.0.0.1:${s.proxy}`,
      serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
      handler: side === 'R' ? referenceHandleStripeWebhook : handleStripeWebhook,
    });
    pdeps[side] = { api: E(side).stripe, db: E(side).db, allowLive: false, now: () => E(side).clock };
    await E(side).syncPrices();
  }
}, 600_000);

afterAll(async () => {
  for (const s of servers) s.close();
  for (const side of ['R', 'N'] as Side[]) {
    await pools[side]?.end();
    try {
      docker(['rm', '-f', SIDES[side].container]);
    } catch {
      /* gone */
    }
    await dropDb(bind(SIDES[side].db));
  }
  await closeHarness();
  rmSync(work, { recursive: true, force: true });
}, 120_000);

/** A started subscription with an open plan change `from → to` (boundary at A + 1 month). */
async function openChange(side: Side, from: Key, to: Key, A: string) {
  const env = E(side);
  await env.setSwitch(true);
  try {
    const s = await env.started(from, A);
    await env.at(hour(A, 24));
    const r = await requestPlanChange(pdeps[side]!, {
      organisationId: s.org.orgId,
      actorId: s.org.userId,
      targetKey: to,
      legacyConfirmationVersion: null,
      idempotencyKey: randomUUID(),
    });
    expect(r.status).toBe('open');
    return { ...s, r, B: addMonths(A, 1) };
  } finally {
    await env.setSwitch(false);
  }
}

/** The acceptance Stripe's renewal at B reports (customer.subscription.updated), as observe_subscription args. */
const acceptArgs = (f: Awaited<ReturnType<typeof openChange>>, A: string, eventId: string) => [
  f.org.orgId,
  f.sub.id,
  PRICE.plan_basic,
  'plan_basic',
  'active',
  A,
  f.B,
  addMonths(f.B, 1),
  false,
  null,
  'webhook',
  eventId,
  f.r.schedule_id,
];
const OBSERVE = `select public.observe_subscription($1, $2, $3, $4, $5::public.subscription_status, $6, $7, $8, $9, $10, $11, $12, $13) as v`;

async function begin(c: PoolClient) {
  await c.query('begin');
  await c.query('set local role service_role');
  await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
}
async function waitBlocked(pool: Pool, pid: number) {
  for (let i = 0; i < 100; i++) {
    const r = await pool.query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r.rows[0]?.wait_event_type === 'Lock') return;
    await new Promise((x) => setTimeout(x, 20));
  }
  throw new Error(`session ${pid} never waited on a lock`);
}
/** The O-T6 canonical snapshot as if the listed `stripe_events` rows did not exist (deleted in a rolled-back transaction). */
async function snapshotWithout(pool: Pool, eventIds: string[]) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`delete from public.stripe_events where id = any($1::text[])`, [eventIds]);
    return await canonicalSnapshot(c as unknown as Pool, '2000-01-01');
  } finally {
    await c.query('rollback');
    c.release();
  }
}
const sameExceptEvents = (a: Awaited<ReturnType<typeof canonicalSnapshot>>, b: typeof a) => {
  for (const t of Object.keys(a.tables)) {
    if (t === 'stripe_events' || t === '__returned') continue;
    expect(b.tables[t], t).toEqual(a.tables[t]);
  }
};
const termsAt = async (side: Side, sub: string, at: string) =>
  (
    await E(side).one<{ key: string }>(
      `select p.key from public.subscriptions s
         cross join lateral app.subscription_terms_at(s.id, $2::timestamptz) t
         join public.credit_products p on p.id = t.credit_product_id
        where s.stripe_subscription_id = $1`,
      [sub, at],
    )
  ).key;

// ---------------------------------------------------------------------------------------------
describe('O-T9b the C1 race (an acceptance between the invoice context read and the write)', () => {
  async function raceFixture(side: Side, A: string) {
    const env = E(side);
    const f = await openChange(side, 'plan_starter', 'plan_basic', A);
    // Past the 24-hour window, so the open request does not defer the invoice.
    await env.at(hour(f.B, 25));
    // Stripe's boundary invoice (new period, the new price). The subscription object the invoice's
    // own observation reads is still the pre-renewal one, so that observation accepts nothing.
    const inv = env.stripe.invoice({
      subscription: f.sub.id,
      priceId: PRICE.plan_basic,
      start: f.B,
      end: addMonths(f.B, 1),
      amount: 700,
    });
    const st = env.stripe.invoices.get(inv.id) as Record<string, unknown>;
    st.period_start = Math.floor(new Date(f.B).getTime() / 1000);
    st.period_end = Math.floor(new Date(addMonths(f.B, 1)).getTime() / 1000);
    return { f, inv };
  }

  it('R (3850, reproduction): the acceptance commits after the context read → classified with the old terms', async () => {
    const A = '2035-01-02T09:00:00.000Z';
    const env = E('R');
    const { f, inv } = await raceFixture('R', A);
    env.hooks.after = async (p) => {
      if (p !== 'rpc/invoice_classification_context') return;
      env.hooks.after = undefined;
      await env.svc('observe_subscription', acceptArgs(f, A, 'evt_c1_r'));
    };
    try {
      const r = await env.send('invoice.paid', inv);
      expect(r.status).toBe(200);
    } finally {
      env.hooks.after = undefined;
    }
    // The acceptance committed before the write: the terms of B are plan_basic, the request applied…
    expect(await termsAt('R', f.sub.id, f.B)).toBe('plan_basic');
    expect(
      (
        await env.one<{ status: string }>(`select status from public.plan_change_requests where id = $1`, [
          f.r.request_id,
        ])
      ).status,
    ).toBe('applied');
    // …but the invoice was classified with the pre-acceptance terms (stale): the C1 race.
    expect(await env.payment(inv.id)).toMatchObject([
      { billing_class: 'non_standard', reason: 'price_not_stored_product' },
    ]);
  });

  it('N (3860): the same interleaving → the write reads under the lock and uses the accepted terms', async () => {
    const A = '2035-01-02T09:00:00.000Z';
    const env = E('N');
    const { f, inv } = await raceFixture('N', A);
    env.hooks.before = async (p) => {
      if (p !== 'rpc/record_subscription_invoice_paid') return;
      env.hooks.before = undefined;
      await env.svc('observe_subscription', acceptArgs(f, A, 'evt_c1_n'));
    };
    try {
      const r = await env.send('invoice.paid', inv);
      expect(r.status).toBe(200);
    } finally {
      env.hooks.before = undefined;
    }
    expect(await termsAt('N', f.sub.id, f.B)).toBe('plan_basic');
    expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'regular', key: 'plan_basic' }]);
  });

  for (const order of ['acceptance first', 'invoice first'] as const) {
    it(`N, function level, ${order}: the balance lock serialises them; the result equals that serial order`, async () => {
      const A = order === 'acceptance first' ? '2035-03-02T09:00:00.000Z' : '2035-05-02T09:00:00.000Z';
      const env = E('N');
      const pool = pools.N!;
      const { f, inv } = await raceFixture('N', A);
      const args = [
        f.org.orgId,
        f.sub.id,
        inv.id,
        JSON.stringify([
          { price: PRICE.plan_basic, start: f.B, end: addMonths(f.B, 1), proration: false, amount: 700 },
        ]),
        JSON.stringify({
          currency: 'GBP',
          total: 700,
          period_start: f.B,
          period_end: addMonths(f.B, 1),
          lines_complete: true,
        }),
        JSON.stringify(paymentJsonFromInvoice(inv as never, 'off')),
        false,
        'off',
      ];
      const PAID = `select public.record_subscription_invoice_paid($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8) as v`;
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await begin(first);
        await begin(second);
        const pid2 = (await second.query('select pg_backend_pid() as p')).rows[0].p as number;
        let res: { class: string; reason?: string; product_key: string };
        if (order === 'acceptance first') {
          await first.query(OBSERVE, acceptArgs(f, A, 'evt_c1_fa'));
          const pending = second.query(PAID, args);
          await waitBlocked(pool, pid2);
          await first.query('commit');
          res = (await pending).rows[0].v;
          await second.query('commit');
          expect(res).toMatchObject({ class: 'regular', product_key: 'plan_basic' });
        } else {
          res = (await first.query(PAID, args)).rows[0].v;
          const pending = second.query(OBSERVE, acceptArgs(f, A, 'evt_c1_fi'));
          await waitBlocked(pool, pid2);
          await first.query('commit');
          await pending;
          await second.query('commit');
          expect(res).toMatchObject({ class: 'non_standard', reason: 'price_not_stored_product' });
        }
      } finally {
        await first.query('rollback').catch(() => undefined);
        await second.query('rollback').catch(() => undefined);
        first.release();
        second.release();
      }
      expect(await termsAt('N', f.sub.id, f.B)).toBe('plan_basic');
      expect(
        (
          await env.one<{ status: string }>(`select status from public.plan_change_requests where id = $1`, [
            f.r.request_id,
          ])
        ).status,
      ).toBe('applied');
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('O-T10 failure atomicity (test-created triggers in the N twin)', () => {
  for (const target of ['payments', 'subscription_allowances'] as const) {
    it(`a raise on the ${target} insert: 500, nothing written; dropped, the retry records once`, async () => {
      const env = E('N');
      const A = target === 'payments' ? '2035-07-02T09:00:00.000Z' : '2035-07-04T09:00:00.000Z';
      const s = await env.started('plan_starter', A);
      await env.at(hour(addMonths(A, 1)));
      const { inv } = env.renewal(s.sub.id, 'plan_starter');
      // Observation first, so the comparison isolates the invoice write.
      await env.send('customer.subscription.updated', env.stripe.subscriptions.get(s.sub.id) as never);
      const before = await canonicalSnapshot(pools.N!, '2000-01-01');
      const fn = `o1_fault_${target}`;
      await pools.N!.query(
        `create function public.${fn}() returns trigger language plpgsql as $$
         begin raise exception 'O1_FAULT: % insert', tg_table_name; end $$`,
      );
      await pools.N!.query(
        `create trigger ${fn} before insert on public.${target} for each row
         when (new.organisation_id = '${s.org.orgId}') execute function public.${fn}()`,
      );
      let r;
      try {
        r = await env.send('invoice.paid', inv);
      } finally {
        await pools.N!.query(`drop trigger ${fn} on public.${target}`);
        await pools.N!.query(`drop function public.${fn}()`);
      }
      expect(r.status).toBe(500);
      expect(await env.eventError(r.eventId)).toContain('O1_FAULT');
      sameExceptEvents(before, await snapshotWithout(pools.N!, [r.eventId]));
      expect(await env.payment(inv.id)).toEqual([]);
      const ev = env.stripe.delivery('invoice.paid', inv, { eventId: r.eventId });
      const retry = await env.handler(ev.payload, ev.signature, env.deps);
      expect(retry.status).toBe(200);
      expect(await env.payment(inv.id)).toMatchObject([{ billing_class: 'regular', status: 'paid' }]);
    });
  }

  for (const variant of ['a', 'b'] as const) {
    it(`a Stripe error during line pagination (variant (${variant})): 500, no invoice-derived write; the retry records once`, async () => {
      const env = E('N');
      const A = variant === 'a' ? '2035-09-02T09:00:00.000Z' : '2035-09-04T09:00:00.000Z';
      // (a) A legacy annual subscription, paid for 12 months by its first regular invoice: the
      //     allowance of month 2 is allocated by the observation (entitled, already paid, none yet).
      // (b) A monthly subscription renewed in Stripe and not yet paid: not entitled, no allocation.
      const s = await env.started(variant === 'a' ? 'plan_annual' : 'plan_starter', A);
      const P1 = addMonths(A, 1);
      await env.at(hour(P1));
      const allocations = async () =>
        (
          await env.one<{ n: number }>(
            `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'subscription_allocation'`,
            [s.org.orgId],
          )
        ).n;
      const allocBefore = await allocations();
      if (variant === 'b') env.stripe.renew(s.sub.id);
      // Step 1: the observation, so that every observation-owned effect has happened.
      expect(
        (await env.send('customer.subscription.updated', env.stripe.subscriptions.get(s.sub.id) as never)).status,
      ).toBe(200);
      const allocAfterObservation = await allocations();
      if (variant === 'a') expect(allocAfterObservation).toBe(allocBefore + 1);
      else expect(allocAfterObservation).toBe(allocBefore);
      const step1 = await canonicalSnapshot(pools.N!, '2000-01-01');
      // Step 2: a has_more invoice of the same subscription; page 1 of the listing fails.
      const inv = env.stripe.invoice({
        subscription: s.sub.id,
        priceId: PRICE.plan_starter,
        start: P1,
        end: addMonths(P1, 1),
        amount: 525,
        billingReason: 'manual',
        lines: Array.from({ length: 25 }, (_, k) => ({
          priceId: k === 0 ? PRICE.plan_starter : `price_o1_pg${k}`,
          start: P1,
          end: addMonths(P1, 1),
          amount: k === 0 ? 500 : 1,
        })),
      });
      env.stripe.lineListErrorOnPage = 1;
      let r;
      try {
        r = await env.send('invoice.paid', inv);
      } finally {
        env.stripe.lineListErrorOnPage = null;
      }
      // Step 3: 500, the failure recorded for retry; every other table exactly as after step 1.
      expect(r.status).toBe(500);
      expect(await env.eventError(r.eventId)).toContain('line listing failed on page 1');
      sameExceptEvents(step1, await snapshotWithout(pools.N!, [r.eventId]));
      expect(await allocations()).toBe(allocAfterObservation);
      // Step 4: the clean retry records the invoice exactly once; a further redelivery changes nothing.
      const ev = env.stripe.delivery('invoice.paid', inv, { eventId: r.eventId });
      expect((await env.handler(ev.payload, ev.signature, env.deps)).status).toBe(200);
      expect(await env.payment(inv.id)).toMatchObject([
        { billing_class: 'non_standard', reason: 'multiple_or_missing_lines' },
      ]);
      const step4 = await canonicalSnapshot(pools.N!, '2000-01-01');
      const again = await env.send('invoice.paid', inv);
      expect(again.status).toBe(200);
      sameExceptEvents(step4, await snapshotWithout(pools.N!, [again.eventId]));
      expect(await allocations()).toBe(allocAfterObservation);
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('O-T11 more than one open request (R and N; unique index dropped in the twins only)', () => {
  for (const side of ['R', 'N'] as Side[]) {
    it(`${side}: 500, stored text "plan_change_requests: multiple open requests", nothing written`, async () => {
      const env = E(side);
      const A = '2035-11-02T09:00:00.000Z';
      const f = await openChange(side, 'plan_starter', 'plan_basic', A);
      await pools[side]!.query(`drop index if exists public.plan_change_requests_open_idx`);
      try {
        await pools[side]!.query(
          `insert into public.plan_change_requests
           select (jsonb_populate_record(null::public.plan_change_requests,
                     to_jsonb(r) || jsonb_build_object('id', gen_random_uuid(),
                       'stripe_schedule_id', 'sub_sched_' || gen_random_uuid()::text,
                       'idempotency_key', gen_random_uuid()::text,
                       'schedule_owned_from', null, 'schedule_owned_until', null))).*
             from public.plan_change_requests r where r.id = $1`,
          [f.r.request_id],
        );
        await env.at(hour(f.B, 30));
        const { inv } = env.renewal(f.sub.id, 'plan_starter');
        const before = await canonicalSnapshot(pools[side]!, '2000-01-01');
        const r = await env.send('invoice.paid', inv);
        expect(r.status).toBe(500);
        expect(await env.eventError(r.eventId)).toBe('plan_change_requests: multiple open requests');
        expect(await env.payment(inv.id)).toEqual([]);
        const after = await canonicalSnapshot(pools[side]!, '2000-01-01');
        for (const t of [
          'payments',
          'credit_transactions',
          'subscription_allowances',
          'credit_balances',
          'subscriptions',
        ]) {
          expect(after.tables[t], t).toEqual(before.tables[t]);
        }
      } finally {
        await pools[side]!.query(
          `update public.plan_change_requests set status = 'withdrawn' where organisation_id = $1 and status = 'open'`,
          [f.org.orgId],
        ).catch(() => undefined);
      }
    });
  }
});
