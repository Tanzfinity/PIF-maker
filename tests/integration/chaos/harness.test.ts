/**
 * Stage 4.0: the chaos harness itself. A worker process killed with SIGKILL at a named point leaves
 * its job leased; after the lease expires the job is reaped and a fresh worker completes it. The
 * invariant checker passes on consistent data and reports deliberately corrupted rows.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drained, runWorker } from '@/tests/chaos/harness';
import { buildSampleRecord } from '@/tests/support/pif-record';
import { assertJobInvariants, jobInvariantViolations } from '@/tests/chaos/invariants';
import {
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  requestGen,
  runGeneration,
  setGenerationEnabled,
  svc,
  type TestUser,
} from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const browser = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});
const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

let u: TestUser;
beforeAll(async () => {
  await setGenerationEnabled(true);
  u = await createUser('Chaos harness');
  await buyPack(u.orgId, 'credits_5', 645);
  const { recordId } = await createPifRecord(u.orgId);
  const a = await requestGen(u, recordId, 'harness-1', 'harness-m-1');
  await runGeneration(a.generation_job_id as string, 'success');
  const b = await requestGen(u, recordId, 'harness-2', 'harness-m-2');
  await runGeneration(b.generation_job_id as string, 'fatal');
}, 60_000);
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

describe('chaos worker process', { timeout: 120_000 }, () => {
  it('is killed at a named fault point, and a fresh worker completes the job after the lease is reaped', async () => {
    const id = await svc<string>('enqueue_job', ['noop', null, '{}', `chaos_${randomUUID()}`, '1990-01-01', 3, 30]);
    const killed = await runWorker({ kinds: ['noop'], budget: 55, faults: 'job:before-complete=kill' });
    const diag = async () =>
      JSON.stringify({
        code: killed.code,
        stdout: killed.stdout.slice(-500),
        stderr: killed.stderr.slice(-1500),
        job: await one(`select status::text, run_after, locked_by, timeout_seconds from public.jobs where id = $1`, [
          id,
        ]),
        now: await one(`select app.now() as now, now() as db_now`),
      });
    if (killed.signal !== 'SIGKILL') expect.fail(`worker was not killed: ${await diag()}`);
    expect(drained(killed)).toBeNull();
    const leased = await one<{ status: string; lease: boolean }>(
      `select status::text, lease_token is not null as lease from public.jobs where id = $1`,
      [id],
    );
    expect(leased).toEqual({ status: 'running', lease: true });

    // The lease runs out; the reaper schedules a retry; a fresh worker (no faults) completes it.
    await pool.query(`update public.jobs set locked_until = now() - interval '1 second' where id = $1`, [id]);
    await svc('reap_expired_leases', []);
    await pool.query(`update public.jobs set run_after = '1990-01-01' where id = $1`, [id]);
    const fresh = await runWorker({ kinds: ['noop'], budget: 55 });
    expect(fresh.code, fresh.stderr).toBe(0);
    expect(drained(fresh)?.succeeded).toBeGreaterThanOrEqual(1);
    expect(await one(`select status::text, attempts, last_error_code from public.jobs where id = $1`, [id])).toEqual({
      status: 'succeeded',
      attempts: 2,
      last_error_code: 'LEASE_EXPIRED',
    });
  });
});

describe('assertJobInvariants', () => {
  it('passes on consistent data', async () => {
    await assertJobInvariants([u.orgId]);
  });

  it('checks stored bytes against the records for real uploads', async () => {
    const real = await createUser('Chaos harness storage');
    await buildSampleRecord(storage, browser, real);
    await assertJobInvariants([real.orgId], { storage });
    // A record whose object is missing is reported (checked against a row pointing elsewhere).
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`set local session_replication_role = replica`);
      await c.query(
        `update public.pif_documents set storage_path = storage_path || '.missing'
          where organisation_id = $1 and status = 'available' and kind = 'cpsr'`,
        [real.orgId],
      );
      const v = await jobInvariantViolations([real.orgId], {
        storage,
        q: async (text, params = []) => (await c.query(text, params)).rows,
      });
      expect(v.some((x) => x.startsWith('I1 missing object'))).toBe(true);
    } finally {
      await c.query('rollback');
      c.release();
    }
  }, 120_000);

  it('reports a reservation held for a dead job, and a duplicate output document', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      // Triggers that protect these rows are bypassed for this corruption check only (rolled back).
      await c.query(`set local session_replication_role = replica`);
      const dead = await c.query(
        `select r.id from public.credit_reservations r join public.generation_jobs g on g.reservation_id = r.id
          where g.organisation_id = $1 and g.status = 'dead'`,
        [u.orgId],
      );
      await c.query(`update public.credit_reservations set status = 'held', settled_at = null where id = $1`, [
        dead.rows[0].id,
      ]);
      const ok = await c.query(
        `select output_document_id from public.generation_jobs where organisation_id = $1 and status = 'succeeded'`,
        [u.orgId],
      );
      await c.query(
        `update public.generation_jobs set output_document_id = $2 where organisation_id = $1 and status = 'dead'`,
        [u.orgId, ok.rows[0].output_document_id],
      );
      const v = await jobInvariantViolations([u.orgId], {
        q: async (text, params = []) => (await c.query(text, params)).rows,
      });
      expect(v.some((x) => x.startsWith('I3 reservation vs job'))).toBe(true);
      expect(v.some((x) => x.startsWith('I3 reservation entries'))).toBe(true);
      expect(v.some((x) => x.startsWith('I2 output referenced twice'))).toBe(true);
    } finally {
      await c.query('rollback');
      c.release();
    }
    await assertJobInvariants([u.orgId]);
  });
});
