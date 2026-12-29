/**
 * R-1 job recovery isolation (migration 3920; docs/reviews/r1-job-isolation-specification.md §12, T1 to T21,
 * and the owner's Option A decision of 23 December 2026: ownership check before recovery).
 *
 * One expired job, or one expired reservation, that cannot be processed must not stop the others. A
 * genuine LOT_DRIFT (PL001) and a database-wide fault still stop the whole pass. Synthetic data only.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { healthWarnings, type QueueHealth } from '@/lib/jobs/health';
import { drainJobs } from '@/lib/jobs/runner';
import { assertJobInvariants, jobInvariantViolations } from '@/tests/chaos/invariants';
import {
  dataExport,
  drift,
  expire,
  failures,
  freeGeneration,
  generation,
  healthyJob,
  job,
  kindName,
  newUser,
  orgState,
  pdfExport,
  removeBalance,
  removeLot,
  setPayload,
  type Generation,
} from '@/tests/support/recovery';
import {
  adminImpl,
  asAnon,
  asService,
  asUser,
  balance,
  claimJob,
  errorOf,
  hash,
  makePlatformAdmin,
  one,
  pool,
  requestGen,
  runGeneration,
  setGenerationEnabled,
  sql,
  svc,
} from '../db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

const SECRET = 'not-a-uuid-customer-text';
const ROLLBACK = 'supabase/rollback/20261223003920_job_recovery_isolation.down.sql';
const undo: (() => Promise<unknown>)[] = [];

beforeAll(() => setGenerationEnabled(true));
// Expired leases left behind (by other files, or by a failed test) are closed directly, not through the
// functions under test, so every pass below meets only its own jobs.
beforeEach(() =>
  sql(`update public.jobs set status = 'dead', dead_at = app.now(), lease_token = null, locked_by = null,
              locked_until = null where status = 'running' and locked_until < app.now()`),
);
// The same for expired reservations of other files, so that a sweep below counts only its own.
beforeEach(() => sweep().catch(() => {}));
afterEach(async () => {
  while (undo.length) await undo.pop()!();
  await sql(
    `update public.jobs set status = 'cancelled', lease_token = null, locked_by = null, locked_until = null
      where kind like 'recovery\\_test\\_%' and status in ('queued', 'running', 'retry_scheduled')`,
  );
});
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const claim = (kind: string, limit = 5) =>
  asService(async (c) =>
    (await c.query(`select id from public.claim_jobs('r1-test', $1, array[$2])`, [limit, kind])).rows.map(
      (r) => r.id as string,
    ),
  );
const reap = () => svc<number>('reap_expired_leases', []);
const sweep = () => svc<number>('sweep_expired_reservations', []);
const genStatus = async (id: string) =>
  (await one<{ s: string }>(`select status::text as s from public.generation_jobs where id = $1`, [id])).s;
const expireReservation = (g: Generation) =>
  sql(
    `update public.credit_reservations set expires_at = app.now() - interval '1 minute'
      where id = (select reservation_id from public.generation_jobs where id = $1)`,
    [g.genId],
  );
const reservationOf = async (g: Generation) =>
  one<{ id: string; status: string }>(
    `select r.id, r.status::text from public.credit_reservations r join public.generation_jobs g on g.reservation_id = r.id
      where g.id = $1`,
    [g.genId],
  );
const pgError = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as { code: string; message: string; detail?: string; hint?: string };
  }
  throw new Error('expected the call to fail');
};
async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    return await fn(c);
  } finally {
    await c.query('rollback');
    c.release();
  }
}

/** Organisation A's expired export with an unreadable id, on its last attempt. */
async function badExport() {
  const a = await newUser('R1 A bad export');
  const e = await pdfExport(a);
  await setPayload(e.jobId, { export_id: SECRET });
  await expire(e.jobId);
  return { a, ...e };
}

const isolated = async (jobId: string, code: string) => {
  expect(await job(jobId)).toMatchObject({ status: 'dead', last_error_code: 'RECOVERY_FAILED', lease_token: null });
  expect(await failures(jobId)).toEqual([
    expect.objectContaining({ subject_type: 'job', stage: 'lease_recovery', sqlstate: code, occurrences: 1 }),
  ]);
};

describe('a bad job does not stop the others', { timeout: 60_000 }, () => {
  it('T1, T4: a bad export in A; B is recovered and its queued work is taken; the failure is recorded safely', async () => {
    const bad = await badExport();
    const b = await newUser('R1 B healthy');
    const kind = kindName();
    const expired = await healthyJob(b.orgId, kind, 'expired');
    const queued = await healthyJob(b.orgId, kind, 'queued');
    expect((await claim(kind)).sort()).toEqual([expired, queued].sort());

    await isolated(bad.jobId, '22P02');
    const record = await one<{ r: string }>(
      `select to_jsonb(f)::text as r from app.job_recovery_failures f where subject_id = $1`,
      [bad.jobId],
    );
    expect(record.r).not.toContain(SECRET);
    expect(record.r).not.toMatch(/invalid input syntax/);
    const j = await job(bad.jobId);
    expect(j.dead_at).not.toBeNull();
    expect(j.last_error_detail).not.toContain(SECRET);
    expect(j.last_error_detail).toContain('22P02');
    expect(await one(`select status::text, error_code from public.pif_exports where id = $1`, [bad.exportId])).toEqual({
      status: 'failed',
      error_code: 'RECOVERY_FAILED',
    });
    await assertJobInvariants([bad.a.orgId, b.orgId]);
  });

  const causes: [string, string, (g: Generation) => Promise<unknown>, 'pack' | 'subscription'][] = [
    ['a missing balance row', 'P0002', async (g) => undo.push(await removeBalance(g.u.orgId)), 'pack'],
    ['an unreadable generation id', '22P02', (g) => setPayload(g.jobId, { generation_job_id: SECRET }), 'pack'],
    ['an unknown generation id', 'JT001', (g) => setPayload(g.jobId, { generation_job_id: randomUUID() }), 'pack'],
    ['a refused credit release', 'P0001', async (g) => undo.push(await removeLot(g.u.orgId)), 'subscription'],
  ];
  for (const [label, code, corrupt, credit] of causes)
    it(`T2: ${label}`, async () => {
      const g = await generation(await newUser('R1 A cause'), { credit });
      await expire(g.jobId);
      await corrupt(g);
      const before = await orgState(g.u.orgId);
      const b = await newUser('R1 B cause');
      const kind = kindName();
      const expired = await healthyJob(b.orgId, kind, 'expired');
      const queued = await healthyJob(b.orgId, kind, 'queued');
      expect((await claim(kind)).sort()).toEqual([expired, queued].sort());
      await isolated(g.jobId, code);
      // The credit is held and nothing about it changed; the generation stays open (specification §7).
      const after = await orgState(g.u.orgId);
      for (const t of ['credit_balances', 'credit_reservations', 'credit_grants', 'credit_transactions'])
        expect(after[t], t).toEqual(before[t]);
      expect(after.subscription_allowances).toEqual(before.subscription_allowances);
      expect(await genStatus(g.genId)).toBe('running');
    });

  it('T3: ten bad jobs older than the healthy one do not fill the ten recovery places', async () => {
    const a = await newUser('R1 A ten');
    const bad: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = await healthyJob(a.orgId, 'pif_export', 'expired', '1990-01-01');
      await sql(`update public.jobs set payload = $2, attempts = 3 where id = $1`, [
        id,
        JSON.stringify({ export_id: SECRET }),
      ]);
      bad.push(id);
    }
    const kind = kindName();
    const healthy = await healthyJob((await newUser('R1 B ten')).orgId, kind, 'expired');
    const got = [...(await claim(kind)), ...(await claim(kind))];
    expect(got).toEqual([healthy]);
    for (const id of bad) await isolated(id, '22P02');
  });

  it("T5: the application's own drain finishes the healthy jobs, with no claim failure", async () => {
    const bad = await badExport();
    const b = await newUser('R1 B drain');
    const ids = [await healthyJob(b.orgId, 'noop', 'expired'), await healthyJob(b.orgId, 'noop', 'queued')];
    const r = await drainJobs(db, { worker: 'r1-drain', budgetSeconds: 55, kinds: ['noop'] });
    expect(r.claimError).toBeUndefined();
    expect(r.failed).toBe(0);
    for (const id of ids) expect(await job(id)).toMatchObject({ status: 'succeeded' });
    await isolated(bad.jobId, '22P02');
  });
});

describe('credits', { timeout: 60_000 }, () => {
  it('T6: a charged generation: held, "in progress", released once by the sweep, then one new credit', async () => {
    const g = await generation(await newUser('R1 charged'));
    await expire(g.jobId);
    await setPayload(g.jobId, { generation_job_id: SECRET });
    await reap();
    await isolated(g.jobId, '22P02');
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    // Only the recorded, temporary state is allowed, and only when the caller asks for it.
    expect(await jobInvariantViolations([g.u.orgId])).not.toEqual([]);
    await assertJobInvariants([g.u.orgId], { beforeSweep: true });

    expect(await requestGen(g.u, g.recordId, g.content, g.material)).toMatchObject({
      outcome: 'in_progress',
      generation_job_id: g.genId,
      charged: false,
    });
    await expireReservation(g);
    expect(await sweep()).toBe(1);
    expect(await sweep()).toBe(0);
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    expect(await genStatus(g.genId)).toBe('failed');
    await assertJobInvariants([g.u.orgId]);

    const again = await requestGen(g.u, g.recordId, g.content, g.material);
    expect(again).toMatchObject({ outcome: 'credit', charged: true });
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await runGeneration(again.generation_job_id as string);
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    expect(
      await one(
        `select count(*) filter (where type = 'release')::int as releases,
                count(*) filter (where type = 'pif_generation')::int as used
           from public.credit_transactions where organisation_id = $1`,
        [g.u.orgId],
      ),
    ).toEqual({ releases: 1, used: 1 });
    await assertJobInvariants([g.u.orgId]);
  });

  it('T7: a free generation is closed at once and can be requested again', async () => {
    const g = await freeGeneration(await newUser('R1 free'));
    await expire(g.jobId);
    await setPayload(g.jobId, { generation_job_id: SECRET });
    await reap();
    await isolated(g.jobId, '22P02');
    expect(await genStatus(g.genId)).toBe('dead');
    await assertJobInvariants([g.u.orgId]);
    const again = await requestGen(g.u, g.recordId, g.content, g.material);
    expect(again).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(again.generation_job_id).not.toBe(g.genId);
    await runGeneration(again.generation_job_id as string);
    await assertJobInvariants([g.u.orgId]);
  });

  it('T12: the sweep returns B its credit although a reservation of A fails; A is held, recorded and recovers later', async () => {
    const held = async (label: string, credit: 'pack' | 'subscription') => {
      const g = await generation(await newUser(label), { credit });
      await sql(`update public.jobs set status = 'dead', dead_at = app.now() where id = $1`, [g.jobId]);
      await expireReservation(g);
      return g;
    };
    const a1 = await held('R1 A missing balance', 'pack');
    const a2 = await held('R1 A missing lot', 'subscription');
    const b = await held('R1 B sound', 'pack');
    const repairBalance = await removeBalance(a1.u.orgId);
    const repairLot = await removeLot(a2.u.orgId);
    undo.push(repairBalance, repairLot);
    expect(await sweep()).toBe(1);
    expect((await reservationOf(b)).status).toBe('released');
    expect(await balance(b.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    for (const [g, code] of [
      [a1, 'P0002'],
      [a2, 'P0001'],
    ] as const) {
      const r = await reservationOf(g);
      expect(r.status).toBe('held');
      expect(await failures(r.id)).toEqual([
        {
          subject_type: 'reservation',
          organisation_id: g.u.orgId,
          kind: null,
          stage: 'reservation_sweep',
          sqlstate: code,
          occurrences: 1,
        },
      ]);
    }
    expect(await sweep()).toBe(0);
    expect((await failures((await reservationOf(a1)).id))[0].occurrences).toBe(2);
    // Once the cause is corrected, the next sweep returns the credits.
    undo.length = 0;
    await repairBalance();
    await repairLot();
    expect(await sweep()).toBe(2);
    await assertJobInvariants([a1.u.orgId, a2.u.orgId, b.u.orgId]);
  });
});

describe('PL001 still stops everything', { timeout: 60_000 }, () => {
  it('T8: genuine drift in A stops recovery, claims and the sweep; every row stays as it was', async () => {
    const a = await generation(await newUser('R1 drift A'));
    await expire(a.jobId);
    const b = await newUser('R1 drift B');
    const kind = kindName();
    await healthyJob(b.orgId, kind, 'expired');
    await healthyJob(b.orgId, kind, 'queued');
    const repair = await drift(a.u.orgId);
    undo.push(repair);
    const states = async () => [await orgState(a.u.orgId), await orgState(b.orgId)];
    const check = async (call: () => Promise<unknown>) => {
      const before = await states();
      const e = await pgError(call());
      expect(e.code).toBe('PL001');
      expect(e.message).toBe('LOT_DRIFT: purchased credit lot does not match the credit balance');
      expect(e.detail).toContain(`check=D2 organisation=${a.u.orgId}`);
      expect(e.hint).toBe('Do not repair manually. Run public.reconcile_lots and report to the owner.');
      expect(await states()).toEqual(before);
      expect(await failures(a.jobId)).toEqual([]);
    };
    await check(reap);
    await check(() => claim(kind));

    const c = await generation(await newUser('R1 drift sweep B'));
    for (const g of [a, c]) {
      await sql(
        `update public.jobs set status = 'dead', lease_token = null, locked_by = null, locked_until = null where id = $1`,
        [g.jobId],
      );
      await expireReservation(g);
    }
    await check(sweep);
    expect((await reservationOf(c)).status).toBe('held');
    expect(await failures((await reservationOf(a)).id)).toEqual([]);
    undo.length = 0;
    await repair();
    expect(await sweep()).toBe(2);
    await assertJobInvariants([a.u.orgId, c.u.orgId]);
  });

  for (const badFirst of [true, false])
    it(`T9: drift and a bad job in one pass, the bad job ${badFirst ? 'first' : 'last'}`, async () => {
      const bad = await badExport();
      const g = await generation(await newUser('R1 drift mixed'));
      await expire(g.jobId, { leaseEnd: '1990-01-02' });
      await expire(bad.jobId, { leaseEnd: badFirst ? '1990-01-01' : '1990-01-03' });
      undo.push(await drift(g.u.orgId));
      for (const call of [reap, () => claim(kindName())]) {
        expect((await pgError(call())).code).toBe('PL001');
        expect(await job(bad.jobId)).toMatchObject({ status: 'running' });
        expect(await job(g.jobId)).toMatchObject({ status: 'running' });
        expect(await failures(bad.jobId)).toEqual([]);
      }
      await undo.pop()!();
      await reap();
      await isolated(bad.jobId, '22P02');
      expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    });
});

describe('concurrency', { timeout: 60_000 }, () => {
  it('T10: eight workers with bad and healthy jobs: each healthy job once, one record per bad job, no deadlock', async () => {
    const a = await newUser('R1 A concurrent');
    const b = await newUser('R1 B concurrent');
    const kind = kindName();
    const bad: string[] = [];
    const healthy: string[] = [];
    for (let i = 0; i < 8; i++) {
      const id = await healthyJob(a.orgId, 'pif_export', 'expired', '1990-01-01');
      await sql(`update public.jobs set payload = $2, attempts = 3 where id = $1`, [
        id,
        JSON.stringify({ export_id: SECRET }),
      ]);
      bad.push(id);
      healthy.push(await healthyJob(b.orgId, kind, 'expired'), await healthyJob(b.orgId, kind, 'queued'));
    }
    const charged = await generation(await newUser('R1 charged concurrent'));
    await expire(charged.jobId);
    await setPayload(charged.jobId, { generation_job_id: SECRET });
    const worker = async () => {
      const mine: string[] = [];
      for (let idle = 0; idle < 3;) {
        const got = await claim(kind, 1);
        if (got.length) mine.push(...got);
        else {
          idle++;
          await new Promise((r) => setTimeout(r, 30));
        }
      }
      return mine;
    };
    const taken = (await Promise.all(Array.from({ length: 8 }, worker))).flat();
    expect(taken.sort()).toEqual(healthy.sort());
    for (const id of [...bad, charged.jobId]) await isolated(id, '22P02');
    expect(await balance(charged.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await expireReservation(charged);
    await Promise.all(Array.from({ length: 4 }, sweep));
    expect(await balance(charged.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([a.orgId, b.orgId, charged.u.orgId]);
  });

  /** A generation claimed by a worker, whose stored payload is then unreadable. */
  async function claimedWithBadPayload(leaseMs: number) {
    const g = await generation(await newUser('R1 commit race'));
    const { lease_token } = await claimJob(g.jobId);
    await setPayload(g.jobId, { generation_job_id: SECRET });
    await sql(`update public.jobs set locked_until = now() + make_interval(secs => $2) where id = $1`, [
      g.jobId,
      leaseMs / 1000,
    ]);
    return { ...g, lease: lease_token };
  }
  const commit = (c: PoolClient, g: { genId: string; lease: string }) =>
    c.query(`select public.commit_generation($1, $2, $3, $4, 1234, '{"template":"test"}')`, [
      g.genId,
      g.lease,
      `org/${randomUUID()}.pdf`,
      hash(randomUUID()),
    ]);

  it('T11: the commit comes first: committed and used, not isolated', async () => {
    const g = await claimedWithBadPayload(1500);
    const c = await pool.connect();
    try {
      await c.query('begin');
      await commit(c, g);
      await new Promise((r) => setTimeout(r, 1700));
      // The lease is over and the commit is still open: recovery skips the busy job without waiting.
      await reap();
      expect(await failures(g.jobId)).toEqual([]);
      await c.query('commit');
    } finally {
      await c.query('rollback');
      c.release();
    }
    await reap();
    expect(await job(g.jobId)).toMatchObject({ status: 'succeeded' });
    expect(await failures(g.jobId)).toEqual([]);
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await assertJobInvariants([g.u.orgId]);
  });

  it('T11: isolation comes first: the waiting commit is refused and the credit stays held', async () => {
    const g = await claimedWithBadPayload(-1000);
    const r = await pool.connect();
    const c = await pool.connect();
    try {
      await r.query('begin');
      await r.query(`select public.reap_expired_leases()`);
      await c.query('begin');
      const pending = pgError(commit(c, g));
      await new Promise((x) => setTimeout(x, 300));
      await r.query('commit');
      expect((await pending).message).toMatch(/STALE_LEASE/);
    } finally {
      for (const s of [r, c]) {
        await s.query('rollback');
        s.release();
      }
    }
    await isolated(g.jobId, '22P02');
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await assertJobInvariants([g.u.orgId], { beforeSweep: true });
  });

  it('T17: a late worker cannot complete or commit an isolated job', async () => {
    const g = await claimedWithBadPayload(-1000);
    await reap();
    await isolated(g.jobId, '22P02');
    expect(await svc('complete_job', [g.jobId, g.lease, '{}'])).toBe(false);
    expect(
      await errorOf(
        svc('commit_generation', [g.genId, g.lease, `org/${randomUUID()}.pdf`, hash(randomUUID()), 1, '{}']),
      ),
    ).toMatch(/STALE_LEASE/);
    await isolated(g.jobId, '22P02');
  });

  it('T18: requeue after repair produces one PDF and uses one credit', async () => {
    const g = await generation(await newUser('R1 requeue'));
    await expire(g.jobId);
    await setPayload(g.jobId, { generation_job_id: SECRET });
    await reap();
    await isolated(g.jobId, '22P02');
    const admin = await newUser('R1 staff');
    await makePlatformAdmin(admin.userId);
    await setPayload(g.jobId, { generation_job_id: g.genId });
    expect(await adminImpl('requeue_job', [g.jobId, admin.userId, 'R1 payload repaired'])).toBe(true);
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await runGeneration(g.genId);
    expect(await balance(g.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    expect(
      await one(
        `select count(*)::int as n from public.pif_documents where kind = 'generated_pif' and organisation_id = $1`,
        [g.u.orgId],
      ),
    ).toEqual({ n: 1 });
    await assertJobInvariants([g.u.orgId]);
  });
});

describe('faults that are not the job’s', { timeout: 60_000 }, () => {
  /** Replaces the function that ends an expired job by one that fails, inside a rolled-back transaction. */
  const inject = (c: PoolClient, body: string) =>
    c.query(`create or replace function app.fail_job_internal(j public.jobs, p_code text, p_detail text, p_retryable boolean)
             returns public.job_status language plpgsql security definer set search_path = '' as $f$ begin ${body} end; $f$`);

  it('T14: a missing function, permission, disk or timeout fault stops the pass and ends no job', async () => {
    const b = await newUser('R1 database fault');
    const id = await healthyJob(b.orgId, kindName(), 'expired', '1990-01-01');
    const g = await generation(await newUser('R1 database fault sweep'));
    await sql(`update public.jobs set status = 'dead' where id = $1`, [g.jobId]);
    await expireReservation(g);
    await inTx(async (c) => {
      const faults: [string, string][] = [
        ['42883', `perform app.no_such_function();`],
        ['42501', `raise exception 'x' using errcode = '42501';`],
        ['53100', `raise exception 'x' using errcode = '53100';`],
        ['XX000', `raise exception 'x' using errcode = 'XX000';`],
        ['57014', `perform pg_catalog.pg_sleep(5);`],
      ];
      for (const [code, body] of faults) {
        await c.query('savepoint s');
        await inject(c, body);
        await c.query(`set local statement_timeout = '500ms'`);
        for (const call of [
          `public.reap_expired_leases()`,
          `public.claim_jobs('r1', 1, array['recovery_test_none'])`,
        ]) {
          await c.query('savepoint call');
          expect((await pgError(c.query(`select ${call}`))).code, `${code} ${call}`).toBe(code);
          await c.query('rollback to savepoint call');
        }
        await c.query('rollback to savepoint s');
        await c.query('savepoint s');
        await c.query(
          `create or replace function app.release_reservation_locked(p_reservation uuid, p_reason text, p_key text)
           returns boolean language plpgsql security definer set search_path = '' as $f$ begin ${body} end; $f$`,
        );
        await c.query(`set local statement_timeout = '500ms'`);
        await c.query('savepoint call');
        expect((await pgError(c.query(`select public.sweep_expired_reservations()`))).code, code).toBe(code);
        await c.query('rollback to savepoint call');
        await c.query('rollback to savepoint s');
      }
    });
    // The fault left the call every time (the assertions above), so nothing of a pass was kept. Without the
    // fault, the same job and the same credit are recovered normally.
    await reap();
    expect(await job(id)).toMatchObject({ status: 'retry_scheduled', last_error_code: 'LEASE_EXPIRED' });
    expect(await failures(id)).toEqual([]);
    expect(await sweep()).toBe(1);
  });

  it('T15: deadlock, serialisation and lock-timeout errors leave the job for the next pass, without an attempt', async () => {
    const id = await healthyJob((await newUser('R1 lock fault')).orgId, kindName(), 'expired', '1990-01-01');
    await inTx(async (c) => {
      for (const code of ['40P01', '40001', '55P03']) {
        await c.query('savepoint s');
        await inject(c, `raise exception 'x' using errcode = '${code}';`);
        await c.query(`select public.reap_expired_leases()`);
        await c.query(`select public.claim_jobs('r1', 1, array['recovery_test_none'])`);
        const r = await c.query(`select status::text, attempts, last_error_code from public.jobs where id = $1`, [id]);
        expect(r.rows[0], code).toEqual({ status: 'running', attempts: 1, last_error_code: null });
        const f = await c.query(`select 1 from app.job_recovery_failures where subject_id = $1`, [id]);
        expect(f.rowCount).toBe(0);
        await c.query('rollback to savepoint s');
      }
    });
    await reap();
    expect(await job(id)).toMatchObject({ status: 'retry_scheduled', attempts: 1, last_error_code: 'LEASE_EXPIRED' });
  });

  it('T16: a failure while isolating leaves that job unchanged, warns without content, and the pass continues', async () => {
    const bad = await badExport();
    const healthy = await healthyJob((await newUser('R1 B isolate')).orgId, kindName(), 'expired');
    const before = await orgState(bad.a.orgId);
    await inTx(async (c) => {
      const notices: string[] = [];
      const listen = (n: { message?: string }) => notices.push(n.message ?? '');
      c.on('notice', listen);
      await c.query(
        `alter table app.job_recovery_failures add constraint r1_test check (subject_id <> '${bad.jobId}')`,
      );
      await c.query(`select public.reap_expired_leases()`);
      c.off('notice', listen);
      expect(await orgState(bad.a.orgId, c)).toEqual(before);
      const h = await c.query(`select status::text from public.jobs where id = $1`, [healthy]);
      expect(h.rows[0].status).toBe('retry_scheduled');
      expect(notices).toEqual([expect.stringContaining(bad.jobId)]);
      expect(notices[0]).toContain('23514');
      expect(notices[0]).not.toContain(SECRET);
    });
    await reap();
    await isolated(bad.jobId, '22P02');
  });

  it('T15: a lock conflict in the sweep leaves the reservation held and unrecorded, and the sweep continues', async () => {
    const held = async (label: string) => {
      const g = await generation(await newUser(label));
      await sql(`update public.jobs set status = 'dead', dead_at = app.now() where id = $1`, [g.jobId]);
      await expireReservation(g);
      return g;
    };
    const a = await held('R1 sweep conflict A');
    const b = await held('R1 sweep conflict B');
    const [ra, rb] = [await reservationOf(a), await reservationOf(b)];
    for (const code of ['40P01', '40001', '55P03'])
      await inTx(async (c) => {
        await c.query(`alter function app.release_reservation_locked(uuid, text, text) rename to r1_release`);
        await c.query(
          `create function app.release_reservation_locked(p_reservation uuid, p_reason text, p_key text)
           returns boolean language plpgsql security definer set search_path = '' as $f$
           begin
             if p_reservation = '${ra.id}' then raise exception 'x' using errcode = '${code}'; end if;
             return app.r1_release(p_reservation, p_reason, p_key);
           end; $f$`,
        );
        expect((await c.query(`select public.sweep_expired_reservations() as n`)).rows[0].n, code).toBe(1);
        const status = async (id: string) =>
          (await c.query(`select status::text as s from public.credit_reservations where id = $1`, [id])).rows[0].s;
        expect([await status(ra.id), await status(rb.id)], code).toEqual(['held', 'released']);
        const f = await c.query(`select 1 from app.job_recovery_failures where subject_id = $1`, [ra.id]);
        expect(f.rowCount, code).toBe(0);
      });
    expect(await sweep()).toBe(2);
    await assertJobInvariants([a.u.orgId, b.u.orgId]);
  });

  it('T14, T15, T16: a database fault while isolating stops the pass; a lock conflict leaves the job unchanged', async () => {
    const bad = await badExport();
    const before = await orgState(bad.a.orgId);
    await inTx(async (c) => {
      const failWith = (code: string) =>
        c.query(
          `create or replace function app.r1_fail() returns trigger language plpgsql as $f$
           begin raise exception 'x' using errcode = '${code}'; end; $f$`,
        );
      await failWith('53100');
      await c.query(
        `create trigger r1_fail before insert on app.job_recovery_failures for each row execute function app.r1_fail()`,
      );
      for (const code of ['53100', '42501', 'PL001']) {
        await failWith(code);
        await c.query('savepoint call');
        expect((await pgError(c.query(`select public.reap_expired_leases()`))).code).toBe(code);
        await c.query('rollback to savepoint call');
      }
      for (const code of ['40P01', '55P03']) {
        await failWith(code);
        await c.query(`select public.reap_expired_leases()`);
        expect(await orgState(bad.a.orgId, c), code).toEqual(before);
      }
    });
    await reap();
    await isolated(bad.jobId, '22P02');
  });

  it('a sweep failure that cannot be recorded does not stop the sweep; PL001 and database faults still do', async () => {
    const held = async (label: string, expiredAt: string) => {
      const g = await generation(await newUser(label));
      await sql(`update public.jobs set status = 'dead', dead_at = app.now() where id = $1`, [g.jobId]);
      const r = await reservationOf(g);
      await sql(`update public.credit_reservations set expires_at = $2 where id = $1`, [r.id, expiredAt]);
      return { ...g, reservation: r.id };
    };
    // A comes first in the pass, and its release fails. B is another organisation, and sound.
    const a = await held('R1 unrecorded A', '1990-01-01');
    const b = await held('R1 unrecorded B', '1991-01-01');
    const repair = await removeBalance(a.u.orgId);
    undo.push(repair);
    const [beforeA, beforeB] = [await orgState(a.u.orgId), await orgState(b.u.orgId)];
    await inTx(async (c) => {
      const notices: string[] = [];
      const listen = (n: { message?: string }) => notices.push(n.message ?? '');
      c.on('notice', listen);
      const recordingFails = (code: string) =>
        c.query(
          `create or replace function app.r1_fail() returns trigger language plpgsql as $f$
           begin raise exception '${SECRET}' using errcode = '${code}', detail = 'r1 detail', hint = 'r1 hint'; end; $f$`,
        );
      await recordingFails('23514');
      await c.query(
        `create trigger r1_fail before insert on app.job_recovery_failures for each row execute function app.r1_fail()`,
      );
      for (const code of ['23514', '40P01', '40001', '55P03']) {
        await recordingFails(code);
        notices.length = 0;
        await c.query('savepoint call');
        expect((await c.query(`select public.sweep_expired_reservations() as n`)).rows[0].n, code).toBe(1);
        expect(await orgState(a.u.orgId, c), code).toEqual(beforeA);
        const r = await c.query(`select status::text from public.credit_reservations where id = $1`, [b.reservation]);
        expect(r.rows[0].status, code).toBe('released');
        const f = await c.query(`select 1 from app.job_recovery_failures where subject_id = $1`, [a.reservation]);
        expect(f.rowCount, code).toBe(0);
        // Refused data is reported by id and code only. A lock conflict is silent, as elsewhere.
        expect(notices, code).toEqual(code === '23514' ? [expect.stringContaining(a.reservation)] : []);
        expect(notices.join()).not.toContain(SECRET);
        await c.query('rollback to savepoint call');
      }
      for (const code of ['PL001', '53100', '42501', '57014', 'XX000']) {
        await recordingFails(code);
        await c.query('savepoint call');
        expect(await pgError(c.query(`select public.sweep_expired_reservations()`)), code).toMatchObject({
          code,
          message: SECRET,
          detail: 'r1 detail',
          hint: 'r1 hint',
        });
        await c.query('rollback to savepoint call');
        expect(await orgState(b.u.orgId, c), code).toEqual(beforeB);
      }
      c.off('notice', listen);
    });
    // Without the fault: B gets its credit back and A is recorded; A's credit returns once the cause is corrected.
    expect(await sweep()).toBe(1);
    expect(await failures(a.reservation)).toEqual([expect.objectContaining({ sqlstate: 'P0002', occurrences: 1 })]);
    undo.length = 0;
    await repair();
    expect(await sweep()).toBe(1);
    await assertJobInvariants([a.u.orgId, b.u.orgId]);
  });

  it('the error rules are a closed list', async () => {
    const action = async (s: string | null) =>
      (await one<{ a: string }>(`select app.recovery_error_action($1) as a`, [s])).a;
    for (const s of ['PL001', '42883', '42501', '53100', '57014', '08006', 'XX000', 'P0003', '25P02', null])
      expect(await action(s), String(s)).toBe('stop');
    for (const s of ['21000', '22P02', '23503', '23514', 'P0001', 'P0002']) expect(await action(s), s).toBe('isolate');
    for (const s of ['40001', '40P01', '55P03']) expect(await action(s), s).toBe('skip');
  });
});

/**
 * T19 and Option A. The existing recovery functions find the record from the payload, and a wrong but
 * readable id raises no error, so ownership is checked before they run.
 */
describe('T19, Option A: the record named by a job must belong to it', { timeout: 60_000 }, () => {
  type Target = { jobId: string; targetId: string; key: string };
  const make: Record<string, (label: string) => Promise<Target & { u: { orgId: string } }>> = {
    generation: async (label) => {
      const g = await generation(await newUser(label));
      return { u: g.u, jobId: g.jobId, targetId: g.genId, key: 'generation_job_id' };
    },
    'PDF export': async (label) => {
      const u = await newUser(label);
      const e = await pdfExport(u);
      return { u, jobId: e.jobId, targetId: e.exportId, key: 'export_id' };
    },
    'data export': async (label) => {
      const u = await newUser(label);
      const d = await dataExport(u);
      return { u, jobId: d.jobId, targetId: d.requestId, key: 'request_id' };
    },
  };
  const recordStatus: Record<string, string> = {
    generation: 'public.generation_jobs',
    'PDF export': 'public.pif_exports',
    'data export': 'public.data_requests',
  };

  for (const kind of Object.keys(make)) {
    for (const last of [true, false]) {
      const attempt = last ? 'last attempt' : 'attempts left';
      it(`${kind}, ${attempt}: A's job names B's record; nothing of B changes, A's job is ended and recorded, healthy jobs continue`, async () => {
        const a = await make[kind]('R1 owner A');
        const b = await make[kind]('R1 owner B');
        await setPayload(a.jobId, { [a.key]: b.targetId });
        await expire(a.jobId, { last });
        const creditTables = ['credit_balances', 'credit_reservations', 'credit_grants', 'credit_transactions'];
        const [beforeA, beforeB] = [await orgState(a.u.orgId), await orgState(b.u.orgId)];
        const other = kindName();
        const healthy = await healthyJob((await newUser('R1 owner C')).orgId, other, 'expired');
        expect(await claim(other)).toEqual([healthy]);
        expect(await orgState(b.u.orgId)).toEqual(beforeB);
        await isolated(a.jobId, 'JT001');
        expect((await failures(a.jobId))[0].organisation_id).toBe(a.u.orgId);
        const afterA = await orgState(a.u.orgId);
        for (const t of creditTables) expect(afterA[t], t).toEqual(beforeA[t]);
      });

      it(`${kind}, ${attempt}: a job that names its own record is recovered as before`, async () => {
        const a = await make[kind]('R1 own record');
        await expire(a.jobId, { last });
        await reap();
        expect(await job(a.jobId)).toMatchObject({
          status: last ? 'dead' : 'retry_scheduled',
          last_error_code: 'LEASE_EXPIRED',
        });
        expect(await failures(a.jobId)).toEqual([]);
        const { s } = await one<{ s: string }>(`select status::text as s from ${recordStatus[kind]} where id = $1`, [
          a.targetId,
        ]);
        const ended = kind === 'generation' ? 'dead' : 'failed';
        expect(s).toBe(last ? ended : kind === 'data export' ? 'received' : 'queued');
        if (kind === 'generation' && last)
          expect(await balance(a.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
        await assertJobInvariants([a.u.orgId]);
      });
    }

    it(`${kind}: a missing record, or no id at all, is ended and recorded`, async () => {
      for (const payload of [{ id: randomUUID() }, {}]) {
        const a = await make[kind]('R1 missing record');
        await setPayload(a.jobId, 'id' in payload ? { [a.key]: payload.id } : {});
        await expire(a.jobId);
        await reap();
        await isolated(a.jobId, 'JT001');
      }
    });
  }

  it('generation and PDF export: a record of the same organisation that belongs to another job is not touched', async () => {
    for (const kind of ['generation', 'PDF export']) {
      const a = await make[kind]('R1 same organisation');
      const wrong = await healthyJob(
        a.u.orgId,
        kind === 'generation' ? 'pif_generation' : 'pif_export',
        'expired',
        '1990-01-01',
      );
      await sql(`update public.jobs set payload = $2, attempts = 3 where id = $1`, [
        wrong,
        JSON.stringify({ [a.key]: a.targetId }),
      ]);
      const own = async () => ({
        job: await job(a.jobId),
        record: await one(`select to_jsonb(t) as r from ${recordStatus[kind]} t where id = $1`, [a.targetId]),
        balance: await balance(a.u.orgId),
      });
      const before = await own();
      await reap();
      expect(await own()).toEqual(before);
      await isolated(wrong, 'JT001');
    }
  });

  // The job link matches here, so only the organisation comparison can refuse the record.
  for (const kind of ['generation', 'PDF export'])
    for (const last of [true, false])
      it(`${kind}, ${last ? 'last attempt' : 'attempts left'}: a record linked to the job but of another organisation is not touched`, async () => {
        const a = await newUser('R1 organisation only A');
        const b = await make[kind]('R1 organisation only B');
        await expire(b.jobId, { last });
        await sql(`update public.jobs set organisation_id = $2 where id = $1`, [b.jobId, a.orgId]);
        const link = await one(
          `select t.job_id = j.id as linked, t.organisation_id = j.organisation_id as same_organisation
             from ${recordStatus[kind]} t, public.jobs j where t.id = $1 and j.id = $2`,
          [b.targetId, b.jobId],
        );
        expect(link).toEqual({ linked: true, same_organisation: false });
        const before = await orgState(b.u.orgId);
        const healthy = await healthyJob((await newUser('R1 organisation only C')).orgId, kindName(), 'expired');
        await reap();
        expect(await orgState(b.u.orgId)).toEqual(before);
        await isolated(b.jobId, 'JT001');
        expect((await failures(b.jobId))[0].organisation_id).toBe(a.orgId);
        expect((await job(healthy)).status).toBe('retry_scheduled');
      });

  // Another session changes and commits the payload after the ownership check and before the job is locked.
  for (const kind of ['generation', 'PDF export'])
    it(`${kind}: a payload changed during recovery is detected; the record it now names is not touched`, async () => {
      const a = await make[kind]('R1 changed payload A');
      const b = await make[kind]('R1 changed payload B');
      const healthy = await healthyJob((await newUser('R1 changed payload C')).orgId, kindName(), 'expired');
      await expire(a.jobId);
      const before = await orgState(b.u.orgId);
      const gate = Math.floor(Math.random() * 2 ** 31);
      const other = await pool.connect();
      try {
        await other.query(`select pg_advisory_lock($1)`, [gate]);
        await inTx(async (c) => {
          await c.query(`alter function app.recovery_target_owned(public.jobs) rename to r1_owned`);
          await c.query(
            `create function app.recovery_target_owned(j public.jobs) returns boolean
             language plpgsql security definer set search_path = '' as $f$
             declare v boolean := app.r1_owned(j);
             begin perform pg_catalog.pg_advisory_xact_lock(${gate}); return v; end; $f$`,
          );
          const { pid } = (await c.query(`select pg_backend_pid() as pid`)).rows[0];
          const pass = c.query(`select public.reap_expired_leases() as n`);
          pass.catch(() => {}); // awaited below
          await expect
            .poll(
              async () =>
                (
                  await one<{ w: boolean }>(
                    `select exists (select 1 from pg_locks where pid = $1 and locktype = 'advisory' and not granted) as w`,
                    [pid],
                  )
                ).w,
              { timeout: 10_000 },
            )
            .toBe(true);
          await setPayload(a.jobId, { [a.key]: b.targetId });
          await other.query(`select pg_advisory_unlock($1)`, [gate]);
          expect((await pass).rows[0].n).toBe(1); // the healthy job only
          expect(await orgState(b.u.orgId, c)).toEqual(before);
          const left = await c.query(
            `select id, status::text, attempts from public.jobs where id = any($1) order by status::text`,
            [[a.jobId, healthy]],
          );
          expect(left.rows).toEqual([
            { id: healthy, status: 'retry_scheduled', attempts: 1 },
            { id: a.jobId, status: 'running', attempts: 3 },
          ]);
          const f = await c.query(`select 1 from app.job_recovery_failures where subject_id = $1`, [a.jobId]);
          expect(f.rowCount).toBe(0);
        });
      } finally {
        await other.query(`select pg_advisory_unlock_all()`);
        other.release();
      }
      // The next pass checks the changed payload from the start, and refuses it.
      await reap();
      await isolated(a.jobId, 'JT001');
      expect(await orgState(b.u.orgId)).toEqual(before);
    });

  it('data export: a data request of another kind is not touched', async () => {
    const u = await newUser('R1 closure');
    const d = await dataExport(u);
    const closure = await svc<string>('request_account_closure', [u.orgId, u.userId, 'R1 test']);
    const state = () => one(`select to_jsonb(r) as r from public.data_requests r where id = $1`, [closure]);
    const before = await state();
    await setPayload(d.jobId, { request_id: closure });
    await expire(d.jobId);
    await reap();
    await isolated(d.jobId, 'JT001');
    expect(await state()).toEqual(before);
  });
});

describe('access, health and rollback', { timeout: 60_000 }, () => {
  it('T20: nobody but the functions can use the failure table or the internal functions', async () => {
    const u = await newUser('R1 access');
    const calls = [
      `select * from app.job_recovery_failures`,
      `insert into app.job_recovery_failures (subject_type, subject_id, stage, sqlstate)
       values ('job', gen_random_uuid(), 'lease_recovery', '22P02')`,
      `update app.job_recovery_failures set occurrences = 1`,
      `delete from app.job_recovery_failures`,
      `truncate app.job_recovery_failures`,
      `select app.recovery_error_action('22P02')`,
      `select app.recovery_target_owned(j) from (select null::public.jobs as j) x`,
      `select app.recover_expired_job(gen_random_uuid(), true)`,
      `select app.dead_letter_unrecoverable(gen_random_uuid(), '22P02')`,
    ];
    for (const q of calls)
      for (const run of [
        () => asAnon((c) => c.query(q)),
        () => asUser(u.userId, (c) => c.query(q)),
        () => asService((c) => c.query(q)),
      ])
        expect((await pgError(run())).code, q).toBe('42501');
    expect(
      await one(
        `select relrowsecurity as rls, (select count(*)::int from pg_policies
           where schemaname = 'app' and tablename = 'job_recovery_failures') as policies
           from pg_class where oid = 'app.job_recovery_failures'::regclass`,
      ),
    ).toEqual({ rls: true, policies: 0 });
    for (const sig of [
      'public.reap_expired_leases()',
      'app.reap_expired_leases_bounded(integer)',
      'public.sweep_expired_reservations()',
      'public.job_queue_health(integer)',
    ])
      expect(
        await one(
          `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                  has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                  has_function_privilege('service_role', $1::regprocedure, 'execute') as svc`,
          [sig],
        ),
        sig,
      ).toEqual({ anon: false, auth: false, svc: true });
  });

  it('T21: the health report lists recovery failures by id and code, at most 50, with one warning code', async () => {
    const bad = await badExport();
    await reap();
    const health = async (c: { query: PoolClient['query'] } = pool) =>
      (await c.query(`select public.job_queue_health() as h`)).rows[0].h as QueueHealth;
    const h = await health();
    const entry = h.recovery_failures!.find((f) => f.subject_id === bad.jobId)!;
    expect(entry).toEqual({
      subject_type: 'job',
      subject_id: bad.jobId,
      kind: 'pif_export',
      stage: 'lease_recovery',
      code: '22P02',
      occurrences: 1,
      first_seen_at: expect.any(String),
      last_seen_at: expect.any(String),
    });
    expect(JSON.stringify(h)).not.toContain(SECRET);
    expect(healthWarnings(h)).toEqual(expect.arrayContaining(['RECOVERY_FAILURES', 'JOBS_DEAD_24H']));

    const g = await generation(await newUser('R1 health held'));
    const r = await reservationOf(g);
    await inTx(async (c) => {
      const add = (type: string, id: string, age: string) =>
        c.query(
          `insert into app.job_recovery_failures (subject_type, subject_id, organisation_id, stage, sqlstate, first_seen_at, last_seen_at)
           values ($1, $2, $3, $4, '22P02', app.now() - $5::interval, app.now() - $5::interval)`,
          [type, id, g.u.orgId, type === 'job' ? 'lease_recovery' : 'reservation_sweep', age],
        );
      const ids = async () => (await health(c)).recovery_failures!.map((f) => f.subject_id);
      const old = randomUUID();
      await add('job', old, '25 hours');
      await add('reservation', r.id, '3 days');
      expect(await ids()).not.toContain(old);
      expect(await ids()).toContain(r.id); // still held, however old
      await c.query(`update public.credit_reservations set status = 'released', settled_at = app.now() where id = $1`, [
        r.id,
      ]);
      expect(await ids()).not.toContain(r.id);
      for (let i = 0; i < 60; i++) await add('job', randomUUID(), '1 hour');
      expect(await ids()).toHaveLength(50);
    });
  });

  it('T13: the rollback is refused by default, restores the earlier definitions exactly, and T1 fails again', async () => {
    const down = readFileSync(ROLLBACK, 'utf8');
    const m2700 = readFileSync('supabase/migrations/20261216002700_lock_order.sql', 'utf8');
    const m2800 = readFileSync('supabase/migrations/20261216002800_job_kinds_recovery.sql', 'utf8');
    const original = (source: string, name: string) => {
      const m = source.match(
        new RegExp(`create (?:or replace )?function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\n\\$\\$;`),
      );
      if (!m) throw new Error(`${name} not found`);
      return m[0].replace(/^create (or replace )?function/, 'create or replace function');
    };
    const replaced: [string, string][] = [
      ['public.reap_expired_leases', m2700],
      ['app.reap_expired_leases_bounded', m2700],
      ['public.sweep_expired_reservations', m2700],
      ['public.job_queue_health', m2800],
    ];
    await inTx(async (c) => {
      const catalogue = async () =>
        Object.fromEntries(
          (
            await c.query(
              `select p.oid::regprocedure::text as sig,
                      jsonb_build_object('def', pg_get_functiondef(p.oid), 'acl', p.proacl::text, 'owner', p.proowner) as d
                 from pg_proc p where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) and p.prokind = 'f'`,
            )
          ).rows.map((r) => [r.sig, r.d]),
        );
      const tables = async () =>
        (
          await c.query(
            `select schemaname || '.' || tablename as t from pg_tables where schemaname in ('app', 'public') order by 1`,
          )
        ).rows.map((r) => r.t as string);
      const [beforeFns, beforeTables] = [await catalogue(), await tables()];
      await c.query('savepoint guard');
      expect((await pgError(c.query(down))).message).toMatch(/M3920_ROLLBACK_REFUSED/);
      await c.query('rollback to savepoint guard');
      await c.query(`select set_config('pif.allow_pre_3920_rollback', 'development', true)`);
      await c.query(down);
      const afterFns = await catalogue();
      const removed = [
        'app.dead_letter_unrecoverable(uuid,text)',
        'app.recover_expired_job(uuid,boolean)',
        'app.recovery_error_action(text)',
        'app.recovery_target_owned(jobs)',
      ];
      expect(
        Object.keys(beforeFns)
          .filter((k) => !(k in afterFns))
          .sort(),
      ).toEqual(removed);
      expect(Object.keys(afterFns).filter((k) => !(k in beforeFns))).toEqual([]);
      expect(await tables()).toEqual(beforeTables.filter((t) => t !== 'app.job_recovery_failures'));
      // Only the four replaced functions differ, and each equals what its original migration creates.
      const changed = Object.keys(afterFns).filter((k) => JSON.stringify(afterFns[k]) !== JSON.stringify(beforeFns[k]));
      expect(changed.sort()).toEqual([
        'app.reap_expired_leases_bounded(integer)',
        'job_queue_health(integer)',
        'reap_expired_leases()',
        'sweep_expired_reservations()',
      ]);
      for (const k of changed) expect(afterFns[k].acl, k).toBe(beforeFns[k].acl);
      for (const [name, source] of replaced) await c.query(original(source, name));
      expect(await catalogue()).toEqual(afterFns);

      // The R-1 weakness is back: a bad job stops the claim (T1).
      const u = await c.query(`select id from public.organisations limit 1`);
      for (const [kind, payload, until] of [
        ['pif_export', { export_id: SECRET }, '1980-01-01'],
        ['recovery_test_rollback', {}, '1980-01-02'],
      ] as const)
        await c.query(
          `insert into public.jobs (kind, organisation_id, payload, idempotency_key, status, attempts, lease_token, locked_by, locked_until)
           values ($1, $2, $3, $4, 'running', 3, gen_random_uuid(), 'gone', $5)`,
          [kind, u.rows[0].id, JSON.stringify(payload), `r1:${randomUUID()}`, until],
        );
      expect((await pgError(c.query(`select public.claim_jobs('r1', 1, array['recovery_test_rollback'])`))).code).toBe(
        '22P02',
      );
    });
  });
});
