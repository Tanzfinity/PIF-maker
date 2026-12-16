/**
 * R5 finding reproduction: credit calls in flight across the 3100 commit.
 *
 * Under the R5 load, reconcile_balances v2 reported drift after the apply. This test reproduces it
 * deterministically. A dry-run copy of 3100 sleeps 3 s right after its step 0-1 lock block
 * (harness-only, like the R3 injections); while it holds the locks, one session each calls
 * grant_purchased_credits, refund_purchase and request_generation. Each call enters the 3000
 * (old) body of its public function and waits on the migration's lock; after the commit it
 * resumes with that old body, while the functions it calls by name (app.write_ledger,
 * app.hold_credit, ...) resolve to their 3100 versions. The test asserts the spec's requirement
 * (§10.4 R5: after the apply, reconcile_balances v2 and reconcile_lots return 0 rows) and records
 * what each call left behind. Synthetic data, local only.
 */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { applyWithCli, closeHarness, createDb, dropDb, migration3100, MIGRATION_3100, type Db } from './harness';
import { saveEvidence } from './checks';

const HOST = process.env.M7_DB_HOST ?? '127.0.0.1:54322';
const results: Record<string, unknown> = {};
let db: Db;

afterAll(async () => {
  await saveEvidence('r5-inflight', results);
  if (db && process.env.M7_KEEP !== '1') await dropDb(db);
  await closeHarness();
});

async function call(dbName: string, q: string, args: unknown[]) {
  const c = new pg.Client({ connectionString: `postgresql://postgres:postgres@${HOST}/${dbName}` });
  await c.connect();
  const start = performance.now();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', 'service_role', true)`);
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const v = (await c.query(q, args)).rows[0].v;
    await c.query('commit');
    return { ok: true, ms: performance.now() - start, v };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    return {
      ok: false,
      ms: performance.now() - start,
      error: (e as Error).message,
      code: (e as { code?: string }).code,
    };
  } finally {
    await c.end();
  }
}

describe('R5 finding: calls in flight across the 3100 commit', () => {
  it('after the apply, reconciliation reports nothing (spec §10.4 R5)', async () => {
    db = await createDb('r5_inflight');
    await db.setGenerationEnabled(true);
    const g = await db.createUser('M7 in-flight grant');
    const r = await db.createUser('M7 in-flight refund');
    const q = await db.createUser('M7 in-flight generation');
    await db.buyPack(g.orgId, 5);
    const refundPack = await db.buyPack(r.orgId, 25);
    await db.buyPack(q.orgId, 25);
    const genArgs = await db.prepareGeneration(q);

    const sql = await migration3100();
    const marker = '-- Step 2: column guard C0';
    expect(sql.split(marker).length).toBe(2);
    const dryRun = sql.replace(marker, () => `do $$ begin perform pg_sleep(3); end $$;\n\n${marker}`);

    const apply = applyWithCli(db, { [MIGRATION_3100]: dryRun });
    await new Promise((res) => setTimeout(res, 1500)); // the migration now holds its five locks
    const calls = await Promise.all([
      call(db.name, `select public.grant_purchased_credits($1, $2, $3, $4) as v`, [
        g.orgId,
        'credits_1',
        `cs_m7_inflight_${randomUUID()}`,
        db.paymentJson(129),
      ]),
      call(db.name, `select public.refund_purchase($1, $2, $3, $4, $5) as v`, [
        refundPack.paymentId,
        1,
        0,
        'M7 in-flight refund',
        `refund_m7_inflight_${randomUUID()}`,
      ]),
      call(db.name, `select public.request_generation(${genArgs.map((_, i) => `$${i + 1}`).join(', ')}, $12) as v`, [
        ...genArgs,
        `gen_m7_inflight_${randomUUID()}`,
      ]),
      apply,
    ]);
    const [grant, refund, generation, applied] = calls as [
      Awaited<ReturnType<typeof call>>,
      Awaited<ReturnType<typeof call>>,
      Awaited<ReturnType<typeof call>>,
      Awaited<ReturnType<typeof applyWithCli>>,
    ];
    if (applied.code !== 0) console.log(applied.output);
    expect(applied.code, 'apply').toBe(0);

    const v2 = await db.asService(async (c) => (await c.query(`select * from public.reconcile_balances()`)).rows);
    const lots = await db.asService(async (c) => (await c.query(`select * from public.reconcile_lots()`)).rows);
    const state = await db.sql(
      `select o.label, b.purchased_available, b.purchased_held,
              (select app.lot_remaining(x) from public.credit_grants x where x.organisation_id = b.organisation_id and x.source = 'purchased_pool') as lot_remaining,
              (select x.held from public.credit_grants x where x.organisation_id = b.organisation_id and x.source = 'purchased_pool') as lot_held,
              (select count(*)::int from public.credit_transactions t where t.organisation_id = b.organisation_id and t.grant_id is not null) as ledger_rows_with_grant,
              (select count(*)::int from public.credit_reservations x where x.organisation_id = b.organisation_id and x.status = 'held') as held_reservations
         from (values ($1::uuid, 'grant'), ($2::uuid, 'refund'), ($3::uuid, 'generation')) o(id, label)
         join public.credit_balances b on b.organisation_id = o.id`,
      [g.orgId, r.orgId, q.orgId],
    );
    Object.assign(results, {
      apply: { exit: applied.code, ms: applied.ms },
      calls: { grant, refund, generation },
      state,
      reconcile_balances_v2: v2,
      reconcile_lots: lots,
    });
    console.log(`R5 in-flight: ${JSON.stringify(results)}`);

    expect(grant.ms, 'the grant waited for the migration').toBeGreaterThan(1000);
    expect(v2, 'reconcile_balances v2 after the apply').toEqual([]);
    expect(lots, 'reconcile_lots after the apply').toEqual([]);
  }, 600_000);
});
