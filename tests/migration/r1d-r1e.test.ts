/**
 * R1d (legitimate voids still pass) and R1e (known fail-safe refusal L8), spec §10.4.
 *
 * L1-L7 are built only through the existing functions, one transaction per step (L7 and L8 with
 * a second session that starts its transaction first). 3100 must accept L1-L7: P3c (i)-(v) report
 * nothing; L1, L3, L5 and L7 are accepted by (α), L2 and L4 by (β); L7 would have been refused by
 * revision 2.1's `>=`. L8 must be refused by P3c (iii) with the database unchanged (U10).
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  evidence,
  HOUR,
  leftovers,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  plusMs,
  type Db,
} from './harness';
import { allowances, lots, shape } from './fixtures';
import { firingChecks, postconditionsHold, saveEvidence } from './checks';

const results: Record<string, unknown> = {};
afterAll(async () => {
  await saveEvidence('r1d-r1e', results);
  await closeHarness();
});

/** For each voided allowance of the organisation: is it accepted by (α), by (β), and by rev 2.1's >=? */
async function voidEvidence(db: Db, orgId: string) {
  return db.sql<{ period_index: number; status: string; alpha: boolean; beta: boolean; rev21: boolean }>(
    `with ev as (
       select a.id, l.created_at as l_at, a.created_at as a_at,
              exists (select 1 from public.credit_transactions t
                       where t.type = 'subscription_expiry' and t.allowance_id = a.id and t.payment_id = p.id
                         and t.organisation_id = a.organisation_id and t.created_at = l.created_at
                         and t.idempotency_key = case l.action
                               when 'credit.allowance_voided' then l.target_id || ':' || a.id::text
                               else 'dispute_lost:' || (l.metadata ->> 'stripe_dispute_id') || ':expire:' || a.id::text
                             end) as alpha
         from public.subscription_allowances a
         join public.payments p on p.kind = 'subscription_invoice' and p.organisation_id = a.organisation_id
          and p.subscription_id = a.subscription_id and a.period_start >= p.period_start and a.period_start < p.period_end
         join public.audit_logs l on l.organisation_id = a.organisation_id and l.actor_type = 'stripe'
          and l.target_table = 'payments'
          and ((l.action = 'credit.allowance_voided' and l.metadata ->> 'payment_id' = p.id::text)
            or (l.action = 'credit.dispute_removed' and l.target_id = p.id::text))
        where a.organisation_id = $1 and a.status = 'voided')
     select a.period_index, a.status::text,
            coalesce(bool_or(ev.alpha), false) as alpha,
            coalesce(bool_or(ev.l_at > ev.a_at), false) as beta,
            coalesce(bool_or(ev.l_at >= ev.a_at), false) as rev21
       from public.subscription_allowances a left join ev on ev.id = a.id
      where a.organisation_id = $1 and a.status = 'voided'
      group by a.id, a.period_index, a.status order by a.period_index`,
    [orgId],
  );
}

type Sub = Awaited<ReturnType<Db['subscribe']>>;

/**
 * The L7/L8 race: session V begins (and reads now()) first; session B then allocates the current
 * allowance of an annual subscription and commits; optionally `between` runs; V then records the
 * full refund of the annual invoice and commits.
 */
async function race(db: Db, u: { orgId: string }, s: Sub, between?: () => Promise<void>) {
  const v = await db.pool.connect();
  try {
    await v.query('begin');
    await v.query(`select set_config('role', 'service_role', true)`);
    await v.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const vStart = (await v.query(`select now() as t`)).rows[0].t as Date;
    const alloc = await db.ensure(u.orgId); // session B, own transaction, committed
    if (between) await between();
    const refund = (
      await v.query(`select public.record_charge_refund($1, $2, $3, $4) as r`, [s.pi, s.ch, 1800, 'M7 race refund'])
    ).rows[0].r;
    await v.query('commit');
    return { vStart, alloc, refund };
  } catch (e) {
    await v.query('rollback').catch(() => {});
    throw e;
  } finally {
    v.release();
  }
}

const M = (n: number) => addMonths('2026-01-05T00:00:00.000Z', n);

describe('R1d: legitimate voids still pass', () => {
  let db: Db;
  const orgs: Record<string, string> = {};

  it('builds L1-L7 through the existing functions', async () => {
    db = await createDb('r1d');
    await db.setGenerationEnabled(true);
    const monthly = async (name: string, p0: string, consumed: number, held = 0) => {
      await db.setClock(p0);
      const u = await db.createUser(name);
      const s = await db.subscribe(u.orgId, 'plan_monthly', p0);
      await db.setClock(plusMs(p0, HOUR));
      for (let i = 0; i < consumed; i++) await db.consume(u);
      for (let i = 0; i < held; i++) await db.hold(u);
      orgs[name] = u.orgId;
      return { u, s };
    };
    // L1: full refund with credits available (expiry row written).
    const l1 = await monthly('L1', M(0), 1);
    await db.chargeRefund(l1.s, 200);
    // L2: the same with nothing available (audit only, S8).
    const l2 = await monthly('L2', M(0), 5);
    await db.chargeRefund(l2.s, 200);
    // L3: lost dispute after open on an active allowance (S4).
    const l3 = await monthly('L3', M(0), 1, 1);
    await db.dispute(l3.s, 'dp_m7_L3', 'needs_response');
    await db.dispute(l3.s, 'dp_m7_L3', 'lost');
    // L4: lost dispute with no prior open, nothing available.
    const l4 = await monthly('L4', M(0), 5);
    await db.dispute(l4.s, 'dp_m7_L4', 'lost');
    // L5: annual invoice covering several allocated allowances, refunded mid-year.
    await db.setClock(M(0));
    const u5 = await db.createUser('L5');
    const s5 = await db.subscribe(u5.orgId, 'plan_annual', M(0));
    for (const m of [1, 2]) {
      await db.setClock(plusMs(M(m), HOUR));
      await db.ensure(u5.orgId);
    }
    await db.consume(u5);
    await db.chargeRefund(s5, 1800);
    orgs.L5 = u5.orgId;
    // L6: lost dispute on an already-expired allowance: stays expired (S5).
    const l6 = await monthly('L6', M(0), 2);
    await db.setClock(plusMs(M(1), HOUR));
    await db.ensure(l6.u.orgId);
    await db.dispute(l6.s, 'dp_m7_L6', 'lost');
    // L7: the race, with credits available.
    await db.setClock(M(0));
    const u7 = await db.createUser('L7');
    const s7 = await db.subscribe(u7.orgId, 'plan_annual', M(0));
    await db.setClock(plusMs(M(1), HOUR)); // a month not yet allocated
    const r7 = await race(db, u7, s7);
    orgs.L7 = u7.orgId;
    await db.setClock(null);

    const states: Record<string, unknown> = {};
    for (const [k, org] of Object.entries(orgs)) {
      states[k] = {
        allowances: (await allowances(db, org)).map((a) => [
          a.granted,
          a.consumed,
          a.held,
          a.expired,
          a.restricted,
          a.status,
        ]),
        voided: await voidEvidence(db, org),
      };
    }
    results.R1d_state = states;
    results.L7_race = { v_transaction_start: r7.vStart, refund: r7.refund };
    console.log(JSON.stringify(states, null, 1));

    const v = (k: string) => (states[k] as { voided: { alpha: boolean; beta: boolean; rev21: boolean }[] }).voided;
    // L1, L3, L5, L7 by (α); L2, L4 by (β); L6 has no voided allowance.
    for (const k of ['L1', 'L3', 'L5', 'L7']) {
      expect(v(k).length, `${k} voided`).toBeGreaterThan(0);
      expect(
        v(k).every((x) => x.alpha),
        `${k} accepted by (α)`,
      ).toBe(true);
    }
    for (const k of ['L2', 'L4']) {
      expect(v(k).length, `${k} voided`).toBeGreaterThan(0);
      expect(
        v(k).every((x) => !x.alpha && x.beta),
        `${k} accepted by (β) only`,
      ).toBe(true);
    }
    expect(v('L6')).toEqual([]);
    expect((await allowances(db, orgs.L6))[0].status).toBe('expired');
    // L7: the voiding transaction started before the allowance existed; rev 2.1's >= refuses it.
    expect(
      v('L7').some((x) => !x.beta && !x.rev21),
      'L7: l.created_at < a.created_at',
    ).toBe(true);
  });

  it('passes every precondition and applies 3100', async () => {
    const firing = await firingChecks(db);
    results.R1d_firing = firing;
    expect(firing).toEqual({});
    const before = await dataFingerprints(db);
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    console.log(`R1d apply: exit ${r.code} in ${r.ms} ms`);
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    const after = await dataFingerprints(db);
    expect(after.ledger_global).toEqual(before.ledger_global);
    expect(after.ledger_per_org).toEqual(before.ledger_per_org);
    await postconditionsHold(db);
    const lotStates: Record<string, unknown> = {};
    for (const [k, org] of Object.entries(orgs)) lotStates[k] = (await lots(db, org)).map(shape);
    results.R1d_lots = lotStates;
    console.log(JSON.stringify(lotStates));
  });

  afterAll(async () => {
    if (db && process.env.M7_KEEP !== '1') await dropDb(db);
  });
});

describe('R1e: known fail-safe refusal (L8, U10)', () => {
  it('refuses L8 at P3c (iii) and leaves the database unchanged', async () => {
    const db = await createDb('r1e');
    try {
      await db.setGenerationEnabled(true);
      await db.setClock(M(0));
      const u = await db.createUser('L8');
      const s = await db.subscribe(u.orgId, 'plan_annual', M(0));
      await db.setClock(plusMs(M(1), HOUR));
      const r = await race(db, u, s, async () => {
        for (let i = 0; i < 5; i++) await db.hold(u); // available 0 before V voids
      });
      await db.setClock(null);
      const a = await allowances(db, u.orgId);
      const voided = await voidEvidence(db, u.orgId);
      const expiryRows = await db.one<{ n: number }>(
        `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'subscription_expiry' and payment_id is not null`,
        [u.orgId],
      );
      const firing = await firingChecks(db);
      const before = await evidence(db);
      const apply = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
      const aborted = /M7_CHECK_FAILED ([^:]+):/.exec(apply.output)?.[1] ?? null;
      const detail = /M7_CHECK_FAILED [^:]+: (\[.*?\])/.exec(apply.output)?.[1] ?? null;
      results.L8 = {
        v_transaction_start: r.vStart,
        refund: r.refund,
        allowances: a.map((x) => [x.period_index, x.granted, x.consumed, x.held, x.expired, x.restricted, x.status]),
        voided,
        refund_expiry_rows: expiryRows.n,
        firing_in_isolation: firing,
        exit: apply.code,
        aborted_at: aborted,
        detail,
      };
      console.log(JSON.stringify(results.L8, null, 1));
      expect(expiryRows.n, 'no expiry row (nothing available)').toBe(0);
      expect(voided.length).toBe(1);
      expect(voided[0]).toMatchObject({ alpha: false, beta: false });
      expect(apply.code).not.toBe(0);
      expect(aborted).toBe('P3c allowance status');
      expect(detail).toContain(a.find((x) => x.status === 'voided')!.id);
      expect(await evidence(db)).toEqual(before);
      expect(await lotObjects(db)).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });
      expect(await leftovers(db)).toEqual([]);
    } finally {
      if (process.env.M7_KEEP !== '1') await dropDb(db);
    }
  });
});
