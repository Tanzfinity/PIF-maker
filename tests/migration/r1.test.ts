/**
 * R1 (spec §10.4): fixtures A-G at 3000, apply 3100 with the CLI, check lots and fingerprints.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  migrationVersions,
  type Db,
} from './harness';
import { buildAtoG, lots, shape } from './fixtures';
import { postconditionsHold } from './checks';

let db: Db;
let fx: Awaited<ReturnType<typeof buildAtoG>>;
let before: Awaited<ReturnType<typeof dataFingerprints>>;

beforeAll(async () => {
  db = await createDb('r1');
  fx = await buildAtoG(db);
  before = await dataFingerprints(db);
});
afterAll(async () => {
  if (process.env.M7_KEEP !== '1') await dropDb(db);
  await closeHarness();
});

describe('R1: forward migration of fixtures A-G', () => {
  it('applies 3100 through the CLI', async () => {
    expect(await lotObjects(db)).toMatchObject({ grants: null, enum: 0 });
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    console.log(`R1 apply: exit ${r.code} in ${r.ms} ms`);
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    expect((await migrationVersions(db)).at(-1)).toBe('20261216003100');
  });

  it('leaves the ledger and every snapshot table unchanged (except grant_id)', async () => {
    const after = await dataFingerprints(db);
    // credit_transactions gains grant_id (excluded from the fingerprint, all null for history).
    expect(after.ledger_global).toEqual(before.ledger_global);
    expect(after.ledger_per_org).toEqual(before.ledger_per_org);
    for (const t of ['credit_balances', 'subscription_allowances', 'credit_reservations', 'payments', 'audit_logs']) {
      expect(after[t], t).toEqual(before[t]);
    }
    // The §2.4 backfill UPDATE stamps updated_at on every reservation (trigger); nothing else moves.
    const stamped = await db.one<{ n: number; total: number }>(
      `select count(*) filter (where updated_at = (select max(created_at) from public.credit_grants))::int as n,
              count(*)::int as total from public.credit_reservations`,
    );
    console.log(`R1 reservations: ${stamped.total}, updated_at stamped by the backfill: ${stamped.n}`);
    expect(stamped.n).toBe(stamped.total);
    expect((after.columns as string[]).filter((c) => !(before.columns as string[]).includes(c))).toEqual(['grant_id']);
    const nonNull = await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions where grant_id is not null`,
    );
    expect(nonNull.n).toBe(0);
  });

  it('creates exactly the 11 expected lots', async () => {
    const total = await db.one<{ n: number }>(`select count(*)::int as n from public.credit_grants`);
    // Other organisations (platform admin) have no billing, so no lot.
    expect(total.n).toBe(11);

    const A = await lots(db, fx.A.u.orgId);
    expect(A.map(shape)).toEqual([
      [17, 3, 1, 0, 9, 4, 0, 'active'],
      [5, 2, 0, 3, 0, 0, 0, 'expired'],
      [5, 1, 1, 0, 0, 0, 3, 'active'],
    ]);
    expect(A[0].metadata).toMatchObject({ from_purchases: 15, from_admin: 2 });
    expect((A[0].metadata.payments as string[]).sort()).toEqual([fx.A.p10.paymentId, fx.A.p5.paymentId].sort());

    const B = await lots(db, fx.B.u.orgId);
    expect(B.map(shape)).toEqual([[1, 0, 0, 0, 0, 1, 0, 'exhausted']]);

    expect(await lots(db, fx.C.u.orgId)).toEqual([]);

    const D = await lots(db, fx.D.u.orgId);
    expect(D.map(shape)).toEqual([
      [5, 5, 0, 0, 0, 0, 0, 'expired'],
      [5, 4, 0, 1, 0, 0, 0, 'expired'],
      [5, 0, 0, 5, 0, 0, 0, 'expired'],
      [5, 0, 0, 0, 0, 0, 5, 'active'],
    ]);
    const ends = await db.sql<{ ok: boolean }>(
      `select g.expires_at = a.period_end as ok from public.credit_grants g
         join public.subscription_allowances a on a.id = g.allowance_id where g.organisation_id = $1`,
      [fx.D.u.orgId],
    );
    expect(ends.every((r) => r.ok)).toBe(true);

    expect((await lots(db, fx.E.u.orgId)).map(shape)).toEqual([[5, 1, 0, 4, 0, 0, 0, 'voided']]);
    expect((await lots(db, fx.F.u.orgId)).map(shape)).toEqual([[5, 3, 0, 2, 0, 0, 0, 'expired']]);

    const G = await lots(db, fx.G.u.orgId);
    expect(G.map(shape)).toEqual([[2, 0, 0, 0, 0, 0, 2, 'active']]);
    expect(G[0].metadata).toMatchObject({ from_admin: 2, payments: [] });
  });

  it("assigns A's held reservations: one to the pool, one to P1", async () => {
    const rows = await db.sql<{ source: string; status: string; lot: string; allowance_ok: boolean }>(
      `select r.source::text, r.status::text, g.source::text as lot, (g.allowance_id is not distinct from r.allowance_id) as allowance_ok
         from public.credit_reservations r join public.credit_grants g on g.id = r.grant_id
        where r.organisation_id = $1 and r.status = 'held' order by r.source::text`,
      [fx.A.u.orgId],
    );
    expect(rows).toEqual([
      { source: 'purchased', status: 'held', lot: 'purchased_pool', allowance_ok: true },
      { source: 'subscription', status: 'held', lot: 'subscription', allowance_ok: true },
    ]);
  });

  it('passes Q1-Q8, reconcile_balances v2 and reconcile_lots afterwards', async () => {
    await postconditionsHold(db);
  });
});
