/**
 * Milestone 7, Stage 7.4b — database layer of plan changes at renewal (migration 3800;
 * docs/reviews/milestone-7-stage-4b-technical-specification.md §5–§7, §11, §14).
 *
 * Calls the SQL functions directly, as the server does (service_role). The webhook-level cases
 * (T-1…T-26 through handleStripeWebhook and the in-memory Stripe) are in plan-changes.test.ts.
 * The switch `plan_changes` is turned on only inside this local test database, per test, and
 * restored to off afterwards (spec §6.5).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  adminImpl,
  addMember,
  addMonths,
  asAnon,
  asUser,
  balance,
  createUser,
  errorOf,
  makePlatformAdmin,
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
const CREDITS: Record<string, number> = {
  plan_starter: 5,
  plan_basic: 10,
  plan_professional: 20,
  plan_business: 40,
  plan_monthly: 5,
  plan_annual: 5,
};
const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
const min = (iso: string, n: number) => new Date(new Date(iso).getTime() + n * 60_000).toISOString();

async function setSwitch(on: boolean) {
  await pool.query(`update app.feature_flags set enabled = $1 where key = 'plan_changes'`, [on]);
}

// The catalogue's test prices (as tests/integration/db/subscription-changes.test.ts sets them), so
// this file does not depend on another file having run first on a fresh database.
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
afterAll(async () => {
  await setSwitch(false);
  await setClock(null);
  await pool.end();
});

type Started = TestUser & { subId: string; key: string; anchor: string; end: string; pi: string };

const observe = (
  s: { orgId: string; subId: string; anchor: string },
  key: string,
  start: string,
  end: string,
  schedule: string | null,
  extra: { anchor?: string; status?: string; cancel?: boolean; event?: string; price?: string } = {},
) =>
  svc<Record<string, unknown>>('observe_subscription', [
    s.orgId,
    s.subId,
    extra.price ?? PRICE[key],
    key,
    extra.status ?? 'active',
    extra.anchor ?? s.anchor,
    start,
    end,
    extra.cancel ?? false,
    null,
    'webhook',
    extra.event ?? `evt_${randomUUID()}`,
    schedule,
  ]);

/** A subscription first seen through observe_subscription and paid for its first period. */
async function started(key: string, anchor = '2027-03-17T10:00:00.000Z'): Promise<Started> {
  await setClock(hour(anchor));
  const u = await createUser();
  const subId = `sub_${randomUUID().replace(/-/g, '')}`;
  const end = addMonths(anchor, key === 'plan_annual' ? 12 : 1);
  const s = { ...u, subId, key, anchor, end, pi: `pi_${randomUUID().replace(/-/g, '')}` };
  await observe(s, key, anchor, end, null);
  await svc('record_invoice_paid', [
    u.orgId,
    subId,
    `in_${randomUUID()}`,
    anchor,
    end,
    paymentJson(AMOUNT[key], { payment_intent: s.pi }),
  ]);
  return s;
}

const live = (s: Started, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    subscription_id: s.subId,
    status: 'active',
    price: PRICE[s.key],
    anchor: s.anchor,
    current_period_end: s.end,
    cancel_at: null,
    cancel_at_period_end: false,
    schedule: null,
    ...over,
  });

const begin = (
  s: Started,
  target: string,
  over: Record<string, unknown> = {},
  actor = s.userId,
  legacy: string | null = null,
) => svc<Record<string, unknown>>('begin_plan_change', [s.orgId, actor, target, legacy, randomUUID(), live(s, over)]);

const schedId = () => `sub_sched_${randomUUID().replace(/-/g, '')}`;

/** Request, persist the schedule and confirm: an open request owning schedule `sched`. */
async function openRequest(s: Started, target: string, legacy: string | null = null) {
  await setSwitch(true);
  const r = await begin(s, target, {}, s.userId, legacy);
  const sched = schedId();
  await svc('record_plan_change_schedule', [r.request_id, sched]);
  const c = await svc<Record<string, unknown>>('confirm_plan_change', [r.request_id, sched]);
  expect(c.status).toBe('open');
  return { id: r.request_id as string, sched };
}

const request = (id: string) =>
  one<
    Record<string, unknown> & { status: string; schedule_owned_from: Date | null; schedule_owned_until: Date | null }
  >(`select * from public.plan_change_requests where id = $1`, [id]);
const storedTerms = (subId: string) =>
  one<{ key: string; interval: string; credits_per_period: number }>(
    `select p.key, s.interval::text, s.credits_per_period from public.subscriptions s
       join public.credit_products p on p.id = s.credit_product_id where s.stripe_subscription_id = $1`,
    [subId],
  );
const termsRows = (subId: string) =>
  sql<{ key: string; source: string; effective_from: Date; request_id: string | null }>(
    `select p.key, t.source, t.effective_from, t.request_id from public.subscription_terms t
       join public.subscriptions s on s.id = t.subscription_id
       join public.credit_products p on p.id = t.credit_product_id
      where s.stripe_subscription_id = $1 order by t.effective_from`,
    [subId],
  );
const changeCount = async (subId: string) =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from public.subscription_changes where stripe_subscription_id = $1`,
      [subId],
    )
  ).n;
const releaseJob = (id: string) =>
  sql(`select kind, payload from public.jobs where idempotency_key = $1`, [`schedule_release:${id}`]);

/** Accept at the boundary: Stripe reports the target price for the next period. */
const acceptAt = (s: Started, target: string, sched: string | null, extra = {}) =>
  observe(s, target, s.end, addMonths(s.end, 1), sched, extra);

// ---------------------------------------------------------------------------
describe('switch plan_changes (M-3, T-24 database part)', () => {
  it('exists off after migration 3800 and gates customer initiation only', async () => {
    expect(await one(`select enabled from app.feature_flags where key = 'plan_changes'`)).toEqual({ enabled: false });
    expect(await svc('plan_changes_enabled', [])).toBe(false);
    const s = await started('plan_starter');
    expect(await errorOf(begin(s, 'plan_business'))).toMatch(/^FEATURE_DISABLED/);
    expect(await errorOf(begin(s, 'plan_business', {}, randomUUID()))).toMatch(/^FEATURE_DISABLED/);
    expect(
      await one(`select count(*)::int as n from public.plan_change_requests where organisation_id = $1`, [s.orgId]),
    ).toEqual({ n: 0 });

    // A request created while on: off blocks confirm and customer withdrawal, never lifecycle paths.
    await setSwitch(true);
    const r = await begin(s, 'plan_business');
    const sched = schedId();
    await svc('record_plan_change_schedule', [r.request_id, sched]);
    await setSwitch(false);
    expect(await errorOf(svc('confirm_plan_change', [r.request_id, sched]))).toMatch(/^FEATURE_DISABLED/);
    expect((await request(r.request_id as string)).status).toBe('pending');
    expect((await svc<Record<string, unknown>>('fail_plan_change', [r.request_id, 'feature_disabled'])).status).toBe(
      'failed',
    );
    expect((await svc<Record<string, unknown>>('mark_plan_change_released', [r.request_id, null])).released).toBe(true);

    const o = await openRequest(s, 'plan_basic');
    await setSwitch(false);
    expect(await errorOf(svc('withdraw_plan_change', [o.id, 'customer', s.userId, null]))).toMatch(/^FEATURE_DISABLED/);
    // Acceptance with the switch off.
    await setClock(hour(s.end));
    const acc = await acceptAt(s, 'plan_basic', o.sched);
    expect(acc.status).toBe('synced');
    expect((await request(o.id)).status).toBe('applied');
  });
});

describe('begin_plan_change refusals (T-21, §7.1)', () => {
  it('refuses with the specified codes', async () => {
    await setSwitch(true);
    const s = await started('plan_starter');
    expect(await errorOf(begin(s, 'plan_starter'))).toMatch(/^SAME_PLAN/);
    expect(await errorOf(begin(s, 'plan_monthly'))).toMatch(/^PRODUCT_UNAVAILABLE/);
    expect(await errorOf(begin(s, 'plan_annual'))).toMatch(/^PRODUCT_UNAVAILABLE/);
    expect(await errorOf(begin(s, 'credits_5'))).toMatch(/^PRODUCT_UNAVAILABLE/);
    expect(await errorOf(begin(s, 'plan_business', { cancel_at: '2027-04-17T10:00:00Z' }))).toMatch(
      /^CANCELLATION_SCHEDULED/,
    );
    expect(await errorOf(begin(s, 'plan_business', { cancel_at_period_end: true }))).toMatch(/^CANCELLATION_SCHEDULED/);
    expect(await errorOf(begin(s, 'plan_business', { status: 'past_due' }))).toMatch(/^NOT_ACTIVE/);
    expect(await errorOf(begin(s, 'plan_business', { price: PRICE.plan_basic }))).toMatch(/^RECONCILING/);
    expect(await errorOf(begin(s, 'plan_business', { anchor: '2027-03-18T10:00:00Z' }))).toMatch(/^RECONCILING/);
    expect(await errorOf(begin(s, 'plan_business', { current_period_end: '2027-04-18T10:00:00Z' }))).toMatch(
      /^RECONCILING/,
    );
    expect(await errorOf(begin(s, 'plan_business', { schedule: schedId() }))).toMatch(/^PROCESSING/);

    // Roles and organisations.
    const viewer = await createUser();
    await addMember(s.orgId, viewer.userId, 'viewer');
    const editor = await createUser();
    await addMember(s.orgId, editor.userId, 'editor');
    const other = await createUser();
    for (const actor of [viewer.userId, editor.userId, other.userId]) {
      expect(await errorOf(begin(s, 'plan_business', {}, actor))).toMatch(/^FORBIDDEN/);
    }
    const admin = await createUser();
    await addMember(s.orgId, admin.userId, 'admin');
    const ok = await begin(s, 'plan_business', {}, admin.userId);
    expect(ok.status).toBe('pending');
    // Another pending request.
    expect(await errorOf(begin(s, 'plan_basic'))).toMatch(/^PROCESSING/);
    // The same idempotency key returns the same row; another organisation's key is refused.
    const key = randomUUID();
    const s2 = await started('plan_starter');
    const a = await svc<Record<string, unknown>>('begin_plan_change', [
      s2.orgId,
      s2.userId,
      'plan_basic',
      null,
      key,
      live(s2),
    ]);
    const b = await svc<Record<string, unknown>>('begin_plan_change', [
      s2.orgId,
      s2.userId,
      'plan_basic',
      null,
      key,
      live(s2),
    ]);
    expect(b.request_id).toBe(a.request_id);
    expect(b.duplicate).toBe(true);
    expect(await errorOf(svc('begin_plan_change', [s.orgId, s.userId, 'plan_basic', null, key, live(s)]))).toMatch(
      /^FORBIDDEN/,
    );
  });

  it('refuses after the cutoff, with a pending 7.4a change, without a subscription, and a legacy move without confirmation', async () => {
    await setSwitch(true);
    const s = await started('plan_starter');
    await setClock(hour(s.end, -1));
    expect(await errorOf(begin(s, 'plan_business'))).toMatch(/^CUTOFF_PASSED/);
    await setClock(hour(s.end, -2));
    expect((await begin(s, 'plan_business')).status).toBe('pending');

    const c = await started('plan_starter');
    await observe(c, 'plan_starter', c.anchor, c.end, null, { anchor: '2027-03-20T10:00:00.000Z' });
    expect(await changeCount(c.subId)).toBe(1);
    expect(await errorOf(begin(c, 'plan_business'))).toMatch(/^CHANGE_PENDING/);

    const none = await createUser();
    expect(
      await errorOf(svc('begin_plan_change', [none.orgId, none.userId, 'plan_basic', null, randomUUID(), live(c)])),
    ).toMatch(/^NOT_ACTIVE/);

    const legacy = await started('plan_monthly');
    expect(await errorOf(begin(legacy, 'plan_starter'))).toMatch(/^LEGACY_CONFIRMATION_REQUIRED/);
    const ok = await begin(legacy, 'plan_starter', {}, legacy.userId, 'p10-draft-1');
    expect(ok.status).toBe('pending');
    expect((await request(ok.request_id as string)).legacy_confirmation_version).toBe('p10-draft-1');
  });
});

describe('request lifecycle and schedule ownership (§6.1, §6.4, T-19 database part)', () => {
  it('creating request: owns its schedule from record_plan_change_schedule; replacement transfers ownership on confirm', async () => {
    const s = await started('plan_starter');
    const r1 = await openRequest(s, 'plan_business');
    let a = await request(r1.id);
    expect(a.schedule_owned_from).not.toBeNull();
    expect(a.schedule_owned_until).toBeNull();
    expect(await errorOf(svc('record_plan_change_schedule', [r1.id, schedId()]))).toMatch(/^SCHEDULE_MISMATCH/);
    expect((await svc<Record<string, unknown>>('record_plan_change_schedule', [r1.id, r1.sched])).duplicate).toBe(true);

    // Replacement: carries S from insertion, owns nothing while pending.
    const r2 = await begin(s, 'plan_basic', { schedule: r1.sched });
    expect(r2).toMatchObject({ mode: 'replace', schedule_id: r1.sched, supersedes_request_id: r1.id, owner: false });
    expect(await errorOf(svc('record_plan_change_schedule', [r2.request_id, r1.sched]))).toMatch(/^FORBIDDEN/);
    expect(await errorOf(svc('confirm_plan_change', [r2.request_id, schedId()]))).toMatch(/^SCHEDULE_MISMATCH/);
    // Customer withdrawal of the owner is refused while its replacement is pending.
    expect(await errorOf(svc('withdraw_plan_change', [r1.id, 'customer', s.userId, null]))).toMatch(/^PROCESSING/);
    const c2 = await svc<Record<string, unknown>>('confirm_plan_change', [r2.request_id, r1.sched]);
    expect(c2).toMatchObject({ status: 'open', owner: true });
    a = await request(r1.id);
    const b = await request(r2.request_id as string);
    expect(a.status).toBe('superseded');
    expect(a.schedule_owned_until).toEqual(b.schedule_owned_from);

    // Replace again: chain of three, one current owner, contiguous intervals.
    const r3 = await begin(s, 'plan_professional', { schedule: r1.sched });
    await svc('confirm_plan_change', [r3.request_id, r1.sched]);
    const chain = await sql<{ id: string; status: string; f: Date | null; u: Date | null }>(
      `select id, status, schedule_owned_from as f, schedule_owned_until as u from public.plan_change_requests
        where stripe_schedule_id = $1 order by requested_at, schedule_owned_from`,
      [r1.sched],
    );
    expect(chain.map((x) => x.status)).toEqual(['superseded', 'superseded', 'open']);
    expect(chain.filter((x) => x.f && !x.u)).toHaveLength(1);
    expect(chain[0].u).toEqual(chain[1].f);
    expect(chain[1].u).toEqual(chain[2].f);

    // A superseded request: release is a no-op that never touches the successor.
    const noop = await svc<Record<string, unknown>>('mark_plan_change_released', [r1.id, 'evt_x']);
    expect(noop.noop).toBe(true);
    expect((await request(r3.request_id as string)).schedule_owned_until).toBeNull();
    // And a superseded request cannot be withdrawn, accepted or regain ownership.
    expect(
      (await svc<Record<string, unknown>>('withdraw_plan_change', [r1.id, 'schedule_released', null, null])).outcome,
    ).toBe('already_closed');
    expect(
      await errorOf(
        pool.query(`update public.plan_change_requests set schedule_owned_until = null where id = $1`, [r1.id]),
      ),
    ).toMatch(/PLAN_CHANGE_IMMUTABLE/);
  });

  it('a replacement whose predecessor was withdrawn meanwhile fails at confirm and leaves the predecessor untouched', async () => {
    const s = await started('plan_starter');
    const r1 = await openRequest(s, 'plan_business');
    const r2 = await begin(s, 'plan_basic', { schedule: r1.sched });
    await svc('withdraw_plan_change', [r1.id, 'schedule_released', null, 'evt_rel']);
    const c = await svc<Record<string, unknown>>('confirm_plan_change', [r2.request_id, r1.sched]);
    expect(c).toMatchObject({ status: 'failed', status_reason: 'not_applied_by_stripe', owner: false });
    const a = await request(r1.id);
    expect(a.status).toBe('withdrawn');
    expect(a.schedule_owned_until).toBeNull(); // still the owner until the release is confirmed
    // New requests stay refused until the release is confirmed (§4.6 item 4).
    expect(await errorOf(begin(s, 'plan_professional'))).toMatch(/^PROCESSING/);
    await svc('mark_plan_change_released', [r1.id, 'evt_rel']);
    expect((await begin(s, 'plan_professional')).status).toBe('pending');
  });

  it('the guard: immutable fields, set-once fields, §7.1 edges, terminal states, no delete or truncate', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const upd = (set: string) =>
      errorOf(pool.query(`update public.plan_change_requests set ${set} where id = $1`, [o.id]));
    expect(await upd(`to_credits = 99`)).toMatch(/PLAN_CHANGE_IMMUTABLE/);
    expect(
      await upd(`effective_at = effective_at + interval '1 day', cutoff_at = cutoff_at + interval '1 day'`),
    ).toMatch(/PLAN_CHANGE_IMMUTABLE/);
    expect(await upd(`stripe_schedule_id = 'sub_sched_other'`)).toMatch(/PLAN_CHANGE_IMMUTABLE/);
    expect(await upd(`status = 'pending'`)).toMatch(/PLAN_CHANGE_TRANSITION/);
    expect(await upd(`status = 'closed'`)).toMatch(/PLAN_CHANGE_TRANSITION/);
    expect(await upd(`status_reason = 'x'`)).toMatch(/PLAN_CHANGE_IMMUTABLE/);
    await svc('withdraw_plan_change', [o.id, 'refund', null, null]);
    expect(await upd(`status = 'open'`)).toMatch(/PLAN_CHANGE_TRANSITION/);
    expect(await errorOf(pool.query(`delete from public.plan_change_requests where id = $1`, [o.id]))).toMatch(
      /immutable|not allowed|append-only|reject/i,
    );
    expect(await errorOf(pool.query(`truncate public.plan_change_requests`))).toBeTruthy();
    expect(await errorOf(pool.query(`update public.subscription_terms set credits_per_period = 1`))).toBeTruthy();
    expect(await errorOf(pool.query(`truncate public.subscription_terms`))).toBeTruthy();
  });

  it('the partial unique indexes allow one owner per schedule and per subscription, and one creator per schedule', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const s2 = await started('plan_starter');
    await setSwitch(true);
    const r = await begin(s2, 'plan_basic');
    // Recording another subscription's schedule is refused before the creator index.
    expect(await errorOf(svc('record_plan_change_schedule', [r.request_id, o.sched]))).toMatch(/^SCHEDULE_MISMATCH/);
    expect(
      await errorOf(
        pool.query(
          `update public.plan_change_requests set stripe_schedule_id = $2, schedule_owned_from = now() where id = $1`,
          [r.request_id, o.sched],
        ),
      ),
    ).toMatch(/duplicate key|unique/);
  });
});

describe('acceptance inside observe_subscription (A1, A2, H-1)', () => {
  it('T-3 / T-1 database part: accepted; stored, returned and history terms equal the target; idempotent; no 7.4a change', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    const res = await acceptAt(s, 'plan_business', o.sched);
    expect(res).toMatchObject({ status: 'synced', pending: false });
    expect((res.terms as Record<string, unknown>).product_key).toBe('plan_business');
    expect((res.terms as Record<string, unknown>).credits_per_period).toBe(40);
    expect(await storedTerms(s.subId)).toEqual({ key: 'plan_business', interval: 'month', credits_per_period: 40 });
    const rows = await termsRows(s.subId);
    expect(rows.map((r) => [r.key, r.source])).toEqual([
      ['plan_starter', 'initial'],
      ['plan_business', 'plan_change'],
    ]);
    expect(rows[1].effective_from.toISOString()).toBe(s.end);
    expect(rows[1].request_id).toBe(o.id);
    const req = await request(o.id);
    expect(req.status).toBe('applied');
    expect(req.applied_source).toBe('webhook');
    expect(await releaseJob(o.id)).toEqual([{ kind: 'billing_schedule_release', payload: { request_id: o.id } }]);
    expect(await changeCount(s.subId)).toBe(0);
    // Period, status follow Stripe through the synced path.
    expect(
      await one(`select current_period_start from public.subscriptions where stripe_subscription_id = $1`, [s.subId]),
    ).toEqual({
      current_period_start: new Date(s.end),
    });
    // A second observation (the invoice's) changes nothing and returns the target.
    const again = await acceptAt(s, 'plan_business', null);
    expect((again.terms as Record<string, unknown>).product_key).toBe('plan_business');
    expect(await termsRows(s.subId)).toHaveLength(2);
    expect(await storedTerms(s.subId)).toEqual({ key: 'plan_business', interval: 'month', credits_per_period: 40 });
    // No credit at acceptance: the new period is granted once, by the paid regular invoice.
    expect((await balance(s.orgId)).allowance_available).toBe(0);
    await svc('record_invoice_paid', [
      s.orgId,
      s.subId,
      `in_${randomUUID()}`,
      s.end,
      addMonths(s.end, 1),
      paymentJson(1400),
      'plan_business',
    ]);
    expect((await balance(s.orgId)).allowance_available).toBe(40);
    expect(
      await one(
        `select p.key from public.payments v join public.credit_products p on p.id = v.credit_product_id
          where v.subscription_id = (select id from public.subscriptions where stripe_subscription_id = $1)
          order by v.period_start desc limit 1`,
        [s.subId],
      ),
    ).toEqual({ key: 'plan_business' });
  });

  it('T-2b database part: target price before the period advances is in_transition and writes nothing', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const before = await one(`select * from public.subscriptions where stripe_subscription_id = $1`, [s.subId]);
    const auditBefore = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where organisation_id = $1`,
      [s.orgId],
    );
    const res = await observe(s, 'plan_business', s.anchor, s.end, o.sched, { cancel: true });
    expect(res).toMatchObject({ status: 'in_transition', held: true });
    expect((res.terms as Record<string, unknown>).product_key).toBe('plan_starter');
    expect(await one(`select * from public.subscriptions where stripe_subscription_id = $1`, [s.subId])).toEqual(
      before,
    );
    expect(await one(`select count(*)::int as n from public.audit_logs where organisation_id = $1`, [s.orgId])).toEqual(
      auditBefore,
    );
    expect((await request(o.id)).status).toBe('open');
    expect(await changeCount(s.subId)).toBe(0);
  });

  it('T-4/T-5/T-6 database part: wrong schedule, wrong price or a changed anchor fall back to the 7.4a hold', async () => {
    for (const [label, sched, target, extra] of [
      ['schedule', 'wrong', 'plan_business', {}],
      ['price', 'ours', 'plan_professional', {}],
      ['anchor', 'ours', 'plan_business', { anchor: '2027-03-18T10:00:00.000Z' }],
      ['no schedule', null, 'plan_business', {}],
    ] as const) {
      const s = await started('plan_starter');
      const o = await openRequest(s, 'plan_business');
      await setClock(hour(s.end));
      const res = await acceptAt(s, target, sched === 'ours' ? o.sched : sched === 'wrong' ? schedId() : null, extra);
      expect(res.status, label).toBe('held');
      expect((res.terms as Record<string, unknown>).product_key, label).toBe('plan_starter');
      expect((await request(o.id)).status, label).toBe('open');
      expect(await changeCount(s.subId), label).toBeGreaterThan(0);
      expect(await storedTerms(s.subId), label).toEqual({
        key: 'plan_starter',
        interval: 'month',
        credits_per_period: 5,
      });
      expect(await termsRows(s.subId), label).toHaveLength(1);
      expect(
        await one<{ n: number }>(
          `select count(*)::int as n from public.audit_logs where action = 'billing.plan_change_mismatch' and target_id = $1`,
          [o.id],
        ),
        label,
      ).toEqual({ n: 1 });
    }
  });

  it('T-23 database part: upgrade, downgrade and legacy annual -> monthly return the target and never revert', async () => {
    for (const [from, to, fields] of [
      ['plan_starter', 'plan_business', ['credits_per_period', 'product']],
      ['plan_business', 'plan_starter', ['credits_per_period', 'product']],
      ['plan_annual', 'plan_starter', ['interval', 'product']],
      ['plan_monthly', 'plan_professional', ['credits_per_period', 'product']],
    ] as const) {
      const s = await started(from);
      const legacy = from === 'plan_annual' || from === 'plan_monthly' ? 'p10-draft-1' : null;
      const o = await openRequest(s, to, legacy);
      expect((await request(o.id)).expected_fields, from).toEqual(fields);
      await setClock(hour(s.end));
      const res = await acceptAt(s, to, o.sched);
      expect((res.terms as Record<string, unknown>).product_key, from).toBe(to);
      expect((res.terms as Record<string, unknown>).interval, from).toBe('month');
      expect(await storedTerms(s.subId), from).toEqual({ key: to, interval: 'month', credits_per_period: CREDITS[to] });
      expect(await changeCount(s.subId), from).toBe(0);
    }
  });

  it('T-23 fault: a re-read that differs from the request raises PL003 and rolls back acceptance, terms row and request', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    const c = await pool.connect();
    let err = '';
    try {
      await c.query('begin');
      // Test-only fault inside this transaction: the subscription update keeps the old credits.
      await c.query(`create function pg_temp.keep_credits() returns trigger language plpgsql as $$
        begin new.credits_per_period := old.credits_per_period; return new; end $$`);
      await c.query(`create trigger t74b_fault before update on public.subscriptions for each row
        execute function pg_temp.keep_credits()`);
      await c
        .query(
          `select public.observe_subscription($1, $2, $3, 'plan_business', 'active', $4, $5, $6, false, null, 'webhook', 'evt_fault', $7)`,
          [s.orgId, s.subId, PRICE.plan_business, s.anchor, s.end, addMonths(s.end, 1), o.sched],
        )
        .catch((e: Error & { code?: string }) => {
          err = `${e.code} ${e.message}`;
        });
    } finally {
      await c.query('rollback');
      c.release();
    }
    expect(err).toMatch(/^PL003 PLAN_CHANGE_ACCEPTANCE_DRIFT/);
    expect((await request(o.id)).status).toBe('open');
    expect(await termsRows(s.subId)).toHaveLength(1);
    expect(await storedTerms(s.subId)).toEqual({ key: 'plan_starter', interval: 'month', credits_per_period: 5 });
    expect(await releaseJob(o.id)).toEqual([]);
  });

  it('T-11 database part: ten concurrent observations at the boundary accept once', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    const res = await Promise.all(Array.from({ length: 10 }, () => acceptAt(s, 'plan_business', o.sched)));
    expect(res.every((r) => (r.terms as Record<string, unknown>).product_key === 'plan_business')).toBe(true);
    expect(await termsRows(s.subId)).toHaveLength(2);
    expect(
      await one(
        `select count(*)::int as n from public.audit_logs where action = 'billing.plan_change_applied' and target_id = $1`,
        [o.id],
      ),
    ).toEqual({ n: 1 });
    expect(await releaseJob(o.id)).toHaveLength(1);
  });
});

describe('terms by period (A3, §9)', () => {
  it('old periods read the old terms and new periods the new terms; the invoice functions record the period product', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    await acceptAt(s, 'plan_business', o.sched);
    const t = (p: string) => svc<Record<string, unknown>>('subscription_terms_for_invoice', [s.orgId, s.subId, p]);
    expect(await t(s.anchor)).toMatchObject({ product_key: 'plan_starter', amount_minor: 500, credits_per_period: 5 });
    expect(await t(min(s.end, -1))).toMatchObject({ product_key: 'plan_starter' });
    expect(await t(s.end)).toMatchObject({ product_key: 'plan_business', amount_minor: 1400, source: 'plan_change' });
    expect(await t('2020-01-01T00:00:00Z')).toMatchObject({ product_key: 'plan_starter', source: 'initial' });
    expect(await svc('subscription_terms_for_invoice', [s.orgId, 'sub_unknown', s.end])).toBeNull();
    const other = await createUser();
    expect(await errorOf(svc('subscription_terms_for_invoice', [other.orgId, s.subId, s.end]))).toMatch(/^FORBIDDEN/);

    // T-7 database part: a delayed old-period invoice records the old product and never shortens paid_through.
    const paid = await one<{ p: Date }>(
      `select paid_through as p from public.subscriptions where stripe_subscription_id = $1`,
      [s.subId],
    );
    const inv = `in_${randomUUID()}`;
    await svc('record_invoice_paid', [s.orgId, s.subId, inv, s.anchor, s.end, paymentJson(500), 'plan_starter']);
    expect(
      await one(
        `select p.key from public.payments v join public.credit_products p on p.id = v.credit_product_id where v.stripe_invoice_id = $1`,
        [inv],
      ),
    ).toEqual({ key: 'plan_starter' });
    expect(
      await one(`select paid_through as p from public.subscriptions where stripe_subscription_id = $1`, [s.subId]),
    ).toEqual(paid);
    const failed = `in_${randomUUID()}`;
    await svc('record_payment_failed', [s.orgId, s.subId, failed, paymentJson(1400), 'plan_business']);
    expect(
      await one(
        `select p.key, v.status::text from public.payments v join public.credit_products p on p.id = v.credit_product_id where v.stripe_invoice_id = $1`,
        [failed],
      ),
    ).toEqual({ key: 'plan_business', status: 'failed' });
    expect(
      await errorOf(
        svc('record_invoice_paid', [
          s.orgId,
          s.subId,
          `in_${randomUUID()}`,
          s.end,
          addMonths(s.end, 1),
          paymentJson(1400),
          'nope',
        ]),
      ),
    ).toMatch(/^UNKNOWN_PRODUCT/);
  });
});

describe('P12 hooks: refund and lost dispute (T-16, T-16b database part)', () => {
  it('a full refund of the current period withdraws the open request credit-free and enqueues the release', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const before = await balance(s.orgId);
    expect(before.allowance_available).toBe(5);
    // Partial refund: untouched.
    await svc('record_charge_refund', [s.pi, null, 100, 'partial']);
    expect((await request(o.id)).status).toBe('open');
    await svc('record_charge_refund', [s.pi, null, 500, 'full']);
    const r = await request(o.id);
    expect(r).toMatchObject({ status: 'withdrawn', status_reason: 'refund' });
    expect(await releaseJob(o.id)).toHaveLength(1);
    // D6 credit effect is the existing one: the period's allowance is voided.
    expect((await balance(s.orgId)).allowance_available).toBe(0);
  });

  it('a lost dispute withdraws; a won dispute and an older period leave the request untouched', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await svc('record_dispute', [s.pi, null, 'dp_1', 'needs_response']);
    expect((await request(o.id)).status).toBe('open');
    await svc('record_dispute', [s.pi, null, 'dp_1', 'won']);
    expect((await request(o.id)).status).toBe('open');

    const t = await started('plan_starter');
    const o2 = await openRequest(t, 'plan_business');
    await svc('record_dispute', [t.pi, null, 'dp_2', 'lost']);
    expect(await request(o2.id)).toMatchObject({ status: 'withdrawn', status_reason: 'dispute_lost' });
    expect(await releaseJob(o2.id)).toHaveLength(1);

    // Older period: renew to period 2 then refund period 1.
    const u = await started('plan_starter');
    const next = addMonths(u.end, 1);
    await setClock(hour(u.end));
    await observe(u, 'plan_starter', u.end, next, null);
    await svc('record_invoice_paid', [u.orgId, u.subId, `in_${randomUUID()}`, u.end, next, paymentJson(500)]);
    const o3 = await openRequest({ ...u, anchor: u.anchor, end: next }, 'plan_business');
    await svc('record_charge_refund', [u.pi, null, 500, 'old']);
    expect((await request(o3.id)).status).toBe('open');
  });
});

describe('withdrawal, release confirmation, sweep and staff (§4.6, §7.1, T-15 database part)', () => {
  it('customer withdrawal before the cutoff, refused after; release unblocks new requests', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const viewer = await createUser();
    await addMember(s.orgId, viewer.userId, 'viewer');
    expect(await errorOf(svc('withdraw_plan_change', [o.id, 'customer', viewer.userId, null]))).toMatch(/^FORBIDDEN/);
    expect(await errorOf(svc('withdraw_plan_change', [o.id, 'customer', null, null]))).toMatch(/^INVALID_INPUT/);
    expect(await errorOf(svc('mark_plan_change_released', [o.id, null]))).toMatch(/^REQUEST_ACTIVE/);
    await setClock(hour(s.end, -1));
    expect(await errorOf(svc('withdraw_plan_change', [o.id, 'customer', s.userId, null]))).toMatch(/^CUTOFF_PASSED/);
    await setClock(hour(s.end, -3));
    const w = await svc<Record<string, unknown>>('withdraw_plan_change', [o.id, 'customer', s.userId, null]);
    expect(w).toMatchObject({ status: 'withdrawn', outcome: 'withdrawn', owner: true });
    expect(
      (await svc<Record<string, unknown>>('withdraw_plan_change', [o.id, 'customer', s.userId, null])).outcome,
    ).toBe('already_closed');
    expect(await errorOf(begin(s, 'plan_basic', { schedule: o.sched }))).toMatch(/^PROCESSING/);
    expect(await errorOf(begin(s, 'plan_basic'))).toMatch(/^PROCESSING/);
    await svc('mark_plan_change_released', [o.id, 'evt_rel']);
    expect((await svc<Record<string, unknown>>('mark_plan_change_released', [o.id, 'evt_rel'])).duplicate).toBe(true);
    expect((await begin(s, 'plan_basic')).mode).toBe('create');
  });

  it('applied with release unconfirmed blocks new requests; confirmation never changes terms, payments, allowances or ledger', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    await setClock(hour(s.end));
    await acceptAt(s, 'plan_business', o.sched);
    await svc('record_invoice_paid', [
      s.orgId,
      s.subId,
      `in_${randomUUID()}`,
      s.end,
      addMonths(s.end, 1),
      paymentJson(1400),
      'plan_business',
    ]);
    await setSwitch(true);
    const liveNow = { price: PRICE.plan_business, current_period_end: addMonths(s.end, 1), schedule: o.sched };
    expect(await errorOf(begin(s, 'plan_basic', liveNow))).toMatch(/^PROCESSING/);
    expect(await errorOf(begin(s, 'plan_basic', { ...liveNow, schedule: null }))).toMatch(/^PROCESSING/);
    const snap = async () => ({
      terms: await termsRows(s.subId),
      stored: await storedTerms(s.subId),
      payments: await sql(
        `select id, status::text, credits_granted from public.payments where organisation_id = $1 order by id`,
        [s.orgId],
      ),
      allowances: await sql(
        `select period_index, granted, consumed, expired, status::text from public.subscription_allowances where organisation_id = $1 order by period_index`,
        [s.orgId],
      ),
      ledger: await one(`select count(*)::int as n from public.credit_transactions where organisation_id = $1`, [
        s.orgId,
      ]),
    });
    const before = await snap();
    const m = await svc<Record<string, unknown>>('mark_plan_change_released', [o.id, 'evt_done']);
    expect(m).toMatchObject({ status: 'applied', released: true, owner: false });
    expect(await snap()).toEqual(before);
    expect((await begin(s, 'plan_basic', { ...liveNow, schedule: null })).status).toBe('pending');
  });

  it('T-26 database part: the sweep stalls once with one review; staff close it after the 7.4a change is resolved', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const early = await svc<Record<string, unknown>>('sweep_plan_changes', [hour(s.end, 23)]);
    expect((early.open as { request_id: string }[]).some((x) => x.request_id === o.id)).toBe(true);
    expect((await request(o.id)).status).toBe('open');
    const [a, b] = await Promise.all([
      svc<Record<string, unknown>>('sweep_plan_changes', [hour(s.end, 25)]),
      svc<Record<string, unknown>>('sweep_plan_changes', [hour(s.end, 25)]),
    ]);
    expect((a.stalled as number) + (b.stalled as number)).toBeGreaterThanOrEqual(1);
    expect(await request(o.id)).toMatchObject({ status: 'stalled', status_reason: 'not_applied_by_stripe' });
    expect(
      await one(
        `select count(*)::int as n from public.audit_logs where action = 'billing.review_required' and target_id = $1`,
        [`plan_change_requests:${o.id}`],
      ),
    ).toEqual({ n: 1 });
    await svc('sweep_plan_changes', [hour(s.end, 26)]);
    expect(
      await one(
        `select count(*)::int as n from public.audit_logs where action = 'billing.plan_change_stalled' and target_id = $1`,
        [o.id],
      ),
    ).toEqual({ n: 1 });
    // Stalled owner with an unconfirmed release is listed for the release check. The batch of 50
    // rotates every hour (no head-of-line blocking), so behind other unreleased rows of this test
    // database it is listed within a few hours.
    let listed = false;
    for (let h = 27; h < 27 + 168 && !listed; h++) {
      const later = await svc<Record<string, unknown>>('sweep_plan_changes', [hour(s.end, h)]);
      listed = (later.unreleased as string[]).includes(o.id);
    }
    expect(listed).toBe(true);

    const staff = await createUser();
    expect(await errorOf(adminImpl('resolve_stalled_plan_change', [o.id, staff.userId, 'checked in Stripe']))).toMatch(
      /^FORBIDDEN/,
    );
    await makePlatformAdmin(staff.userId);
    expect(await errorOf(adminImpl('resolve_stalled_plan_change', [o.id, staff.userId, '']))).toMatch(
      /^REASON_REQUIRED/,
    );
    expect(
      (
        await adminImpl<Record<string, unknown>>('resolve_stalled_plan_change', [
          o.id,
          staff.userId,
          'checked in Stripe',
        ])
      ).status,
    ).toBe('closed');
    expect(await errorOf(adminImpl('resolve_stalled_plan_change', [o.id, staff.userId, 'again']))).toMatch(
      /^NOT_STALLED/,
    );
  });
});

describe('security (T-20 database part, S-4, S-5, S-6)', () => {
  it('RLS: owners and admins read their own requests and terms; viewers, other organisations and anon read none', async () => {
    const s = await started('plan_starter');
    const o = await openRequest(s, 'plan_business');
    const viewer = await createUser();
    await addMember(s.orgId, viewer.userId, 'viewer');
    const other = await createUser();
    const count = (who: string, t: string) =>
      asUser(
        who,
        async (c) =>
          (await c.query(`select count(*)::int as n from public.${t} where organisation_id = $1`, [s.orgId])).rows[0].n,
      );
    expect(await count(s.userId, 'plan_change_requests')).toBe(1);
    expect(await count(s.userId, 'subscription_terms')).toBe(1);
    expect(await count(viewer.userId, 'plan_change_requests')).toBe(0);
    expect(await count(other.userId, 'subscription_terms')).toBe(0);
    expect(await asAnon((c) => errorOf(c.query(`select 1 from public.plan_change_requests`)))).toMatch(
      /permission denied/,
    );
    expect(
      await asUser(s.userId, (c) =>
        errorOf(c.query(`update public.plan_change_requests set status_reason = 'x' where id = $1`, [o.id])),
      ),
    ).toMatch(/permission denied/);
    expect(
      await asUser(s.userId, (c) =>
        errorOf(
          c.query(`select public.begin_plan_change($1, $2, 'plan_basic', null, gen_random_uuid(), '{}')`, [
            s.orgId,
            s.userId,
          ]),
        ),
      ),
    ).toMatch(/permission denied/);
    // Another organisation's request through the service functions.
    expect(await errorOf(svc('withdraw_plan_change', [o.id, 'customer', other.userId, null]))).toMatch(
      /^(FORBIDDEN|FEATURE_DISABLED)/,
    );
  });

  it('S-5 / S-6: one signature per changed function; EXECUTE only for service_role (ACL and effective privilege)', async () => {
    const want: Record<string, string> = {
      observe_subscription:
        'uuid, text, text, text, subscription_status, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean, timestamp with time zone, text, text, text',
      record_invoice_paid: 'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, text',
      record_invoice_non_standard:
        'uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, text, text, text',
      record_payment_failed: 'uuid, text, text, jsonb, text',
      record_charge_refund: 'text, text, integer, text',
      record_dispute: 'text, text, text, text',
      plan_changes_enabled: '',
      subscription_terms_for_invoice: 'uuid, text, timestamp with time zone',
      begin_plan_change: 'uuid, uuid, text, text, uuid, jsonb',
      record_plan_change_schedule: 'uuid, text',
      fail_plan_change: 'uuid, text',
      confirm_plan_change: 'uuid, text',
      withdraw_plan_change: 'uuid, text, uuid, text',
      mark_plan_change_released: 'uuid, text',
      audit_plan_change_schedule: 'uuid, text, text',
      plan_change_request_for_period: 'uuid',
      sweep_plan_changes: 'timestamp with time zone',
      // resolve_stalled_plan_change: moved to app.resolve_stalled_plan_change_impl by N10-1; checked below.
    };
    const rows = await sql<{
      proname: string;
      args: string;
      public_exec: boolean;
      anon: boolean;
      auth: boolean;
      service: boolean;
    }>(
      `select p.proname,
              coalesce((select string_agg(format_type(a.t, null), ', ' order by a.o)
                          from unnest(p.proargtypes::oid[]) with ordinality a(t, o)), '') as args,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                       where x.grantee = 0 and x.privilege_type = 'EXECUTE') as public_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              has_function_privilege('service_role', p.oid, 'EXECUTE') as service
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1)`,
      [Object.keys(want)],
    );
    expect(rows.map((r) => r.proname).sort()).toEqual(Object.keys(want).sort());
    for (const r of rows) {
      expect(r.args, r.proname).toBe(want[r.proname]);
      expect([r.public_exec, r.anon, r.auth, r.service], r.proname).toEqual([false, false, false, true]);
    }
    const priv = await sql<{ proname: string; public_exec: boolean; anon: boolean; auth: boolean; service: boolean }>(
      `select p.proname,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                       where x.grantee = 0 and x.privilege_type = 'EXECUTE') as public_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              has_function_privilege('service_role', p.oid, 'EXECUTE') as service
         from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname = any($1)`,
      [
        [
          'subscription_terms_at',
          'plan_change_lock',
          'plan_change_owner_audit',
          'plan_change_json',
          'try_accept_plan_change',
          'withdraw_plan_change_for_payment',
          'plan_change_requests_guard',
        ],
      ],
    );
    expect(priv).toHaveLength(7);
    for (const r of priv)
      expect([r.public_exec, r.anon, r.auth, r.service], r.proname).toEqual([false, false, false, false]);
    // N10-1 (migration 20261219003880): the staff resolution takes the administrator from the session.
    const n10 = await sql<{ fn: string; anon: boolean; auth: boolean; service: boolean }>(
      `select s as fn, has_function_privilege('anon', s::regprocedure, 'EXECUTE') as anon,
              has_function_privilege('authenticated', s::regprocedure, 'EXECUTE') as auth,
              has_function_privilege('service_role', s::regprocedure, 'EXECUTE') as service
         from unnest(array['public.resolve_stalled_plan_change(uuid, text)',
                           'app.resolve_stalled_plan_change_impl(uuid, uuid, text)']) s`,
    );
    expect(n10).toEqual([
      { fn: 'public.resolve_stalled_plan_change(uuid, text)', anon: false, auth: true, service: false },
      { fn: 'app.resolve_stalled_plan_change_impl(uuid, uuid, text)', anon: false, auth: false, service: false },
    ]);
  });

  it('S-3: for every subscription with a terms history, the stored terms equal its latest row', async () => {
    const bad = await sql(
      `select s.id from public.subscriptions s
         join lateral (select * from public.subscription_terms t where t.subscription_id = s.id
                        order by t.effective_from desc limit 1) t on true
        where (t.credit_product_id, t.interval, t.credits_per_period) is distinct from
              (s.credit_product_id, s.interval, s.credits_per_period)`,
    );
    expect(bad).toEqual([]);
  });
});
