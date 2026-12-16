/**
 * R1c (spec §10.3, §10.4): negative precondition fixtures N1-N10h and H, each in its own database
 * cloned from 3000, corrupted by direct SQL as the local superuser (replica mode where an
 * append-only or guard trigger would block it, in the throwaway database only).
 *
 * Every fixture except N10h must be refused, and the database must be unchanged (as in R3).
 * N10h is the documented residual U11 and must be ACCEPTED.
 * Recorded for each fixture: the check that aborted (the first failing one, in file order), every
 * check that reports rows when run on its own, and for N10 the result of each revision of P3c (iii).
 * Fixtures marked ′ are additional, ledger-consistent variants (not in the spec), recorded as evidence.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  createDb,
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
import { allowances } from './fixtures';
import { firingChecks, postconditionsHold, saveEvidence, voidCheckRevisions } from './checks';

const results: Record<string, unknown> = {};

afterAll(async () => {
  await saveEvidence('r1c', results);
  await closeHarness();
});

const subUuid = async (db: Db, stripeSubId: string) =>
  (await db.one<{ id: string }>(`select id from public.subscriptions where stripe_subscription_id = $1`, [stripeSubId]))
    .id;

/** A subscriber whose first allowance has `consumed` credits used (default 5: nothing available). */
async function subscriber(db: Db, name: string, p0: string, consumed = 5) {
  await db.setClock(p0);
  const u = await db.createUser(name);
  const s = await db.subscribe(u.orgId, 'plan_monthly', p0);
  await db.setClock(plusMs(p0, HOUR));
  for (let i = 0; i < consumed; i++) await db.consume(u);
  const a = (await allowances(db, u.orgId))[0];
  const S = await subUuid(db, s.subId);
  return { u, s, a, S, p0, p1: addMonths(p0, 1) };
}

/**
 * checks: the check(s) §10.3 names for the fixture; each must fire when run on its own.
 * firstFailing: for N2, N3, N4, N8, N10c and N10f, the earlier check that §10.3 (as corrected by
 * the owner's Option A decision) records as the first to fail in execution order.
 */
type Expect = { refused: true; checks: string[]; firstFailing?: string } | { refused: false };

async function runFixture(name: string, expected: Expect, build: (db: Db) => Promise<void>, n10 = false) {
  const db = await createDb(`r1c_${name.replace('′', 'x').toLowerCase()}`);
  try {
    await db.setGenerationEnabled(true);
    await build(db);
    await db.setClock(null);
    const firing = await firingChecks(db);
    const revisions = n10 ? await voidCheckRevisions(db) : undefined;
    const before = await evidence(db);
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    const aborted = /M7_CHECK_FAILED ([^:]+):/.exec(r.output)?.[1] ?? null;
    const record: Record<string, unknown> = {
      exit: r.code,
      aborted_at: aborted,
      expected: expected.refused ? expected.checks : 'accepted',
      expected_first_failing: expected.refused ? (expected.firstFailing ?? expected.checks) : null,
      firing_in_isolation: Object.fromEntries(Object.entries(firing).map(([k, v]) => [k, v])),
      revisions,
    };
    results[name] = record;
    console.log(
      `${name}: exit ${r.code}; aborted at ${aborted ?? '-'}; expected ${JSON.stringify(record.expected)}; ` +
        `firing alone: ${Object.keys(firing).join(', ') || 'none'}${revisions ? `; ${JSON.stringify(revisions)}` : ''}`,
    );

    if (!expected.refused) {
      if (r.code !== 0) console.log(r.output);
      expect(r.code, `${name} must be accepted`).toBe(0);
      await postconditionsHold(db);
      return record;
    }
    // Refused, with the database exactly as before (R3 criteria).
    expect(r.code, `${name} must be refused`).not.toBe(0);
    expect(r.output).toMatch(/M7_CHECK_FAILED/);
    const after = await evidence(db);
    expect(after, `${name}: database unchanged`).toEqual(before);
    expect(await lotObjects(db)).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });
    expect(await leftovers(db)).toEqual([]);
    // Each named check catches the corruption on its own.
    for (const c of expected.checks) expect(Object.keys(firing), `${name}: ${c} fires`).toContain(c);
    // Spec §10.3 (Option A correction): the first failing check in execution order.
    if (expected.firstFailing) expect(aborted, `${name}: first failing check`).toBe(expected.firstFailing);
    else expect(expected.checks, `${name}: aborted at ${aborted}`).toContain(aborted);
    return record;
  } finally {
    if (process.env.M7_KEEP !== '1') await dropDb(db);
  }
}

const P0 = '2026-02-01T00:00:00.000Z';
const P3C = 'P3c allowance status';

describe('R1c: refusal fixtures', () => {
  it('N1 missing balance', async () => {
    await runFixture(
      'N1',
      { refused: true, checks: ['P5d purchased reservation without balance', 'P4 purchased rows without balance'] },
      async (db) => {
        const u = await db.createUser('N1');
        await db.buyPack(u.orgId, 5);
        await db.hold(u);
        await db.asAdmin([`delete from public.credit_balances where organisation_id = '${u.orgId}'`], true);
      },
    );
  });

  it('N2 missing history', async () => {
    await runFixture(
      'N2',
      {
        refused: true,
        checks: ['P5e purchased reservation without granting history'],
        firstFailing: 'P1 reconcile_balances',
      },
      async (db) => {
        const x = await subscriber(db, 'N2', P0, 1);
        const v = await db.one<{ id: string }>(
          `select id from public.pif_versions where organisation_id = $1 limit 1`,
          [x.u.orgId],
        );
        await db.asAdmin([
          `insert into public.credit_reservations (organisation_id, source, pif_version_id, status, expires_at, idempotency_key)
         values ('${x.u.orgId}', 'purchased', '${v.id}', 'held', now() + interval '1 hour', 'm7_n2')`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, reservation_id, idempotency_key)
         select organisation_id, 'reservation', 'purchased', -1, 1, 0, 0, 1, id, 'm7_n2:reservation'
           from public.credit_reservations where idempotency_key = 'm7_n2'`,
        ]);
      },
    );
  });

  it('N2′ missing history, ledger-consistent (released reservation)', async () => {
    await runFixture(
      'N2′',
      { refused: true, checks: ['P5e purchased reservation without granting history'] },
      async (db) => {
        const x = await subscriber(db, 'N2x', P0, 1);
        const v = await db.one<{ id: string }>(
          `select id from public.pif_versions where organisation_id = $1 limit 1`,
          [x.u.orgId],
        );
        await db.asAdmin([
          `insert into public.credit_reservations (organisation_id, source, pif_version_id, status, expires_at, idempotency_key, settled_at)
         values ('${x.u.orgId}', 'purchased', '${v.id}', 'released', now() + interval '1 hour', 'm7_n2x', now())`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, reservation_id, idempotency_key)
         select organisation_id, 'reservation', 'purchased', -1, 1, 0, 0, 1, id, 'm7_n2x:reservation'
           from public.credit_reservations where idempotency_key = 'm7_n2x'`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, reservation_id, idempotency_key)
         select organisation_id, 'release', 'purchased', 1, 0, 1, 1, 0, id, 'm7_n2x:release'
           from public.credit_reservations where idempotency_key = 'm7_n2x'`,
        ]);
      },
    );
  });

  it('N3 allowance held +1', async () => {
    await runFixture(
      'N3',
      {
        refused: true,
        checks: ['P3a allowance counters', 'P6 held reservations'],
        firstFailing: 'P1 reconcile_balances',
      },
      async (db) => {
        const x = await subscriber(db, 'N3', P0, 1);
        await db.asAdmin([`update public.subscription_allowances set held = held + 1 where id = '${x.a.id}'`]);
      },
    );
  });

  it('N4 allowance restricted +1, expired -1', async () => {
    await runFixture(
      'N4',
      { refused: true, checks: ['P3a allowance counters'], firstFailing: 'P1 reconcile_balances' },
      async (db) => {
        const x = await subscriber(db, 'N4', P0, 3);
        await db.setClock(plusMs(x.p1, HOUR));
        await db.ensure(x.u.orgId);
        expect((await allowances(db, x.u.orgId))[0]).toMatchObject({ expired: 2, status: 'expired' });
        await db.asAdmin([
          `update public.subscription_allowances set restricted = restricted + 1, expired = expired - 1 where id = '${x.a.id}'`,
        ]);
      },
    );
  });

  it('N5 voided without audit', async () => {
    await runFixture('N5', { refused: true, checks: [P3C] }, async (db) => {
      const x = await subscriber(db, 'N5', P0);
      await db.asAdmin([`update public.subscription_allowances set status = 'voided' where id = '${x.a.id}'`]);
    });
  });

  it('N6 expired with period_end in the future', async () => {
    await runFixture('N6', { refused: true, checks: [P3C] }, async (db) => {
      await db.setClock(null);
      const now = (await db.one<{ t: Date }>(`select now() - interval '1 hour' as t`)).t.toISOString();
      const u = await db.createUser('N6');
      await db.subscribe(u.orgId, 'plan_monthly', now);
      for (let i = 0; i < 5; i++) await db.consume(u);
      const a = (await allowances(db, u.orgId))[0];
      await db.asAdmin([`update public.subscription_allowances set status = 'expired' where id = '${a.id}'`]);
    });
  });

  it('N7 (subscription, refund) ledger row', async () => {
    await runFixture('N7', { refused: true, checks: ['P3b ledger row shapes'] }, async (db) => {
      const x = await subscriber(db, 'N7', P0, 1);
      await db.asAdmin([
        `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, allowance_id, idempotency_key, reason)
         values ('${x.u.orgId}', 'refund', 'subscription', 0, 4, 4, 0, 0, '${x.a.id}', 'm7_n7', 'M7 N7 corruption')`,
      ]);
    });
  });

  it('N8 consumed reservation without its pif_generation row', async () => {
    await runFixture(
      'N8',
      { refused: true, checks: ['P5c reservation settlement rows'], firstFailing: 'P1 reconcile_balances' },
      async (db) => {
        const u = await db.createUser('N8');
        await db.buyPack(u.orgId, 5);
        await db.consume(u);
        await db.asAdmin(
          [`delete from public.credit_transactions where organisation_id = '${u.orgId}' and type = 'pif_generation'`],
          true,
        );
      },
    );
  });

  it('N9 extra ledger column', async () => {
    await runFixture('N9', { refused: true, checks: ['C0 credit_transactions columns'] }, async (db) => {
      const u = await db.createUser('N9');
      await db.buyPack(u.orgId, 5);
      await db.asAdmin([`alter table public.credit_transactions add column m7_extra integer`]);
    });
  });

  it('N10a audit row and invoice of another organisation', async () => {
    await runFixture(
      'N10a',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10a X', P0);
        await db.setClock(P0);
        const y = await db.createUser('N10a Y');
        const ys = await db.subscribe(y.orgId, 'plan_monthly', P0);
        await db.asAdmin([
          `update public.payments set subscription_id = '${x.S}' where id = '${ys.paymentId}'`,
          `insert into public.audit_logs (organisation_id, actor_type, action, target_table, target_id, metadata)
         values ('${y.orgId}', 'stripe', 'credit.allowance_voided', 'payments', 'refund:ch_m7_n10a:200',
                 jsonb_build_object('payment_id', '${ys.paymentId}', 'voided', 1))`,
          `update public.subscription_allowances set status = 'voided' where id = '${x.a.id}'`,
        ]);
      },
      true,
    );
  });

  it('N10b credit_pack payment naming the subscription, lost pack dispute', async () => {
    await runFixture(
      'N10b',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10b', P0);
        const pk = await db.buyPack(x.u.orgId, 5);
        await db.dispute(pk, 'dp_m7_n10b', 'lost');
        await db.asAdmin([
          `update public.payments set subscription_id = '${x.S}', period_start = '${P0}', period_end = '${x.p1}' where id = '${pk.paymentId}'`,
          `update public.subscription_allowances set status = 'voided' where id = '${x.a.id}'`,
        ]);
      },
      true,
    );
  });

  it('N10c allowance inserted after a genuine full refund', async () => {
    await runFixture(
      'N10c',
      { refused: true, checks: [P3C], firstFailing: 'P3a allowance counters' },
      async (db) => {
        const x = await subscriber(db, 'N10c', P0);
        await db.chargeRefund(x.s, 200);
        await db.asAdmin(
          [
            `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
             granted, expired, status)
           values ('${x.u.orgId}', '${x.S}', 90, '${plusMs(P0, 24 * HOUR)}', '${x.p1}', 5, 5, 'voided')`,
          ],
          true,
        );
      },
      true,
    );
  });

  it('N10c′ as N10c, with allocation and expiry ledger rows for the inserted allowance', async () => {
    await runFixture(
      'N10c′',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10cx', P0);
        await db.chargeRefund(x.s, 200);
        await db.asAdmin(
          [
            `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
             granted, expired, status)
           values ('${x.u.orgId}', '${x.S}', 90, '${plusMs(P0, 24 * HOUR)}', '${x.p1}', 5, 5, 'voided')`,
            `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
             held_before, held_after, allowance_id, idempotency_key)
           select organisation_id, 'subscription_allocation', 'subscription', 5, 0, 5, 0, 0, id, 'm7_n10cx:alloc'
             from public.subscription_allowances where period_index = 90 and subscription_id = '${x.S}'`,
            `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
             held_before, held_after, allowance_id, idempotency_key)
           select organisation_id, 'subscription_expiry', 'subscription', -5, 5, 0, 0, 0, id, 'm7_n10cx:expire'
             from public.subscription_allowances where period_index = 90 and subscription_id = '${x.S}'`,
          ],
          true,
        );
      },
      true,
    );
  });

  it('N10d allowance_voided audit with the wrong target and actor', async () => {
    await runFixture(
      'N10d',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10d', P0);
        await db.asAdmin([
          `insert into public.audit_logs (organisation_id, actor_type, action, target_table, target_id, metadata)
         values ('${x.u.orgId}', 'admin', 'credit.allowance_voided', 'credit_balances', '${x.u.orgId}',
                 jsonb_build_object('payment_id', '${x.s.paymentId}', 'voided', 1))`,
          `update public.subscription_allowances set status = 'voided' where id = '${x.a.id}'`,
        ]);
      },
      true,
    );
  });

  it("N10e expiry row naming another subscription's invoice", async () => {
    await runFixture(
      'N10e',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10e X', P0, 3);
        await db.setClock(P0);
        const z = await db.createUser('N10e Z');
        const zs = await db.subscribe(z.orgId, 'plan_monthly', P0);
        await db.asAdmin([
          `insert into public.audit_logs (organisation_id, actor_type, action, target_table, target_id, metadata)
         values ('${x.u.orgId}', 'stripe', 'credit.allowance_voided', 'payments', 'refund:ch_m7_n10e:200',
                 jsonb_build_object('payment_id', '${x.s.paymentId}', 'voided', 1))`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, allowance_id, payment_id, idempotency_key)
         values ('${x.u.orgId}', 'subscription_expiry', 'subscription', -2, 2, 0, 0, 0, '${x.a.id}', '${zs.paymentId}',
                 'refund:ch_m7_n10e:200:${x.a.id}')`,
          `update public.subscription_allowances set expired = expired + 2, status = 'voided' where id = '${x.a.id}'`,
        ]);
      },
      true,
    );
  });

  it('N10f audit row and allowance in one transaction (equal timestamps)', async () => {
    await runFixture(
      'N10f',
      { refused: true, checks: [P3C], firstFailing: 'P3a allowance counters' },
      async (db) => {
        const x = await subscriber(db, 'N10f', P0);
        await db.asAdmin([
          `insert into public.audit_logs (organisation_id, actor_type, action, target_table, target_id, metadata)
         values ('${x.u.orgId}', 'stripe', 'credit.allowance_voided', 'payments', 'refund:ch_m7_n10f:200',
                 jsonb_build_object('payment_id', '${x.s.paymentId}', 'voided', 1))`,
          `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
           granted, expired, status)
         values ('${x.u.orgId}', '${x.S}', 91, '${plusMs(P0, 48 * HOUR)}', '${x.p1}', 5, 5, 'voided')`,
        ]);
      },
      true,
    );
  });

  it('N10f′ as N10f, with allocation and expiry ledger rows (no voiding key) in the same transaction', async () => {
    await runFixture(
      'N10f′',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10fx', P0);
        await db.asAdmin([
          `insert into public.audit_logs (organisation_id, actor_type, action, target_table, target_id, metadata)
         values ('${x.u.orgId}', 'stripe', 'credit.allowance_voided', 'payments', 'refund:ch_m7_n10fx:200',
                 jsonb_build_object('payment_id', '${x.s.paymentId}', 'voided', 1))`,
          `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end,
           granted, expired, status)
         values ('${x.u.orgId}', '${x.S}', 91, '${plusMs(P0, 48 * HOUR)}', '${x.p1}', 5, 5, 'voided')`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, allowance_id, idempotency_key)
         select organisation_id, 'subscription_allocation', 'subscription', 5, 0, 5, 0, 0, id, 'm7_n10fx:alloc'
           from public.subscription_allowances where period_index = 91 and subscription_id = '${x.S}'`,
          `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after,
           held_before, held_after, allowance_id, idempotency_key)
         select organisation_id, 'subscription_expiry', 'subscription', -5, 5, 0, 0, 0, id, 'm7_n10fx:expire'
           from public.subscription_allowances where period_index = 91 and subscription_id = '${x.S}'`,
        ]);
      },
      true,
    );
  });

  it('N10g expired by expire_allowances, then relabelled voided', async () => {
    await runFixture(
      'N10g',
      { refused: true, checks: [P3C] },
      async (db) => {
        const x = await subscriber(db, 'N10g', P0, 2);
        await db.setClock(plusMs(x.p1, HOUR));
        await db.ensure(x.u.orgId);
        const n = await db.one<{ n: number }>(
          `select count(*)::int as n from public.credit_transactions where idempotency_key = 'expire:' || $1`,
          [x.a.id],
        );
        expect(n.n, 'expire_allowances wrote its expire: row').toBe(1);
        await db.dispute(x.s, 'dp_m7_n10g', 'lost');
        expect((await allowances(db, x.u.orgId))[0]).toMatchObject({ status: 'expired' });
        await db.asAdmin([`update public.subscription_allowances set status = 'voided' where id = '${x.a.id}'`]);
      },
      true,
    );
  });

  it('N10h (U11) S5 relabelled voided: accepted', async () => {
    await runFixture(
      'N10h',
      { refused: false },
      async (db) => {
        await db.setClock(P0);
        const u = await db.createUser('N10h');
        const s = await db.subscribe(u.orgId, 'plan_monthly', P0);
        await db.setClock(plusMs(P0, HOUR));
        await db.consume(u);
        await db.hold(u);
        await db.dispute(s, 'dp_m7_n10h', 'needs_response');
        await db.setClock(plusMs(s.end, HOUR));
        await db.ensure(u.orgId);
        const a = (await allowances(db, u.orgId))[0];
        const exp = await db.one<{ n: number }>(
          `select count(*)::int as n from public.credit_transactions where idempotency_key = 'expire:' || $1`,
          [a.id],
        );
        expect(exp.n, 'no expire: row (nothing available)').toBe(0);
        await db.dispute(s, 'dp_m7_n10h', 'lost');
        expect((await allowances(db, u.orgId))[0]).toMatchObject({ status: 'expired', expired: 3, restricted: 0 });
        await db.asAdmin([`update public.subscription_allowances set status = 'voided' where id = '${a.id}'`]);
      },
      true,
    );
  });

  it('H purchased_available +1', async () => {
    await runFixture('H', { refused: true, checks: ['P1 reconcile_balances'] }, async (db) => {
      const u = await db.createUser('H');
      await db.buyPack(u.orgId, 5);
      await db.asAdmin([
        `update public.credit_balances set purchased_available = purchased_available + 1 where organisation_id = '${u.orgId}'`,
      ]);
    });
  });
});
