/**
 * R1b (spec §10.4): the dispute and refund matrix. Fixture I is one organisation per pack case
 * D1-D12 of §2.5, fixture J one per subscription case S1-S9, built only through the existing
 * functions. After 3100 every lot must equal its §2.5 "after" column (G/C/H/E/R/V -> remaining,
 * status) and every lot's remaining must equal the sum of its ledger rows.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  HOUR,
  migration3100,
  MIGRATION_3100,
  plusMs,
  type Db,
} from './harness';
import { allowances, balances, lots, payment, shape, type U } from './fixtures';
import { postconditionsHold } from './checks';

let db: Db;
type Case = {
  name: string;
  u: U;
  lot: unknown[];
  pre?: () => Promise<void>;
  payments?: [string, Record<string, unknown>][];
};
const cases: Case[] = [];
let before: Awaited<ReturnType<typeof dataFingerprints>>;
const errors: Record<string, string> = {};

// --- pack start states (§2.5): P (10) and Q (5) with `used` credits consumed ----------------
async function packs(name: string, used: number) {
  const u = await db.createUser(`Fixture I ${name}`);
  const P = await db.buyPack(u.orgId, 10);
  const Q = await db.buyPack(u.orgId, 5);
  for (let i = 0; i < used; i++) await db.consume(u);
  return { u, P, Q };
}

async function buildI() {
  await db.setClock('2026-01-20T10:00:00Z');
  {
    const { u, Q } = await packs('D1', 3);
    await db.dispute(Q, `dp_D1`, 'needs_response');
    cases.push({
      name: 'D1',
      u,
      lot: [15, 3, 0, 0, 5, 0, 7, 'active'],
      payments: [[Q.paymentId, { credits_restricted: 5 }]],
    });
  }
  {
    const { u, P } = await packs('D2', 11);
    await db.dispute(P, `dp_D2`, 'needs_response');
    cases.push({
      name: 'D2',
      u,
      lot: [15, 11, 0, 0, 4, 0, 0, 'active'],
      payments: [[P.paymentId, { credits_restricted: 4 }]],
    });
  }
  {
    const { u, P } = await packs('D2prime', 15);
    const n0 = await ledgerCount(u.orgId);
    await db.dispute(P, `dp_D2p`, 'needs_response');
    expect(await ledgerCount(u.orgId), 'D2′ writes no ledger row').toBe(n0);
    cases.push({
      name: 'D2′',
      u,
      lot: [15, 15, 0, 0, 0, 0, 0, 'exhausted'],
      payments: [[P.paymentId, { credits_restricted: 0 }]],
    });
  }
  {
    const { u, P } = await packs('D3', 11);
    await db.dispute(P, `dp_D3`, 'needs_response');
    await db.dispute(P, `dp_D3`, 'won');
    cases.push({
      name: 'D3',
      u,
      lot: [15, 11, 0, 0, 0, 0, 4, 'active'],
      payments: [[P.paymentId, { credits_restricted: 0 }]],
    });
  }
  const d4 = { credits_clawed_back: 4, refund_shortfall: 6, credits_restricted: 0 };
  {
    const { u, P } = await packs('D4', 11);
    await db.dispute(P, `dp_D4`, 'needs_response');
    await db.dispute(P, `dp_D4`, 'lost');
    cases.push({ name: 'D4', u, lot: [15, 11, 0, 0, 0, 4, 0, 'exhausted'], payments: [[P.paymentId, d4]] });
  }
  {
    const { u, P } = await packs('D5', 11);
    await db.dispute(P, `dp_D5`, 'lost');
    cases.push({ name: 'D5', u, lot: [15, 11, 0, 0, 0, 4, 0, 'exhausted'], payments: [[P.paymentId, d4]] });
  }
  {
    const { u, Q } = await packs('D6', 3);
    await db.dispute(Q, `dp_D6`, 'needs_response');
    await db.refundPack(Q.paymentId, 5, 645);
    cases.push({
      name: 'D6',
      u,
      lot: [15, 3, 0, 0, 0, 5, 7, 'active'],
      payments: [[Q.paymentId, { credits_restricted: 0, credits_clawed_back: 5 }]],
    });
  }
  {
    const { u, Q } = await packs('D6prime', 3);
    await db.dispute(Q, `dp_D6p`, 'needs_response');
    await db.refundPack(Q.paymentId, 2, 258);
    await db.dispute(Q, `dp_D6p`, 'lost');
    cases.push({
      name: 'D6′',
      u,
      lot: [15, 3, 0, 0, 0, 5, 7, 'active'],
      payments: [[Q.paymentId, { credits_clawed_back: 5, refund_shortfall: 0, credits_restricted: 0 }]],
    });
  }
  {
    const { u, P } = await packs('D7', 11);
    await db.dispute(P, `dp_D7`, 'needs_response');
    await db.dispute(P, `dp_D7`, 'lost');
    const r = await db.refundPack(P.paymentId, 10, 1290);
    expect(r, 'D7 refund').toMatchObject({ removed: 0 });
    const zero = await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'refund' and quantity = 0`,
      [u.orgId],
    );
    expect(zero.n, 'D7 writes a zero-quantity refund row').toBe(1);
    cases.push({ name: 'D7', u, lot: [15, 11, 0, 0, 0, 4, 0, 'exhausted'], payments: [[P.paymentId, d4]] });
  }
  {
    const { u, P } = await packs('D8', 11);
    await db.refundPack(P.paymentId, 10, 1290);
    cases.push({
      name: 'D8',
      u,
      lot: [15, 11, 0, 0, 0, 4, 0, 'exhausted'],
      payments: [[P.paymentId, { credits_clawed_back: 4, refund_shortfall: 6 }]],
    });
  }
  {
    const u = await db.createUser('Fixture I D8prime');
    const A = await db.buyPack(u.orgId, 5);
    await db.buyPack(u.orgId, 5);
    for (let i = 0; i < 5; i++) await db.consume(u);
    await db.refundPack(A.paymentId, 5, 645);
    cases.push({
      name: 'D8′',
      u,
      lot: [10, 5, 0, 0, 0, 5, 0, 'exhausted'],
      payments: [[A.paymentId, { credits_clawed_back: 5 }]],
    });
  }
  {
    const { u, Q } = await packs('D9', 3);
    await db.dispute(Q, `dp_D9`, 'needs_response');
    await db.adjust(u.orgId, 2);
    cases.push({
      name: 'D9',
      u,
      lot: [17, 3, 0, 0, 5, 0, 9, 'active'],
      payments: [[Q.paymentId, { credits_restricted: 5 }]],
    });
  }
  {
    const { u } = await packs('D10', 3);
    try {
      await db.adjust(u.orgId, -13);
      errors.D10 = 'no error';
    } catch (e) {
      errors.D10 = (e as Error).message;
    }
    await db.adjust(u.orgId, -2);
    cases.push({ name: 'D10', u, lot: [15, 3, 0, 0, 0, 2, 10, 'active'] });
  }
  {
    const { u, Q } = await packs('D11', 3);
    const held = await db.hold(u);
    await db.dispute(Q, `dp_D11`, 'needs_response');
    expect(await balances(db, u.orgId)).toMatchObject({
      purchased_available: 6,
      purchased_held: 1,
      purchased_restricted: 5,
    });
    await db.settle(held.generation_job_id, 'fatal');
    cases.push({
      name: 'D11',
      u,
      lot: [15, 3, 0, 0, 5, 0, 7, 'active'],
      payments: [[Q.paymentId, { credits_restricted: 5 }]],
    });
  }
  {
    const { u, Q } = await packs('D12', 3);
    await db.dispute(Q, `dp_D12`, 'needs_response');
    const n0 = await ledgerCount(u.orgId);
    const dup = await db.dispute(Q, `dp_D12`, 'needs_response');
    expect(await ledgerCount(u.orgId), 'D12 writes no ledger row').toBe(n0);
    errors.D12 = JSON.stringify(dup);
    cases.push({
      name: 'D12',
      u,
      lot: [15, 3, 0, 0, 5, 0, 7, 'active'],
      payments: [[Q.paymentId, { credits_restricted: 5 }]],
    });
  }
}

async function ledgerCount(orgId: string) {
  return (
    await db.one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1`,
      [orgId],
    )
  ).n;
}

// --- subscription start state (§2.5): allowance granted 5, consumed 1, held 1 -> available 3 ----
let anchorDay = 0;
async function sub(name: string, consumed = 1) {
  const p0 = new Date(Date.UTC(2026, 1, 1 + anchorDay++)).toISOString();
  await db.setClock(p0);
  const u = await db.createUser(`Fixture J ${name}`);
  const s = await db.subscribe(u.orgId, 'plan_monthly', p0);
  await db.setClock(plusMs(p0, HOUR));
  for (let i = 0; i < consumed; i++) await db.consume(u);
  const held = await db.hold(u);
  return { u, s, held, p0 };
}
async function periodEnds(x: { u: U; s: { end: string } }) {
  await db.setClock(plusMs(x.s.end, HOUR));
  await db.ensure(x.u.orgId);
}

async function buildJ() {
  {
    const x = await sub('S1');
    await db.dispute(x.s, 'dp_S1', 'needs_response');
    cases.push({
      name: 'S1',
      u: x.u,
      lot: [5, 1, 1, 0, 3, 0, 0, 'active'],
      payments: [[x.s.paymentId, { credits_restricted: 3 }]],
    });
  }
  {
    const x = await sub('S2');
    await db.dispute(x.s, 'dp_S2', 'needs_response');
    await db.dispute(x.s, 'dp_S2', 'won');
    cases.push({ name: 'S2', u: x.u, lot: [5, 1, 1, 0, 0, 0, 3, 'active'] });
  }
  {
    const x = await sub('S3');
    await db.dispute(x.s, 'dp_S3', 'needs_response');
    await periodEnds(x);
    expect((await allowances(db, x.u.orgId))[0], 'S3 expiry keeps restricted').toMatchObject({
      status: 'expired',
      expired: 0,
      restricted: 3,
    });
    await db.dispute(x.s, 'dp_S3', 'won');
    cases.push({ name: 'S3', u: x.u, lot: [5, 1, 1, 3, 0, 0, 0, 'expired'] });
  }
  {
    const x = await sub('S4');
    await db.dispute(x.s, 'dp_S4', 'needs_response');
    await db.dispute(x.s, 'dp_S4', 'lost');
    cases.push({ name: 'S4', u: x.u, lot: [5, 1, 1, 3, 0, 0, 0, 'voided'] });
  }
  {
    const x = await sub('S5');
    await db.dispute(x.s, 'dp_S5', 'needs_response');
    await periodEnds(x);
    await db.dispute(x.s, 'dp_S5', 'lost');
    cases.push({ name: 'S5', u: x.u, lot: [5, 1, 1, 3, 0, 0, 0, 'expired'] });
  }
  {
    const x = await sub('S6');
    await db.dispute(x.s, 'dp_S6', 'needs_response');
    await db.dispute(x.s, 'dp_S6', 'lost');
    await db.settle(x.held.generation_job_id, 'fatal');
    cases.push({ name: 'S6', u: x.u, lot: [5, 1, 0, 4, 0, 0, 0, 'voided'] });
  }
  {
    const x = await sub('S7');
    await db.chargeRefund(x.s, 200);
    cases.push({ name: 'S7', u: x.u, lot: [5, 1, 1, 3, 0, 0, 0, 'voided'] });
  }
  {
    const x = await sub('S8', 4);
    const n0 = await ledgerCount(x.u.orgId);
    await db.chargeRefund(x.s, 200);
    expect(await ledgerCount(x.u.orgId), 'S8 writes no ledger row').toBe(n0);
    cases.push({ name: 'S8', u: x.u, lot: [5, 4, 1, 0, 0, 0, 0, 'voided'] });
  }
  {
    const x = await sub('S9');
    await db.dispute(x.s, 'dp_S9', 'needs_response');
    await db.chargeRefund(x.s, 200);
    expect((await allowances(db, x.u.orgId))[0], 'S9 refund during dispute').toMatchObject({
      status: 'voided',
      expired: 0,
      restricted: 3,
    });
    await db.dispute(x.s, 'dp_S9', 'won');
    cases.push({ name: 'S9', u: x.u, lot: [5, 1, 1, 3, 0, 0, 0, 'voided'] });
  }
}

beforeAll(async () => {
  db = await createDb('r1b');
  await db.setGenerationEnabled(true);
  await buildI();
  await buildJ();
  await db.setClock(null);
  before = await dataFingerprints(db);
});
afterAll(async () => {
  if (process.env.M7_KEEP !== '1') await dropDb(db);
  await closeHarness();
});

describe('R1b: dispute and refund matrix', () => {
  it('builds the expected stored state before the migration', async () => {
    expect(errors.D10).toMatch(/INSUFFICIENT_CREDITS/);
    expect(errors.D12).toMatch(/duplicate|review/);
    for (const c of cases) {
      const [g, cons, h, e, r, v, rem] = c.lot as number[];
      if (c.name.startsWith('D')) {
        expect(await balances(db, c.u.orgId), c.name).toMatchObject({
          purchased_available: rem,
          purchased_held: h,
          purchased_restricted: r,
        });
        expect(g - cons - h - r - v - e, c.name).toBe(rem);
      } else {
        expect((await allowances(db, c.u.orgId))[0], c.name).toMatchObject({
          granted: g,
          consumed: cons,
          held: h,
          expired: e,
          restricted: r,
          status: c.lot[7],
        });
      }
      for (const [pid, exp] of c.payments ?? []) expect(await payment(db, pid), `${c.name} payment`).toMatchObject(exp);
    }
    console.log(`R1b cases: ${cases.map((c) => c.name).join(' ')}`);
  });

  it('applies 3100 and leaves the ledger unchanged', async () => {
    const r = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    console.log(`R1b apply: exit ${r.code} in ${r.ms} ms`);
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    const after = await dataFingerprints(db);
    expect(after.ledger_global).toEqual(before.ledger_global);
    expect(after.ledger_per_org).toEqual(before.ledger_per_org);
    for (const t of ['credit_balances', 'subscription_allowances', 'credit_reservations', 'payments', 'audit_logs']) {
      expect(after[t], t).toEqual(before[t]);
    }
  });

  it('gives every case exactly its §2.5 "after" lot', async () => {
    const report: string[] = [];
    for (const c of cases) {
      const l = await lots(db, c.u.orgId);
      expect(l.map(shape), c.name).toEqual([c.lot]);
      report.push(`${c.name} ${JSON.stringify(shape(l[0]))}`);
    }
    console.log(`R1b lots:\n${report.join('\n')}`);
  });

  it('reconciles: remaining = Σ ledger per lot, reconcile_balances v2 and reconcile_lots empty', async () => {
    await postconditionsHold(db);
  });
});
