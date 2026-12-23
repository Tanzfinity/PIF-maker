/**
 * Stage 4.4, authorisation condition 3: one lock order for PIF generation, everywhere:
 *   credit balance (app.lock_balance) -> generation job -> job.
 *
 * The reproductions use the real functions in two sessions. A third "gate" session holds the
 * generation-job row so that the two sessions reach their locks in a fixed order; it never takes
 * part in the cycle. Before migration 2700, the job-failure paths locked job -> generation job ->
 * balance, the reverse of commit_generation, and these tests ended in a deadlock (40P01).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import {
  balance,
  buyPack,
  claimJob,
  createPifRecord,
  createUser,
  errorOf,
  hash,
  one,
  pool,
  requestGen,
  setGenerationEnabled,
  sql,
  svc,
  type TestUser,
} from '../db/helpers';

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

/** A charged generation whose job is running under `lease`, on its last attempt. */
async function runningGeneration(u: TestUser, opts: { buy?: boolean; lastAttempt?: boolean } = {}) {
  if (opts.buy !== false) await buyPack(u.orgId, 'credits_1', 129);
  const rec = await createPifRecord(u.orgId, 'GB', { eligible: true });
  const r = (await requestGen(u, rec.recordId, `c-${randomUUID()}`, `m-${randomUUID()}`)) as {
    generation_job_id: string;
  };
  const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
    r.generation_job_id,
  ]);
  const claimed = await claimJob(g.job_id);
  if (opts.lastAttempt !== false) await sql(`update public.jobs set max_attempts = attempts where id = $1`, [g.job_id]);
  return { genId: r.generation_job_id, jobId: g.job_id, lease: claimed.lease_token };
}

async function session(): Promise<{ c: PoolClient; pid: number }> {
  const c = await pool.connect();
  await c.query(`set statement_timeout = '20s'`);
  const pid = (await c.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
  return { c, pid };
}

/** Resolves once `pid` waits for a lock, or once `done()` is true (the call finished without waiting). */
async function blockedOrDone(pid: number, done: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (done()) return 'done';
    const r = await pool.query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r.rows[0]?.wait_event_type === 'Lock') return 'blocked';
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error(`session ${pid} neither blocked nor finished`);
}

/** Runs `call` in its own transaction and ends that transaction as soon as the call returns. */
function inTransaction(c: PoolClient, call: () => Promise<unknown>) {
  let finished = false;
  const p = (async () => {
    await c.query('begin');
    try {
      const value = await call();
      await c.query('commit');
      return { ok: true as const, error: '', value };
    } catch (e) {
      await c.query('rollback').catch(() => {});
      const err = e as { code?: string; message?: string };
      return { ok: false as const, error: `${err.code} ${err.message}`, value: undefined };
    } finally {
      finished = true;
    }
  })();
  return { p, done: () => finished };
}

/**
 * A gate session holds the generation job row. The failure path `first` starts and either waits
 * for the gate or (a reaper) skips the busy job; then commit_generation starts. The gate lets go.
 * Before migration 2700 this interleaving ended in 40P01.
 */
async function race(first: (c: PoolClient) => Promise<unknown>, g: { genId: string; lease: string }) {
  const gate = await session();
  const a = await session();
  const b = await session();
  try {
    await gate.c.query('begin');
    await gate.c.query(`select 1 from public.generation_jobs where id = $1 for update`, [g.genId]);
    const ta = inTransaction(a.c, () => first(a.c));
    const firstState = await blockedOrDone(a.pid, ta.done);
    const tb = inTransaction(b.c, () =>
      b.c.query(`select public.commit_generation($1, $2, $3, $4, 1234, '{"template":"test"}')`, [
        g.genId,
        g.lease,
        `org/${randomUUID()}.pdf`,
        hash(randomUUID()),
      ]),
    );
    await blockedOrDone(b.pid, tb.done);
    await gate.c.query('commit');
    const [ra, rb] = await Promise.all([ta.p, tb.p]);
    return { failurePath: ra, commit: rb, firstState };
  } finally {
    for (const s of [gate, a, b]) {
      await s.c.query('rollback').catch(() => {});
      s.c.release();
    }
  }
}

describe('lock order: balance -> generation job -> job (condition 3)', { timeout: 60_000 }, () => {
  it('fail_job (last attempt, releases the credit) against a concurrent commit: no deadlock', async () => {
    const u = await createUser('Lock order fail_job (fictional)');
    const g = await runningGeneration(u);
    const r = await race(
      (c) => c.query(`select public.fail_job($1, $2, 'RENDER_FAILED', 'x', false)`, [g.jobId, g.lease]),
      g,
    );
    expect(r.failurePath.error).not.toMatch(/40P01|deadlock/);
    expect(r.commit.error).not.toMatch(/40P01|deadlock/);
    // The failure path waited for the gate (single job: it may wait), ran first: the job is dead,
    // the credit released; the commit is refused.
    expect(r.firstState).toBe('blocked');
    expect(r.failurePath.ok).toBe(true);
    expect(r.commit.error).toMatch(/STALE_LEASE/);
    expect(await one(`select status::text from public.jobs where id = $1`, [g.jobId])).toEqual({ status: 'dead' });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([u.orgId]);
  });

  it('the cron reaper (lease expired, last attempt) against a concurrent commit: no deadlock', async () => {
    const u = await createUser('Lock order reaper (fictional)');
    const g = await runningGeneration(u);
    await sql(`update public.jobs set locked_until = app.now() - interval '1 second' where id = $1`, [g.jobId]);
    const r = await race((c) => c.query(`select public.reap_expired_leases()`), g);
    expect(r.failurePath.error).not.toMatch(/40P01|deadlock/);
    expect(r.commit.error).not.toMatch(/40P01|deadlock/);
    expect(r.failurePath.ok).toBe(true);
    // A reaper never waits while it loops: it either reaped the job before the gate (impossible
    // here: the gate holds the generation job) or skipped it as busy and leaves it to the next run.
    expect(r.firstState).toBe('done');
    // The lease is over, so the commit is refused whether or not the job was reaped first.
    expect(r.commit.error).toMatch(/STALE_LEASE|LEASE_EXPIRED/);
    // The next reaper run (no contention) recovers it: last attempt, so dead, and the credit returns.
    await sql(`select public.reap_expired_leases()`);
    expect(await one(`select status::text from public.jobs where id = $1`, [g.jobId])).toEqual({ status: 'dead' });
    expect(
      await one(
        `select count(*)::int as n from public.pif_documents where pif_version_id =
      (select pif_version_id from public.generation_jobs where id = $1)`,
        [g.genId],
      ),
    ).toEqual({ n: 0 });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([u.orgId]);
  });

  it('inline reaping inside claim_jobs against a concurrent commit: no deadlock', async () => {
    const u = await createUser('Lock order inline reap (fictional)');
    const g = await runningGeneration(u);
    await sql(`update public.jobs set locked_until = app.now() - interval '1 second' where id = $1`, [g.jobId]);
    const r = await race(
      (c) => c.query(`select * from public.claim_jobs('inline', 1, array['no_such_kind_lock'], 45)`),
      g,
    );
    expect(r.failurePath.error).not.toMatch(/40P01|deadlock/);
    expect(r.commit.error).not.toMatch(/40P01|deadlock/);
    expect(r.failurePath.ok).toBe(true);
    // A reaper never waits while it loops: it either reaped the job before the gate (impossible
    // here: the gate holds the generation job) or skipped it as busy and leaves it to the next run.
    expect(r.firstState).toBe('done');
    // The lease is over, so the commit is refused whether or not the job was reaped first.
    expect(r.commit.error).toMatch(/STALE_LEASE|LEASE_EXPIRED/);
    // The next reaper run (no contention) recovers it: last attempt, so dead, and the credit returns.
    await sql(`select public.reap_expired_leases()`);
    expect(await one(`select status::text from public.jobs where id = $1`, [g.jobId])).toEqual({ status: 'dead' });
    expect(
      await one(
        `select count(*)::int as n from public.pif_documents where pif_version_id =
      (select pif_version_id from public.generation_jobs where id = $1)`,
        [g.genId],
      ),
    ).toEqual({ n: 0 });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([u.orgId]);
  });
});

const commit = (g: { genId: string; lease: string }, path: string, sha: string, c?: PoolClient) =>
  (c ?? pool).query(`select public.commit_generation($1, $2, $3, $4, 1234, '{"template":"test"}') as id`, [
    g.genId,
    g.lease,
    path,
    sha,
  ]);

describe('commit_generation guards (Stage 4.4)', { timeout: 60_000 }, () => {
  it('refuses an expired lease that was not reaped yet (LEASE_EXPIRED), and nothing is charged', async () => {
    const u = await createUser('Expired lease commit (fictional)');
    const g = await runningGeneration(u, { lastAttempt: false });
    await sql(`update public.jobs set locked_until = app.now() - interval '1 millisecond' where id = $1`, [g.jobId]);
    expect(await errorOf(commit(g, `org/${randomUUID()}.pdf`, hash('x')))).toMatch(/LEASE_EXPIRED/);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    // The worker reports it as retryable: the job is retried, not killed.
    expect(
      await one(`select public.fail_job($1, $2, 'LEASE_EXPIRED', 'x', true)::text as s`, [g.jobId, g.lease]),
    ).toEqual({ s: 'retry_scheduled' });
    await assertJobInvariants([u.orgId]);
  });

  it('replays: the same path and SHA-256 after a successful commit return the same document, charged once', async () => {
    const u = await createUser('Commit replay (fictional)');
    const g = await runningGeneration(u);
    const path = `org/${randomUUID()}.pdf`;
    const sha = hash(randomUUID());
    const first = (await commit(g, path, sha)).rows[0].id as string;
    const again = (await commit(g, path, sha)).rows[0].id as string;
    expect(again).toBe(first);
    // A different object for the same generation is not a replay.
    expect(await errorOf(commit(g, `org/${randomUUID()}.pdf`, sha))).toMatch(/STALE_LEASE/);
    expect(await errorOf(commit(g, path, hash('other')))).toMatch(/STALE_LEASE/);
    const counts = await one<{ docs: number; consumed: number; audits: number }>(
      `select (select count(*)::int from public.pif_documents where storage_path = $1) as docs,
              (select count(*)::int from public.credit_reservations where organisation_id = $2 and status = 'consumed') as consumed,
              (select count(*)::int from public.audit_logs where action = 'pif.generated' and target_id = $3) as audits`,
      [path, u.orgId, first],
    );
    expect(counts).toEqual({ docs: 1, consumed: 1, audits: 1 });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await assertJobInvariants([u.orgId]);
  });

  it('keeps one document per stored object: a second generation cannot commit the same path', async () => {
    const u = await createUser('Path uniqueness (fictional)');
    const a = await runningGeneration(u);
    const b = await runningGeneration(u);
    const path = `org/${randomUUID()}.pdf`;
    await commit(a, path, hash('a'));
    expect(await errorOf(commit(b, path, hash('a')))).toMatch(/23505|duplicate key/);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
  });
});

describe('claim_jobs never waits for a commit in progress', { timeout: 60_000 }, () => {
  it('skips a generation job whose row is locked, and claims it once the row is free', async () => {
    const u = await createUser('Claim skip (fictional)');
    await buyPack(u.orgId, 'credits_1', 129);
    const rec = await createPifRecord(u.orgId, 'GB', { eligible: true });
    const r = (await requestGen(u, rec.recordId, `c-${randomUUID()}`, `m-${randomUUID()}`)) as {
      generation_job_id: string;
    };
    const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    const gate = await session();
    try {
      await gate.c.query('begin');
      await gate.c.query(`select 1 from public.generation_jobs where id = $1 for update`, [r.generation_job_id]);
      const started = Date.now();
      await expect(claimJob(job_id)).rejects.toThrow(/not claimed/);
      // It returned without waiting for the gate (statement timeout is far longer).
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await one(`select status::text from public.jobs where id = $1`, [job_id])).toEqual({ status: 'queued' });
      await gate.c.query('commit');
    } finally {
      await gate.c.query('rollback').catch(() => {});
      gate.c.release();
    }
    expect((await claimJob(job_id)).lease_token).toBeTruthy();
  });
});

describe('D56: a reservation in use is never released', { timeout: 60_000 }, () => {
  it('release_reservation refuses while the generation is queued or running; the dead-letter path releases', async () => {
    const u = await createUser('D56 release (fictional)');
    await buyPack(u.orgId, 'credits_1', 129);
    const rec = await createPifRecord(u.orgId, 'GB', { eligible: true });
    const r = (await requestGen(u, rec.recordId, `c-${randomUUID()}`, `m-${randomUUID()}`)) as {
      generation_job_id: string;
    };
    const g = await one<{ job_id: string; reservation_id: string }>(
      `select job_id, reservation_id from public.generation_jobs where id = $1`,
      [r.generation_job_id],
    );
    const release = () => errorOf(svc('release_reservation', [g.reservation_id, 'test', `rel_${randomUUID()}`]));
    expect(await release()).toMatch(/RESERVATION_IN_USE/); // queued
    const first = await claimJob(g.job_id);
    expect(await release()).toMatch(/RESERVATION_IN_USE/); // running
    await sql(`select public.fail_job($1, $2, 'RENDER_FAILED', 'x', true)`, [g.job_id, first.lease_token]);
    expect(await one(`select status::text from public.jobs where id = $1`, [g.job_id])).toEqual({
      status: 'retry_scheduled',
    });
    expect(await release()).toMatch(/RESERVATION_IN_USE/); // waiting to retry
    const claimed = await claimJob(g.job_id);
    // Expired but in use: the sweep leaves it alone.
    await sql(`update public.credit_reservations set expires_at = app.now() - interval '1 minute' where id = $1`, [
      g.reservation_id,
    ]);
    await sql(`select public.sweep_expired_reservations()`);
    expect(await one(`select status::text from public.credit_reservations where id = $1`, [g.reservation_id])).toEqual({
      status: 'held',
    });
    // Dead letter (last attempt fails): released exactly once.
    await sql(`update public.jobs set max_attempts = attempts where id = $1`, [g.job_id]);
    await sql(`select public.fail_job($1, $2, 'RENDER_FAILED', 'x', true)`, [g.job_id, claimed.lease_token]);
    expect(await one(`select status::text from public.credit_reservations where id = $1`, [g.reservation_id])).toEqual({
      status: 'released',
    });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([u.orgId]);
  });
});

const SETTLE_LIMIT_MS = 5_000;
const SETTLE_POLL_MS = 10;

/**
 * Reaps until the job is terminal, for at most SETTLE_LIMIT_MS. A single reap is not enough: it skips
 * a job whose locks another lane's uncommitted reaper holds (skip locked, by design). A job that is
 * still not terminal at the limit is returned as it is, with diagnostics, and fails the test.
 */
async function settle(jobId: string) {
  const started = Date.now();
  for (let reaps = 1; ; reaps++) {
    await sql(`select public.reap_expired_leases()`);
    const st = await one<{ status: string; docs: number }>(
      `select j.status::text as status,
              (select count(*)::int from public.pif_documents d
                where d.pif_version_id = gj.pif_version_id and d.kind = 'generated_pif') as docs
         from public.jobs j join public.generation_jobs gj on gj.job_id = j.id where j.id = $1`,
      [jobId],
    );
    if (st.status === 'succeeded' || st.status === 'dead') return { st, reaps, detail: '' };
    const waitedMs = Date.now() - started;
    if (waitedMs >= SETTLE_LIMIT_MS) {
      const state = await one(
        `select j.id as job_id, j.status::text as status, j.attempts, j.max_attempts, j.locked_by, j.locked_until,
                j.lease_token is not null as has_lease, j.last_error_code, clock_timestamp() as checked_at,
                gj.status::text as generation, r.status::text as reservation, b.purchased_held
           from public.jobs j
           join public.generation_jobs gj on gj.job_id = j.id
           left join public.credit_reservations r on r.id = gj.reservation_id
           left join public.credit_balances b on b.organisation_id = j.organisation_id
          where j.id = $1`,
        [jobId],
      );
      const detail = ` after ${waitedMs} ms and ${reaps} reaps: ${JSON.stringify(state)}`;
      console.error(`[4.4] job ${jobId} did not settle${detail}`);
      return { st, reaps, detail };
    }
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
}

describe('200 concurrent reap/fail/commit races (condition 3)', { timeout: 300_000 }, () => {
  it('never deadlocks, never duplicates a document and never charges wrongly', async () => {
    const LANES = 10;
    const PER_LANE = 20;
    const outcomes = { committed: 0, failedFirst: 0, errors: [] as string[] };
    let settledLater = 0; // races whose job needed more than one reap to settle
    const orgs: string[] = [];
    let setup: Promise<unknown> = Promise.resolve();
    const started = Date.now();
    await Promise.all(
      Array.from({ length: LANES }, async (_, lane) => {
        const u = await createUser(`Race lane ${lane} (fictional)`);
        orgs.push(u.orgId);
        await buyPack(u.orgId, 'credits_25', 3225);
        for (let i = 0; i < PER_LANE; i++) {
          // Setup only is serialised (claimJob claims the earliest due job); the races run concurrently.
          const next = setup.then(() => runningGeneration(u, { buy: false }));
          setup = next.catch(() => {});
          const g = await next;
          const mode = i % 3; // 0: fail_job vs commit, 1: cron reaper vs commit, 2: inline reaper vs commit
          if (mode !== 0) {
            // The lease ends within a few milliseconds: the reaper and the commit race for it.
            await sql(
              `update public.jobs set locked_until = clock_timestamp() + make_interval(secs => $2) where id = $1`,
              [g.jobId, (lane % 4) / 1000],
            );
          }
          const other =
            mode === 0
              ? pool.query(`select public.fail_job($1, $2, 'RENDER_FAILED', 'x', true)`, [g.jobId, g.lease])
              : mode === 1
                ? pool.query(`select public.reap_expired_leases()`)
                : pool.query(`select * from public.claim_jobs($1, 1, array['no_such_kind_race'], 45)`, [
                    `race-${lane}`,
                  ]);
          const [x, y] = await Promise.allSettled([commit(g, `org/${randomUUID()}.pdf`, hash(randomUUID())), other]);
          for (const res of [x, y]) {
            if (res.status === 'rejected') {
              const e = res.reason as { code?: string; message?: string };
              if (!/STALE_LEASE|LEASE_EXPIRED/.test(e.message ?? '')) outcomes.errors.push(`${e.code} ${e.message}`);
            }
          }
          // Settle whatever is left (a skipped reap or an expired, unreaped lease) so the lane ends clean.
          await sql(
            `update public.jobs set locked_until = app.now() - interval '1 second' where id = $1 and status = 'running'`,
            [g.jobId],
          );
          const { st, reaps, detail } = await settle(g.jobId);
          if (reaps > 1) settledLater++;
          if (st.status === 'succeeded' && st.docs === 1) outcomes.committed++;
          else if (st.status === 'dead' && st.docs === 0) outcomes.failedFirst++;
          else outcomes.errors.push(`unexpected end state ${JSON.stringify(st)} for job ${g.jobId}${detail}`);
        }
      }),
    );
    const ms = Date.now() - started;
    console.info(
      `[4.4] ${LANES * PER_LANE} races in ${ms} ms: ${JSON.stringify({ ...outcomes, errors: outcomes.errors.length, settledLater })}`,
    );
    expect(outcomes.errors).toEqual([]);
    expect(outcomes.committed + outcomes.failedFirst).toBe(LANES * PER_LANE);
    // I3: every lane bought 25; each committed race consumed exactly one; nothing left held.
    let consumed = 0;
    for (const org of orgs) {
      const b = await balance(org);
      expect(b.purchased_held).toBe(0);
      consumed += 25 - b.purchased_available;
    }
    expect(consumed).toBe(outcomes.committed);
    await assertJobInvariants(orgs);
  });
});

describe('migration 2700: privileges and rollback', () => {
  it('only the service role may call the changed and new functions; no PUBLIC EXECUTE', async () => {
    for (const sig of [
      'app.lock_job_ordered(uuid, boolean)',
      'public.commit_generation(uuid, uuid, text, text, bigint, jsonb)',
      'public.fail_job(uuid, uuid, text, text, boolean)',
      'public.reap_expired_leases()',
      'app.reap_expired_leases_bounded(integer)',
      'public.claim_jobs(text, integer, text[], integer)',
      'public.release_reservation(uuid, text, text)',
      'public.sweep_expired_reservations()',
    ]) {
      const r = await one<{ anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(
        `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                has_function_privilege('service_role', $1::regprocedure, 'execute') as svc,
                exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                         where p.oid = $1::regprocedure and a.grantee = 0) as pub`,
        [sig],
      );
      expect(r, sig).toEqual({ anon: false, auth: false, svc: true, pub: false });
    }
    // N10-1 (migration 20261219003880): cancel_job and requeue_job lost their caller-supplied
    // administrator. The public wrappers are for signed-in administrators (authenticated) only; the
    // preserved bodies, including requeue_job's implementation, are owner-only.
    for (const sig of ['public.cancel_job(uuid, text)', 'public.requeue_job(uuid, text)']) {
      const r = await one<{ anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(
        `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                has_function_privilege('service_role', $1::regprocedure, 'execute') as svc,
                exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                         where p.oid = $1::regprocedure and a.grantee = 0) as pub`,
        [sig],
      );
      expect(r, sig).toEqual({ anon: false, auth: true, svc: false, pub: false });
    }
    for (const sig of [
      'app.cancel_job_impl(uuid, uuid, text)',
      'app.requeue_job_gate_impl(uuid, uuid, text)',
      'app.requeue_job_impl(uuid, uuid, text)',
    ]) {
      expect(
        await one(
          `select has_function_privilege('service_role', $1::regprocedure, 'execute') as svc,
                  has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth`,
          [sig],
        ),
        sig,
      ).toEqual({ svc: false, auth: false });
    }
  });

  it('the rollback migration applies cleanly and restores the 2600 definitions', async () => {
    const down = readFileSync('supabase/rollback/20261216002700_lock_order.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      // The 2700 rollback refuses on an N10 database (it would restore a p_admin service-role path);
      // this test database is disposable and the transaction is rolled back.
      await c.query(`select set_config('pif.allow_pre_n10_rollback', 'development', true)`);
      // Rollbacks apply newest first.
      await c.query(`select set_config('pif.allow_pre_3920_rollback', 'development', true)`);
      await c.query(readFileSync('supabase/rollback/20261223003920_job_recovery_isolation.down.sql', 'utf8'));
      await c.query(readFileSync('supabase/rollback/20261216002900_billing_fanout_lanes.down.sql', 'utf8'));
      await c.query(down);
      expect((await c.query(`select 1 from pg_proc where proname = 'lock_job_ordered'`)).rowCount).toBe(0);
      const src = async (name: string) =>
        (await c.query(`select prosrc from pg_proc where proname = $1`, [name])).rows[0].prosrc as string;
      expect(await src('commit_generation')).not.toMatch(/LEASE_EXPIRED/);
      expect(await src('release_reservation')).not.toMatch(/RESERVATION_IN_USE/);
      expect(await src('fail_job')).toMatch(/for update/);
      expect(await src('claim_jobs')).toMatch(/inline_reap/);
      // Privileges survive (create or replace keeps them).
      const r = await c.query(
        `select has_function_privilege('authenticated', 'public.commit_generation(uuid, uuid, text, text, bigint, jsonb)', 'execute') as a`,
      );
      expect(r.rows[0].a).toBe(false);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
