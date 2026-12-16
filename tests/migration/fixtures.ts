/**
 * Spec §10.3 fixtures, built only through the existing SQL functions (one call per step, each its
 * own transaction), with synthetic ids. Each builder returns the handles that later runs need.
 */
import { expect } from 'vitest';
import { addMonths, plusMs, HOUR, type Db } from './harness';

export type U = { userId: string; orgId: string };

export async function balances(db: Db, orgId: string) {
  return db.one<{
    allowance_available: number;
    purchased_available: number;
    purchased_held: number;
    purchased_restricted: number;
  }>(
    `select allowance_available, purchased_available, purchased_held, purchased_restricted
       from public.credit_balances where organisation_id = $1`,
    [orgId],
  );
}

export async function allowances(db: Db, orgId: string) {
  return db.sql<{
    id: string;
    period_index: number;
    period_start: Date;
    period_end: Date;
    granted: number;
    consumed: number;
    held: number;
    expired: number;
    restricted: number;
    status: string;
  }>(
    `select id, period_index, period_start, period_end, granted, consumed, held, expired, restricted, status::text
       from public.subscription_allowances where organisation_id = $1 order by period_start`,
    [orgId],
  );
}

export async function payment(db: Db, paymentId: string) {
  return db.one<Record<string, unknown>>(
    `select status::text, credits_granted, credits_clawed_back, refund_shortfall, credits_restricted
       from public.payments where id = $1`,
    [paymentId],
  );
}

// ---------------------------------------------------------------------------
// A: subscriber + packs + admin + refund + dispute
// ---------------------------------------------------------------------------
export async function fixtureA(db: Db) {
  await db.setClock('2026-01-05T10:00:00Z');
  const u = await db.createUser('Fixture A');
  const p10 = await db.buyPack(u.orgId, 10);
  const p5 = await db.buyPack(u.orgId, 5);
  await db.adjust(u.orgId, 2);
  const gens = [];
  for (let i = 0; i < 5; i++) gens.push(await db.hold(u));
  for (const g of gens.slice(0, 3)) await db.settle(g.generation_job_id, 'success');
  await db.settle(gens[3].generation_job_id, 'fatal');
  const heldPurchased = gens[4];
  await db.adjust(u.orgId, -1);
  await db.refundPack(p5.paymentId, 3, 387);
  await db.dispute(p10, 'dp_m7_A', 'needs_response');

  // Subscription: P0 granted 5, consumed 2, expired 3; P1 granted 5, consumed 1, held 1.
  const p0 = '2026-02-01T00:00:00.000Z';
  await db.setClock(p0);
  const sub = await db.subscribe(u.orgId, 'plan_monthly', p0);
  await db.consume(u);
  await db.consume(u);
  const p1 = addMonths(p0, 1);
  await db.setClock(plusMs(p1, HOUR));
  const inv1 = await db.payInvoice(u.orgId, sub.subId, p1, addMonths(p0, 2), 200);
  await db.consume(u);
  const heldP1 = await db.hold(u);

  expect(await balances(db, u.orgId)).toEqual({
    allowance_available: 3,
    purchased_available: 0,
    purchased_held: 1,
    purchased_restricted: 9,
  });
  expect(await payment(db, p10.paymentId)).toMatchObject({ credits_restricted: 9 });
  expect(await payment(db, p5.paymentId)).toMatchObject({ credits_clawed_back: 3 });
  const n = await db.one<{ n: number }>(
    `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and source = 'purchased'`,
    [u.orgId],
  );
  // 2 packs + 2 admin + 5 reservations + 3 generations + 1 release + 1 refund + 1 dispute hold = 15
  expect(n.n).toBe(15);
  return { u, p10, p5, sub, inv1, heldPurchased, heldP1 };
}

// ---------------------------------------------------------------------------
// B: free; pack refunded before use
// ---------------------------------------------------------------------------
export async function fixtureB(db: Db) {
  await db.setClock('2026-01-06T10:00:00Z');
  const u = await db.createUser('Fixture B');
  const p1 = await db.buyPack(u.orgId, 1);
  await db.refundPack(p1.paymentId, 1, 129);
  expect(await balances(db, u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
  expect(await payment(db, p1.paymentId)).toMatchObject({ status: 'refunded' });
  return { u, p1 };
}

// C: no billing at all
export async function fixtureC(db: Db) {
  const u = await db.createUser('Fixture C');
  return { u };
}

// ---------------------------------------------------------------------------
// D: annual subscriber, 4 periods consumed 5, 4, 0, 0; k0-k2 expired, k3 active with 5
// ---------------------------------------------------------------------------
export async function fixtureD(db: Db) {
  const k0 = '2026-01-10T00:00:00.000Z';
  await db.setClock(k0);
  const u = await db.createUser('Fixture D');
  const sub = await db.subscribe(u.orgId, 'plan_annual', k0);
  for (let i = 0; i < 5; i++) await db.consume(u);
  await db.setClock(plusMs(addMonths(k0, 1), HOUR));
  await db.ensure(u.orgId);
  for (let i = 0; i < 4; i++) await db.consume(u);
  await db.setClock(plusMs(addMonths(k0, 2), HOUR));
  await db.ensure(u.orgId);
  await db.setClock(plusMs(addMonths(k0, 3), HOUR));
  await db.ensure(u.orgId);
  const a = await allowances(db, u.orgId);
  expect(a.map((x) => [x.consumed, x.expired, x.status])).toEqual([
    [5, 0, 'expired'],
    [4, 1, 'expired'],
    [0, 5, 'expired'],
    [0, 0, 'active'],
  ]);
  return { u, sub, k0 };
}

// ---------------------------------------------------------------------------
// E: subscription dispute lost (P0 granted 5, consumed 1, open restricts 4, lost voids)
// ---------------------------------------------------------------------------
export async function fixtureE(db: Db) {
  const p0 = '2026-01-12T00:00:00.000Z';
  await db.setClock(plusMs(p0, 0));
  const u = await db.createUser('Fixture E');
  const sub = await db.subscribe(u.orgId, 'plan_monthly', p0);
  await db.consume(u);
  await db.dispute(sub, 'dp_m7_E', 'needs_response');
  expect((await allowances(db, u.orgId))[0]).toMatchObject({ restricted: 4 });
  await db.dispute(sub, 'dp_m7_E', 'lost');
  expect((await allowances(db, u.orgId))[0]).toMatchObject({
    status: 'voided',
    consumed: 1,
    expired: 4,
    restricted: 0,
  });
  return { u, sub };
}

// ---------------------------------------------------------------------------
// F: release after expiry (consumed 3, 1 held across period_end, expiry, release -> expired 2)
// ---------------------------------------------------------------------------
export async function fixtureF(db: Db) {
  const p0 = '2026-01-14T00:00:00.000Z';
  await db.setClock(p0);
  const u = await db.createUser('Fixture F');
  const sub = await db.subscribe(u.orgId, 'plan_monthly', p0);
  for (let i = 0; i < 3; i++) await db.consume(u);
  const held = await db.hold(u);
  await db.setClock(plusMs(sub.end, HOUR));
  await db.ensure(u.orgId);
  await db.settle(held.generation_job_id, 'fatal');
  expect((await allowances(db, u.orgId))[0]).toMatchObject({ consumed: 3, expired: 2, held: 0, status: 'expired' });
  return { u, sub };
}

// G: admin grant only
export async function fixtureG(db: Db) {
  await db.setClock('2026-01-16T10:00:00Z');
  const u = await db.createUser('Fixture G');
  await db.adjust(u.orgId, 2);
  expect(await balances(db, u.orgId)).toMatchObject({ purchased_available: 2 });
  return { u };
}

export async function buildAtoG(db: Db) {
  await db.setGenerationEnabled(true);
  const A = await fixtureA(db);
  const B = await fixtureB(db);
  const C = await fixtureC(db);
  const D = await fixtureD(db);
  const E = await fixtureE(db);
  const F = await fixtureF(db);
  const G = await fixtureG(db);
  await db.setClock(null);
  return { A, B, C, D, E, F, G };
}

export type Lot = {
  source: string;
  allowance_id: string | null;
  granted: number;
  consumed: number;
  held: number;
  expired: number;
  restricted: number;
  revoked: number;
  status: string;
  remaining: number;
  expires_at: Date | null;
  metadata: Record<string, unknown>;
};

export async function lots(db: Db, orgId: string): Promise<Lot[]> {
  return db.sql<Lot>(
    `select g.source::text, g.allowance_id, g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked,
            g.status, app.lot_remaining(g) as remaining, g.expires_at, g.metadata
       from public.credit_grants g
       left join public.subscription_allowances a on a.id = g.allowance_id
      where g.organisation_id = $1
      order by g.source desc, a.period_start nulls first`,
    [orgId],
  );
}

/** G/C/H/E/R/V and remaining of a lot, for compact comparisons. */
export const shape = (l: Lot) => [
  l.granted,
  l.consumed,
  l.held,
  l.expired,
  l.restricted,
  l.revoked,
  l.remaining,
  l.status,
];
