/**
 * Option B of the same-organisation specification (sections 4 and 6.2): T-221 to T-233 and the faults of B in T-257.
 * "Old" are the SQL functions of migrations 600 and 1800, or a whole database with the frozen 3930. Throwaway local
 * databases, synthetic data; no time is measured.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Client, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MIGRATION,
  apply,
  connected,
  definition,
  frozenMigration,
  query,
  rollBack,
  throwaway,
  url,
  type Tools,
} from '@/tests/support/databases';
import { nodesOf, plansOf, session, type Node } from '@/tests/support/plans';

const own = throwaway('b');
const NEW = readFileSync(MIGRATION, 'utf8');
const ENTITLED = 'app.entitled_subscription';
const REFRESH = 'app.refresh_allowance_cache';
const FORMER = {
  [ENTITLED]: definition(readFileSync('supabase/migrations/20261215000600_credit_functions.sql', 'utf8'), ENTITLED),
  [REFRESH]: definition(
    readFileSync('supabase/migrations/20261215001800_disputes_and_billing_email.sql', 'utf8'),
    REFRESH,
  ),
};
type Q = Pick<PoolClient, 'query'>;
let base: string;
let frozen: string;
/** The present 3930 with the old functions beside the new ones. */
let both: string;

beforeAll(async () => {
  base = await own.base();
  frozen = await own.copy(base, 'frozen');
  for (const r of [rollBack(frozen), apply(frozen, frozenMigration())]) if (r.code !== 0) throw new Error(r.output);
  both = await own.copy(base, 'both');
  for (const [name, text] of Object.entries(FORMER))
    await query(both, text.replace(`function ${name}(`, `function ${name}_former(`));
}, 120_000);
afterAll(() => own.drop());

// ---------------------------------------------------------------------------------------------
// Random mixtures (T-221, T-223) and a missing subscription (T-222)
// ---------------------------------------------------------------------------------------------
const NOW = '2027-06-01T00:00:00.000Z';
const at = (h: number) => new Date(Date.parse(NOW) + h * 3_600_000).toISOString();
function random(start: number) {
  let seed = start;
  return <T>(xs: readonly T[]) => xs[(seed = (seed * 48271) % 2147483647) % xs.length];
}
const ENDED = ['canceled', 'incomplete_expired'];
const LIVE = ['active', 'active', 'active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'];

/** 1,600 organisations with 0 to 3 ended subscriptions and at most one other. The table allows no more. */
async function subscriptions(c: Q): Promise<string[]> {
  const pick = random(221);
  const rows: unknown[] = [];
  const orgs = Array.from({ length: 1_600 }, () => randomUUID());
  for (const org of orgs) {
    const statuses = [
      ...Array.from({ length: pick([0, 0, 1, 3]) }, () => pick(ENDED)),
      ...(pick([true, true, true, true, false]) ? [pick(LIVE)] : []),
    ];
    for (const status of statuses)
      rows.push({
        org,
        status,
        paid: pick([null, at(-1), at(0), at(24), at(24), at(700), at(700)]),
        age: pick([1, 5, 5, 90]),
      });
  }
  await c.query('set local session_replication_role = replica');
  await c.query(
    `insert into public.subscriptions (organisation_id, stripe_subscription_id, credit_product_id, status, interval,
       billing_cycle_anchor, entitlement_start, paid_through, created_at, cancel_at_period_end, credits_per_period)
     select x.org, gen_random_uuid()::text, gen_random_uuid(), x.status::public.subscription_status, 'month',
            $2::timestamptz - make_interval(days => x.age), $2::timestamptz - make_interval(days => x.age), x.paid,
            $2::timestamptz - make_interval(days => x.age), x.age = 5, x.age
       from jsonb_to_recordset($1) x(org uuid, status text, paid timestamptz, age int)`,
    [JSON.stringify(rows), NOW],
  );
  return orgs;
}
/** Which organisations get another answer from the new function, in any column; and how many have none at all. */
async function entitledDiffers(db: string) {
  return connected(db, async ({ h, s }) => {
    await h.setClock(NOW);
    const orgs = await s.owner(subscriptions);
    const rows = await h.sql<{ org: string; same: boolean; none: boolean }>(
      `select o as org,
              n is not distinct from f and n::text is not distinct from f::text
                and to_jsonb(n) is not distinct from to_jsonb(f) as same,
              n is not distinct from null as none
         from unnest($1::uuid[]) o, lateral (select ${ENTITLED}(o) as n, ${ENTITLED}_former(o) as f offset 0) x`,
      [orgs],
    );
    expect(rows).toHaveLength(orgs.length);
    return { differ: rows.filter((r) => !r.same).length, none: rows.filter((r) => r.none).length };
  });
}

/** 1,600 organisations with 0 to 4 periods in every state. */
async function periods(c: Q): Promise<string[]> {
  const pick = random(223);
  const orgs = Array.from({ length: 1_600 }, () => randomUUID());
  const rows = orgs.flatMap((org) =>
    Array.from({ length: pick([0, 1, 1, 2, 4]) }, (_, i) => {
      const [free, held, used, expired, restricted] = [
        pick([0, 1, 5]),
        pick([0, 0, 1]),
        pick([0, 2]),
        pick([0, 0, 3]),
        pick([0, 0, 2]),
      ];
      const status = pick(['active', 'active', 'active', 'expired', 'voided']);
      const from = pick([-1400, -700, -10, 0]);
      return {
        org,
        i,
        held,
        used,
        expired,
        restricted,
        granted: free + held + used + expired + restricted,
        status,
        from,
      };
    }),
  );
  await c.query('set local session_replication_role = replica');
  await c.query(
    `insert into public.credit_balances (organisation_id, purchased_available, purchased_held, purchased_restricted, allowance_available)
     select o, 3, 1, 2, 77 from unnest($1::uuid[]) o`,
    [orgs],
  );
  await c.query(
    `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
       expires_at, granted, consumed, held, expired, restricted, status)
     select x.org, gen_random_uuid(), x.i, f.at, f.at + interval '700 hours', f.at + interval '700 hours', x.granted, x.used,
            x.held, x.expired, x.restricted, x.status::public.allowance_status
       from jsonb_to_recordset($1) x(org uuid, i int, held int, used int, expired int, restricted int, granted int, status text, "from" int),
            lateral (select $2::timestamptz + make_interval(hours => x."from") as at) f`,
    [JSON.stringify(rows), NOW],
  );
  return orgs;
}
async function refreshDiffers(db: string) {
  return connected(db, async ({ h, s }) => {
    const orgs = await s.owner(periods);
    const c = await h.pool.connect();
    try {
      const after = async (f: string) => {
        await c.query('begin');
        for (const o of orgs) await c.query(`select ${f}($1)`, [o]);
        const { rows } = await c.query(
          `select to_jsonb(b) - 'updated_at' as r from public.credit_balances b order by organisation_id`,
        );
        await c.query('rollback');
        return rows.map((x) => x.r as Record<string, unknown>);
      };
      const [n, f] = [await after(REFRESH), await after(`${REFRESH}_former`)];
      expect(n).toHaveLength(orgs.length);
      return {
        differ: n.filter((r, i) => JSON.stringify(r) !== JSON.stringify(f[i])).length,
        values: new Set(n.map((r) => r.allowance_available)).size,
        other: n.filter((r) => r.purchased_available !== 3 || r.purchased_held !== 1 || r.purchased_restricted !== 2)
          .length,
        untouched: n.filter((r) => r.allowance_available === 77).length,
      };
    } finally {
      c.release();
    }
  });
}
/** Everything that shows whether a missing subscription is completely empty. */
async function missing(db: string, f = ENTITLED) {
  return connected(db, async ({ h }) => {
    const [org, u] = [randomUUID(), await h.createUser()];
    const [row] = await h.sql(
      `select x.e is not distinct from null as nothing, x.e::text as text, to_jsonb(x.e) as json, (x.e).id as id
         from (select ${f}($1) as e offset 0) x`,
      [org],
    );
    const allocated = (await h.one<{ v: unknown }>(`select app.allocate_current_allowance($1) as v`, [u.orgId])).v;
    const ensured = await h.svc<{ subscribed: boolean; allowance_available: number }>('ensure_current_allowance', [
      u.orgId,
    ]);
    return { ...row, allocated, subscribed: ensured.subscribed, available: ensured.allowance_available };
  });
}
const NOTHING = { nothing: true, text: null, json: null, id: null, allocated: null, subscribed: false, available: 0 };

describe('the old and the new functions give the same answers', { timeout: 120_000 }, () => {
  it('T-221 entitled_subscription in 1,600 mixtures of status, date and age', async () => {
    const { differ, none } = await entitledDiffers(await own.copy(both));
    expect(differ).toBe(0);
    expect(none).toBeGreaterThan(300);
    expect(none).toBeLessThan(1_300);
  });

  it('T-222 without a subscription the answer is completely empty, not a row of empty fields', async () => {
    expect(await missing(await own.copy(both))).toEqual(NOTHING);
    expect(await missing(await own.copy(both), `${ENTITLED}_former`)).toEqual(NOTHING);
  });

  it('T-223 refresh_allowance_cache in 1,600 mixtures of periods: the whole balance row', async () => {
    const { differ, values, other, untouched } = await refreshDiffers(await own.copy(both));
    expect({ differ, other, untouched }).toEqual({ differ: 0, other: 0, untouched: 0 });
    expect(values).toBeGreaterThan(8);
  });
});

// ---------------------------------------------------------------------------------------------
// Histories through the public functions (T-224 to T-226, T-228, T-229)
// ---------------------------------------------------------------------------------------------
const A = '2027-03-17T10:00:00.000Z';
const HOUR = 3_600_000;
const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
const later = (iso: string) => plus(iso, HOUR);
type State = {
  /** The end of the paid time of the subscription that entitles, or null. */
  until: string | null;
  available: number;
  /** granted/used/held/expired/restricted, status: of every period. */
  periods: string[];
  purchased: string;
  ledger: string[];
  lots: string[];
};

async function histories(t: Tools): Promise<Record<string, State>> {
  const { h, s } = t;
  const out: Record<string, State> = {};
  const month = (n: number) => h.addMonths(A, n);
  const flag = (key: string, on: boolean) =>
    h.sql(`update app.feature_flags set enabled = $2 where key = $1`, [key, on]);
  await h.svc('sync_stripe_prices', [
    JSON.stringify(
      [
        ['plan_starter', 500],
        ['plan_basic', 700],
        ['plan_monthly', 200],
        ['plan_annual', 1800],
      ].map(([key, amount]) => ({
        key,
        stripe_price_id: `price_t${String(key).replace('_', '')}`,
        amount_minor: amount,
        currency: 'gbp',
        interval: key === 'plan_annual' ? 'year' : 'month',
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
  /** The stored row. `h.balance` first brings the allowance up to date, which would hide what is stored. */
  const balance = (org: string) =>
    h.one<Record<string, number>>(
      `select allowance_available, purchased_available, purchased_held, purchased_restricted
         from public.credit_balances where organisation_id = $1`,
      [org],
    );
  const look = async (name: string, org: string) => {
    const e = await h.one<{ until: Date | null; none: boolean }>(
      `select (x.e).paid_through as until, x.e is not distinct from null as none
         from (select ${ENTITLED}($1) as e offset 0) x`,
      [org],
    );
    expect(e.none, name).toBe(e.until === null);
    const b = await balance(org);
    const allowances = await h.sql<{ p: string }>(
      `select concat_ws('/', granted, consumed, held, expired, restricted) || ' ' || status as p
         from public.subscription_allowances where organisation_id = $1 order by period_index, created_at`,
      [org],
    );
    const ledger = await h.sql<{ l: string }>(
      `select type || ' ' || source || ' ' || count(*) || 'x' || sum(quantity) as l from public.credit_transactions
        where organisation_id = $1 group by type, source order by 1`,
      [org],
    );
    const lots = await h.sql<{ l: string }>(
      `select source || ' ' || concat_ws('/', granted, consumed, held, expired, restricted, revoked) || ' ' || status as l
         from public.credit_grants where organisation_id = $1 order by 1`,
      [org],
    );
    await s.reconciled(org);
    out[name] = {
      until: e.until ? e.until.toISOString() : null,
      available: b.allowance_available,
      periods: allowances.map((x) => x.p),
      purchased: `${b.purchased_available}/${b.purchased_held}/${b.purchased_restricted}`,
      ledger: ledger.map((x) => x.l),
      lots: lots.map((x) => x.l),
    };
  };
  type Sub = { org: string; sub: string; plan: string; payments: string[] };
  const sync = (x: Sub, start: string, end: string, o: { status?: string; cancel?: boolean } = {}) =>
    h.svc('sync_subscription', [x.org, x.sub, x.plan, o.status ?? 'active', A, start, end, o.cancel ?? false, null]);
  const pay = async (x: Sub, start: string, end: string, invoice = `in_${randomUUID()}`, product?: string) => {
    const intent = `pi_${randomUUID()}`;
    await h.svc('record_invoice_paid', [
      x.org,
      x.sub,
      invoice,
      start,
      end,
      h.paymentJson(200, { payment_intent: intent }),
      ...(product ? [product] : []),
    ]);
    x.payments.push(intent);
    return invoice;
  };
  const subscriber = async (plan = 'plan_monthly', u?: { orgId: string }): Promise<Sub> => {
    await h.setClock(later(A));
    const x = {
      org: (u ?? (await h.createUser())).orgId,
      sub: `sub_${randomUUID().replace(/-/g, '')}`,
      plan,
      payments: [],
    };
    const end = month(plan === 'plan_annual' ? 12 : 1);
    await sync(x, A, end);
    await pay(x, A, end);
    return x;
  };
  const renew = async (x: Sub, n: number) => {
    await h.setClock(later(month(n)));
    await sync(x, month(n), month(n + 1));
    return pay(x, month(n), month(n + 1));
  };
  const ensure = (x: { org: string }) => h.svc('ensure_current_allowance', [x.org]);
  const dispute = (x: Sub, n: number, status: string) =>
    h.svc('record_dispute', [x.payments[n], null, `dp_${x.payments[n]}`, status]);
  const refund = (x: Sub, n: number, amount = 200) =>
    h.svc('record_charge_refund', [x.payments[n], null, amount, 'test']);

  // --- no subscription
  {
    await h.setClock(later(A));
    const u = await h.createUser();
    await ensure({ org: u.orgId });
    await look('no subscription', u.orgId);
  }
  // --- monthly: use, renewal, a repeated and a late invoice, the exact limit
  {
    const x = await subscriber();
    await look('monthly, first period', x.org);
    const { recordId } = await h.createPifRecord(x.org, 'GB', { eligible: true });
    const { created_by } = await h.one<{ created_by: string }>(
      `select created_by from public.organisations where id = $1`,
      [x.org],
    );
    const scene = { u: { orgId: x.org, userId: created_by, email: '' }, rec: recordId };
    await s.make(scene, 'c', 'm');
    await look('monthly, one credit used', x.org);
    const invoice = await renew(x, 1);
    await look('monthly, renewed', x.org);
    await pay(x, month(1), month(2), invoice);
    x.payments.pop();
    await ensure(x);
    await look('monthly, the same invoice again', x.org);
    await h.setClock(plus(month(2), -1));
    await ensure(x);
    await look('monthly, just before the limit', x.org);
    await h.setClock(month(2));
    await h.sql(`select ${REFRESH}($1)`, [x.org]);
    out['monthly, exactly at the limit, before expiry is recorded'] = {
      ...out['monthly, just before the limit'],
      until: (await h.one<{ v: string | null }>(`select (${ENTITLED}($1)).paid_through::text as v`, [x.org])).v,
      available: (await balance(x.org)).allowance_available,
    };
    await ensure(x);
    await look('monthly, exactly at the limit', x.org);
    await h.setClock(plus(month(2), 48 * HOUR));
    await sync(x, month(2), month(3));
    await look('monthly, renewal not paid yet', x.org);
    await pay(x, month(2), month(3));
    await look('monthly, a late invoice', x.org);
  }
  // --- legacy annual
  {
    const x = await subscriber('plan_annual');
    await look('annual, first month', x.org);
    await h.setClock(later(month(1)));
    await ensure(x);
    await look('annual, second month', x.org);
    await h.setClock(month(11));
    await ensure(x);
    await look('annual, last month begins', x.org);
    await h.setClock(month(12));
    await ensure(x);
    await look('annual, ended', x.org);
    await sync(x, month(12), month(24));
    await pay(x, month(12), month(24));
    await look('annual, renewed', x.org);
  }
  // --- rollover and signup credits, all four combinations
  for (const rollover of [false, true])
    for (const signup of [false, true]) {
      await flag('credit_rollover', rollover);
      await flag('signup_credits', signup);
      const u = await h.createUser();
      await h.sql(`update auth.users set email_confirmed_at = now() where id = $1`, [u.userId]);
      const x = await subscriber('plan_monthly', u);
      await renew(x, 1);
      await look(`rollover ${rollover}, signup ${signup}`, x.org);
      await flag('credit_rollover', false);
      await flag('signup_credits', false);
    }
  // --- status of the subscription
  for (const status of ['trialing', 'past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired', 'canceled']) {
    const x = await subscriber();
    await sync(x, A, month(1), { status });
    await look(`status ${status}`, x.org);
  }
  {
    const x = await subscriber();
    await sync(x, A, month(1), { cancel: true });
    await look('cancelled at the period end', x.org);
    await h.setClock(later(month(1)));
    await ensure(x);
    await look('cancelled, after the period end', x.org);
  }
  // --- disputes and refunds
  {
    const x = await subscriber();
    await dispute(x, 0, 'needs_response');
    await look('dispute opened', x.org);
    await dispute(x, 0, 'won');
    await look('dispute won', x.org);
    const y = await subscriber();
    await dispute(y, 0, 'needs_response');
    await dispute(y, 0, 'lost');
    await look('dispute lost', y.org);
    const z = await subscriber();
    await dispute(z, 0, 'needs_response');
    await refund(z, 0);
    await look('refunded during a dispute', z.org);
    await dispute(z, 0, 'won');
    await look('refunded, then the dispute won', z.org);
    const r = await subscriber();
    await refund(r, 0, 100);
    await look('refunded in part', r.org);
    await refund(r, 0);
    await look('refunded', r.org);
  }
  for (const end of ['refunded', 'lost'] as const) {
    const x = await subscriber();
    await renew(x, 1);
    if (end === 'refunded') await refund(x, 0);
    else await dispute(x, 0, 'lost');
    await look(`older invoice ${end} after a renewal`, x.org);
  }
  {
    const x = await subscriber();
    const intent = `pi_${randomUUID()}`;
    await h.svc('record_invoice_non_standard', [
      x.org,
      x.sub,
      `in_${randomUUID()}`,
      A,
      month(1),
      h.paymentJson(100, { payment_intent: intent }),
      null,
      'proration',
    ]);
    x.payments.push(intent);
    await dispute(x, 1, 'needs_response');
    await look('non-standard invoice disputed', x.org);
    await dispute(x, 1, 'lost');
    await refund(x, 1, 100);
    await look('non-standard invoice lost and refunded', x.org);
  }
  {
    const x = await subscriber('plan_annual');
    await dispute(x, 0, 'needs_response');
    await h.setClock(later(month(1)));
    await ensure(x);
    await look('annual, a month falls due during a dispute', x.org);
    await dispute(x, 0, 'won');
    await look('annual, that dispute won', x.org);
  }
  {
    const u = await h.createUser();
    const x = await subscriber('plan_monthly', u);
    const scene = await s.scene(0, u);
    const a = await s.ask(scene, 'c', 'm');
    await look('one credit held', x.org);
    await refund(x, 0);
    await look('refunded while a credit is held', x.org);
    await h.runGeneration(a.generation_job_id, 'fatal');
    await look('that credit returned', x.org);
  }
  {
    const x = await subscriber();
    const intent = `pi_${randomUUID()}`;
    await h.svc('grant_purchased_credits', [
      x.org,
      'credits_5',
      `cs_${randomUUID()}`,
      h.paymentJson(645, { payment_intent: intent }),
    ]);
    await h.svc('record_charge_refund', [intent, null, 645, 'test']);
    await look('purchase refunded', x.org);
  }
  // --- archived PIF, deleted organisation, no balance row
  {
    const u = await h.createUser();
    const x = await subscriber('plan_annual', u);
    const scene = await s.scene(0, u);
    const args = await h.requestArgs(u, scene.rec, 'c', 'm');
    await h.sql(`update public.pif_records set lifecycle_status = 'archived' where id = $1`, [scene.rec]);
    const refused = async (label: string) => {
      const e = await h.errorOf(h.svc('request_generation', args));
      expect(e, label).toMatch(new RegExp(`^${label}`));
    };
    await refused('RECORD_ARCHIVED');
    expect(await h.preview(u, scene.rec, 'c', 'm')).toMatchObject({ outcome: 'credit', credit_source: 'subscription' });
    await look('archived PIF', x.org);
    await h.sql(`update public.organisations set deleted_at = now() where id = $1`, [x.org]);
    await refused('ORGANISATION_DELETED');
    await h.setClock(later(month(1)));
    await ensure(x);
    await look('deleted organisation, a month falls due', x.org);
    const nobody = randomUUID();
    expect(await h.sql(`select ${REFRESH}($1)`, [nobody])).toHaveLength(1);
    expect(await h.sql(`select 1 from public.credit_balances where organisation_id = $1`, [nobody])).toEqual([]);
  }
  // --- T-229: a change that awaits review, and a plan change at renewal
  {
    const observe = (x: Sub, plan: string, start: string, end: string, anchor: string, schedule: string | null) =>
      h.svc<{ status: string }>('observe_subscription', [
        x.org,
        x.sub,
        `price_t${plan.replace('_', '')}`,
        plan,
        'active',
        anchor,
        start,
        end,
        false,
        null,
        'webhook',
        `evt_${randomUUID()}`,
        schedule,
      ]);
    const observed = async (plan: string) => {
      await h.setClock(later(A));
      const u = await h.createUser();
      const x: Sub = { org: u.orgId, sub: `sub_${randomUUID().replace(/-/g, '')}`, plan, payments: [] };
      await observe(x, plan, A, month(1), A, null);
      await pay(x, A, month(1));
      return { x, u };
    };
    const { x } = await observed('plan_monthly');
    await observe(x, 'plan_monthly', A, month(1), plus(A, 24 * HOUR), null);
    const { n } = await h.one<{ n: number }>(
      `select count(*)::int as n from public.subscription_changes where organisation_id = $1`,
      [x.org],
    );
    expect(n).toBe(1);
    await look('a change awaits review', x.org);
    await h.setClock(later(month(1)));
    expect(await h.errorOf(pay(x, month(1), month(2)))).toMatch(/^CHANGE_PENDING/);
    await ensure(x);
    await look('a change awaits review, the next period', x.org);
    const staff = await h.createUser();
    await h.makePlatformAdmin(staff.userId);
    const change = await h.one<{ id: string }>(
      `select id from public.subscription_changes where organisation_id = $1`,
      [x.org],
    );
    await h.adminImpl('resolve_subscription_change', [change.id, staff.userId, 'stored_terms_kept', 'Test note']);
    await pay(x, month(1), month(2));
    await look('the change reviewed and the period paid', x.org);

    await flag('plan_changes', true);
    const { x: y, u } = await observed('plan_starter');
    const begun = await h.svc<{ request_id: string }>('begin_plan_change', [
      y.org,
      u.userId,
      'plan_basic',
      null,
      randomUUID(),
      JSON.stringify({
        subscription_id: y.sub,
        status: 'active',
        price: 'price_tplanstarter',
        anchor: A,
        current_period_end: month(1),
        cancel_at: null,
        cancel_at_period_end: false,
        schedule: null,
      }),
    ]);
    const schedule = `sub_sched_${randomUUID().replace(/-/g, '')}`;
    await h.svc('record_plan_change_schedule', [begun.request_id, schedule]);
    await h.svc('confirm_plan_change', [begun.request_id, schedule]);
    await look('a plan change requested', y.org);
    await h.setClock(later(month(1)));
    await observe(y, 'plan_basic', month(1), month(2), A, schedule);
    await look('the plan changed, not paid yet', y.org);
    await pay(y, month(1), month(2), undefined, 'plan_basic');
    await look('the plan changed and paid', y.org);
    await flag('plan_changes', false);
  }
  await h.setClock(null);
  expect(
    await h.sql(
      `select key from app.feature_flags where enabled and key in ('credit_rollover', 'signup_credits', 'plan_changes')`,
    ),
  ).toEqual([]);
  return out;
}

/** [paid until (months after the start), credits left]: what section 4.5 of the specification states. */
const EXPECTED: Record<string, [number | null, number]> = {
  'no subscription': [null, 0],
  'monthly, first period': [1, 5],
  'monthly, one credit used': [1, 4],
  'monthly, renewed': [2, 5],
  'monthly, the same invoice again': [2, 5],
  'monthly, just before the limit': [2, 5],
  'monthly, exactly at the limit, before expiry is recorded': [null, 5],
  'monthly, exactly at the limit': [null, 0],
  'monthly, renewal not paid yet': [null, 0],
  'monthly, a late invoice': [3, 5],
  'annual, first month': [12, 5],
  'annual, second month': [12, 5],
  'annual, last month begins': [12, 5],
  'annual, ended': [null, 0],
  'annual, renewed': [24, 5],
  'rollover false, signup false': [2, 5],
  'rollover false, signup true': [2, 5],
  'rollover true, signup false': [2, 10],
  'rollover true, signup true': [2, 10],
  'status trialing': [1, 5],
  'status past_due': [null, 5],
  'status unpaid': [null, 5],
  'status paused': [null, 5],
  'status incomplete': [null, 5],
  'status incomplete_expired': [null, 5],
  'status canceled': [null, 5],
  'cancelled at the period end': [1, 5],
  'cancelled, after the period end': [null, 0],
  'dispute opened': [1, 0],
  'dispute won': [1, 5],
  'dispute lost': [null, 0],
  'refunded during a dispute': [null, 0],
  'refunded, then the dispute won': [null, 0],
  'refunded in part': [1, 5],
  refunded: [null, 0],
  'older invoice refunded after a renewal': [null, 5],
  'older invoice lost after a renewal': [null, 5],
  'non-standard invoice disputed': [1, 5],
  'non-standard invoice lost and refunded': [1, 5],
  'annual, a month falls due during a dispute': [12, 5],
  'annual, that dispute won': [12, 5],
  'one credit held': [1, 4],
  'refunded while a credit is held': [null, 0],
  'that credit returned': [null, 0],
  'purchase refunded': [1, 5],
  'archived PIF': [12, 5],
  'deleted organisation, a month falls due': [12, 5],
  'a change awaits review': [1, 5],
  'a change awaits review, the next period': [null, 0],
  'the change reviewed and the period paid': [2, 5],
  'a plan change requested': [1, 5],
  'the plan changed, not paid yet': [null, 0],
  'the plan changed and paid': [2, 10],
};

describe('billing histories through the public functions', { timeout: 180_000 }, () => {
  it('T-224, T-225, T-226, T-228, T-229 the stated values; every balance, period, ledger and lot as with the frozen 3930', async () => {
    const months = (await import('../db/helpers')).addMonths;
    const [n, f] = [
      await connected(await own.copy(base), histories),
      await connected(await own.copy(frozen), histories),
    ];
    const stated = Object.fromEntries(
      Object.entries(EXPECTED).map(([k, [m, left]]) => [k, [m === null ? null : months(A, m), left]]),
    );
    const found = (x: Record<string, State>) =>
      Object.fromEntries(Object.entries(x).map(([k, v]) => [k, [v.until, v.available]]));
    expect(found(f)).toEqual(stated); // today's behaviour first
    expect(found(n)).toEqual(stated);
    expect(n).toEqual(f);
    expect(n['dispute opened'].periods).toEqual(['5/0/0/0/5 active']);
    expect(n['annual, a month falls due during a dispute'].periods).toHaveLength(2);
    for (const r of [false, true])
      for (const g of [false, true])
        expect(n[`rollover ${r}, signup ${g}`].lots.some((l) => l.startsWith('signup'))).toBe(g);
    expect(n['that credit returned'].periods).toEqual(['5/0/0/5/0 voided']);
  });

  it('T-227 the refresh sees what the same transaction did before: hold, return, use, expiry, allocation', async () => {
    const steps = (t: Tools) =>
      t.s.owner(async (c) => {
        const { h, s } = t;
        const u = await h.createUser();
        const { recordId } = await h.createPifRecord(u.orgId, 'GB');
        const clock = (iso: string) =>
          c.query(
            `insert into app.clock_override (singleton, fixed_now) values (true, $1)
             on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
            [iso],
          );
        const seen: [string, number, number][] = [];
        const look = async (step: string) => {
          const { rows } = await c.query(
            `select b.allowance_available as stored, coalesce((select sum(granted - consumed - held - expired - restricted)::int
                      from public.subscription_allowances a where a.organisation_id = $1 and a.status = 'active'), 0) as real
               from public.credit_balances b where b.organisation_id = $1`,
            [u.orgId],
          );
          seen.push([step, rows[0].stored, rows[0].real]);
        };
        const sub = `sub_${randomUUID()}`;
        const pay = (from: string, to: string) =>
          c.query(`select public.record_invoice_paid($1, $2, gen_random_uuid()::text, $3, $4, $5)`, [
            u.orgId,
            sub,
            from,
            to,
            h.paymentJson(200),
          ]);
        await clock(later(A));
        await c.query(`select public.sync_subscription($1, $2, 'plan_monthly', 'active', $3, $3, $4, false, null)`, [
          u.orgId,
          sub,
          A,
          h.addMonths(A, 1),
        ]);
        await look('no allowance');
        await pay(A, h.addMonths(A, 1));
        await look('allocated');
        const version = await s.insertVersion(c, { u, rec: recordId }, { major: 1 });
        await s.insertAttempt(c, { u, rec: recordId }, version);
        const held = async () =>
          (
            await c.query(
              `select (app.hold_credit($1, $2, $3, gen_random_uuid()::text, $4::timestamptz + interval '1 day')).id`,
              [u.orgId, u.userId, version, A],
            )
          ).rows[0].id as string;
        const first = await held();
        await look('held');
        await c.query(`select app.release_reservation_locked($1, 'test', gen_random_uuid()::text)`, [first]);
        await look('returned');
        const { rows } = await c.query(`select id from public.subscription_allowances where organisation_id = $1`, [
          u.orgId,
        ]);
        await c.query(`savepoint before_use`);
        await c.query(`select app.consume_reservation_locked($1, $2)`, [await held(), u.userId]);
        await look('used');
        await c.query(`update public.subscription_allowances set consumed = consumed + 2 where id = $1`, [rows[0].id]);
        await c.query(`select ${REFRESH}($1)`, [u.orgId]);
        await look('changed directly');
        await c.query(`rollback to savepoint before_use`);
        await look('undone');
        await clock(later(h.addMonths(A, 1)));
        await c.query(`select app.ensure_allowance_locked($1)`, [u.orgId]);
        await look('expired');
        await pay(h.addMonths(A, 1), h.addMonths(A, 2));
        await look('next period');
        return seen;
      });
    const expected = [
      ['no allowance', 0, 0],
      ['allocated', 5, 5],
      ['held', 4, 4],
      ['returned', 5, 5],
      ['used', 4, 4],
      ['changed directly', 2, 2],
      ['undone', 5, 5],
      ['expired', 0, 0],
      ['next period', 5, 5],
    ];
    expect(await connected(await own.copy(frozen), steps)).toEqual(expected);
    expect(await connected(await own.copy(base), steps)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------------------------
// Kept plans (T-230 to T-233)
// ---------------------------------------------------------------------------------------------
const IN_ENTITLED = 's.paid_through is not null and s.paid_through >'; // the counted text has no constants
const IN_REFRESH = 'update public.credit_balances b';
const call = async (c: Client, f: string, org: string) =>
  (await c.query(`select ${f}($1)::text as v`, [org])).rows[0].v as string | null;

/**
 * `n` other organisations; and organisations with one and with `periods` subscriptions and periods, and one with
 * neither. The statistics are renewed only when `pages`.
 */
async function many(db: string, n: number, pages = true, periods = 300) {
  const orgs = { none: randomUUID(), few: randomUUID(), lots: randomUUID() };
  await query(
    db,
    `set session_replication_role = replica;
     alter table public.subscriptions set (autovacuum_enabled = false);
     alter table public.subscription_allowances set (autovacuum_enabled = false);
     alter table public.credit_balances set (autovacuum_enabled = false);
     create temporary table o as
       select gen_random_uuid() as id, 1 as n, 'other' as kind from generate_series(1, ${n})
       union all values ('${orgs.none}'::uuid, 0, 'none'), ('${orgs.few}', 1, 'few'), ('${orgs.lots}', ${periods}, 'lots');
     insert into public.credit_balances (organisation_id) select id from o;
     insert into public.subscriptions (organisation_id, stripe_subscription_id, credit_product_id, status, interval,
         billing_cycle_anchor, entitlement_start, paid_through, created_at)
       select o.id, gen_random_uuid()::text, gen_random_uuid(),
              (case when i = 1 then 'active' else 'canceled' end)::public.subscription_status, 'month', now(), now(),
              now() + interval '20 days', now() - make_interval(days => i)
         from o, generate_series(1, o.n) i;
     insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
         expires_at, granted, consumed, status)
       select o.id, gen_random_uuid(), i, now(), now() + interval '20 days', now() + interval '20 days', 5, 2,
              (case when i = 1 then 'active' else 'expired' end)::public.allowance_status
         from o, generate_series(1, o.n) i;
     ${pages ? 'analyze public.subscriptions; analyze public.subscription_allowances; analyze public.credit_balances;' : ''}`,
    'supabase_admin',
  );
  return orgs;
}
const suitable = (nodes: Node[], tables: string[]) => {
  expect(nodes.map((x) => x['Node Type'])).not.toContain('Seq Scan');
  for (const t of tables) {
    const of = nodes.filter((x) => x['Index Name']?.startsWith(t));
    expect(of.length, t).toBeGreaterThan(0);
    for (const x of of) expect(x['Index Cond'], t).toMatch(/organisation_id = /);
  }
};

describe('kept plans', { timeout: 180_000 }, () => {
  let db: string;
  let orgs: Awaited<ReturnType<typeof many>>;
  beforeAll(async () => {
    db = await own.copy(both, 'plans');
    await query(db, 'create extension pg_stat_statements schema extensions', 'supabase_admin');
    orgs = await many(db, 20_000);
  }, 120_000);
  const LEFT = { none: '0', few: '3', lots: '3' };

  it('T-230 Method P: planning stops; the old functions are planned on every call', async () => {
    const count = (f: string, inside: string, org: string) =>
      session(url(db, 'supabase_admin'), async (c) => {
        const p = await plansOf(c, inside);
        for (let i = 0; i < 20; i++) await call(c, f, org);
        const first = await p.counts();
        for (let i = 0; i < 20; i++) await call(c, f, org);
        return { first, second: await p.counts() };
      });
    const report: Record<string, number[]> = {};
    for (const [name, org] of Object.entries(orgs))
      for (const [f, inside] of [
        [ENTITLED, IN_ENTITLED],
        [REFRESH, IN_REFRESH],
      ]) {
        const { first, second } = await count(f, inside, org);
        report[`new ${f} ${name}`] = [first.plans, second.plans];
        expect(first.calls).toBe(20);
        expect(first.plans, `${f} ${name}`).toBeLessThanOrEqual(10);
        expect(second, `${f} ${name}`).toEqual({ plans: first.plans, calls: 40 });
        const former = await count(`${f}_former`, inside, org);
        report[`old ${f} ${name}`] = [former.first.plans, former.second.plans];
        expect(former.second.plans - former.first.plans, `control ${f} ${name}`).toBe(20);
      }
    console.log(`T-230 plannings after 20 and 40 calls: ${JSON.stringify(report)}`);
  });

  it('T-230 Method S: the kept plans read through the indexes, whichever organisation came first', async () => {
    for (const [first, second] of [
      ['few', 'lots'],
      ['lots', 'few'],
      ['none', 'lots'],
      ['lots', 'none'],
    ] as const)
      await session(url(db, 'supabase_admin'), async (c) => {
        for (const [f, inside, tables] of [
          [ENTITLED, IN_ENTITLED, ['subscriptions']],
          [REFRESH, IN_REFRESH, ['subscription_allowances', 'credit_balances']],
        ] as const) {
          const p = await plansOf(c, inside);
          for (let i = 0; i < 20; i++) await call(c, f, orgs[first]);
          const { plans } = await p.counts();
          const nodes = await nodesOf(c, inside, () => call(c, f, orgs[second]));
          expect((await p.counts()).plans, 'the kept plan was used').toBe(plans);
          suitable(nodes, [...tables]);
        }
      });
  });

  it('T-231 many organisations in turn on one connection: each gets only its own answer', async () => {
    await session(url(db, 'supabase_admin'), async (c) => {
      const { rows } = await c.query(
        `select organisation_id as id from public.credit_balances order by md5(organisation_id::text) limit 60`,
      );
      const some = [...rows.map((r) => r.id as string), ...Object.values(orgs)];
      await c.query(`set session_replication_role = replica`);
      await c.query(`update public.subscription_allowances set consumed = 5 where organisation_id = $1`, [some[3]]);
      await c.query(`reset session_replication_role`);
      for (let round = 0; round < 3; round++)
        for (const org of some) {
          const v = await call(c, ENTITLED, org);
          expect(v, org).toBe(await call(c, `${ENTITLED}_former`, org));
          if (org === orgs.none) expect(v).toBeNull();
          else expect(v).toContain(org);
          await call(c, REFRESH, org);
          const left = (
            await c.query(
              `select allowance_available::text as v from public.credit_balances where organisation_id = $1`,
              [org],
            )
          ).rows[0].v;
          expect(left, org).toBe(org === orgs.none || org === some[3] ? '0' : '3');
        }
    });
  });

  describe('T-232 a plan kept on almost empty tables, then many rows, then new statistics', () => {
    const NEW_STATISTICS =
      'analyze public.subscriptions; analyze public.subscription_allowances; analyze public.credit_balances';
    const BOTH = [
      [ENTITLED, IN_ENTITLED, ['subscriptions']],
      [REFRESH, IN_REFRESH, ['subscription_allowances', 'credit_balances']],
    ] as const;
    /** How often the statement was planned in `n` calls. */
    const planned = async (on: Client, f: string, inside: string, n: number, pick: (i: number) => string) => {
      const p = await plansOf(on, inside);
      for (let i = 0; i < n; i++) await call(on, f, pick(i));
      const { plans, calls } = await p.counts();
      expect(calls).toBe(n);
      return plans;
    };
    /**
     * One open connection: both plans are kept while the tables are almost empty, 20,000 organisations are added, both
     * functions are used (and planned) once more unless `renewedFirst`, and then the statistics are renewed.
     */
    const grown = async (
      o: { periods: number; renewedFirst: boolean },
      then: (x: {
        db: string;
        c: Client;
        late: Awaited<ReturnType<typeof many>>;
        answers: () => Promise<void>;
      }) => Promise<void>,
    ) => {
      const db = await own.copy(both);
      await query(db, 'create extension pg_stat_statements schema extensions', 'supabase_admin');
      await session(url(db, 'supabase_admin'), async (c) => {
        const early = await many(db, 5, true, o.periods);
        for (const [f, inside] of BOTH) {
          for (let i = 0; i < 20; i++) await call(c, f, early.few);
          expect(await planned(c, f, inside, 20, () => early.few), `${f}, small tables`).toBe(0);
        }
        const late = await many(db, 20_000, false, o.periods);
        /** The answers of the former functions, and the fixed balances. */
        const answers = async () => {
          const left = async (org: string) =>
            (
              await c.query(
                `select allowance_available::text as v from public.credit_balances where organisation_id = $1`,
                [org],
              )
            ).rows[0].v as string;
          for (const x of [early, late])
            for (const k of ['none', 'few', 'lots'] as const) {
              expect(await call(c, ENTITLED, x[k])).toBe(await call(c, `${ENTITLED}_former`, x[k]));
              await call(c, REFRESH, x[k]);
              expect(await left(x[k]), k).toBe(LEFT[k]);
              await call(c, `${REFRESH}_former`, x[k]);
              expect(await left(x[k]), k).toBe(LEFT[k]);
            }
        };
        if (!o.renewedFirst) {
          await answers();
          // The phase before the new statistics is recorded and reported.
          for (const [f, inside] of BOTH) {
            const used = await nodesOf(c, inside, () => call(c, f, late.few));
            const names = used.map((n) => `${n['Node Type']} ${n['Index Name'] ?? n['Relation Name']}`);
            console.log(`T-232 before the new statistics, ${o.periods} periods, ${f}: ${names.join(', ')}`);
          }
        }
        await query(db, NEW_STATISTICS, 'supabase_admin');
        await answers();
        await then({ db, c, late, answers });
        await answers();
      });
    };

    it.each([
      ['evenly spread periods', { periods: 1, renewedFirst: false }],
      [
        'one organisation with 300 periods, statistics renewed before the next use',
        { periods: 300, renewedFirst: true },
      ],
    ])('%s: the open connection keeps its new plans, and they use the indexes', async (_label, o) => {
      await grown(o, async ({ c, late }) => {
        for (const [f, inside, tables] of BOTH) {
          for (let i = 0; i < 20; i++) await call(c, f, late.few);
          const plans = await planned(c, f, inside, 200, () => late.few);
          expect(plans, f).toBe(0);
          for (const org of [late.few, late.lots])
            suitable(await nodesOf(c, inside, () => call(c, f, org)), [...tables]);
        }
      });
    });

    /**
     * EXCEPTION, accepted by the owner on 27 December 2026 for app.refresh_allowance_cache alone (implementation
     * report, 11.4). Here: a connection that was open while the tables were small. One organisation has very
     * many periods, the tables grow strongly, and a general plan is made before the statistics are renewed. PostgreSQL
     * then goes on comparing with the high cost of that plan and plans every call, as it always did for the former
     * function. If this fails because fewer calls are planned, the exception is no longer needed: report it, do not
     * adapt it.
     */
    it('accepted exception: 300 periods, planned before the new statistics: only the refresh is planned again', async () => {
      await grown({ periods: 300, renewedFirst: false }, async ({ db, c, late, answers }) => {
        const [[, , subscriptions], [, , balances]] = BOTH;
        // The other function is no exception.
        expect(await planned(c, ENTITLED, IN_ENTITLED, 200, () => late.few)).toBeLessThanOrEqual(6);
        suitable(await nodesOf(c, IN_ENTITLED, () => call(c, ENTITLED, late.lots)), [...subscriptions]);
        // The refresh is planned on every call; answers and balances stay right, and each plan uses the indexes.
        for (let i = 0; i < 20; i++) await call(c, REFRESH, late.few);
        expect(await planned(c, REFRESH, IN_REFRESH, 200, () => late.few)).toBe(200);
        await answers();
        // A change made meanwhile is seen on the next call, by the new function and by the former one.
        const change = (n: number) =>
          query(
            db,
            `set session_replication_role = replica; -- synthetic rows without credit lots, as in many()
             update public.subscription_allowances set consumed = consumed + ${n}
              where organisation_id = '${late.few}' and status = 'active'`,
            'supabase_admin',
          );
        await change(1);
        for (const f of [REFRESH, `${REFRESH}_former`]) {
          await call(c, f, late.few);
          const { rows } = await c.query(
            `select allowance_available::text as v from public.credit_balances where organisation_id = $1`,
            [late.few],
          );
          expect(rows[0].v, f).toBe('2');
        }
        await change(-1);
        for (const org of [late.few, late.lots])
          suitable(await nodesOf(c, IN_REFRESH, () => call(c, REFRESH, org)), [...balances]);
        // A connection opened after the new statistics keeps both plans, and they use the indexes.
        await session(url(db, 'supabase_admin'), async (fresh) => {
          for (const [f, inside, tables] of BOTH) {
            expect(await planned(fresh, f, inside, 200, () => late.few), f).toBeLessThanOrEqual(6);
            expect(await planned(fresh, f, inside, 20, () => late.few), f).toBe(0);
            suitable(await nodesOf(fresh, inside, () => call(fresh, f, late.few)), [...tables]);
          }
        });
      });
    });

    /**
     * The same EXCEPTION, extended by the owner on 27 December 2026 (implementation report, 11.4b): a connection that
     * is opened after the growth and used often enough before the statistics are renewed. With few calls before, the
     * refresh keeps its plan, and that stays required.
     */
    it.each([
      ['accepted exception', 20, 200],
      ['the plan is kept', 4, 0],
    ])('%s: opened after the growth, %i calls before the new statistics', async (_label, before, expected) => {
      const db = await own.copy(both);
      await query(db, 'create extension pg_stat_statements schema extensions', 'supabase_admin');
      await many(db, 5);
      const late = await many(db, 20_000, false);
      await session(url(db, 'supabase_admin'), async (c) => {
        for (let i = 0; i < before; i++) for (const [f] of BOTH) await call(c, f, late.few);
        await query(db, NEW_STATISTICS, 'supabase_admin');
        for (let i = 0; i < 20; i++) for (const [f] of BOTH) await call(c, f, late.few);
        expect(await planned(c, REFRESH, IN_REFRESH, 200, () => late.few)).toBe(expected);
        // The other function is no exception.
        expect(await planned(c, ENTITLED, IN_ENTITLED, 200, () => late.few)).toBeLessThanOrEqual(6);
        for (const [f, inside, tables] of BOTH)
          for (const org of [late.few, late.lots])
            suitable(await nodesOf(c, inside, () => call(c, f, org)), [...tables]);
        // Wrong balances are put in first, so that a refresh that does nothing would be found.
        await query(db, 'update public.credit_balances set allowance_available = 99', 'supabase_admin');
        for (const k of ['none', 'few', 'lots'] as const) {
          expect(await call(c, ENTITLED, late[k])).toBe(await call(c, `${ENTITLED}_former`, late[k]));
          await call(c, REFRESH, late[k]);
          const { rows } = await c.query(
            `select allowance_available::text as v from public.credit_balances where organisation_id = $1`,
            [late[k]],
          );
          expect(rows[0].v, k).toBe(LEFT[k]);
        }
      });
    });
  });

  it('T-233 the first call of a connection, and a call after a table was changed', async () => {
    const other = await own.copy(both);
    const x = await many(other, 50);
    const check = async (c: Client) => {
      for (const k of ['none', 'few', 'lots'] as const) {
        expect(await call(c, ENTITLED, x[k])).toBe(await call(c, `${ENTITLED}_former`, x[k]));
        await call(c, REFRESH, x[k]);
        const { rows } = await c.query(
          `select allowance_available::text as v from public.credit_balances where organisation_id = $1`,
          [x[k]],
        );
        expect(rows[0].v).toBe(LEFT[k]);
      }
    };
    const { Client: PgClient } = await import('pg');
    const c = new PgClient({ connectionString: url(other, 'supabase_admin') });
    await c.connect();
    try {
      await check(c);
      for (let i = 0; i < 10; i++) await check(c);
      // A new column: the answer of the function has it too, without a new connection.
      await query(
        other,
        `alter table public.subscriptions add column test_extra integer default 7;
         alter table public.subscription_allowances add column test_extra integer;
         alter table public.credit_balances add column test_extra integer`,
      );
      await check(c);
      const { rows } = await c.query(`select (${ENTITLED}($1)).test_extra as v`, [x.few]);
      expect(rows[0].v).toBe(7);
    } finally {
      await c.end();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('T-257 a deliberate fault is found', { timeout: 120_000 }, () => {
  const faulty = async (name: string, from: string, to: string) => {
    const text = definition(NEW, name);
    const changed = text.replace(from, to);
    expect(changed).not.toBe(text);
    const db = await own.copy(both);
    await query(db, changed);
    return db;
  };
  it('restricted credits left out', async () => {
    const db = await faulty(REFRESH, ' - a.restricted', '');
    expect((await refreshDiffers(db)).differ).toBeGreaterThan(100);
  });
  it.each([
    ['the end of the paid time counted as paid', 's.paid_through > app.now()', 's.paid_through >= app.now()'],
    ['the status left out', `and s.status in ('active', 'trialing')`, ''],
  ])('%s', async (_label, from, to) => {
    expect((await entitledDiffers(await faulty(ENTITLED, from, to))).differ).toBeGreaterThan(50);
  });
  it('a row of empty fields instead of nothing', async () => {
    const db = await faulty(ENTITLED, 'return null;', 'return v_subscription;');
    expect(await missing(db)).not.toEqual(NOTHING);
    expect((await entitledDiffers(db)).differ).toBeGreaterThan(300);
  });
  it('stable left out (the attribute that T-251 and T-252 compare)', async () => {
    const db = await faulty(ENTITLED, 'language plpgsql stable', 'language plpgsql');
    const volatility = (d: string) =>
      query<{ v: string }>(d, `select provolatile::text as v from pg_proc where oid = '${ENTITLED}'::regproc`);
    expect([await volatility(both), await volatility(db)]).toEqual([[{ v: 's' }], [{ v: 'v' }]]);
  });
});
