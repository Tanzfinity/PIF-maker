/**
 * Stage 7.4b performance correction (migration 3850): database-level tests of the two read-context
 * functions (docs/reviews/milestone-7-stage-4b-performance-correction-specification.md §C, §D, §E,
 * §H T-1 to T-9, T-15).
 *
 * Equivalence: every field of public.subscription_observation_context (C-1) and
 * public.invoice_classification_context (C-2) is compared with the separate reads they replace,
 * made as the server makes them (service_role, one statement each): product_for_stripe_price, the
 * stored-subscription read, live_subscription_conflict, the open-request read of openPlanChange and
 * subscription_terms_for_invoice, with invoicePeriodStart's line rule. The `plan_changes` switch is
 * turned on only inside this local test database to create requests, and restored to off.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  asAnon,
  asService,
  asUser,
  createUser,
  errorOf,
  one,
  paymentJson,
  pool,
  setClock,
  sql,
  svc,
  type TestUser,
} from './helpers';

const PRICE: Record<string, string> = {
  plan_starter: 'price_tplanstarter',
  plan_basic: 'price_tplanbasic',
  plan_professional: 'price_tplanprofessional',
  plan_business: 'price_tplanbusiness',
  plan_monthly: 'price_tplanmonthly',
  plan_annual: 'price_tplanannual',
};
const AMOUNT: Record<string, number> = {
  plan_starter: 500,
  plan_basic: 700,
  plan_professional: 1000,
  plan_business: 1400,
  plan_monthly: 200,
  plan_annual: 1800,
};
const PACK = 'price_tcredits10';
const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
const sec = (iso: string, n: number) => new Date(new Date(iso).getTime() + n * 1000).toISOString();
const setSwitch = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'plan_changes'`, [on]);

beforeAll(async () => {
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(PRICE).map(([key, id]) => ({
        key,
        stripe_price_id: id,
        amount_minor: AMOUNT[key],
        currency: 'gbp',
        interval: key === 'plan_annual' ? 'year' : 'month',
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
});
afterEach(async () => {
  await setSwitch(false);
  await setClock(null);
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
  // The release jobs the withdrawals queued are not run by later files (no Stripe there).
  await pool.query(`update public.jobs set status = 'cancelled', updated_at = now()
                     where status in ('queued', 'retry_scheduled') and kind = 'billing_schedule_release'`);
  await setSwitch(false);
  await setClock(null);
  await pool.end();
});

type Started = TestUser & { subId: string; key: string; anchor: string; end: string };

const observe = (s: Started, key: string, start: string, end: string, schedule: string | null, status = 'active') =>
  svc<Record<string, unknown>>('observe_subscription', [
    s.orgId,
    s.subId,
    PRICE[key],
    key,
    status,
    s.anchor,
    start,
    end,
    false,
    status === 'canceled' ? end : null,
    'webhook',
    `evt_${randomUUID()}`,
    schedule,
  ]);

async function started(key: string, anchor: string, u?: TestUser): Promise<Started> {
  await setClock(hour(anchor));
  const user = u ?? (await createUser());
  const s = { ...user, subId: `sub_${randomUUID().replace(/-/g, '')}`, key, anchor, end: addMonths(anchor, 1) };
  await observe(s, key, anchor, s.end, null);
  await svc('record_invoice_paid', [
    s.orgId,
    s.subId,
    `in_${randomUUID()}`,
    anchor,
    s.end,
    paymentJson(AMOUNT[key]),
    key,
  ]);
  return s;
}

const live = (s: Started) =>
  JSON.stringify({
    subscription_id: s.subId,
    status: 'active',
    price: PRICE[s.key],
    anchor: s.anchor,
    current_period_end: s.end,
    cancel_at: null,
    cancel_at_period_end: false,
    schedule: null,
  });

async function openRequest(s: Started, target: string) {
  await setSwitch(true);
  const r = await svc<Record<string, unknown>>('begin_plan_change', [
    s.orgId,
    s.userId,
    target,
    null,
    randomUUID(),
    live(s),
  ]);
  const sched = `sub_sched_${randomUUID().replace(/-/g, '')}`;
  await svc('record_plan_change_schedule', [r.request_id, sched]);
  expect((await svc<Record<string, unknown>>('confirm_plan_change', [r.request_id, sched])).status).toBe('open');
  await setSwitch(false);
  created.push({ id: r.request_id as string, userId: s.userId });
  return { id: r.request_id as string, sched };
}

// ---------------------------------------------------------------------------
// The reads the functions replace, as the webhook made them before migration 3850.
// ---------------------------------------------------------------------------
type Open = {
  id: string;
  organisation_id: string;
  stripe_schedule_id: string | null;
  to_stripe_price_id: string;
  effective_at: string;
};
const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString());
const normOpen = (o: Record<string, unknown> | null) =>
  o === null ? null : ({ ...o, effective_at: iso(o.effective_at) } as unknown as Open);

const openReads = async (subId: string) =>
  asService(async (c) =>
    (
      await c.query(
        `select id, organisation_id, stripe_schedule_id, to_stripe_price_id, effective_at
           from public.plan_change_requests where stripe_subscription_id = $1 and status = 'open'`,
        [subId],
      )
    ).rows.map((r) => normOpen(r)),
  );

async function referenceC1(org: string, subId: string, price: string) {
  const open = await openReads(subId);
  return {
    product_key: await svc<string | null>('product_for_stripe_price', [price]),
    stored: await asService(
      async (c) =>
        (await c.query(`select id from public.subscriptions where stripe_subscription_id = $1`, [subId])).rows.length >
        0,
    ),
    conflict: await svc<boolean>('live_subscription_conflict', [org, subId]),
    open_request: open.length === 1 ? open[0] : null,
    open_request_count: open.length,
  };
}

/** invoicePeriodStart's rule (first priced line whose key starts with plan_), then the terms read. */
async function referenceC2(org: string, subId: string, prices: (string | null)[], starts: string[], fallback: string) {
  let line: number | null = null;
  for (let i = 0; i < prices.length; i++) {
    if (!prices[i]) continue;
    const key = await svc<string | null>('product_for_stripe_price', [prices[i]]);
    if (key && key.startsWith('plan_')) {
      line = i + 1;
      break;
    }
  }
  const start = line === null ? fallback : starts[line - 1];
  const open = await openReads(subId);
  return {
    period_line: line,
    period_start: iso(start),
    open_request: open.length === 1 ? open[0] : null,
    open_request_count: open.length,
    terms: await svc<Record<string, unknown> | null>('subscription_terms_for_invoice', [org, subId, start]),
  };
}

type C1Result = {
  product_key: string | null;
  stored: boolean;
  conflict: boolean;
  open_request: Open | null;
  open_request_count: number;
};
type C2Result = {
  period_line: number | null;
  period_start: string | null;
  open_request: Open | null;
  open_request_count: number;
  terms: Record<string, unknown> | null;
};
const c1 = async (org: string, subId: string, price: string): Promise<C1Result> => {
  const r = await svc<Record<string, unknown>>('subscription_observation_context', [org, subId, price]);
  return { ...r, open_request: normOpen(r.open_request as Record<string, unknown> | null) } as C1Result;
};
const c2 = async (
  org: string,
  subId: string,
  prices: (string | null)[],
  starts: string[],
  fallback: string,
): Promise<C2Result> => {
  const r = await svc<Record<string, unknown>>('invoice_classification_context', [
    org,
    subId,
    prices,
    starts,
    fallback,
  ]);
  return {
    ...r,
    period_start: iso(r.period_start),
    open_request: normOpen(r.open_request as Record<string, unknown> | null),
  } as C2Result;
};

async function expectC1(org: string, subId: string, price: string) {
  const got = await c1(org, subId, price);
  expect(got).toEqual(await referenceC1(org, subId, price));
  return got;
}
async function expectC2(org: string, subId: string, prices: (string | null)[], starts: string[], fallback: string) {
  const got = await c2(org, subId, prices, starts, fallback);
  expect(got).toEqual(await referenceC2(org, subId, prices, starts, fallback));
  return got;
}

// ---------------------------------------------------------------------------
describe('C-1 subscription_observation_context: equivalence (T-1, T-2, T-7, T-9)', () => {
  it('stored live subscription, open request, plan, pack, unknown and empty prices', async () => {
    const s = await started('plan_starter', '2029-01-03T10:00:00.000Z');
    const o = await openRequest(s, 'plan_business');
    for (const price of [PRICE.plan_starter, PRICE.plan_business, PRICE.plan_annual, PACK, 'price_unknown', '']) {
      const got = await expectC1(s.orgId, s.subId, price);
      expect(got.stored).toBe(true);
      expect(got.conflict).toBe(false);
      expect(got.open_request_count).toBe(1);
      expect(got.open_request).toMatchObject({
        id: o.id,
        stripe_schedule_id: o.sched,
        to_stripe_price_id: PRICE.plan_business,
      });
    }
    expect((await c1(s.orgId, s.subId, PRICE.plan_annual)).product_key).toBe('plan_annual'); // retired, still recognised
    expect((await c1(s.orgId, s.subId, PACK)).product_key).toBe('credits_10');
    expect((await c1(s.orgId, s.subId, 'price_unknown')).product_key).toBeNull();
  });

  it('unknown subscription; duplicate live subscription; terminal subscription (T-2, T-14)', async () => {
    const s = await started('plan_basic', '2029-01-05T10:00:00.000Z');
    const unknown = await expectC1(s.orgId, 'sub_never_stored', PRICE.plan_basic);
    expect(unknown).toMatchObject({ stored: false, conflict: true, open_request: null, open_request_count: 0 });
    // A second subscription of the same organisation, then cancelled: conflict is reported for it
    // (another live one exists); the application ignores it for terminal statuses (spec §D.3 16).
    const t: Started = { ...s, subId: `sub_${randomUUID().replace(/-/g, '')}` };
    await observe(s, 'plan_basic', s.anchor, s.end, null, 'canceled');
    await observe(t, 'plan_basic', s.anchor, s.end, null);
    const dup = await expectC1(s.orgId, s.subId, PRICE.plan_basic);
    expect(dup).toMatchObject({ stored: true, conflict: true });
    expect((await expectC1(s.orgId, t.subId, PRICE.plan_basic)).conflict).toBe(false);
  });

  it('open, accepted (applied), withdrawn and absent requests (T-9)', async () => {
    const a = await started('plan_starter', '2029-01-07T10:00:00.000Z');
    expect((await expectC1(a.orgId, a.subId, PRICE.plan_starter)).open_request).toBeNull();
    const o = await openRequest(a, 'plan_basic');
    expect((await expectC1(a.orgId, a.subId, PRICE.plan_starter)).open_request?.id).toBe(o.id);
    await setClock(hour(a.end));
    await observe(a, 'plan_basic', a.end, addMonths(a.end, 1), o.sched);
    expect((await one(`select status from public.plan_change_requests where id = $1`, [o.id])).status).toBe('applied');
    expect(await expectC1(a.orgId, a.subId, PRICE.plan_basic)).toMatchObject({
      open_request: null,
      open_request_count: 0,
    });

    const b = await started('plan_starter', '2029-01-09T10:00:00.000Z');
    const w = await openRequest(b, 'plan_professional');
    await setSwitch(true);
    await svc('withdraw_plan_change', [w.id, 'customer', b.userId, null]);
    expect((await one(`select status from public.plan_change_requests where id = $1`, [w.id])).status).toBe(
      'withdrawn',
    );
    expect(await expectC1(b.orgId, b.subId, PRICE.plan_starter)).toMatchObject({
      open_request: null,
      open_request_count: 0,
    });
  });

  it('an inactive price is not recognised, as product_for_stripe_price decides (T-7)', async () => {
    const s = await started('plan_starter', '2029-01-11T10:00:00.000Z');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(
        `update public.credit_products set sellable = false, active = false where key = 'plan_professional'`,
      );
      await c.query(`select set_config('role', 'service_role', true)`);
      const ctx = (
        await c.query(`select public.subscription_observation_context($1, $2, $3) as v`, [
          s.orgId,
          s.subId,
          PRICE.plan_professional,
        ])
      ).rows[0].v;
      const ref = (await c.query(`select public.product_for_stripe_price($1) as v`, [PRICE.plan_professional])).rows[0]
        .v;
      expect(ref).toBeNull();
      expect(ctx.product_key).toBeNull();
      const inv = (
        await c.query(`select public.invoice_classification_context($1, $2, $3, $4, $5) as v`, [
          s.orgId,
          s.subId,
          [PRICE.plan_professional, PRICE.plan_starter],
          [s.end, s.anchor],
          s.end,
        ])
      ).rows[0].v;
      expect(inv.period_line).toBe(2); // the inactive plan line is skipped
    } finally {
      await c.query('rollback');
      c.release();
    }
    expect(await svc('product_for_stripe_price', [PRICE.plan_professional])).toBe('plan_professional');
  });
});

// ---------------------------------------------------------------------------
describe('C-2 invoice_classification_context: equivalence (T-1b, T-4, T-6, T-8)', () => {
  it('multi-line invoices: first plan line in order, skipping null, empty and non-plan prices; else the fallback', async () => {
    const s = await started('plan_starter', '2029-02-03T10:00:00.000Z');
    const t1 = s.anchor;
    const t2 = s.end;
    const t3 = addMonths(s.end, 1);
    const cases: [(string | null)[], string[], number | null][] = [
      [[PRICE.plan_starter], [t1], 1],
      [[null, PACK, PRICE.plan_basic], [t1, t2, t3], 3],
      [[PRICE.plan_starter, PRICE.plan_basic], [t2, t3], 1],
      [['', PRICE.plan_basic], [t1, t2], 2],
      [[PACK, 'price_unknown'], [t2, t3], null],
      [[], [], null],
    ];
    for (const [prices, starts, line] of cases) {
      const fallback = starts[0] ?? t3;
      const got = await expectC2(s.orgId, s.subId, prices, starts, fallback);
      expect(got.period_line, JSON.stringify(prices)).toBe(line);
      expect(got.period_start).toBe(iso(line === null ? fallback : starts[line - 1]));
    }
  });

  it('historical terms: greatest effective_from at or before the period start, exact boundary, first row before', async () => {
    const s = await started('plan_starter', '2029-02-05T10:00:00.000Z');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    await observe(s, 'plan_business', s.end, addMonths(s.end, 1), o.sched);
    const key = async (start: string, price = PRICE.plan_starter) =>
      ((await expectC2(s.orgId, s.subId, [price], [start], start)).terms as { product_key: string }).product_key;
    expect(await key(s.anchor)).toBe('plan_starter');
    expect(await key(sec(s.end, -1))).toBe('plan_starter');
    expect(await key(s.end, PRICE.plan_business)).toBe('plan_business'); // exactly at effective_from
    expect(await key(sec(s.end, 1), PRICE.plan_business)).toBe('plan_business');
    expect(await key('2020-01-01T00:00:00.000Z')).toBe('plan_starter'); // before every row: the first row
    // The terms never come from the current product: an old-period invoice keeps the old terms.
    expect((await c2(s.orgId, s.subId, [PRICE.plan_starter], [s.anchor], s.anchor)).terms).toMatchObject({
      product_key: 'plan_starter',
      source: 'initial',
      amount_minor: 500,
      credits_per_period: 5,
    });
  });

  it('missing terms rows: the stored terms (third branch of subscription_terms_at) (T-5)', async () => {
    const s = await started('plan_basic', '2029-02-07T10:00:00.000Z');
    const c = await pool.connect();
    try {
      await c.query('begin');
      // Test-only: remove the subscription's terms rows inside a rolled-back transaction.
      await c.query(`alter table public.subscription_terms disable trigger user`);
      await c.query(
        `delete from public.subscription_terms where subscription_id =
           (select id from public.subscriptions where stripe_subscription_id = $1)`,
        [s.subId],
      );
      await c.query(`select set_config('role', 'service_role', true)`);
      const got = (
        await c.query(`select public.invoice_classification_context($1, $2, $3, $4, $5) as v`, [
          s.orgId,
          s.subId,
          [PRICE.plan_basic],
          [s.end],
          s.end,
        ])
      ).rows[0].v;
      const ref = (
        await c.query(`select public.subscription_terms_for_invoice($1, $2, $3) as v`, [s.orgId, s.subId, s.end])
      ).rows[0].v;
      expect(got.terms).toEqual(ref);
      expect(got.terms).toMatchObject({ product_key: 'plan_basic', credits_per_period: 10 });
    } finally {
      await c.query('rollback');
      c.release();
    }
    expect(
      await one(
        `select count(*)::int as n from public.subscription_terms t join public.subscriptions s on s.id = t.subscription_id
          where s.stripe_subscription_id = $1`,
        [s.subId],
      ),
    ).toEqual({ n: 1 });
  });

  it('the open request is read in the function snapshot: open, then applied after acceptance (T-9, T-10)', async () => {
    const s = await started('plan_starter', '2029-02-09T10:00:00.000Z');
    const o = await openRequest(s, 'plan_basic');
    const before = await expectC2(s.orgId, s.subId, [PRICE.plan_basic], [s.end], s.end);
    expect(before.open_request?.id).toBe(o.id);
    expect((before.terms as { product_key: string }).product_key).toBe('plan_starter');
    await setClock(hour(s.end));
    await observe(s, 'plan_basic', s.end, addMonths(s.end, 1), o.sched);
    // A separate call after the acceptance committed sees it: no open request, the new terms.
    const after = await expectC2(s.orgId, s.subId, [PRICE.plan_basic], [s.end], s.end);
    expect(after.open_request).toBeNull();
    expect((after.terms as { product_key: string; source: string }).source).toBe('plan_change');
  });

  it('unknown subscription: terms null; another organisation: FORBIDDEN 42501 with no data (T-2, T-3)', async () => {
    const s = await started('plan_starter', '2029-02-11T10:00:00.000Z');
    const none = await expectC2(s.orgId, 'sub_never_stored', [PRICE.plan_starter], [s.anchor], s.anchor);
    expect(none.terms).toBeNull();
    const other = await createUser();
    const code = await asService(async (c) => {
      try {
        await c.query(`select public.invoice_classification_context($1, $2, $3, $4, $5)`, [
          other.orgId,
          s.subId,
          [PRICE.plan_starter],
          [s.anchor],
          s.anchor,
        ]);
        return 'no error';
      } catch (e) {
        return `${(e as { code?: string }).code} ${(e as Error).message}`;
      }
    });
    expect(code).toBe('42501 FORBIDDEN: subscription belongs to another organisation');
    // C-1 with the other organisation: the conflict check is scoped to that organisation (none).
    expect((await expectC1(other.orgId, s.subId, PRICE.plan_starter)).conflict).toBe(false);
  });

  it('refuses malformed input with INVALID_INPUT 22023 (never reached from the webhook)', async () => {
    const s = await started('plan_starter', '2029-02-13T10:00:00.000Z');
    const bad: unknown[][] = [
      [s.orgId, s.subId, [PRICE.plan_starter], [], s.anchor],
      [s.orgId, s.subId, [PRICE.plan_starter, PACK], [s.anchor, null], s.anchor],
      [s.orgId, s.subId, [PRICE.plan_starter], [s.anchor], null],
      [null, s.subId, [], [], s.anchor],
      [s.orgId, null, [], [], s.anchor],
    ];
    for (const args of bad) {
      expect(await errorOf(svc('invoice_classification_context', args)), JSON.stringify(args)).toMatch(
        /^INVALID_INPUT/,
      );
    }
    for (const args of [
      [null, s.subId, PRICE.plan_starter],
      [s.orgId, null, PRICE.plan_starter],
      [s.orgId, s.subId, null],
    ]) {
      expect(await errorOf(svc('subscription_observation_context', args))).toMatch(/^INVALID_INPUT/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('permissions and attributes (T-15)', () => {
  const SIGS = [
    'public.subscription_observation_context(uuid, text, text)',
    'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
  ];

  it('service_role only; stable, security invoker, empty search_path; no PUBLIC entry', async () => {
    for (const sig of SIGS) {
      const r = await one<Record<string, unknown>>(
        `select p.prosecdef, p.provolatile, p.proconfig,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role,
                exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
           from pg_proc p where p.oid = $1::regprocedure`,
        [sig],
      );
      expect(r, sig).toEqual({
        prosecdef: false,
        provolatile: 's',
        proconfig: ['search_path=""'],
        anon: false,
        authenticated: false,
        service_role: true,
        public_exec: false,
      });
    }
    expect(
      await one(
        `select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace
            and proname in ('subscription_observation_context', 'invoice_classification_context')`,
      ),
    ).toEqual({ n: 2 });
  });

  it('customer roles are refused (42501) and see nothing', async () => {
    const s = await started('plan_starter', '2029-03-03T10:00:00.000Z');
    for (const run of [asAnon, (f: (c: import('pg').PoolClient) => Promise<unknown>) => asUser(s.userId, f)]) {
      const e1 = await errorOf(
        run((c) =>
          c.query(`select public.subscription_observation_context($1, $2, $3)`, [s.orgId, s.subId, PRICE.plan_starter]),
        ),
      );
      expect(e1).toMatch(/permission denied for function subscription_observation_context/);
      const e2 = await errorOf(
        run((c) =>
          c.query(`select public.invoice_classification_context($1, $2, $3, $4, $5)`, [
            s.orgId,
            s.subId,
            [PRICE.plan_starter],
            [s.anchor],
            s.anchor,
          ]),
        ),
      );
      expect(e2).toMatch(/permission denied for function invoice_classification_context/);
    }
  });

  it('reads nothing it does not need and writes nothing: no row changes across calls', async () => {
    const s = await started('plan_starter', '2029-03-05T10:00:00.000Z');
    await openRequest(s, 'plan_basic');
    const snapshot = async () =>
      sql(
        `select (select count(*) from public.plan_change_requests) as r, (select count(*) from public.subscription_terms) as t,
                (select count(*) from public.payments) as p, (select count(*) from public.credit_transactions) as l,
                (select count(*) from public.audit_logs) as a, (select count(*) from public.jobs) as j`,
      );
    const before = await snapshot();
    await c1(s.orgId, s.subId, PRICE.plan_starter);
    await c2(s.orgId, s.subId, [PRICE.plan_basic], [s.end], s.end);
    expect(await snapshot()).toEqual(before);
  });
});
