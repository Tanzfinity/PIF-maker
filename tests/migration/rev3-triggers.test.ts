/**
 * Stage 7.1 Revision 3 (docs/reviews/milestone-7-stage-1-spec-revision-3.md): the four lot triggers,
 * LOT_DRIFT, trigger-failure atomicity and the rollback. LOCAL stack only, synthetic data only, each
 * scenario in its own throwaway database cloned from m7_base. Corruptions (positive LOT_DRIFT tests)
 * and injected trigger failures exist only in these test databases: the production file contains
 * neither (static checks).
 *
 *   T: T-A, T-L1, T-L2 and T-R maintain the lots for every purchased and subscription path used.
 *   P: positive LOT_DRIFT tests (§8.6): exact SQLSTATE, message, DETAIL and HINT; nothing of the
 *      failed call persists (fingerprints of every credit, payment, audit, lot and job table are
 *      byte-identical); the drift stays reported, never repaired; other operations continue.
 *   F: injected trigger failures (§8.5): full rollback; retry with the same key succeeds exactly once.
 *   RB: rollback refuses while drift exists; clean rollback; re-apply re-derives the same lots.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  HOUR,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  migrationVersions,
  rollback3100,
  stage72Files,
  type Db,
} from './harness';

import { buildAtoG } from './fixtures';
import { postconditionsHold, saveEvidence } from './checks';

/** M7_WITH_72=1: run on the Stage 7.2 schema (3100 + 3200 + 3300, switches off). */
const with72 = process.env.M7_WITH_72 === '1';

const ROLLBACK_AS = '20261216003101_credit_lots_rollback.sql';
const REAPPLY_AS = '20261216003102_credit_lots_reapply.sql';
const DRIFT_MESSAGE = 'LOT_DRIFT: purchased credit lot does not match the credit balance';
const DRIFT_HINT = 'Do not repair manually. Run public.reconcile_lots and report to the owner.';
const results: Record<string, unknown> = {};
const keep = process.env.M7_KEEP === '1';

type PgError = { code?: string; message: string; detail?: string; hint?: string };
type User = { userId: string; orgId: string };

async function failure(p: Promise<unknown>): Promise<PgError> {
  try {
    await p;
  } catch (e) {
    return e as PgError;
  }
  throw new Error('the call succeeded but was expected to fail');
}

/** Every table a credit call can write, byte for byte (grant_id and updated_at included). */
async function fingerprints(db: Db) {
  const fp = async (table: string, order: string) =>
    (
      await db.one<{ n: number; fp: string }>(
        `select count(*)::int as n, encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E'\\n'
                order by ${order}), ''), 'UTF8')), 'hex') as fp from public.${table} t`,
      )
    ).fp;
  const out: Record<string, unknown> = { legacy: await dataFingerprints(db) };
  for (const [t, o] of [
    ['credit_transactions', 't.id'],
    ['credit_reservations', 't.id'],
    ['credit_grants', 't.id'],
    ['credit_balances', 't.organisation_id'],
    ['subscription_allowances', 't.id'],
    ['payments', 't.id'],
    ['audit_logs', 't.id'],
    ['generation_jobs', 't.id'],
    ['jobs', 't.id'],
  ]) {
    out[t] = await fp(t, o);
  }
  return out;
}

const reconcile = (db: Db, fn: 'reconcile_balances' | 'reconcile_lots', org?: string) =>
  db.asService(
    async (c) =>
      (await c.query(`select organisation_id, scope from public.${fn}($1) order by scope`, [org ?? null])).rows as {
        organisation_id: string;
        scope: string;
      }[],
  );

const pool = (db: Db, org: string) =>
  db.one<Record<string, number | string>>(
    `select g.id, g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.status,
            app.lot_remaining(g) as remaining
       from public.credit_grants g where g.organisation_id = $1 and g.source = 'purchased_pool'`,
    [org],
  );

const balance = (db: Db, org: string) =>
  db.one<{ purchased_available: number; purchased_held: number; purchased_restricted: number }>(
    `select purchased_available, purchased_held, purchased_restricted from public.credit_balances where organisation_id = $1`,
    [org],
  );

/** The pool lot equals the step-6 aggregate F over all purchased ledger rows (spec §2.2, L4). */
async function poolEqualsAggregate(db: Db, org: string) {
  const f = await db.one<Record<string, number>>(
    `select coalesce(sum(t.quantity) filter (where t.type = 'purchase_allocation'
                                         or (t.type = 'admin_adjustment' and t.quantity > 0)), 0)::int as granted,
            coalesce(sum(t.held_before - t.held_after) filter (where t.type = 'pif_generation'), 0)::int as consumed,
            coalesce(sum(t.held_after - t.held_before), 0)::int as held,
            coalesce(-sum(t.quantity) filter (where t.type in ('dispute_hold', 'dispute_release')), 0)::int as restricted,
            coalesce(-sum(t.quantity) filter (where t.type = 'refund'
                                          or (t.type = 'admin_adjustment' and t.quantity < 0)), 0)::int as revoked
       from public.credit_transactions t where t.organisation_id = $1 and t.source = 'purchased'`,
    [org],
  );
  const g = await pool(db, org);
  expect({
    granted: g.granted,
    consumed: g.consumed,
    held: g.held,
    restricted: g.restricted,
    revoked: g.revoked,
    expired: g.expired,
  }).toEqual({ ...f, expired: 0 });
  const b = await balance(db, org);
  expect([g.remaining, g.held, g.restricted]).toEqual([
    b.purchased_available,
    b.purchased_held,
    b.purchased_restricted,
  ]);
  expect(g.status).toBe(g.remaining === 0 && g.held === 0 && g.restricted === 0 ? 'exhausted' : 'active');
  expect(await reconcile(db, 'reconcile_balances', org)).toEqual([]);
  expect(await reconcile(db, 'reconcile_lots', org)).toEqual([]);
}

/** Every ledger row and reservation of the organisation names the lot the derivation rule gives. */
async function stampedCorrectly(db: Db, org: string) {
  const bad = await db.sql(
    `select 'ledger' as kind, t.id from public.credit_transactions t
      where t.organisation_id = $1 and (t.grant_id is null or t.grant_id is distinct from
            case when t.source = 'subscription'
                 then (select g.id from public.credit_grants g where g.allowance_id = t.allowance_id)
                 else (select g.id from public.credit_grants g
                        where g.organisation_id = t.organisation_id and g.source = 'purchased_pool') end)
     union all
     select 'reservation', r.id from public.credit_reservations r
      where r.organisation_id = $1 and r.grant_id is distinct from
            case when r.source = 'subscription'
                 then (select g.id from public.credit_grants g where g.allowance_id = r.allowance_id)
                 else (select g.id from public.credit_grants g
                        where g.organisation_id = r.organisation_id and g.source = 'purchased_pool') end`,
    [org],
  );
  expect(bad).toEqual([]);
}

/** Replaces a trigger function, in this test database only, with a copy that first runs `prefix`. */
async function patchFunction(db: Db, fn: string, prefix: string) {
  const { def } = await db.one<{ def: string }>(`select pg_get_functiondef($1::regprocedure) as def`, [fn]);
  const at = def.indexOf('\nbegin\n');
  if (at < 0) throw new Error(`no begin in ${fn}`);
  await db.asAdmin([`${def.slice(0, at)}\nbegin\n${prefix}\n${def.slice(at + 7)}`]);
  return async () => db.asAdmin([def]);
}

async function expectDrift(e: PgError, check: string, org: string) {
  expect(e.code).toBe('PL001');
  expect(e.message).toBe(DRIFT_MESSAGE);
  expect(e.hint).toBe(DRIFT_HINT);
  expect(e.detail).toMatch(
    new RegExp(
      `^check=${check} organisation=${org} grant=[0-9a-f-]{36} ledger_key=\\S+ type=[a-z_]+ expected=-?\\d+ found=-?\\d+$`,
    ),
  );
}

const anchor = () => new Date(Date.now() - HOUR).toISOString();

// ---------------------------------------------------------------------------
describe('Revision 3: lot triggers, LOT_DRIFT and trigger failures', () => {
  let db: Db;

  beforeAll(async () => {
    db = await createDb('rev3_triggers');
    await db.setGenerationEnabled(true);
    // M7_WITH_72=1 reruns these cases unchanged on the Stage 7.2 schema (3100 + 3200 + 3300, switches off).
    const r = await applyWithCli(db, with72 ? await stage72Files() : { [MIGRATION_3100]: await migration3100() });
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
  });
  afterAll(async () => {
    if (db && !keep) await dropDb(db);
  });

  it('the four triggers exist exactly once each, enabled', async () => {
    const rows = await db.sql(
      `select c.relname::text as tbl, t.tgname::text as name, t.tgenabled::text as enabled
         from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where t.tgname like 'credit_lot_%' order by 2`,
    );
    expect(rows).toEqual([
      { tbl: 'credit_transactions', name: 'credit_lot_apply_ledger', enabled: 'O' },
      { tbl: 'credit_transactions', name: 'credit_lot_stamp_ledger', enabled: 'O' },
      { tbl: 'credit_reservations', name: 'credit_lot_stamp_reservation', enabled: 'O' },
      { tbl: 'subscription_allowances', name: 'credit_lot_sync_allowance', enabled: 'O' },
    ]);
  });

  it('T-L1 and T-L2: purchased paths keep the pool lot equal to its aggregate after every call', async () => {
    const u = await db.createUser('Rev3 purchased paths');
    const steps: string[] = [];
    const step = async (name: string, f: () => Promise<unknown>) => {
      await f();
      await poolEqualsAggregate(db, u.orgId);
      steps.push(name);
    };
    // N-LD1: first purchase creates the pool lot (an organisation created after the migration).
    expect(await db.sql(`select 1 from public.credit_grants where organisation_id = $1`, [u.orgId])).toEqual([]);
    const p5 = await db.buyPack(u.orgId, 5);
    await poolEqualsAggregate(db, u.orgId);
    steps.push('first purchase (pool lot created)');
    await step('admin +2', () => db.adjust(u.orgId, 2));
    await step('admin -1', () => db.adjust(u.orgId, -1));
    const refused = await failure(db.adjust(u.orgId, -100));
    expect(refused.message).toMatch(/^INSUFFICIENT_CREDITS/);
    await poolEqualsAggregate(db, u.orgId);
    steps.push('admin -100 refused (no row)');
    await step('hold, consume', () => db.consume(u));
    await step('hold, dead job (release)', () => db.release(u));
    await step('partial refund', () => db.refundPack(p5.paymentId, 2, 258));
    const p10 = await db.buyPack(u.orgId, 10);
    await step('dispute opened on a pack', () => db.dispute(p10, `dp_m7_${randomUUID()}`, 'needs_response'));
    // N-LD4: refund while the dispute is open writes dispute_release then refund in one call.
    await step('refund during open dispute', () => db.refundPack(p10.paymentId, 10, 1290));
    const p25 = await db.buyPack(u.orgId, 25);
    const won = `dp_m7_${randomUUID()}`;
    await step('dispute opened', () => db.dispute(p25, won, 'needs_response'));
    await step('dispute won', () => db.dispute(p25, won, 'won'));
    const p1 = await db.buyPack(u.orgId, 1);
    const lost = `dp_m7_${randomUUID()}`;
    await step('dispute opened (1)', () => db.dispute(p1, lost, 'needs_response'));
    // N-LD8: the lost-dispute refund row is written before its balance update.
    await step('dispute lost', () => db.dispute(p1, lost, 'lost'));
    // N-LD3: a refund whose credits were already used (shortfall / zero removal).
    const pz = await db.buyPack(u.orgId, 1);
    await db.adjust(u.orgId, -(await balance(db, u.orgId)).purchased_available);
    await step('refund with nothing left (shortfall, zero removal)', () => db.refundPack(pz.paymentId, 1, 129));
    await stampedCorrectly(db, u.orgId);
    const rows = await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and source = 'purchased'`,
      [u.orgId],
    );
    results.purchasedPaths = { steps, purchased_ledger_rows: rows.n, pool: await pool(db, u.orgId) };
  });

  it('N-LD9: the pool lot is updated exactly once per purchased ledger row', async () => {
    const u = await db.createUser('Rev3 exactly once');
    await db.buyPack(u.orgId, 5);
    const g = await pool(db, u.orgId);
    // Count lot updates with a test-only AFTER UPDATE row trigger on this lot (this database only).
    await db.asAdmin([
      `create table public.m7_lot_updates (n integer not null)`,
      `create function app.m7_count_lot_update() returns trigger language plpgsql as $$
       begin insert into public.m7_lot_updates values (1); return null; end $$`,
      `create trigger m7_count after update on public.credit_grants for each row
         when (new.id = '${g.id}'::uuid) execute function app.m7_count_lot_update()`,
    ]);
    try {
      const before = await db.one<{ n: number }>(
        `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and source = 'purchased'`,
        [u.orgId],
      );
      await db.adjust(u.orgId, 3);
      await db.adjust(u.orgId, -1);
      await db.consume(u);
      await db.release(u);
      const p = await db.buyPack(u.orgId, 5);
      const d = `dp_m7_${randomUUID()}`;
      await db.dispute(p, d, 'needs_response');
      await db.refundPack(p.paymentId, 5, 645);
      const after = await db.one<{ n: number }>(
        `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and source = 'purchased'`,
        [u.orgId],
      );
      const n = await db.one<{ n: number }>(`select count(*)::int as n from public.m7_lot_updates`);
      expect(n.n).toBe(after.n - before.n);
      results.exactlyOnce = { purchased_rows: after.n - before.n, lot_updates: n.n };
    } finally {
      await db.asAdmin([
        `drop trigger m7_count on public.credit_grants`,
        `drop function app.m7_count_lot_update()`,
        `drop table public.m7_lot_updates`,
      ]);
    }
    await poolEqualsAggregate(db, u.orgId);
  });

  it('T-A and T-R: subscription allocation, hold, consume, release and invoice void keep the lot a copy', async () => {
    const u = await db.createUser('Rev3 subscription paths');
    const sub = await db.subscribe(u.orgId, 'plan_monthly', anchor());
    const lotEqualsAllowance = async () => {
      const diff = await db.sql(
        `select a.id from public.subscription_allowances a
           left join public.credit_grants g on g.allowance_id = a.id
          where a.organisation_id = $1 and (g.id is null or
                (g.granted, g.consumed, g.held, g.expired, g.restricted, g.revoked, g.status, g.expires_at,
                 g.subscription_id, g.organisation_id)
                is distinct from (a.granted, a.consumed, a.held, a.expired, a.restricted, 0, a.status::text,
                 a.period_end, a.subscription_id, a.organisation_id))`,
        [u.orgId],
      );
      expect(diff).toEqual([]);
      expect(await reconcile(db, 'reconcile_balances', u.orgId)).toEqual([]);
      expect(await reconcile(db, 'reconcile_lots', u.orgId)).toEqual([]);
    };
    const n = await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_grants where organisation_id = $1 and source = 'subscription'`,
      [u.orgId],
    );
    expect(n.n).toBe(1);
    await lotEqualsAllowance();
    const held = await db.hold(u);
    const res = await db.one<{ source: string }>(
      `select r.source::text from public.credit_reservations r join public.generation_jobs g on g.reservation_id = r.id
        where g.id = $1`,
      [held.generation_job_id],
    );
    expect(res.source).toBe('subscription');
    await lotEqualsAllowance();
    await db.settle(held.generation_job_id, 'success');
    await lotEqualsAllowance();
    await db.release(u);
    await lotEqualsAllowance();
    // Invoice refund: void_allowance_for_refund via record_charge_refund (expired and status copied).
    await db.chargeRefund(sub, 200);
    const st = await db.one<{ a: string; g: string }>(
      `select a.status::text as a, g.status as g from public.subscription_allowances a
         join public.credit_grants g on g.allowance_id = a.id where a.organisation_id = $1`,
      [u.orgId],
    );
    expect(st).toEqual({ a: 'voided', g: 'voided' });
    await lotEqualsAllowance();
    // N-LD11: with the allowance voided, the next hold falls back to purchased credit (the pool).
    await db.buyPack(u.orgId, 1);
    const fallback = await db.hold(u);
    const r2 = await db.one<{ source: string }>(
      `select r.source::text from public.credit_reservations r join public.generation_jobs g on g.reservation_id = r.id
        where g.id = $1`,
      [fallback.generation_job_id],
    );
    expect(r2.source).toBe('purchased');
    await poolEqualsAggregate(db, u.orgId);
    await stampedCorrectly(db, u.orgId);
  });

  it('T-L1 and T-R refuse a supplied lot of another organisation', async () => {
    const a = await db.createUser('Rev3 owner A');
    const b = await db.createUser('Rev3 owner B');
    await db.buyPack(a.orgId, 1);
    await db.buyPack(b.orgId, 1);
    const gb = await pool(db, b.orgId);
    const ba = await balance(db, a.orgId);
    const e1 = await failure(
      db.asAdmin([
        `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before,
           available_after, held_before, held_after, idempotency_key, grant_id)
         values ('${a.orgId}', 'admin_adjustment', 'purchased', 1, ${ba.purchased_available},
           ${ba.purchased_available + 1}, 0, 0, 'm7_foreign_lot_${randomUUID()}', '${gb.id}')`,
      ]),
    );
    expect(e1.message).toMatch(/^LOT_OWNERSHIP_MISMATCH/);
    const e2 = await failure(
      db.asAdmin([
        `insert into public.credit_reservations (organisation_id, source, status, expires_at, idempotency_key, grant_id)
         values ('${a.orgId}', 'purchased', 'held', now() + interval '1 hour', 'm7_foreign_res_${randomUUID()}', '${gb.id}')`,
      ]),
    );
    expect(e2.message).toMatch(/^LOT_OWNERSHIP_MISMATCH/);
    await poolEqualsAggregate(db, a.orgId);
    await poolEqualsAggregate(db, b.orgId);
  });

  // -------------------------------------------------------------------------
  // Positive LOT_DRIFT tests (§8.6). Each corrupts one organisation with privileged SQL.
  // -------------------------------------------------------------------------
  async function positive(
    name: string,
    corrupt: (u: User) => string[],
    undo: (u: User) => string[],
    call: (u: User) => Promise<unknown>,
    check: string,
    opts: { replica?: boolean; setup?: (u: User) => Promise<void> } = {},
  ) {
    const u = await db.createUser(`Rev3 ${name}`);
    const other = await db.createUser(`Rev3 ${name} other`);
    await db.buyPack(u.orgId, 5);
    await db.buyPack(other.orgId, 5);
    if (opts.setup) await opts.setup(u);
    await db.asAdmin(corrupt(u), opts.replica ?? true);
    const driftBefore = [
      ...(await reconcile(db, 'reconcile_balances', u.orgId)),
      ...(await reconcile(db, 'reconcile_lots', u.orgId)),
    ];
    expect(driftBefore.length, 'the corruption is visible to reconciliation').toBeGreaterThan(0);
    const before = await fingerprints(db);
    const e = await failure(call(u));
    await expectDrift(e, check, u.orgId);
    // Nothing of the failed call persisted, for any organisation.
    expect(await fingerprints(db)).toEqual(before);
    // The drift is still reported, not repaired.
    const driftAfter = [
      ...(await reconcile(db, 'reconcile_balances', u.orgId)),
      ...(await reconcile(db, 'reconcile_lots', u.orgId)),
    ];
    expect(driftAfter).toEqual(driftBefore);
    // Subscription-source operations of the same organisation continue (no purchased row involved).
    const sub = await db.subscribe(u.orgId, 'plan_monthly', anchor());
    expect(sub.paymentId).toBeTruthy();
    // Other organisations' operations continue.
    await db.buyPack(other.orgId, 1);
    await db.consume(other);
    await poolEqualsAggregate(db, other.orgId);
    // Test hygiene only: undo the corruption in this test database; the next call then succeeds.
    await db.asAdmin(undo(u), opts.replica ?? true);
    expect(await reconcile(db, 'reconcile_balances', u.orgId)).toEqual([]);
    expect(await reconcile(db, 'reconcile_lots', u.orgId)).toEqual([]);
    await call(u);
    await poolEqualsAggregate(db, u.orgId);
    (results.positive ??= {} as Record<string, unknown>) as Record<string, unknown>;
    (results.positive as Record<string, unknown>)[name] = {
      code: e.code,
      message: e.message,
      detail: e.detail?.replace(/[0-9a-f-]{36}/g, '<uuid>'),
      hint: e.hint,
      drift_reported: driftAfter.map((d) => d.scope.replace(/[0-9a-f-]{36}/g, '<uuid>')),
    };
  }

  const bal = (u: User, set: string) => [
    `update public.credit_balances set ${set} where organisation_id = '${u.orgId}'`,
  ];
  const lot = (u: User, set: string) => [
    `update public.credit_grants set ${set} where organisation_id = '${u.orgId}' and source = 'purchased_pool'`,
  ];
  const grant = (db_: Db) => (u: User) =>
    db_.svc('grant_purchased_credits', [u.orgId, 'credits_1', `cs_m7_drift_${u.orgId}`, db_.paymentJson(129)]);

  it('P-LD1: balance purchased_available + 1, then a pack grant -> D2', async () => {
    await positive(
      'P-LD1',
      (u) => bal(u, 'purchased_available = purchased_available + 1'),
      (u) => bal(u, 'purchased_available = purchased_available - 1'),
      grant(db),
      'D2',
    );
  });

  it('P-LD2: lot held + 1 (remaining kept by granted + 1), then a purchased hold -> D3', async () => {
    let args: unknown[] = [];
    await positive(
      'P-LD2',
      (u) => lot(u, 'held = held + 1, granted = granted + 1'),
      (u) => lot(u, 'held = held - 1, granted = granted - 1'),
      // The arguments (PIF record, preview token) are prepared before the fingerprint window.
      () => db.svc('request_generation', args),
      'D3',
      { setup: async (u) => void (args = [...(await db.prepareGeneration(u)), `gen_m7_drift_${randomUUID()}`]) },
    );
  });

  it('P-LD2b: lot held + 1 alone changes remaining too, so D2 fires first (check order of §4.5.3)', async () => {
    let args: unknown[] = [];
    await positive(
      'P-LD2b',
      (u) => lot(u, 'held = held + 1'),
      (u) => lot(u, 'held = held - 1'),
      // The arguments (PIF record, preview token) are prepared before the fingerprint window.
      () => db.svc('request_generation', args),
      'D2',
      { setup: async (u) => void (args = [...(await db.prepareGeneration(u)), `gen_m7_drift_${randomUUID()}`]) },
    );
  });

  it('P-LD3: balance purchased_restricted + 1, then a pack grant -> D7', async () => {
    await positive(
      'P-LD3',
      (u) => bal(u, 'purchased_restricted = purchased_restricted + 1'),
      (u) => bal(u, 'purchased_restricted = purchased_restricted - 1'),
      grant(db),
      'D7',
    );
  });

  it('P-LD4: lot expired = 1, then an admin adjustment -> D1', async () => {
    const key = `adj_m7_drift_${randomUUID()}`;
    await positive(
      'P-LD4',
      (u) => lot(u, 'expired = 1'),
      (u) => lot(u, 'expired = 0'),
      async (u) => db.svc('admin_adjust_credits', [u.orgId, await db.platformAdmin(), 1, 'M7 drift test', key]),
      'D1',
    );
  });

  it('P-LD5 (mutation): a T-L2 copy that maps refund to nothing -> D5', async () => {
    const u = await db.createUser('Rev3 P-LD5');
    const p = await db.buyPack(u.orgId, 5);
    const { def } = await db.one<{ def: string }>(
      `select pg_get_functiondef('app.lot_apply_ledger()'::regprocedure) as def`,
    );
    const marker = "case when new.type = 'refund'";
    expect(def.split(marker).length).toBe(2);
    await db.asAdmin([def.replace(marker, "case when false and new.type = 'refund'")]);
    try {
      const before = await fingerprints(db);
      const key = `refund_m7_mut_${randomUUID()}`;
      const e = await failure(db.refundPack(p.paymentId, 1, 129, key));
      await expectDrift(e, 'D5', u.orgId);
      expect(await fingerprints(db)).toEqual(before);
      results.mutation = { code: e.code, detail: e.detail?.replace(/[0-9a-f-]{36}/g, '<uuid>') };
    } finally {
      await db.asAdmin([def]);
    }
    await db.refundPack(p.paymentId, 1, 129);
    await poolEqualsAggregate(db, u.orgId);
  });

  it('P-LD6: a direct purchased ledger row of an unmapped type -> LOT_UNMAPPED_TYPE, nothing written', async () => {
    const u = await db.createUser('Rev3 P-LD6');
    await db.buyPack(u.orgId, 5);
    const b = await balance(db, u.orgId);
    const before = await fingerprints(db);
    const e = await failure(
      db.asAdmin([
        `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before,
           available_after, held_before, held_after, idempotency_key)
         values ('${u.orgId}', 'subscription_expiry', 'purchased', -1, ${b.purchased_available},
           ${b.purchased_available - 1}, 0, 0, 'm7_unmapped_${randomUUID()}')`,
      ]),
    );
    expect(e.code).toBe('P0001');
    expect(e.message).toMatch(/^LOT_UNMAPPED_TYPE: /);
    expect(await fingerprints(db)).toEqual(before);
    await poolEqualsAggregate(db, u.orgId);
  });

  it('P-LD7: drift in one organisation stops the whole expiry sweep (D-R3-3 Option A)', async () => {
    const x = await db.createUser('Rev3 P-LD7 drifted');
    const y = await db.createUser('Rev3 P-LD7 clean');
    const expire = async (u: User) => {
      await db.buyPack(u.orgId, 5);
      const h = await db.hold(u);
      const { job_id } = await db.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
        h.generation_job_id,
      ]);
      // An expired purchased reservation whose job ended outside the queue (sweep candidates).
      await db.asAdmin(
        [
          `update public.jobs set status = 'dead' where id = '${job_id}'`,
          `update public.credit_reservations set expires_at = now() - interval '1 hour'
            where id = (select reservation_id from public.generation_jobs where id = '${h.generation_job_id}')`,
        ],
        true,
      );
    };
    await expire(x);
    await expire(y);
    await db.asAdmin(bal(x, 'purchased_available = purchased_available + 1'), true);
    const before = await fingerprints(db);
    const e = await failure(db.svc('sweep_expired_reservations', []));
    await expectDrift(e, 'D2', x.orgId);
    expect(await fingerprints(db)).toEqual(before);
    const stillHeld = await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_reservations where organisation_id = $1 and status = 'held'`,
      [y.orgId],
    );
    expect(stillHeld.n, 'the clean organisation was not swept either (whole batch rolled back)').toBe(1);
    await db.asAdmin(bal(x, 'purchased_available = purchased_available - 1'), true);
    const swept = await db.svc<number>('sweep_expired_reservations', []);
    expect(swept).toBeGreaterThanOrEqual(2);
    await poolEqualsAggregate(db, x.orgId);
    await poolEqualsAggregate(db, y.orgId);
    results.optionA = { code: e.code, swept_after_undo: swept };
  });

  // -------------------------------------------------------------------------
  // Injected trigger failures (§8.5): full rollback, then a retry succeeds exactly once.
  // -------------------------------------------------------------------------
  async function injected(
    trigger: string,
    fn: string,
    cond: (u: User) => string,
    prepare: (u: User) => Promise<void>,
    call: (u: User) => Promise<unknown>,
    retryCheck: (u: User, first: unknown, second: unknown) => Promise<void>,
  ) {
    const u = await db.createUser(`Rev3 inject ${trigger}`);
    const other = await db.createUser(`Rev3 inject ${trigger} other`);
    await prepare(u);
    await prepare(other);
    const restore = await patchFunction(
      db,
      fn,
      `  if ${cond(u)} then raise exception 'M7_INJECTED_TRIGGER_FAILURE_${trigger}'; end if;`,
    );
    let e: PgError;
    try {
      const before = await fingerprints(db);
      e = await failure(call(u));
      expect(e.message).toBe(`M7_INJECTED_TRIGGER_FAILURE_${trigger}`);
      expect(await fingerprints(db)).toEqual(before);
      const idle = await db.sql(
        `select pid from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`,
      );
      expect(idle).toEqual([]);
      await call(other);
    } finally {
      await restore();
    }
    const first = await call(u);
    const second = await call(u);
    await retryCheck(u, first, second);
    await postconditionsHold(db);
    (results.injected ??= {} as Record<string, unknown>) as Record<string, unknown>;
    (results.injected as Record<string, unknown>)[trigger] = { error: e.message, retried: true };
  }

  it('T-A failure: invoice allocation rolls back; retry allocates exactly one allowance', async () => {
    const start = anchor();
    const end = new Date(new Date(start).getTime() + 30 * 24 * HOUR).toISOString();
    const sub = (u: User) => `sub_m7_inject_${u.orgId}`;
    await injected(
      'TA',
      'app.lot_sync_allowance()',
      (u) => `new.organisation_id = '${u.orgId}'`,
      async (u) =>
        void (await db.svc('sync_subscription', [
          u.orgId,
          sub(u),
          'plan_monthly',
          'active',
          start,
          start,
          end,
          false,
          null,
        ])),
      (u) =>
        db.svc('record_invoice_paid', [u.orgId, sub(u), `in_m7_inject_${u.orgId}`, start, end, db.paymentJson(200)]),
      async (u) => {
        const n = await db.one<{ a: number; g: number }>(
          `select (select count(*)::int from public.subscription_allowances where organisation_id = $1) as a,
                  (select count(*)::int from public.credit_grants where organisation_id = $1 and source = 'subscription') as g`,
          [u.orgId],
        );
        expect(n).toEqual({ a: 1, g: 1 });
      },
    );
  });

  it('T-L1 failure: pack grant rolls back; retry with the same session id grants exactly once', async () => {
    await injected(
      'TL1',
      'app.lot_stamp_ledger()',
      (u) => `new.organisation_id = '${u.orgId}'`,
      async () => {},
      (u) => db.svc('grant_purchased_credits', [u.orgId, 'credits_5', `cs_m7_inject_${u.orgId}`, db.paymentJson(645)]),
      async (u, first, second) => {
        expect((first as { duplicate: boolean }).duplicate).toBe(false);
        expect((second as { duplicate: boolean }).duplicate).toBe(true);
        const n = await db.one<{ n: number }>(
          `select count(*)::int as n from public.credit_transactions where organisation_id = $1`,
          [u.orgId],
        );
        expect(n.n).toBe(1);
        await poolEqualsAggregate(db, u.orgId);
      },
    );
  });

  it('T-L2 failure on the second row of a refund during an open dispute: both rows roll back', async () => {
    const packs = new Map<string, { paymentId: string }>();
    await injected(
      'TL2',
      'app.lot_apply_ledger()',
      (u) => `new.organisation_id = '${u.orgId}' and new.type = 'refund'`,
      async (u) => {
        const p = await db.buyPack(u.orgId, 5);
        await db.dispute(p, `dp_m7_${randomUUID()}`, 'needs_response');
        packs.set(u.orgId, p);
      },
      (u) => db.refundPack(packs.get(u.orgId)!.paymentId, 5, 645, `refund_m7_inject_${u.orgId}`),
      async (u, first, second) => {
        expect((first as { duplicate: boolean }).duplicate).toBe(false);
        expect((second as { duplicate: boolean }).duplicate).toBe(true);
        const n = await db.one<{ n: number }>(
          `select count(*)::int as n from public.credit_transactions
            where organisation_id = $1 and type in ('dispute_release', 'refund')`,
          [u.orgId],
        );
        expect(n.n).toBe(2);
        await poolEqualsAggregate(db, u.orgId);
      },
    );
  });

  it('T-R failure: a purchased hold rolls back; retry with the same key holds exactly once', async () => {
    const args = new Map<string, unknown[]>();
    await injected(
      'TR',
      'app.lot_stamp_reservation()',
      (u) => `new.organisation_id = '${u.orgId}'`,
      async (u) => {
        await db.buyPack(u.orgId, 5);
        args.set(u.orgId, [...(await db.prepareGeneration(u)), `gen_m7_inject_${u.orgId}`]);
      },
      (u) => db.svc('request_generation', args.get(u.orgId)!),
      async (u, first, second) => {
        expect((first as { generation_job_id: string }).generation_job_id).toBe(
          (second as { generation_job_id: string }).generation_job_id,
        );
        const n = await db.one<{ n: number }>(
          `select count(*)::int as n from public.credit_reservations where organisation_id = $1`,
          [u.orgId],
        );
        expect(n.n).toBe(1);
        await poolEqualsAggregate(db, u.orgId);
        await stampedCorrectly(db, u.orgId);
      },
    );
  });

  it('the database ends reconciled', async () => {
    await postconditionsHold(db);
  });
});

// ---------------------------------------------------------------------------
describe('Revision 3: rollback refuses on drift, rolls back cleanly, re-applies losslessly', () => {
  let db: Db;
  let lotsBefore: unknown[];

  beforeAll(async () => {
    db = await createDb('rev3_rollback');
    await db.setGenerationEnabled(true);
    await buildAtoG(db);
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    // Traffic after the apply: rows stamped by the triggers, lots maintained by them.
    const u = await db.createUser('Rev3 rollback traffic');
    await db.buyPack(u.orgId, 10);
    await db.consume(u);
    await db.hold(u);
    await db.subscribe(u.orgId, 'plan_monthly', anchor());
    await postconditionsHold(db);
  });
  afterAll(async () => {
    await saveEvidence(with72 ? 'rev3-triggers-on-7.2' : 'rev3-triggers', results);
    if (db && !keep) await dropDb(db);
    await closeHarness();
  });

  const lotState = () =>
    db.sql(
      `select organisation_id, source::text, allowance_id, granted, consumed, held, expired, restricted, revoked, status
         from public.credit_grants order by organisation_id, source, allowance_id nulls first`,
    );

  it('refuses while drift exists and changes nothing', async () => {
    lotsBefore = await lotState();
    const u = await db.one<{ organisation_id: string }>(
      `select organisation_id from public.credit_grants where source = 'purchased_pool' order by organisation_id limit 1`,
    );
    await db.asAdmin(
      [
        `update public.credit_balances set purchased_available = purchased_available + 1 where organisation_id = '${u.organisation_id}'`,
      ],
      true,
    );
    const before = await fingerprints(db);
    const schemaBefore = await lotObjects(db);
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100(), [ROLLBACK_AS]: await rollback3100() });
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/M7_ROLLBACK_CHECK_FAILED precondition reconcile/);
    expect(await fingerprints(db)).toEqual(before);
    expect(await lotObjects(db)).toEqual(schemaBefore);
    expect((await migrationVersions(db)).at(-1)).toBe('20261216003100');
    results.rollbackRefused = { exit: r.code, message: /M7_ROLLBACK_CHECK_FAILED[^:]*/.exec(r.output)?.[0] };
    // Test hygiene only.
    await db.asAdmin(
      [
        `update public.credit_balances set purchased_available = purchased_available - 1 where organisation_id = '${u.organisation_id}'`,
      ],
      true,
    );
  });

  it('rolls back when reconciliation is clean: no lot object remains, ledger untouched', async () => {
    const ledger = (await dataFingerprints(db)).ledger_global;
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100(), [ROLLBACK_AS]: await rollback3100() });
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    expect(await lotObjects(db)).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });
    expect((await dataFingerprints(db)).ledger_global).toEqual(ledger);
    const triggers = await db.sql(`select tgname from pg_trigger where tgname like 'credit_lot_%'`);
    expect(triggers).toEqual([]);
    const drift = await db.asService(async (c) => (await c.query(`select * from public.reconcile_balances()`)).rows);
    expect(drift).toEqual([]);
    // Credit operations on the 3000 schema after the rollback.
    const u = await db.createUser('Rev3 after rollback');
    await db.buyPack(u.orgId, 5);
    await db.consume(u);
    results.rollback = { exit: r.code, ms: r.ms };
  });

  it('re-applying 3100 re-derives the same lots, and the triggers work again', async () => {
    const r = await applyWithCli(db, {
      [MIGRATION_3100]: await migration3100(),
      [ROLLBACK_AS]: await rollback3100(),
      [REAPPLY_AS]: await migration3100(),
    });
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    await postconditionsHold(db);
    const after = (await lotState()) as { organisation_id: string }[];
    const created = new Set(
      (
        await db.sql<{ organisation_id: string }>(
          `select o.id as organisation_id from public.organisations o where o.name = 'Rev3 after rollback'`,
        )
      ).map((o) => o.organisation_id),
    );
    expect(after.filter((l) => !created.has(l.organisation_id))).toEqual(lotsBefore);
    const u = await db.createUser('Rev3 after re-apply');
    await db.buyPack(u.orgId, 5);
    await db.consume(u);
    await poolEqualsAggregate(db, u.orgId);
    await stampedCorrectly(db, u.orgId);
    await postconditionsHold(db);
    results.reapply = { exit: r.code, ms: r.ms, lots: after.length };
  });
});
