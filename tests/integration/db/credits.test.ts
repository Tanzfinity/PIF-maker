/**
 * Credit engine: allowances, payment entitlements, purchases, refunds, cancellation,
 * reconciliation and ledger immutability (docs/billing/credit-engine.md §10a).
 */
import { beforeAll, afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  adminImpl,
  addMonths,
  balance,
  buyPack,
  createPifRecord,
  createUser,
  errorOf,
  makePlatformAdmin,
  one,
  payInvoice,
  paymentJson,
  pool,
  requestGen,
  runGeneration,
  setClock,
  sql,
  subscribe,
  svc,
  setGenerationEnabled,
} from './helpers';

afterEach(() => setClock(null));
// These suites exercise the generation mechanics, so they switch generation on for their run.
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const plus = (iso: string, ms: number) => new Date(new Date(iso).getTime() + ms).toISOString();
const HOUR = 3_600_000;

describe('monthly subscription allowance', () => {
  it('grants 5 credits per paid month, expires unused credits and never accumulates', async () => {
    const u = await createUser();
    const anchor = '2027-01-31T10:00:00Z';
    await setClock(plus(anchor, HOUR));
    const { subId } = await subscribe(u.orgId, 'plan_monthly', anchor);
    expect((await balance(u.orgId)).allowance_available).toBe(5);

    // Period 2 starts 2027-02-28 10:00 (month-end clamping). Not paid yet: no credits.
    const p2 = addMonths(anchor, 1);
    expect(p2).toBe('2027-02-28T10:00:00.000Z');
    await setClock(plus(p2, HOUR));
    expect((await balance(u.orgId)).allowance_available).toBe(0);
    const expiry = await sql(
      `select quantity from public.credit_transactions where organisation_id = $1 and type = 'subscription_expiry'`,
      [u.orgId],
    );
    expect(expiry).toEqual([{ quantity: -5 }]);

    // Renewal paid: 5 again (not 10).
    await payInvoice(u.orgId, subId, p2, addMonths(anchor, 2), 200);
    expect((await balance(u.orgId)).allowance_available).toBe(5);
    // Period 3 starts on 31 March again (anchored to the original day).
    expect(addMonths(anchor, 2)).toBe('2027-03-31T10:00:00.000Z');
  });

  it('never allocates twice under concurrent calls or duplicate invoice events', async () => {
    const u = await createUser();
    const anchor = '2027-05-10T00:00:00Z';
    await setClock(plus(anchor, HOUR));
    const { subId } = await subscribe(u.orgId, 'plan_monthly', anchor);
    await Promise.all(Array.from({ length: 20 }, () => svc('ensure_current_allowance', [u.orgId])));
    // The same invoice delivered three times (Stripe retries).
    const inv = 'in_dup_' + u.orgId;
    await Promise.all([1, 2, 3].map(() => payInvoice(u.orgId, subId, anchor, addMonths(anchor, 1), 200, inv)));
    const allocs = await sql(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'subscription_allocation'`,
      [u.orgId],
    );
    expect(allocs[0].n).toBe(1);
    expect((await balance(u.orgId)).allowance_available).toBe(5);
    const pays = await sql(`select count(*)::int as n from public.payments where stripe_invoice_id = $1`, [inv]);
    expect(pays[0].n).toBe(1);
  });

  it('grants nothing for a failed renewal payment', async () => {
    const u = await createUser();
    const anchor = '2027-06-01T00:00:00Z';
    await setClock(plus(anchor, HOUR));
    const { subId } = await subscribe(u.orgId, 'plan_monthly', anchor);
    await setClock(plus(addMonths(anchor, 1), HOUR));
    await svc('sync_subscription', [
      u.orgId,
      subId,
      'plan_monthly',
      'past_due',
      anchor,
      addMonths(anchor, 1),
      addMonths(anchor, 2),
      false,
      null,
    ]);
    await svc('record_payment_failed', [u.orgId, subId, 'in_failed_' + u.orgId, paymentJson(200)]);
    expect((await balance(u.orgId)).allowance_available).toBe(0);
    const p = await one(`select status from public.payments where stripe_invoice_id = $1`, ['in_failed_' + u.orgId]);
    expect(p.status).toBe('failed');
  });
});

describe('annual subscription allowance', () => {
  it('allocates 5 per month, 60 over 12 months, never 60 up front, and stops without renewal', async () => {
    const u = await createUser();
    const anchor = '2027-03-15T09:30:00Z';
    await setClock(plus(anchor, HOUR));
    await subscribe(u.orgId, 'plan_annual', anchor);
    expect((await balance(u.orgId)).allowance_available).toBe(5);
    for (let k = 1; k < 12; k++) {
      await setClock(plus(addMonths(anchor, k), HOUR));
      expect((await balance(u.orgId)).allowance_available).toBe(5);
    }
    const total = await one<{ n: number }>(
      `select sum(quantity)::int as n from public.credit_transactions where organisation_id = $1 and type = 'subscription_allocation'`,
      [u.orgId],
    );
    expect(total.n).toBe(60);
    // Month 13 without a renewal invoice: nothing more.
    await setClock(plus(addMonths(anchor, 12), HOUR));
    expect((await balance(u.orgId)).allowance_available).toBe(0);
    const total2 = await one<{ n: number }>(
      `select sum(quantity)::int as n from public.credit_transactions where organisation_id = $1 and type = 'subscription_allocation'`,
      [u.orgId],
    );
    expect(total2.n).toBe(60);
  });
});

describe('purchased credits', () => {
  it('free customers can buy packs, never receive an allowance, and can generate', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const b = await balance(u.orgId);
    expect(b).toEqual({ allowance_available: 0, purchased_available: 1, purchased_held: 0 });
    expect(
      (await sql(`select 1 from public.subscription_allowances where organisation_id = $1`, [u.orgId])).length,
    ).toBe(0);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c1', 'm1');
    expect(r.credit_source).toBe('purchased');
    await runGeneration(r.generation_job_id as string);
    expect(await balance(u.orgId)).toEqual({ allowance_available: 0, purchased_available: 0, purchased_held: 0 });
  });

  it('credits each paid checkout once, even when the webhook is delivered concurrently', async () => {
    const u = await createUser();
    const session = 'cs_dup_' + u.orgId;
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        svc('grant_purchased_credits', [u.orgId, 'credits_10', session, paymentJson(1290)]),
      ),
    );
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect((await balance(u.orgId)).purchased_available).toBe(10);
    const ledger = await sql(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'purchase_allocation'`,
      [u.orgId],
    );
    expect(ledger[0].n).toBe(1);
  });

  it('rejects unknown products and amounts that do not match the configured price', async () => {
    const u = await createUser();
    expect(
      await errorOf(svc('grant_purchased_credits', [u.orgId, 'credits_5', 'cs_x_' + u.orgId, paymentJson(100)])),
    ).toMatch(/AMOUNT_MISMATCH/);
    expect(
      await errorOf(svc('grant_purchased_credits', [u.orgId, 'credits_999', 'cs_y_' + u.orgId, paymentJson(100)])),
    ).toMatch(/UNKNOWN_PRODUCT/);
    expect(
      await errorOf(svc('grant_purchased_credits', [u.orgId, 'plan_monthly', 'cs_z_' + u.orgId, paymentJson(200)])),
    ).toMatch(/UNKNOWN_PRODUCT/);
    expect((await balance(u.orgId)).purchased_available).toBe(0);
  });

  it('are used only after the allowance, and survive cancellation and expiry', async () => {
    const u = await createUser();
    const anchor = '2027-08-01T00:00:00Z';
    await setClock(plus(anchor, HOUR));
    const { subId } = await subscribe(u.orgId, 'plan_monthly', anchor);
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    const r1 = await requestGen(u, recordId, 'v1', 'm1');
    expect(r1.credit_source).toBe('subscription');
    await runGeneration(r1.generation_job_id as string);
    expect(await balance(u.orgId)).toMatchObject({ allowance_available: 4, purchased_available: 5 });

    // Cancel at period end, then the period ends: allowance gone, purchased credits remain.
    await svc('sync_subscription', [
      u.orgId,
      subId,
      'plan_monthly',
      'active',
      anchor,
      anchor,
      addMonths(anchor, 1),
      true,
      null,
    ]);
    await setClock(plus(addMonths(anchor, 1), HOUR));
    await svc('sync_subscription', [
      u.orgId,
      subId,
      'plan_monthly',
      'canceled',
      anchor,
      anchor,
      addMonths(anchor, 1),
      true,
      addMonths(anchor, 1),
    ]);
    expect(await balance(u.orgId)).toMatchObject({ allowance_available: 0, purchased_available: 5 });
    const r2 = await requestGen(u, recordId, 'v2', 'm2');
    expect(r2.credit_source).toBe('purchased');
    await runGeneration(r2.generation_job_id as string);
    expect(await balance(u.orgId)).toMatchObject({ allowance_available: 0, purchased_available: 4 });
    // Earlier documents remain downloadable (rows still visible to the owner).
    const docs = await sql(
      `select count(*)::int as n from public.pif_documents where organisation_id = $1 and kind = 'generated_pif'`,
      [u.orgId],
    );
    expect(docs[0].n).toBe(2);
  });
});

describe('refunds', () => {
  it('removes only unused purchased credits, never goes negative, records the shortfall', async () => {
    const u = await createUser();
    const { payment_id } = await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    for (const n of [1, 2]) {
      const r = await requestGen(u, recordId, `c${n}`, `m${n}`);
      await runGeneration(r.generation_job_id as string);
    }
    expect((await balance(u.orgId)).purchased_available).toBe(3);
    const res = await svc<{ removed: number; shortfall: number }>('refund_purchase', [
      payment_id,
      5,
      645,
      'customer refund request',
      're_1_' + u.orgId,
    ]);
    expect(res).toMatchObject({ removed: 3, shortfall: 2 });
    expect((await balance(u.orgId)).purchased_available).toBe(0);
    const p = await one(
      `select status, credits_clawed_back, refund_shortfall, amount_refunded_minor from public.payments where id = $1`,
      [payment_id],
    );
    expect(p).toEqual({ status: 'refunded', credits_clawed_back: 3, refund_shortfall: 2, amount_refunded_minor: 645 });
    // Duplicate refund event: no further change.
    const dup = await svc<{ duplicate: boolean }>('refund_purchase', [
      payment_id,
      5,
      645,
      'customer refund request',
      're_1_' + u.orgId,
    ]);
    expect(dup.duplicate).toBe(true);
    const audit = await sql(
      `select 1 from public.audit_logs where organisation_id = $1 and action = 'credit.refund_shortfall'`,
      [u.orgId],
    );
    expect(audit.length).toBe(1);
  });

  it('partial refund of an unused pack', async () => {
    const u = await createUser();
    const { payment_id } = await buyPack(u.orgId, 'credits_10', 1290);
    const res = await svc<{ removed: number; shortfall: number }>('refund_purchase', [
      payment_id,
      4,
      516,
      'partial refund',
      're_p_' + u.orgId,
    ]);
    expect(res).toMatchObject({ removed: 4, shortfall: 0 });
    expect((await balance(u.orgId)).purchased_available).toBe(6);
    expect((await one(`select status from public.payments where id = $1`, [payment_id])).status).toBe(
      'partially_refunded',
    );
  });

  it('a refunded subscription invoice voids that period’s unused allowance only', async () => {
    const u = await createUser();
    const anchor = '2027-09-01T00:00:00Z';
    await setClock(plus(anchor, HOUR));
    await subscribe(u.orgId, 'plan_monthly', anchor);
    await buyPack(u.orgId, 'credits_1', 129);
    const pay = await one<{ id: string }>(
      `select id from public.payments where organisation_id = $1 and kind = 'subscription_invoice'`,
      [u.orgId],
    );
    const res = await svc<{ voided: number }>('void_allowance_for_refund', [
      pay.id,
      'refund within cooling-off period',
      'vr_' + u.orgId,
    ]);
    expect(res.voided).toBe(5);
    expect(await balance(u.orgId)).toMatchObject({ allowance_available: 0, purchased_available: 1 });
    // Later in the same period, nothing is re-allocated.
    await setClock(plus(anchor, 48 * HOUR));
    expect((await balance(u.orgId)).allowance_available).toBe(0);
  });
});

describe('administrative adjustments', () => {
  it('require a platform admin and a reason, and are audited', async () => {
    const u = await createUser();
    const admin = await createUser('Platform');
    expect(
      await errorOf(adminImpl('admin_adjust_credits', [u.orgId, u.userId, 5, 'goodwill', 'adj_a_' + u.orgId])),
    ).toMatch(/FORBIDDEN/);
    await makePlatformAdmin(admin.userId);
    expect(
      await errorOf(adminImpl('admin_adjust_credits', [u.orgId, admin.userId, 5, '', 'adj_b_' + u.orgId])),
    ).toMatch(/REASON_REQUIRED/);
    expect(
      await errorOf(adminImpl('admin_adjust_credits', [u.orgId, admin.userId, -1, 'correction', 'adj_c_' + u.orgId])),
    ).toMatch(/INSUFFICIENT_CREDITS/);
    await adminImpl('admin_adjust_credits', [u.orgId, admin.userId, 3, 'goodwill after outage', 'adj_d_' + u.orgId]);
    expect((await balance(u.orgId)).purchased_available).toBe(3);
    const a = await one(
      `select actor_type, metadata->>'reason' as reason from public.audit_logs where organisation_id = $1 and action = 'credit.admin_adjustment'`,
      [u.orgId],
    );
    expect(a).toEqual({ actor_type: 'admin', reason: 'goodwill after outage' });
  });
});

describe('ledger integrity', () => {
  it('reconciles stored balances with the ledger and reports tampering', async () => {
    const u = await createUser();
    const anchor = '2027-10-01T00:00:00Z';
    await setClock(plus(anchor, HOUR));
    await subscribe(u.orgId, 'plan_monthly', anchor);
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'a', 'a');
    await runGeneration(r.generation_job_id as string);
    const clean = await sql(`select * from public.reconcile_balances($1)`, [u.orgId]);
    expect(clean).toEqual([]);
    // Simulated corruption by a direct database write (owner connection, outside the functions).
    await pool.query(
      `update public.credit_balances set purchased_available = purchased_available + 7 where organisation_id = $1`,
      [u.orgId],
    );
    const drift = await sql(`select scope, ledger_value::int, stored_value::int from public.reconcile_balances($1)`, [
      u.orgId,
    ]);
    expect(drift).toEqual([{ scope: 'purchased_available', ledger_value: 5, stored_value: 12 }]);
    await pool.query(
      `update public.credit_balances set purchased_available = purchased_available - 7 where organisation_id = $1`,
      [u.orgId],
    );
  });

  it('ledger rows cannot be updated or deleted, even by the database owner', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    expect(
      await errorOf(
        pool.query(`update public.credit_transactions set quantity = 100 where organisation_id = $1`, [u.orgId]),
      ),
    ).toMatch(/IMMUTABLE|append-only|not allowed/i);
    expect(
      await errorOf(pool.query(`delete from public.credit_transactions where organisation_id = $1`, [u.orgId])),
    ).toMatch(/IMMUTABLE|append-only|not allowed/i);
  });
});
