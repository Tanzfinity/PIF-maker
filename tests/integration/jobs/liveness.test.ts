/**
 * Stage 4.3 (migration 2600, authorisation condition 1): recovery does not depend on the cron
 * backstop or on customer activity. claim_jobs reaps up to 10 expired leases before claiming;
 * concurrent recoverers never take the same job twice; the runner survives RPC failures; the
 * health function reports stuck, dead and long-held work to the service role only.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { drainJobs } from '@/lib/jobs/runner';
import { healthWarnings, type QueueHealth } from '@/lib/jobs/health';
import { runWorker } from '@/tests/chaos/harness';
import {
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  requestGen,
  setGenerationEnabled,
  sql,
  svc,
} from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('needs the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

afterAll(async () => {
  await sql(`update app.feature_flags set enabled = true where key = 'inline_reap'`);
  await setGenerationEnabled(false);
  await pool.end();
});

const tag = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 10);

/** A job that a (dead) worker holds with an expired lease. */
async function expiredRunning(kind: string, lockedUntil = '1971-01-01') {
  return one<{ id: string }>(
    `insert into public.jobs (kind, payload, idempotency_key, status, attempts, lease_token, locked_by, locked_until, timeout_seconds)
     values ($1, '{}', $2, 'running', 1, gen_random_uuid(), 'dead-worker', $3, 30) returning id`,
    [kind, randomUUID(), lockedUntil],
  );
}
const jobRow = (id: string) =>
  one<{ status: string; attempts: number; last_error_code: string | null }>(
    `select status::text, attempts, last_error_code from public.jobs where id = $1`,
    [id],
  );

describe('recovery through ordinary dispatch (B9)', { timeout: 120_000 }, () => {
  it('no cron: a worker killed mid-job is recovered and completed by the next dispatch', async () => {
    const id = await svc<string>('enqueue_job', ['noop', null, '{}', `b9_${randomUUID()}`, '1980-01-01', 3, 30]);
    const killed = await runWorker({ kinds: ['noop'], maxJobs: 1, faults: 'job:before-complete=kill' });
    expect(killed.signal).toBe('SIGKILL');
    expect(await jobRow(id)).toMatchObject({ status: 'running', attempts: 1 });
    // The lease runs out. No cron tick and no reap_expired_leases call: only a dispatch.
    await sql(`update public.jobs set locked_until = app.now() - interval '1 second' where id = $1`, [id]);
    const r = await drainJobs(db, { worker: 'dispatch-b9', budgetSeconds: 55, kinds: ['noop'] });
    expect(r.succeeded).toBeGreaterThanOrEqual(1);
    expect(await jobRow(id)).toEqual({ status: 'succeeded', attempts: 2, last_error_code: 'LEASE_EXPIRED' });
  });

  it('inline reaping is bounded: at most 10 expired leases per claim, oldest first', async () => {
    const k = `bounded_${tag()}`;
    const ids: string[] = [];
    for (let i = 0; i < 12; i++)
      ids.push((await expiredRunning(k, `1970-01-01 00:00:${String(i).padStart(2, '0')}`)).id);
    await sql(`select * from public.claim_jobs('bounded-worker', 1, array['no_such_kind_x'], 45)`);
    const rows = await sql<{ id: string; status: string }>(
      `select id, status::text from public.jobs where id = any($1) order by locked_by, id`,
      [ids],
    );
    const reaped = rows.filter((r) => r.status === 'retry_scheduled').map((r) => r.id);
    expect(reaped).toHaveLength(10);
    expect(reaped.sort()).toEqual(ids.slice(0, 10).sort());
    // The rest go with the next claim.
    await sql(`select * from public.claim_jobs('bounded-worker', 1, array['no_such_kind_x'], 45)`);
    expect((await sql(`select 1 from public.jobs where id = any($1) and status = 'running'`, [ids])).length).toBe(0);
  });

  it('concurrent recoverers never reap or claim the same job twice', async () => {
    const k = `race_${tag()}`;
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await expiredRunning(k)).id);
    // 8 dispatches, 4 cron reapers, all at once.
    const calls = [
      ...Array.from({ length: 8 }, (_, i) =>
        sql<{ id: string }>(`select id from public.claim_jobs($1, 1, array[$2], 45)`, [`w${i}`, k]),
      ),
      ...Array.from({ length: 4 }, () => sql<{ n: number }>(`select public.reap_expired_leases() as n`)),
    ];
    const out = await Promise.all(calls);
    const claimed = out.slice(0, 8).flat() as { id: string }[];
    // Every job reaped exactly once (attempts unchanged by the reap, +1 by at most one claim).
    const rows = await sql<{ id: string; status: string; attempts: number }>(
      `select id, status::text, attempts from public.jobs where id = any($1)`,
      [ids],
    );
    expect(rows.every((r) => r.attempts <= 2)).toBe(true);
    expect(new Set(claimed.map((c) => c.id)).size).toBe(claimed.length);
    for (const r of rows) {
      const n = claimed.filter((c) => c.id === r.id).length;
      expect(n, r.id).toBe(r.status === 'running' ? 1 : 0);
      expect(r.attempts).toBe(1 + n);
    }
  });

  it('with inline_reap off, an expired lease waits for the cron reaper (rollback switch)', async () => {
    const k = `flag_${tag()}`;
    const { id } = await expiredRunning(k);
    await sql(`update app.feature_flags set enabled = false where key = 'inline_reap'`);
    try {
      await sql(`select * from public.claim_jobs('w', 1, array[$1], 45)`, [k]);
      expect((await jobRow(id)).status).toBe('running');
    } finally {
      await sql(`update app.feature_flags set enabled = true where key = 'inline_reap'`);
    }
    expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(1);
    expect((await jobRow(id)).status).toBe('retry_scheduled');
  });

  it('the reapers use the partial lease index at realistic volume', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      // 5,000 finished jobs and 50 running ones, then fresh statistics (all rolled back).
      await c.query(
        `insert into public.jobs (kind, payload, idempotency_key, status, completed_at)
         select 'noop', '{}', 'explain-' || g || '-' || gen_random_uuid(), 'succeeded', now()
           from generate_series(1, 5000) g`,
      );
      await c.query(
        `insert into public.jobs (kind, payload, idempotency_key, status, attempts, lease_token, locked_until)
         select 'noop', '{}', 'explain-run-' || g || '-' || gen_random_uuid(), 'running', 1, gen_random_uuid(),
                now() + make_interval(secs => g)
           from generate_series(1, 50) g`,
      );
      await c.query('analyze public.jobs');
      const plan = await c.query(
        `explain select id from public.jobs where status = 'running' and locked_until < now() order by locked_until limit 10`,
      );
      const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(text).toMatch(/jobs_running_lease_idx/);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('the runner survives database errors (B6)', { timeout: 60_000 }, () => {
  /** The service client, except that the named RPC fails once. */
  function failingOnce(name: string): SupabaseClient {
    let failed = false;
    return new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'rpc') {
          return (fn: string, args?: Record<string, unknown>) => {
            if (fn === name && !failed) {
              failed = true;
              return Promise.resolve({ data: null, error: { code: 'XX000', message: 'injected' } });
            }
            return target.rpc(fn, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  it('a complete_job failure is logged, the job is reaped after its lease and runs once more', async () => {
    const id = await svc<string>('enqueue_job', ['noop', null, '{}', `b6_${randomUUID()}`, '1980-01-01', 3, 30]);
    const r1 = await drainJobs(failingOnce('complete_job'), {
      worker: 'b6',
      budgetSeconds: 55,
      kinds: ['noop'],
      maxJobs: 1,
    });
    expect(r1).toMatchObject({ processed: 1, succeeded: 0, unreported: 1 });
    expect(await jobRow(id)).toMatchObject({ status: 'running', attempts: 1 });
    await sql(`update public.jobs set locked_until = app.now() - interval '1 second' where id = $1`, [id]);
    const r2 = await drainJobs(db, { worker: 'b6-next', budgetSeconds: 55, kinds: ['noop'] });
    expect(r2.succeeded).toBeGreaterThanOrEqual(1);
    expect(await jobRow(id)).toEqual({ status: 'succeeded', attempts: 2, last_error_code: 'LEASE_EXPIRED' });
  });

  it('a claim_jobs failure ends the drain cleanly instead of throwing', async () => {
    const r = await drainJobs(failingOnce('claim_jobs'), { worker: 'claim-err', budgetSeconds: 55 });
    expect(r).toMatchObject({ processed: 0, claimError: 'XX000' });
  });
});

describe('job_queue_health (service role only, read-only)', () => {
  it('reports a stuck job, a dead job and a reservation held for over 30 minutes', async () => {
    const k = `health_${tag()}`;
    const stuck = await expiredRunning(k, new Date(Date.now() - 60_000).toISOString());
    const dead = await one<{ id: string }>(
      `insert into public.jobs (kind, payload, idempotency_key, status, attempts, last_error_code, dead_at)
       values ($1, '{}', $2, 'dead', 3, 'HEALTH_TEST', app.now()) returning id`,
      [k, randomUUID()],
    );
    const u = await createUser('Health check (fictional)');
    await buyPack(u.orgId, 'credits_1', 129);
    const rec = await createPifRecord(u.orgId, 'GB', { eligible: true });
    await setGenerationEnabled(true);
    const g = (await requestGen(u, rec.recordId, `h-${randomUUID()}`, 'm1')) as { generation_job_id: string };
    const res = await one<{ reservation_id: string }>(
      `select reservation_id from public.generation_jobs where id = $1`,
      [g.generation_job_id],
    );
    await sql(`update public.credit_reservations set created_at = app.now() - interval '31 minutes' where id = $1`, [
      res.reservation_id,
    ]);

    // Read only: the same snapshot twice changes nothing.
    const before = await one(`select status::text, attempts from public.jobs where id = $1`, [stuck.id]);
    const h = (await one<{ h: QueueHealth }>(`select public.job_queue_health() as h`)).h;
    expect(await one(`select status::text, attempts from public.jobs where id = $1`, [stuck.id])).toEqual(before);

    expect(h.running_past_lease.some((r) => r.job_id === stuck.id && r.kind === k)).toBe(true);
    expect(h.dead_24h).toContainEqual({ kind: k, code: 'HEALTH_TEST', jobs: 1 });
    const held = h.held_reservations_over_30m.find((r) => r.reservation_id === res.reservation_id);
    expect(held).toMatchObject({ generation_job_id: g.generation_job_id });
    expect(held!.age_seconds).toBeGreaterThanOrEqual(31 * 60);
    expect(healthWarnings(h)).toEqual(
      expect.arrayContaining(['LEASE_OVERDUE', 'JOBS_DEAD_24H', 'RESERVATIONS_HELD_30M']),
    );
    // No customer content: only ids, kinds, codes, counts and ages.
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object')
        for (const [key, x] of Object.entries(v)) {
          keys.add(key);
          walk(x);
        }
    };
    walk(h);
    const allowed = new Set([
      'generated_at',
      'oldest_due',
      'running_past_lease',
      'retried_24h',
      'dead_24h',
      'held_reservations_over_30m',
      'kind',
      'due',
      'oldest_age_seconds',
      'job_id',
      'attempts',
      'overdue_seconds',
      'code',
      'jobs',
      'reservation_id',
      'generation_job_id',
      'job_status',
      // Stage 4.5 (D57): uploads waiting for a scan, by id, reason code and days only.
      'awaiting_scan_over_review',
      'document_id',
      'reason',
      'waiting_days',
      'age_seconds',
      // R-1 (migration 3920): recovery failures, by id, codes, counts and times only.
      'recovery_failures',
      'subject_type',
      'subject_id',
      'stage',
      'occurrences',
      'first_seen_at',
      'last_seen_at',
    ]);
    expect([...keys].filter((x) => !allowed.has(x))).toEqual([]);
    await sql(`update public.jobs set status = 'cancelled', lease_token = null, locked_until = null where id = $1`, [
      stuck.id,
    ]);
    expect(dead.id).toBeTruthy();
  });

  it('only the service role may call it or the bounded reaper', async () => {
    for (const sig of ['public.job_queue_health(integer)', 'app.reap_expired_leases_bounded(integer)']) {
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
  });

  it('the rollback migration applies cleanly and restores the 2500 functions', async () => {
    const down = readFileSync('supabase/rollback/20261216002600_liveness_queue_health.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      // The 2700 rollback refuses on an N10 database unless told this is a disposable database.
      await c.query(`select set_config('pif.allow_pre_n10_rollback', 'development', true)`);
      // Rollbacks apply newest first: undo the later migrations that change these functions.
      await c.query(`select set_config('pif.allow_pre_3920_rollback', 'development', true)`);
      await c.query(readFileSync('supabase/rollback/20261223003920_job_recovery_isolation.down.sql', 'utf8'));
      await c.query(readFileSync('supabase/rollback/20261216002900_billing_fanout_lanes.down.sql', 'utf8'));
      await c.query(readFileSync('supabase/rollback/20261216002800_job_kinds_recovery.down.sql', 'utf8'));
      await c.query(readFileSync('supabase/rollback/20261216002700_lock_order.down.sql', 'utf8'));
      await c.query(down);
      const fns = await c.query(
        `select proname from pg_proc where proname in ('job_queue_health', 'reap_expired_leases_bounded')`,
      );
      expect(fns.rowCount).toBe(0);
      const src = await c.query(`select prosrc from pg_proc where proname = 'claim_jobs'`);
      expect(src.rows[0].prosrc).not.toMatch(/inline_reap/);
      expect((await c.query(`select 1 from pg_indexes where indexname = 'jobs_running_lease_idx'`)).rowCount).toBe(0);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
