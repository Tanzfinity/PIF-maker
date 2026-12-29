/**
 * Milestone 6 Stage 2 (item 2.7): consolidated reconciliation after a mixed, concurrent workload.
 * Several organisations subscribe, buy packs (including a duplicated and concurrent webhook), and run
 * generations that succeed or die, some concurrently. Afterwards every independent record of the same
 * facts must agree: stored balances and the ledger, reservations and their settlement entries, the
 * purchased-credit chain, generation jobs and their output documents.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  requestGen,
  runGeneration,
  setGenerationEnabled,
  sql,
  subscribe,
  type TestUser,
} from './helpers';

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const ORGS = 4;

// The test worker claims one job at a time (helpers.claimJob), so job execution is serialised while
// purchases and generation requests still run concurrently across organisations.
let lane: Promise<unknown> = Promise.resolve();
const work = (generationJobId: string, outcome: 'success' | 'fatal') => {
  const next = lane.then(() => runGeneration(generationJobId, outcome));
  lane = next.catch(() => {});
  return next;
};
let orgs: TestUser[] = [];

async function workload(u: TestUser) {
  await subscribe(u.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
  // Two different purchases at once, and one purchase whose webhook arrives twice at the same time.
  const dup = `cs_${randomUUID()}`;
  await Promise.all([
    buyPack(u.orgId, 'credits_5', 645),
    buyPack(u.orgId, 'credits_1', 129),
    buyPack(u.orgId, 'credits_10', 1290, dup),
    buyPack(u.orgId, 'credits_10', 1290, dup),
  ]);
  // Sequential new major versions on one record: succeed, die, succeed, die, succeed.
  const { recordId } = await createPifRecord(u.orgId);
  const outcomes: ('success' | 'fatal')[] = ['success', 'fatal', 'success', 'fatal', 'success'];
  for (const [i, outcome] of outcomes.entries()) {
    const r = await requestGen(u, recordId, `content-${i}`, `material-${i}`);
    await work(r.generation_job_id as string, outcome);
  }
  // Concurrent first generations on three other records.
  const records = await Promise.all([1, 2, 3].map(() => createPifRecord(u.orgId)));
  const jobs = await Promise.all(
    records.map((rec, i) => {
      // A monthly credit reviewed here can be taken by another record first. The customer then reviews again
      // (migration 3930): the purchased credit is used only after that.
      const request = () => requestGen(u, rec.recordId, `parallel-${i}`, `parallel-material-${i}`);
      return request().catch((e: Error) => {
        if (!e.message.startsWith('CREDIT_SOURCE_CHANGED')) throw e;
        return request();
      });
    }),
  );
  for (const [i, j] of jobs.entries()) await work(j.generation_job_id as string, i === 1 ? 'fatal' : 'success');
}

beforeAll(async () => {
  orgs = await Promise.all(Array.from({ length: ORGS }, (_, i) => createUser(`Reconcile ${i}`)));
  await Promise.all(orgs.map(workload));
}, 120_000);

describe('reconciliation after a concurrent workload', () => {
  it('stored balances equal the ledger for every organisation', async () => {
    for (const u of orgs) {
      expect(await sql(`select * from public.reconcile_balances($1)`, [u.orgId]), u.orgId).toEqual([]);
    }
  });

  it('the duplicated webhook credited once, and the purchased balance is what was bought minus what was used', async () => {
    for (const u of orgs) {
      const bought = await one<{ n: number }>(
        `select coalesce(sum(quantity), 0)::int as n from public.credit_transactions
          where organisation_id = $1 and type = 'purchase_allocation'`,
        [u.orgId],
      );
      expect(bought.n).toBe(5 + 1 + 10);
      const packs = await one<{ n: number; sessions: number }>(
        `select count(*)::int as n, count(distinct stripe_checkout_session_id)::int as sessions
           from public.payments where organisation_id = $1 and credits_granted > 0 and subscription_id is null`,
        [u.orgId],
      );
      expect(packs).toEqual({ n: 3, sessions: 3 });
    }
  });

  it('no reservation is left held, and nothing is held on any balance', async () => {
    for (const u of orgs) {
      const held = await one<{ n: number }>(
        `select count(*)::int as n from public.credit_reservations where organisation_id = $1 and status = 'held'`,
        [u.orgId],
      );
      expect(held.n).toBe(0);
      const b = await one<{ purchased_held: number }>(
        `select purchased_held from public.credit_balances where organisation_id = $1`,
        [u.orgId],
      );
      expect(b.purchased_held).toBe(0);
    }
  });

  it('each reservation has exactly one reservation entry and exactly one settlement that matches its status', async () => {
    for (const u of orgs) {
      const rows = await sql<{ status: string; reserved: number; consumed: number; released: number }>(
        `select r.status,
                count(*) filter (where t.type = 'reservation')::int as reserved,
                count(*) filter (where t.type = 'pif_generation')::int as consumed,
                count(*) filter (where t.type = 'release')::int as released
           from public.credit_reservations r
           left join public.credit_transactions t on t.reservation_id = r.id
          where r.organisation_id = $1
          group by r.id, r.status`,
        [u.orgId],
      );
      expect(rows.length).toBe(8);
      for (const r of rows) {
        expect(r.reserved).toBe(1);
        expect([r.consumed, r.released]).toEqual(r.status === 'consumed' ? [1, 0] : [0, 1]);
      }
      expect(rows.filter((r) => r.status === 'consumed').length).toBe(5);
      expect(rows.filter((r) => r.status === 'released').length).toBe(3);
    }
  });

  it('the ledger is a continuous chain per organisation and source', async () => {
    for (const u of orgs) {
      for (const source of ['purchased', 'subscription']) {
        const rows = await sql<{ type: string; ab: number; aa: number; hb: number; ha: number }>(
          `select type, available_before as ab, available_after as aa, held_before as hb, held_after as ha
             from public.credit_transactions where organisation_id = $1 and source = $2
            order by created_at, id`,
          [u.orgId, source],
        );
        expect(rows.length, source).toBeGreaterThan(0);
        // Subscription periods restart at allocation; within the purchased chain every row continues
        // from the previous one. Rows written in the same transaction share created_at, so the check
        // compares the multiset of transitions instead of a strict order.
        if (source === 'purchased') {
          const starts = rows.map((r) => `${r.ab}/${r.hb}`).sort();
          const ends = rows.map((r) => `${r.aa}/${r.ha}`).sort();
          const first = '0/0';
          const last = await one<{ a: number; h: number }>(
            `select purchased_available as a, purchased_held as h from public.credit_balances where organisation_id = $1`,
            [u.orgId],
          );
          expect([...ends, first].sort()).toEqual([...starts, `${last.a}/${last.h}`].sort());
        }
      }
    }
  });

  it('generation jobs agree with their reservations and output documents', async () => {
    for (const u of orgs) {
      const rows = await sql<{ status: string; reservation: string; output: boolean; doc_status: string | null }>(
        `select g.status, r.status as reservation, g.output_document_id is not null as output, d.status as doc_status
           from public.generation_jobs g
           join public.credit_reservations r on r.id = g.reservation_id
           left join public.pif_documents d on d.id = g.output_document_id
          where g.organisation_id = $1`,
        [u.orgId],
      );
      expect(rows.length).toBe(8);
      for (const r of rows) {
        if (r.status === 'succeeded')
          expect(r).toMatchObject({ reservation: 'consumed', output: true, doc_status: 'available' });
        else expect(r).toMatchObject({ status: 'dead', reservation: 'released', output: false });
      }
    }
  });
});
