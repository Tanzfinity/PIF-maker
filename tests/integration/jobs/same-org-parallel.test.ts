/**
 * Many requests of one organisation at the same moment (T-241 to T-249 of the same-organisation specification, 6.3).
 * Every case is repeated with real parallel connections in a throwaway local database, half of the time behind a lock
 * that lets them all arrive first. After each repetition: ledger, balance, lots and the charging rules INV-1 to INV-5,
 * INV-7 and INV-8. PL001 (a lot that differs) would end the call that caused it. No time is measured.
 */
import { randomUUID } from 'node:crypto';
import { Client, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, AskOptions, Scene } from '@/tests/support/charging';
import { connect, query, throwaway, url, type Tools } from '@/tests/support/databases';
import { RULES } from '../../../scripts/wp3-perf-2/check.mjs';

const own = throwaway('p');
const TIMES = 20;
const EIGHT = [0, 1, 2, 3, 4, 5, 6, 7];
let db: string;
let h: Tools['h'];
let s: Tools['s'];

beforeAll(async () => {
  db = await own.base();
  ({ h, s } = await connect(db));
  await warm();
}, 120_000);
afterAll(async () => {
  await h.pool.end();
  await own.drop();
});

/**
 * Every connection of the pool first makes the same request twelve times and undoes it, so that the tests count on
 * plans that are already kept (after the fifth use). The pool then keeps these connections open.
 */
let opened = 0;
async function warm() {
  h.pool.options.idleTimeoutMillis = 0;
  h.pool.on('connect', () => opened++);
  const x = await s.scene(1);
  const args = await h.requestArgs(x.u, x.rec, 'c', 'm');
  const clients = await Promise.all(Array.from({ length: h.pool.options.max }, () => h.pool.connect()));
  await Promise.all(
    clients.map(async (c) => {
      for (let i = 0; i < 12; i++) {
        await c.query('begin');
        expect((await s.svcOn<Answer>(c, 'request_generation', args)).outcome).toBe('credit');
        await c.query('rollback');
      }
    }),
  );
  clients.forEach((c) => c.release());
  opened = 0;
}
/** No test ran on a connection that was not warm. */
afterEach(() => expect(opened).toBe(0));

type User = Scene['u'];
const code = (e: Error & { code?: string }) => {
  if (['40P01', 'PL001', '40001'].includes(e.code ?? '')) return `${e.code} ${e.message}`; // never expected
  return e.message.split(':')[0];
};
const settle = async (calls: Promise<unknown>[]) =>
  (await Promise.allSettled(calls)).map((r) =>
    r.status === 'fulfilled' ? ((r.value as Answer | null)?.outcome ?? 'done') : code(r.reason as Error),
  );
const count = (xs: string[]) => xs.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {});
const credits = async (n: number, u?: User) => {
  const user = u ?? (await h.createUser());
  for (let i = 0; i < n; i++) await h.buyPack(user.orgId, 'credits_1', 129);
  return user;
};
/** Eight PIFs of one organisation, each with its reviewed and confirmed request. */
async function eight(u: User, o: AskOptions = {}) {
  const pifs: Scene[] = [];
  for (const i of EIGHT) {
    void i;
    pifs.push({ u, rec: (await h.createPifRecord(u.orgId, 'GB', { eligible: true })).recordId });
  }
  const args = await Promise.all(pifs.map((x) => h.requestArgs(u, x.rec, 'c', 'm', o)));
  return { pifs, args };
}
const request = (args: unknown[]) => h.svc<Answer>('request_generation', args);

/** Starts the calls in this order. When `queued`, each one waits behind a lock until all have arrived. */
async function together(
  orgId: string,
  queued: boolean,
  calls: (() => Promise<unknown>)[],
  before?: () => Promise<unknown>,
) {
  if (!queued) return settle(calls.map((f) => f()));
  const lock = await s.lockBalance(orgId);
  const { all } = await s.holding(lock, async () => {
    const started: Promise<unknown>[] = [];
    let ended = 0;
    for (const f of calls) {
      const p = f();
      p.catch(() => {}).finally(() => ended++); // looked at below
      started.push(p);
      await arrived(() => started.length - ended);
    }
    await before?.();
    return { all: settle(started) };
  });
  return all;
}
/** Waits until every call that has not answered yet waits for a lock; fails if that does not happen. */
async function arrived(n: () => number) {
  for (let i = 0; i < 2_000; i++) {
    const { w } = await h.one<{ w: number }>(
      `select count(*)::int as w from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (w >= n()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Only some of ${n()} calls wait for the lock`);
}
/** Books, lots and every charging rule. */
async function correct(...orgs: string[]) {
  await s.reconciled(...orgs);
  for (const o of orgs) expect(await h.sql(`select * from public.reconcile_balances($1)`, [o])).toEqual([]);
  for (const [rule, text] of Object.entries(RULES as Record<string, string>))
    expect(await h.sql(text), rule).toEqual([]);
}
const repeat = async (fn: (i: number, queued: boolean) => Promise<void>) => {
  for (let i = 0; i < TIMES; i++) await fn(i, i % 2 === 0);
};
const rows = async (orgId: string) => {
  const c = await s.created(orgId);
  return { versions: c.versions, attempts: c.attempts, reservations: c.reservations, jobs: c.jobs };
};
const all = (n: number) => ({ versions: n, attempts: n, reservations: n, jobs: n });
/** The stored purchased credits and what is left of the allowance. */
const stored = (orgId: string) =>
  h.one<{ free: number; held: number; allowance: number }>(
    `select purchased_available as free, purchased_held as held, allowance_available as allowance
       from public.credit_balances where organisation_id = $1`,
    [orgId],
  );

describe('eight requests at once', { timeout: 180_000 }, () => {
  it('T-241 one organisation, eight PIFs, enough credits: eight versions, attempts and held credits', async () => {
    await repeat(async (_i, queued) => {
      const u = await credits(0);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      const { args } = await eight(u);
      const out = await together(
        u.orgId,
        queued,
        args.map((a) => () => request(a)),
      );
      expect(count(out)).toEqual({ credit: 8 });
      expect(await rows(u.orgId)).toEqual(all(8));
      expect(await stored(u.orgId)).toEqual({ free: 2, held: 8, allowance: 0 });
      await correct(u.orgId);
    });
  });

  it('T-242 three purchased credits, confirmed by all eight: exactly three, and nothing left of the others', async () => {
    await repeat(async (_i, queued) => {
      const u = await credits(3);
      const { args, pifs } = await eight(u);
      const out = await together(
        u.orgId,
        queued,
        args.map((a) => () => request(a)),
      );
      expect(count(out)).toEqual({ credit: 3, INSUFFICIENT_CREDITS: 5 });
      expect(await rows(u.orgId)).toEqual(all(3));
      expect(await stored(u.orgId)).toEqual({ free: 0, held: 3, allowance: 0 });
      const versions = await Promise.all(pifs.map((x) => s.versionsOf(x.rec)));
      expect(versions.map((v) => v.length)).toEqual(out.map((o) => (o === 'credit' ? 1 : 0)));
      await correct(u.orgId);
    });
  });

  it('T-243 one monthly credit, confirmed by all eight: one uses it, the others are not charged', async () => {
    await repeat(async (_i, queued) => {
      const u = await credits(0);
      await h.subscribe(u.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
      const used = await eight(u);
      for (const a of used.args.slice(0, 4)) await h.runGeneration((await request(a)).generation_job_id);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      expect(await stored(u.orgId)).toEqual({ free: 10, held: 0, allowance: 1 });
      const args = await Promise.all(used.pifs.map((x) => h.requestArgs(u, x.rec, 'c2', 'm2', { changes: s.changed })));
      const out = await together(
        u.orgId,
        queued,
        args.map((a) => () => request(a)),
      );
      expect(count(out)).toEqual({ credit: 1, CREDIT_SOURCE_CHANGED: 7 });
      expect(await rows(u.orgId)).toEqual(all(5));
      expect(await stored(u.orgId)).toEqual({ free: 10, held: 0, allowance: 0 });
      await correct(u.orgId);
    });
  });

  it('T-244 eight organisations: each correct, and no credit crosses', async () => {
    await repeat(async (i) => {
      // Those with an odd number have no credit.
      const scenes = await Promise.all(EIGHT.map((n) => s.scene(n % 2 ? 0 : 5)));
      const args = await Promise.all(scenes.map((x) => h.requestArgs(x.u, x.rec, `c${i}`, 'm')));
      const out = await settle(args.map((a) => request(a)));
      expect(out).toEqual(EIGHT.map((n) => (n % 2 ? 'INSUFFICIENT_CREDITS' : 'credit')));
      for (const n of EIGHT) {
        expect(await rows(scenes[n].u.orgId)).toEqual(all(n % 2 ? 0 : 1));
        expect(await stored(scenes[n].u.orgId)).toEqual({ free: n % 2 ? 0 : 4, held: n % 2 ? 0 : 1, allowance: 0 });
      }
      const crossed = await h.sql(
        `select r.id from public.credit_reservations r join public.pif_versions v on v.id = r.pif_version_id
          where v.organisation_id <> r.organisation_id
         union all
         select g.id from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
          where v.organisation_id <> g.organisation_id`,
      );
      expect(crossed).toEqual([]);
      await correct(...scenes.map((x) => x.u.orgId));
    });
  });

  it.each([
    ['the same key', { credit: 1, duplicate: 7 }],
    ['the same content with other keys', { credit: 1, in_progress: 7 }],
    ['different content', { credit: 1, GENERATION_IN_PROGRESS: 7 }],
  ])('T-245 one PIF, %s: one attempt, one credit', async (kind, expected) => {
    await repeat(async (_i, queued) => {
      const u = await credits(0);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      const { recordId } = await h.createPifRecord(u.orgId, 'GB', { eligible: true });
      const key = `gen_${randomUUID()}`;
      const args: unknown[][] = [];
      for (const n of EIGHT)
        args.push(
          await h.requestArgs(u, recordId, kind === 'different content' ? `c${n}` : 'c', 'm', {
            key: kind === 'the same key' ? key : undefined,
          }),
        );
      const out = await together(
        u.orgId,
        queued,
        args.map((a) => () => request(a)),
      );
      expect(count(out)).toEqual(expected);
      expect(await rows(u.orgId)).toEqual(all(1));
      expect(await stored(u.orgId)).toEqual({ free: 9, held: 1, allowance: 0 });
      await correct(u.orgId);
    });
  });
});

describe('T-246 requests together with billing of the same organisation', { timeout: 180_000 }, () => {
  const A = '2027-03-17T10:00:00.000Z';
  const later = (iso: string, ms = 3_600_000) => new Date(Date.parse(iso) + ms).toISOString();
  /** An organisation with one paid month (5 credits) and 10 purchased ones, eight reviewed requests, and its payments. */
  async function subscriber() {
    await h.setClock(later(A));
    const u = await h.createUser();
    const sub = `sub_${randomUUID()}`;
    const [invoice, purchase] = [`pi_${randomUUID()}`, `pi_${randomUUID()}`];
    const end = h.addMonths(A, 1);
    await h.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', A, A, end, false, null]);
    const pay = (from: string, to: string, intent: string) =>
      h.svc('record_invoice_paid', [
        u.orgId,
        sub,
        `in_${randomUUID()}`,
        from,
        to,
        h.paymentJson(200, { payment_intent: intent }),
      ]);
    await pay(A, end, invoice);
    await h.svc('grant_purchased_credits', [
      u.orgId,
      'credits_10',
      `cs_${randomUUID()}`,
      h.paymentJson(1290, { payment_intent: purchase }),
    ]);
    const { args } = await eight(u);
    return { u, sub, end, pay, invoice, purchase, args };
  }
  type Sub = Awaited<ReturnType<typeof subscriber>>;
  /** What may happen to a request, whichever call comes first. */
  const cases: [string, (x: Sub) => Promise<void>, ((x: Sub) => () => Promise<unknown>)[]][] = [
    [
      'a renewal',
      async (x) => {
        await h.setClock(later(x.end));
      },
      [(x) => () => x.pay(x.end, h.addMonths(A, 2), `pi_${randomUUID()}`)],
    ],
    [
      'the end of the period',
      async (x) => {
        await h.setClock(x.end);
      },
      [(x) => () => h.svc('ensure_current_allowance', [x.u.orgId])],
    ],
    [
      'a refund of the subscription and of the purchase',
      async () => {},
      [
        (x) => () => h.svc('record_charge_refund', [x.invoice, null, 200, 'test']),
        (x) => () => h.svc('record_charge_refund', [x.purchase, null, 1290, 'test']),
      ],
    ],
    [
      'a dispute, opened and lost',
      async () => {},
      [
        (x) => () => h.svc('record_dispute', [x.invoice, null, `dp_${x.invoice}`, 'needs_response']),
        (x) => () => h.svc('record_dispute', [x.invoice, null, `dp_${x.invoice}`, 'lost']),
      ],
    ],
    [
      'a dispute, opened and won',
      async () => {},
      [
        (x) => () => h.svc('record_dispute', [x.invoice, null, `dp_${x.invoice}`, 'needs_response']),
        (x) => () => h.svc('record_dispute', [x.invoice, null, `dp_${x.invoice}`, 'won']),
      ],
    ],
  ];
  afterAll(() => h.setClock(null));

  it.each(cases)('%s', async (name, prepare, events) => {
    const seen: Record<string, number> = {};
    await repeat(async (i, queued) => {
      const x = await subscriber();
      await prepare(x);
      const requests = x.args.map((a) => () => request(a));
      const event = events.map((f) => f(x));
      // The events first, in the middle, or last.
      const place = [0, 3, 8][Math.floor(i / 2) % 3];
      const calls = [...requests.slice(0, place), ...event, ...requests.slice(place)];
      const out = await together(x.u.orgId, queued, calls);
      const events_ = out.slice(place, place + event.length);
      const answers = [...out.slice(0, place), ...out.slice(place + event.length)];
      expect(count(events_)).toEqual({ done: event.length }); // no event is refused or lost
      for (const o of answers) {
        expect(['credit', 'CREDIT_SOURCE_CHANGED', 'INSUFFICIENT_CREDITS']).toContain(o);
        seen[o] = (seen[o] ?? 0) + 1;
      }
      const accepted = answers.filter((o) => o === 'credit').length;
      expect(await rows(x.u.orgId)).toEqual(all(accepted));
      expect(accepted).toBeLessThanOrEqual(5); // only the credits of the confirmed kind
      await correct(x.u.orgId);
    });
    console.log(`T-246 ${name}: ${JSON.stringify(seen)}`);
    // At the end of the period no monthly credit is left for anyone, whoever comes first.
    if (name === 'the end of the period') expect(seen.credit).toBeUndefined();
    else expect(seen.credit).toBeGreaterThan(0);
    expect(seen.CREDIT_SOURCE_CHANGED).toBeGreaterThan(0);
  });
});

describe('requests together with the work of the same organisation', { timeout: 180_000 }, () => {
  const commit = (genId: string, lease: string) =>
    h.svc('commit_generation', [
      genId,
      lease,
      `t/${randomUUID()}.pdf`,
      h.hash(randomUUID()),
      10,
      JSON.stringify({ pages: 1 }),
    ]);

  it('T-247 one PDF fails while others wait: its credit returns, and another try charges once', async () => {
    await repeat(async () => {
      const u = await credits(8);
      const { pifs, args } = await eight(u);
      const first = await request(args[0]);
      const job = await h.claimJob(await s.jobOf(first.generation_job_id));
      const { others } = await s.inTransaction(async (c: PoolClient) => {
        await s.svcOn(c, 'fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'x', false]);
        const started = args.slice(1).map((a) => request(a));
        started.forEach((p) => p.catch(() => {}));
        await arrived(() => 7);
        return { others: settle(started) };
      });
      expect(count(await others)).toEqual({ credit: 7 });
      expect(await stored(u.orgId)).toEqual({ free: 1, held: 7, allowance: 0 });
      const again = await s.ask(pifs[0], 'c', 'm');
      expect(again).toMatchObject({ outcome: 'credit', version_id: first.version_id });
      expect(await stored(u.orgId)).toEqual({ free: 0, held: 8, allowance: 0 });
      await h.runGeneration(again.generation_job_id);
      expect(await s.usedCredits(u.orgId)).toBe(1);
      await correct(u.orgId);
    });
  });

  it('T-248 new statistics and a changed table while eight requests wait', async () => {
    await repeat(async (i) => {
      const u = await credits(0);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      const { args } = await eight(u);
      const out = await together(
        u.orgId,
        true,
        args.map((a) => () => request(a)),
        async () => {
          await query(
            db,
            `set lock_timeout = '5s';
             analyze public.pif_documents; analyze public.subscriptions; analyze public.subscription_allowances;
             analyze public.credit_balances;
             alter table public.subscription_allowances ${i % 4 ? 'drop column test_extra' : 'add column test_extra integer'};
             alter table public.pif_documents alter column size_bytes set statistics ${100 + i}`.replace(
              'drop column test_extra',
              'drop column if exists test_extra',
            ),
          );
        },
      );
      expect(count(out)).toEqual({ credit: 8 });
      expect(await stored(u.orgId)).toEqual({ free: 2, held: 8, allowance: 0 });
      await correct(u.orgId);
    });
  });

  it('T-248 eight completely new connections at once', async () => {
    await repeat(async () => {
      const u = await credits(0);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      const { args } = await eight(u);
      const clients = args.map(() => new Client({ connectionString: url(db) }));
      try {
        const out = await settle(
          clients.map(async (c, n) => {
            await c.connect();
            return s.svcOn<Answer>(c as unknown as PoolClient, 'request_generation', args[n]);
          }),
        );
        expect(count(out)).toEqual({ credit: 8 });
      } finally {
        await Promise.all(clients.map((c) => c.end()));
      }
      expect(await stored(u.orgId)).toEqual({ free: 2, held: 8, allowance: 0 });
      await correct(u.orgId);
    });
  });

  it('T-249 a new copy, a cancellation, the end of a PDF and the claiming of jobs', async () => {
    const staff = await h.createUser();
    await h.makePlatformAdmin(staff.userId);
    await repeat(async (i, queued) => {
      // Jobs of the repetitions before are ended, so that the next job to claim is one of this organisation.
      await h.sql(
        `update public.jobs set status = 'cancelled', completed_at = now() where status = 'queued' and kind = 'pif_export'`,
      );
      const u = await credits(0);
      await h.buyPack(u.orgId, 'credits_10', 1290);
      await h.buyPack(u.orgId, 'credits_5', 645);
      const ready = await eight(u);
      const { args } = await eight(u);
      const made = await request(ready.args[0]);
      await h.runGeneration(made.generation_job_id);
      const running = await request(ready.args[1]);
      const job = await h.claimJob(await s.jobOf(running.generation_job_id));
      const failing = await request(ready.args[2]);
      const other = await h.claimJob(await s.jobOf(failing.generation_job_id));
      const waiting = await request(ready.args[3]);
      const waitingJob = await s.jobOf(waiting.generation_job_id);
      const work: (() => Promise<unknown>)[] = [
        () => h.svc('request_rerender', [u.orgId, u.userId, made.version_id, `rr_${randomUUID()}`]),
        () => h.adminImpl('cancel_job', [waitingJob, staff.userId, 'Test reason']),
        () => commit(running.generation_job_id, job.lease_token),
        () => h.svc('fail_job', [other.id, other.lease_token, 'RENDER_FAILED', 'x', false]),
        () => h.asService(async (c) => (await c.query(`select * from public.claim_jobs('test-worker', 3, null)`)).rows),
      ];
      const place = [0, 4, 8][Math.floor(i / 2) % 3];
      const calls = [
        ...args.slice(0, place).map((a) => () => request(a)),
        ...work,
        ...args.slice(place).map((a) => () => request(a)),
      ];
      const out = await together(u.orgId, queued, calls);
      expect(count(out)).toEqual({ credit: 8, rerender: 1, done: 4 });
      const end = Object.fromEntries(
        (
          await h.sql<{ id: string; status: string }>(
            `select id, status::text from public.generation_jobs where id = any ($1)`,
            [[made, running, failing, waiting].map((x) => x.generation_job_id)],
          )
        ).map((r) => [r.id, r.status]),
      );
      expect(end[running.generation_job_id]).toBe('succeeded');
      expect(['dead', 'failed']).toContain(end[failing.generation_job_id]);
      expect(await s.usedCredits(u.orgId)).toBe(2);
      // Fifteen bought, two used, one returned; the waiting one is cancelled, or was claimed first and keeps its credit.
      const cancelled = !['queued', 'running'].includes(end[waiting.generation_job_id]);
      expect(await stored(u.orgId)).toEqual({ free: cancelled ? 5 : 4, held: cancelled ? 8 : 9, allowance: 0 });
      await correct(u.orgId);
    });
  });
});
