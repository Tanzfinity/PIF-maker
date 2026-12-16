/**
 * Stage 4.9 finding: claim_jobs must not let one pif_generation candidate it cannot take block
 * every other due job.
 *
 * - A generation job whose generation row is locked (a commit in progress) is skipped, and the
 *   claim goes on to the next candidate instead of returning nothing.
 * - A pif_generation job with no generation row (only a coding error could enqueue one) is
 *   dead-lettered as INVALID_PAYLOAD instead of being skipped for ever; once promoted into the
 *   first lane it would otherwise take every claim's only slot and stop the whole queue.
 *
 * Every claim runs in a transaction that is rolled back, so nothing is left in the queue.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  requestGen,
  setGenerationEnabled,
  sql,
  type TestUser,
} from '../db/helpers';

let u: TestUser;
const cleanup: string[] = [];

beforeAll(async () => {
  await setGenerationEnabled(true);
  u = await createUser('Head of line (fictional)');
});
afterAll(async () => {
  // A queued generation made for a test ends through the dead-letter path (releases its credit).
  for (const id of cleanup) {
    await sql(
      `select app.fail_job_internal(j, 'TEST_CLEANUP', 'test cleanup', false)
         from public.jobs j where j.id = $1 and j.status in ('queued', 'retry_scheduled')`,
      [id],
    );
  }
  await setGenerationEnabled(false);
  await pool.end();
});

/** A due noop job and a candidate ahead of it, both promoted into the first lane by age. */
const insertJob = (c: import('pg').PoolClient, kind: string, payload: object, runAfter: string) =>
  c
    .query(
      `insert into public.jobs (kind, organisation_id, payload, idempotency_key, run_after, timeout_seconds)
       values ($1, $2, $3, $4, $5, 30) returning id`,
      [kind, u.orgId, JSON.stringify(payload), `hol-${randomUUID()}`, runAfter],
    )
    .then((r) => r.rows[0].id as string);

describe('claim_jobs: no head-of-line block by a generation it cannot take', () => {
  for (const [label, payload] of [
    ['an unknown generation id', { generation_job_id: randomUUID() }],
    ['no generation id', {}],
    ['a generation id that is not a UUID', { generation_job_id: 'not-a-uuid' }],
  ] as const) {
    it(`a pif_generation job with ${label} is dead-lettered and the next job is claimed`, async () => {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const orphan = await insertJob(c, 'pif_generation', payload, '1970-01-01T00:00:00Z');
        const next = await insertJob(c, 'noop', {}, '1970-01-01T00:00:01Z');
        const claimed = (
          await c.query(`select id from public.claim_jobs('hol-test', 1, array['pif_generation', 'noop'])`)
        ).rows.map((r) => r.id);
        expect(claimed).toEqual([next]);
        const o = (await c.query(`select status, last_error_code from public.jobs where id = $1`, [orphan])).rows[0];
        expect(o).toEqual({ status: 'dead', last_error_code: 'INVALID_PAYLOAD' });
      } finally {
        await c.query('rollback');
        c.release();
      }
    });
  }

  it('a generation whose row is locked by a commit is left queued and the next job is claimed', async () => {
    await buyPack(u.orgId, 'credits_1', 129);
    const rec = await createPifRecord(u.orgId, 'GB', { eligible: true });
    const r = (await requestGen(u, rec.recordId, `c-${randomUUID()}`, `m-${randomUUID()}`)) as {
      generation_job_id: string;
    };
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    cleanup.push(g.job_id);
    await sql(`update public.jobs set run_after = '1970-01-01T00:00:00Z' where id = $1`, [g.job_id]);

    const holder = await pool.connect();
    const c = await pool.connect();
    try {
      await holder.query('begin');
      await holder.query(`select 1 from public.generation_jobs where id = $1 for update`, [r.generation_job_id]);
      await c.query('begin');
      await c.query(`set local statement_timeout = '10s'`);
      const next = await insertJob(c, 'noop', {}, '1970-01-01T00:00:01Z');
      const claimed = (
        await c.query(`select id from public.claim_jobs('hol-test', 1, array['pif_generation', 'noop'])`)
      ).rows.map((x) => x.id);
      expect(claimed).toEqual([next]);
      expect((await c.query(`select status, attempts from public.jobs where id = $1`, [g.job_id])).rows[0]).toEqual({
        status: 'queued',
        attempts: 0,
      });
    } finally {
      await c.query('rollback');
      await holder.query('rollback');
      c.release();
      holder.release();
    }
  });

  it('still claims at most the limit', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await insertJob(c, 'pif_generation', {}, '1970-01-01T00:00:00Z');
      for (let i = 1; i <= 3; i++) await insertJob(c, 'noop', {}, `1970-01-01T00:00:0${i}Z`);
      const claimed = (
        await c.query(`select id from public.claim_jobs('hol-test', 2, array['pif_generation', 'noop'])`)
      ).rows;
      expect(claimed).toHaveLength(2);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('migration 3000: privileges and rollback', () => {
  it('claim_jobs stays service-role only', async () => {
    const r = await one<{ a: boolean; u: boolean; s: boolean }>(
      `select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u,
              has_function_privilege('service_role', p.oid, 'execute') s
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'claim_jobs'`,
    );
    expect(r).toEqual({ a: false, u: false, s: true });
  });

  it('the rollback migration applies cleanly and restores the 2900 claim_jobs', async () => {
    const down = readFileSync('supabase/rollback/20261216003000_claim_head_of_line.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(down);
      const src = (await c.query(`select prosrc from pg_proc where proname = 'claim_jobs'`)).rows[0].prosrc as string;
      expect(src).toMatch(/job_lane/);
      expect(src).not.toMatch(/INVALID_PAYLOAD/);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
