/**
 * R2 (behaviour after, side by side with an unmigrated copy) and R4 (rollback), spec §10.4.
 *
 * Fixtures A-G are built at 3000 and the database is copied. 3100 is applied to one copy only.
 * The same operations, with the same keys and clock, then run on both: their return values,
 * the ledger rows they write (except grant_id and new random ids) and the balance columns must be
 * equal. Then the rollback script is applied to the migrated copy (as a new forward migration):
 * every function must equal 3000 and the balances must equal the R2 end state.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  cloneDb,
  createDb,
  dropDb,
  functionDefs,
  HOUR,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  migrationVersions,
  normalise,
  plusMs,
  rollback3100,
  schemaDump,
  stableIds,
  type Db,
} from './harness';
import { buildAtoG } from './fixtures';
import { postconditionsHold } from './checks';

let migrated: Db;
let plain: Db;
let fx: Awaited<ReturnType<typeof buildAtoG>>;
let stable: Set<string>;
const results: Record<string, Record<string, unknown>> = { migrated: {}, plain: {} };

const ROLLBACK_AS = '20261216003101_credit_lots_rollback.sql';

async function operations(db: Db, out: Record<string, unknown>) {
  // A: inside P1.
  await db.setClock('2026-03-15T12:00:00Z');
  out.commitHeldPurchased = await db.settle(fx.A.heldPurchased.generation_job_id, 'success');
  out.releaseHeldP1 = await db.settle(fx.A.heldP1.generation_job_id, 'fatal');
  out.refundPack10DisputeOpen = await db.refundPack(fx.A.p10.paymentId, 10, 1290, 'refund_m7_r2_pack10');
  // D: generate with k3, then let k3 expire.
  const k3 = addMonths(fx.D.k0, 3);
  await db.setClock(plusMs(k3, 2 * HOUR));
  out.generateWithK3 = await db.consume(fx.D.u, 'gen_m7_r2_D_k3');
  await db.setClock(plusMs(addMonths(fx.D.k0, 4), HOUR));
  out.expireK3 = await db.ensure(fx.D.u.orgId);
  await db.setClock(null);
}

async function stateOf(db: Db) {
  const ledger = await db.sql(
    `select organisation_id, actor_user_id, type::text, source::text, quantity, available_before, available_after,
            held_before, held_after, allowance_id, reservation_id, payment_id, pif_version_id, stripe_object_id,
            idempotency_key, reason, metadata
       from public.credit_transactions t
      where not (t.id::text = any ($1::text[]))
      order by created_at, type::text, source::text, idempotency_key`,
    [[...stable]],
  );
  const balances = await db.sql(
    `select organisation_id, purchased_available, purchased_held, purchased_restricted, allowance_available
       from public.credit_balances order by organisation_id`,
  );
  const allowances = await db.sql(
    `select organisation_id, subscription_id, period_index, period_start, period_end, granted, consumed, held, expired,
            restricted, status::text from public.subscription_allowances order by organisation_id, period_start`,
  );
  const payments = await db.sql(
    `select id, status::text, amount_refunded_minor, credits_granted, credits_clawed_back, refund_shortfall,
            credits_restricted, dispute_status from public.payments order by id`,
  );
  const reservations = await db.sql(
    `select organisation_id, source::text, allowance_id, status::text, idempotency_key
       from public.credit_reservations order by organisation_id, idempotency_key`,
  );
  return normalise({ ledger, balances, allowances, payments, reservations }, stable) as Record<string, unknown>;
}

beforeAll(async () => {
  migrated = await createDb('r2_migrated');
  fx = await buildAtoG(migrated);
  plain = await cloneDb(migrated, 'r2_plain');
  stable = await stableIds(plain);
  const r = await applyWithCli(migrated, { [MIGRATION_3100]: await migration3100() });
  if (r.code !== 0) throw new Error(`3100 failed: ${r.output}`);
});
afterAll(async () => {
  if (process.env.M7_KEEP !== '1') {
    await dropDb(migrated);
    await dropDb(plain);
  }
  await closeHarness();
});

describe('R2: behaviour after migration equals behaviour before', () => {
  let endMigrated: Record<string, unknown>;
  let endPlain: Record<string, unknown>;

  it('runs the same operations on both copies', async () => {
    await operations(plain, results.plain);
    await operations(migrated, results.migrated);
    expect(normalise(results.migrated, stable)).toEqual(normalise(results.plain, stable));
    console.log('R2 return values:', JSON.stringify(normalise(results.migrated, stable)));
  });

  it('writes the same ledger rows and leaves the same balances, allowances, payments and reservations', async () => {
    endMigrated = await stateOf(migrated);
    endPlain = await stateOf(plain);
    for (const k of Object.keys(endPlain)) expect(endMigrated[k], k).toEqual(endPlain[k]);
    console.log(`R2 new ledger rows compared: ${(endPlain.ledger as unknown[]).length}`);
  });

  it('new ledger rows carry their lot, and the lots still reconcile', async () => {
    const rows = await migrated.sql<{ n: number; with_lot: number }>(
      `select count(*)::int as n, count(grant_id)::int as with_lot from public.credit_transactions t
        where not (t.id::text = any ($1::text[]))`,
      [[...stable]],
    );
    expect(rows[0].with_lot).toBe(rows[0].n);
    await postconditionsHold(migrated);
  });

  describe('R4: rollback', () => {
    it('applies the rollback script as a new forward migration', async () => {
      const r = await applyWithCli(migrated, {
        [MIGRATION_3100]: await migration3100(),
        [ROLLBACK_AS]: await rollback3100(),
      });
      console.log(`R4 apply: exit ${r.code} in ${r.ms} ms`);
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      expect((await migrationVersions(migrated)).slice(-2)).toEqual(['20261216003100', '20261216003101']);
      expect(await lotObjects(migrated)).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });
    });

    it('restores every function exactly as at 3000', async () => {
      const after = await functionDefs(migrated);
      const ref = await functionDefs(plain);
      const differ = Object.keys({ ...after, ...ref }).filter((k) => after[k] !== ref[k]);
      expect(differ).toEqual([]);
      console.log(`R4 functions compared: ${Object.keys(ref).length}, differing: ${differ.length}`);
    });

    it('restores the schema of public and app exactly as at 3000', async () => {
      expect(await schemaDump(migrated)).toEqual(await schemaDump(plain));
    });

    it('keeps the balances of the R2 end state, and reconcile_balances reports nothing', async () => {
      expect(await stateOf(migrated)).toEqual(endMigrated);
      const drift = await migrated.asService(
        async (c) => (await c.query(`select * from public.reconcile_balances()`)).rows,
      );
      expect(drift).toEqual([]);
      const recorded = await migrated.asService(
        async (c) => (await c.query(`select public.record_reconciliation() as n`)).rows[0].n,
      );
      expect(recorded).toBe(0);
    });
  });
});
