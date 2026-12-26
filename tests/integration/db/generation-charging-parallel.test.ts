/**
 * WP3, migration 3930: real parallel connections (T-40 to T-45 of the approved specification §13.3). T-46 runs
 * in a mutated copy of the database: tests/integration/jobs/migration-3930.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminImpl,
  balance,
  claimJob,
  createUser,
  errorOf,
  hash,
  makePlatformAdmin,
  markSupplied,
  one,
  pool,
  preview,
  runGeneration,
  setGenerationEnabled,
  sql,
  svc,
} from './helpers';
import {
  ask,
  blocked,
  buy20,
  changed,
  created,
  holding,
  inTransaction,
  jobOf,
  lockBalance,
  make,
  reconciled,
  scene,
  usedCredits,
  versionsOf,
  type Answer,
  type Scene,
} from '@/tests/support/charging';

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const opts = { skipCompleteness: true } as const;
const token = async (s: Scene, c: string, m: string) => (await preview(s.u, s.rec, c, m)).token;
const settle = async (calls: Promise<Answer>[]) =>
  (await Promise.allSettled(calls)).map((r) =>
    r.status === 'fulfilled' ? r.value.outcome : (r.reason as Error).message.split(':')[0],
  );
const count = (xs: string[]) => xs.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {});
/** No worker runs here: export jobs are not left behind for other tests. */
const cancelExports = (...orgs: string[]) =>
  sql(
    `update public.jobs set status = 'cancelled', completed_at = now()
      where organisation_id = any ($1) and kind = 'pif_export' and status = 'queued'`,
    [orgs],
  );
/** Connections of this database that wait for a lock. */
const waiting = async () =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )
  ).n;
const TWENTY = Array.from({ length: 20 }, (_, i) => i);
const commitArgs = (genId: string, lease: string) => [
  genId,
  lease,
  `t/${randomUUID()}.pdf`,
  hash(randomUUID()),
  10,
  JSON.stringify({ pages: 1 }),
];

/** T-154: T-40 to T-42 for a new version and for a paid version that failed and is tried again. */
describe.each(['a new version', 'a failed version tried again'])('twenty requests at once: %s', (start) => {
  const again = start !== 'a new version';
  /** Twenty credits; when tried again, version 1.0 of this content has failed and its credit is back. */
  async function twenty(content: string) {
    const s = await scene(0);
    await buy20(s.u.orgId);
    const failed = again ? await make(s, content, 'm', 'fatal', opts) : null;
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 20, purchased_held: 0 });
    return { s, failed };
  }
  /** One version with one held credit; when tried again, the same version. */
  async function onlyOne(s: Scene, failed: Answer | null) {
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 19, purchased_held: 1 });
    const attempts = await sql<{ pif_version_id: string }>(
      `select pif_version_id from public.generation_jobs where organisation_id = $1 and status = 'queued'`,
      [s.u.orgId],
    );
    expect(attempts).toHaveLength(1);
    if (failed) expect(attempts[0].pif_version_id).toBe(failed.version_id); // used again
    expect(await versionsOf(s.rec)).toHaveLength(1);
    await reconciled(s.u.orgId);
  }

  it('T-40 other texts, the same details, twenty credits: one attempt, one credit', { timeout: 60_000 }, async () => {
    const { s, failed } = await twenty('c0');
    const tokens = await Promise.all(TWENTY.map((i) => token(s, `c${i}`, 'm')));
    // The content that failed before is first in the queue; the others arrive while it waits.
    const c = await lockBalance(s.u.orgId);
    const { calls } = await holding(c, async () => {
      const first = ask(s, 'c0', 'm', { ...opts, token: tokens[0] });
      first.catch(() => {}); // looked at below
      await blocked(c);
      const others = tokens.slice(1).map((t, i) => ask(s, `c${i + 1}`, 'm', { ...opts, token: t }));
      const all = settle([first, ...others]);
      // Behind the first one, the others wait for each other, so every waiting connection is counted.
      for (let i = 0; i < 200 && (await waiting()) < TWENTY.length; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await waiting()).toBe(TWENTY.length);
      return { calls: all };
    });
    const out = await calls;
    expect(out[0]).toBe('credit');
    expect(count(out)).toEqual({ credit: 1, GENERATION_IN_PROGRESS: 19 });
    await onlyOne(s, failed);
  });

  it('T-41 the same content with other keys: one attempt, nineteen join it', { timeout: 60_000 }, async () => {
    const { s, failed } = await twenty('c');
    const t = await token(s, 'c', 'm');
    const out = await settle(TWENTY.map(() => ask(s, 'c', 'm', { ...opts, token: t })));
    expect(count(out)).toEqual({ credit: 1, in_progress: 19 });
    await onlyOne(s, failed);
  });

  it('T-42 the same key: one attempt, nineteen duplicates', { timeout: 60_000 }, async () => {
    const { s, failed } = await twenty('c');
    const t = await token(s, 'c', 'm');
    const key = `gen_${randomUUID()}`;
    const out = await settle(TWENTY.map(() => ask(s, 'c', 'm', { ...opts, token: t, key })));
    expect(count(out)).toEqual({ credit: 1, duplicate: 19 });
    await onlyOne(s, failed);
  });
});

describe('T-154 twenty new copies at once', { timeout: 60_000 }, () => {
  it.each([
    ['other keys', { rerender: 1, in_progress: 19 }],
    ['the same key', { rerender: 1, duplicate: 19 }],
  ])('%s: one attempt, no credit', async (keys, expected) => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    const key = `rr_${randomUUID()}`;
    const out = await settle(
      TWENTY.map((i) =>
        svc<Answer>('request_rerender', [
          s.u.orgId,
          s.u.userId,
          a.version_id,
          keys === 'the same key' ? key : `${key}_${i}`,
        ]),
      ),
    );
    expect(count(out)).toEqual(expected);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await reconciled(s.u.orgId);
  });
});

describe('T-42 the same key with other content while the first request waits', { timeout: 60_000 }, () => {
  // The comparison under the lock is proven by T-150 f; here the second request may also be answered by the early look-up.
  it('is refused', async () => {
    const x = await scene(5);
    const first = await token(x, 'c', 'm');
    const other = await token(x, 'c2', 'm');
    const k = `gen_${randomUUID()}`;
    const c = await lockBalance(x.u.orgId);
    const [a, b] = await holding(c, async () => {
      const one = ask(x, 'c', 'm', { ...opts, token: first, key: k }).catch((e) => e as Error);
      await blocked(c);
      const two = errorOf(ask(x, 'c2', 'm', { ...opts, token: other, key: k }));
      await new Promise((r) => setTimeout(r, 200));
      return [one, two] as const;
    });
    expect(await a).toMatchObject({ outcome: 'credit' });
    expect(await b).toMatch(/^REQUEST_KEY_REUSED/);
    await reconciled(x.u.orgId);
  });
  it('T-154 is refused for new copies of two versions', async () => {
    const x = await scene(1);
    const versions = [await make(x, 'c', 'm'), await make(x, 'c2', 'm')];
    const k = `rr_${randomUUID()}`;
    const c = await lockBalance(x.u.orgId);
    const out = await holding(c, async () => {
      const calls = settle(
        versions.map((v) => svc<Answer>('request_rerender', [x.u.orgId, x.u.userId, v.version_id, k])),
      );
      await blocked(c);
      await new Promise((r) => setTimeout(r, 200));
      return { calls };
    });
    expect(count(await out.calls)).toEqual({ rerender: 1, REQUEST_KEY_REUSED: 1 });
    await reconciled(x.u.orgId);
  });
});

describe('T-43 a request that waits while the attempt ends', { timeout: 60_000 }, () => {
  /** Runs `end` on a connection that holds the balance, lets the request wait for it, then commits. */
  async function during(s: Scene, end: string, args: unknown[], request: () => Promise<Answer>) {
    const { settled } = await inTransaction(async (c) => {
      await c.query(`select public.${end}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
      const waiting = request().catch((e) => e as Error);
      await blocked(c);
      return { settled: waiting };
    });
    return settled;
  }
  it.each(['first', 'second'])('sees the details paid for by the commit of a %s attempt', async (which) => {
    const s = await scene(5);
    await make(s, 'c0', 'm0'); // the first PDF of a PIF also changes the PIF itself
    if (which === 'second') await make(s, 'c', 'm', 'fatal');
    const a = await ask(s, 'c', 'm');
    const tried = `select count(*)::int as n from public.generation_jobs where pif_version_id = $1`;
    expect(await one(tried, [a.version_id])).toEqual({ n: which === 'second' ? 2 : 1 });
    const j = await claimJob(await jobOf(a.generation_job_id));
    const t = await token(s, 'c2', 'm');
    // Reviewed as a charge; it is free now, so the customer reviews again.
    const r = await during(s, 'commit_generation', commitArgs(a.generation_job_id, j.lease_token), () =>
      ask(s, 'c2', 'm', { ...opts, token: t }),
    );
    expect((r as Error).message).toMatch(/^CLASSIFICATION_CHANGED/);
    expect(await ask(s, 'c2', 'm')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
  });
  it.each(['commit_generation', 'fail_job'])('T-154 a new copy waits for the end of another: %s', async (end) => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    const copy = () => svc<Answer>('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`]);
    const running = await copy();
    const j = await claimJob(await jobOf(running.generation_job_id));
    const args =
      end === 'fail_job'
        ? [j.id, j.lease_token, 'X', 'x', false]
        : commitArgs(running.generation_job_id, j.lease_token);
    const next = (await during(s, end, args, copy)) as Answer;
    expect(next.outcome).toBe('rerender'); // not joined: the other one has ended
    expect(next.generation_job_id).not.toBe(running.generation_job_id);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await runGeneration(next.generation_job_id);
    await reconciled(s.u.orgId);
  });
  it('T-154 sees the final failure of a second attempt, and tries the same version a third time', async () => {
    const s = await scene(5);
    const first = await make(s, 'c', 'm', 'fatal', opts);
    const a = await ask(s, 'c', 'm', opts);
    expect(a.version_id).toBe(first.version_id);
    const j = await claimJob(await jobOf(a.generation_job_id));
    const t = await token(s, 'c', 'm');
    const fail = [j.id, j.lease_token, 'X', 'x', false];
    expect(await during(s, 'fail_job', fail, () => ask(s, 'c', 'm', { ...opts, token: t }))).toMatchObject({
      outcome: 'credit',
      version_id: first.version_id,
    });
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 1 });
    await reconciled(s.u.orgId);
  });
  it('sees the final failure: accepted when the reviewed credit is the one now used', async () => {
    const s = await scene(5);
    const a = await ask(s, 'c', 'm');
    const j = await claimJob(await jobOf(a.generation_job_id));
    const t = await token(s, 'c2', 'm');
    const fail = [j.id, j.lease_token, 'X', 'x', false];
    expect(await during(s, 'fail_job', fail, () => ask(s, 'c2', 'm', { ...opts, token: t }))).toMatchObject({
      outcome: 'credit',
      charged: true,
    });
  });
  it.each([
    [true, 'CREDIT_SOURCE_CHANGED'],
    [false, 'CONFIRMATION_REQUIRED'],
  ])('a review that named no credit (confirmation %s): %s', async (confirm, code) => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    const j = await claimJob(await jobOf(a.generation_job_id));
    const t = await token(s, 'c2', 'm');
    const r = await during(s, 'fail_job', [j.id, j.lease_token, 'X', 'x', false], () =>
      ask(s, 'c2', 'm', { ...opts, token: t, confirm }),
    );
    expect((r as Error).message).toMatch(new RegExp(`^${code}`));
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
  });
});

describe('T-44 the PIF changes while a request waits', { timeout: 60_000 }, () => {
  const changes: [string, (s: Scene) => string][] = [
    [
      'NOT_ELIGIBLE',
      (s) =>
        `update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete' where id = '${s.rec}'`,
    ],
    ['RECORD_ARCHIVED', (s) => `update public.pif_records set lifecycle_status = 'archived' where id = '${s.rec}'`],
    ['ORGANISATION_DELETED', (s) => `update public.organisations set deleted_at = now() where id = '${s.u.orgId}'`],
  ];
  // One call per case, so that it is this call that waits. Eligibility says nothing about a new copy.
  const cases = ['new content', 'content that failed before', 'a new copy'].flatMap((x) =>
    changes.filter(([code]) => x !== 'a new copy' || code !== 'NOT_ELIGIBLE').map((c) => [x, ...c] as const),
  );
  it.each(cases)('%s, %s: nothing is created', async (content, code, statement) => {
    const s = await scene();
    const a = await make(s, 'c', 'm');
    if (content === 'content that failed before') await make(s, 'c2', 'm', 'fatal');
    await markSupplied(s.u.orgId, s.rec); // so that only the change below can be the reason for a refusal
    const t = await token(s, 'c2', 'm');
    const before = await created(s.u.orgId);
    const c = await lockBalance(s.u.orgId);
    const answer = errorOf(
      content === 'a new copy'
        ? svc('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`])
        : ask(s, 'c2', 'm', { ...opts, token: t }),
    );
    await holding(c, async () => {
      await blocked(c);
      await sql(statement(s));
    });
    expect(await answer).toMatch(new RegExp(`^${code}`));
    expect(await created(s.u.orgId)).toEqual(before);
  });
  it.each(['request', 'new copy'])('the archive holds the PIF while a %s waits for it', async (kind) => {
    const s = await scene();
    const a = await make(s, 'c0', 'm0');
    const t = await token(s, 'c', 'm');
    const { r } = await inTransaction(async (c) => {
      await c.query(changes[1][1](s));
      const waiting = errorOf(
        kind === 'request'
          ? ask(s, 'c', 'm', { ...opts, token: t })
          : svc('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`]),
      );
      await blocked(c);
      return { r: waiting };
    });
    expect(await r).toMatch(/^RECORD_ARCHIVED/);
  });
});

it('an export package and a new copy of the same version never wait for each other', { timeout: 60_000 }, async () => {
  const s = await scene(1);
  const a = await make(s, 'c', 'm');
  const d = await one<{ id: string }>(
    `select id from public.pif_documents where pif_version_id = $1 and kind = 'generated_pif'`,
    [a.version_id],
  );
  const { copy } = await inTransaction(async (c) => {
    // What request_pif_export has locked after its first foreign key check: the version, not yet the PIF.
    await c.query(`select 1 from public.pif_versions where id = $1 for key share`, [a.version_id]);
    const other = svc('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`]);
    await Promise.race([other, new Promise((done) => setTimeout(done, 1000))]);
    await c.query(`select public.request_pif_export($1, $2, $3)`, [s.u.orgId, s.u.userId, d.id]);
    return { copy: other };
  });
  expect(await copy).toMatchObject({ outcome: 'rerender' });
  await cancelExports(s.u.orgId);
});

/**
 * Deadlocks in this database so far. The recovery functions skip a job on a deadlock and raise nothing, so the error
 * list alone would miss one. Each connection reports its numbers late, so they are asked to do it now.
 */
async function deadlocks() {
  const all = await Promise.all(Array.from({ length: pool.options.max ?? 10 }, () => pool.connect()));
  try {
    for (const c of all) await c.query('select pg_stat_force_next_flush()');
  } finally {
    for (const c of all) c.release();
  }
  return (
    await one<{ n: number }>(`select deadlocks::int as n from pg_stat_database where datname = current_database()`)
  ).n;
}

it(
  'T-45 everything together on few organisations: no deadlock, no drift, reconciled',
  { timeout: 120_000 },
  async () => {
    const admin = await createUser();
    await makePlatformAdmin(admin.userId);
    const scenes: Scene[] = [];
    for (let o = 0; o < 2; o++) {
      const s = await scene(0);
      await buy20(s.u.orgId);
      await buy20(s.u.orgId);
      // One pack is disputed and released again during the run.
      await sql(
        `update public.payments set stripe_payment_intent_id = 'pi_' || $1::text
          where id = (select id from public.payments where organisation_id = $1::uuid order by id desc limit 1)`,
        [s.u.orgId],
      );
      scenes.push(s, await scene(0, s.u), await scene(0, s.u));
    }
    // T-154: in each organisation a failed version is tried again and a new copy is asked for, whatever comes next.
    for (const s of [scenes[0], scenes[3]]) {
      await make(s, 'again', 'm0', 'fatal', opts);
      await ask(s, 'again', 'm0', opts);
    }
    for (const s of [scenes[1], scenes[4]]) {
      const a = await make(s, 'copy', 'm1', 'success', opts);
      await svc('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`]);
    }
    const orgs = [...new Set(scenes.map((s) => s.u.orgId))];
    const unexpected: string[] = [];
    const expected =
      /^(GENERATION_IN_PROGRESS|CLASSIFICATION_CHANGED|CREDIT_SOURCE_CHANGED|INSUFFICIENT_CREDITS|NOT_ELIGIBLE|CONFIRMATION_REQUIRED|STALE_LEASE|LEASE_EXPIRED|RATE_LIMITED|RESERVATION_IN_USE|RENDERED|NOT_FOUND: generated|ATTEMPT_IDENTITY|CREDIT_SETTLING|REFUND_)/;
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const last = new Map<Scene, [string, string]>(); // asked again now and then, so that failed versions are reused
    const start = Date.now();
    const before = await deadlocks();
    let commits = 0;
    // Twelve seconds, or longer on a slow computer until enough PDFs were stored.
    const busy = () => Date.now() < start + 12_000 || (commits <= 20 && Date.now() < start + 60_000);
    const step = async () => {
      const s = scenes[rnd(scenes.length)];
      const k = rnd(14);
      if (k < 4) {
        const before = rnd(2) ? last.get(s) : undefined;
        const [c, m] = before ?? [`c${rnd(400)}`, `m${rnd(12)}`];
        last.set(s, [c, m]);
        const items = rnd(2) ? changed : [];
        await markSupplied(s.u.orgId, s.rec);
        await sql(`delete from public.rate_limit_buckets where key = 'free_generation:' || $1`, [s.rec]);
        const t = (await preview(s.u, s.rec, c, m, items)).token;
        await ask(s, c, m, { ...opts, token: t, changes: items });
      } else if (k < 9) {
        const rows = await sql<{ id: string; lease_token: string; payload: { generation_job_id?: string } }>(
          `select id, lease_token, payload from public.claim_jobs('t45', 1, array['pif_generation'])`,
        );
        for (const j of rows) {
          const mine = await sql(`select 1 from public.generation_jobs where id = $1 and organisation_id = any ($2)`, [
            j.payload.generation_job_id,
            orgs,
          ]);
          if (!mine.length || rnd(3) === 0) await svc('fail_job', [j.id, j.lease_token, 'X', 'x', rnd(2) === 0]);
          else if (rnd(8) === 0)
            await sql(`update public.jobs set locked_until = now() - interval '1 second' where id = $1`, [j.id]);
          else {
            await svc('commit_generation', commitArgs(j.payload.generation_job_id!, j.lease_token));
            commits++;
          }
        }
        await sql(
          `update public.jobs set run_after = now() where id in (select id from public.jobs
            where organisation_id = any ($1) and status = 'retry_scheduled' for update skip locked)`,
          [orgs],
        );
      } else if (k === 9) {
        await svc('reap_expired_leases', []);
        await svc('sweep_expired_reservations', []);
      } else if (k === 10) {
        const [v] = await sql<{ id: string }>(
          `select id from public.pif_versions where pif_record_id = $1 and generated_at is not null order by random() limit 1`,
          [s.rec],
        );
        if (v) await svc('request_rerender', [s.u.orgId, s.u.userId, v.id, `rr_${randomUUID()}`, 1000]);
      } else if (k === 13) {
        const [d] = await sql<{ id: string }>(
          `select d.id from public.pif_documents d join public.pif_versions v on v.id = d.pif_version_id
            where v.pif_record_id = $1 and d.kind = 'generated_pif' order by random() limit 1`,
          [s.rec],
        );
        if (d) await svc('request_pif_export', [s.u.orgId, s.u.userId, d.id, 1000]);
      } else if (k === 11) {
        const state = ['needs_response', 'won'][rnd(2)];
        await svc('record_dispute', [`pi_${s.u.orgId}`, null, `dp_${s.u.orgId}`, state]);
      } else {
        const [j] = await sql<{ id: string }>(
          `select id from public.jobs where organisation_id = $1 and kind = 'pif_generation' and status = 'queued' limit 1`,
          [s.u.orgId],
        );
        if (j && rnd(2)) await adminImpl('cancel_job', [j.id, admin.userId, 't45 cancel']);
        else {
          const p = await one<{ id: string }>(
            `select id from public.payments where organisation_id = $1 order by created_at limit 1`,
            [s.u.orgId],
          );
          await svc('refund_purchase', [p.id, 1, 129, 't45', `t45:${randomUUID()}`]);
        }
      }
    };
    /** Lets everything of these organisations finish, and gives the number of jobs still open. */
    const finish = async () => {
      let open: { id: string }[] = [];
      for (let i = 0; i < 400; i++) {
        await sql(
          `update public.jobs set locked_until = now() - interval '1 second' where status = 'running' and organisation_id = any ($1)`,
          [orgs],
        );
        await svc('reap_expired_leases', []);
        open = await sql<{ id: string }>(
          `select g.id from public.generation_jobs g join public.jobs j on j.id = g.job_id
            where g.organisation_id = any ($1) and j.status in ('queued', 'retry_scheduled', 'running') order by random()`,
          [orgs],
        );
        if (!open.length) break;
        await runGeneration(open[0].id).catch(() => {});
      }
      await cancelExports(...orgs);
      return open.length;
    };
    let left = -1;
    try {
      await Promise.all(
        Array.from({ length: 12 }, async () => {
          while (busy())
            await step().catch((e: Error & { code?: string }) => {
              if (!expected.test(e.message)) unexpected.push(`${e.code} ${e.message}`);
            });
        }),
      );
    } finally {
      left = await finish();
    }
    expect([...new Set(unexpected)]).toEqual([]);
    expect(await deadlocks()).toBe(before);
    expect(commits).toBeGreaterThan(20);
    expect(left).toBe(0);
    // T-154: second attempts and new copies were open when the parallel part began (see above).
    const took = await one<{ again: number; copies: number }>(
      `select (select count(*)::int from (select 1 from public.generation_jobs where organisation_id = any ($1)
                 and kind = 'version' group by pif_version_id having count(*) > 1) x) as again,
              (select count(*)::int from public.generation_jobs where organisation_id = any ($1) and kind = 'rerender') as copies`,
      [orgs],
    );
    expect(took.again).toBeGreaterThanOrEqual(2);
    expect(took.copies).toBeGreaterThanOrEqual(2);
    await reconciled(...orgs);
    // Every paid version used one credit, and details were paid for once.
    for (const o of orgs) {
      const paid = await one<{ n: number }>(
        `select count(*)::int as n from public.pif_versions where organisation_id = $1 and charge_type = 'credit' and generated_at is not null`,
        [o],
      );
      expect(await usedCredits(o)).toBe(paid.n);
    }
    expect(
      await sql(
        `select 1 from public.pif_versions where organisation_id = any ($1) and generated_at is not null and charge_type = 'credit'
        group by pif_record_id, material_hash having count(*) > 1`,
        [orgs],
      ),
    ).toEqual([]);
  },
);
