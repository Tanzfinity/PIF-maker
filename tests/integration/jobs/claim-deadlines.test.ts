/**
 * Stage 4.1 (migration 2500): claim_jobs claims only jobs whose lease fits the caller's remaining
 * budget; enqueue_job refuses a timeout above the platform maximum; every enqueue site complies.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { JOB_MAX_TIMEOUT_SECONDS, serverEnvSchema } from '@/lib/config';
import { drainJobs } from '@/lib/jobs/runner';
import { one, pool, sql } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('needs the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const tag = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 10); // job kinds are [a-z_]+

async function job(kind: string, timeout: number, runAfter: string) {
  return one<{ id: string }>(
    `insert into public.jobs (kind, payload, idempotency_key, run_after, timeout_seconds)
     values ($1, '{}', $2, $3, $4) returning id`,
    [kind, randomUUID(), runAfter, timeout],
  );
}
const claim = (kinds: string[], within: number | null) =>
  sql<{ id: string; locked_until: string }>(`select id, locked_until from public.claim_jobs('w41', 1, $1, $2)`, [
    kinds,
    within,
  ]);

async function setStrict(on: boolean) {
  await sql(`update app.feature_flags set enabled = $1 where key = 'strict_claim_filter'`, [on]);
}

afterAll(async () => {
  await setStrict(true);
});

describe('claim deadlines (Stage 4.1)', () => {
  it('B3: within a 50 s budget a 30 s job runs and a 45 s job is not claimed with too little time left', async () => {
    const t = tag();
    const kinds = [`bthree_short_${t}`, `bthree_long_${t}`];
    const short = await job(kinds[0]!, 30, '1990-01-01');
    const long = await job(kinds[1]!, 45, '1990-01-02');
    // A fresh 50 s invocation offers leases of at most 50 - 5 = 45 s: the older 30 s job first.
    expect((await claim(kinds, 45)).map((r) => r.id)).toEqual([short.id]);
    // The 30 s job used its whole lease: 50 - 30 - 5 = 15 s remain. The 45 s job does not fit.
    expect(await claim(kinds, 15)).toEqual([]);
    const l = await one<{ status: string; attempts: number }>(
      `select status, attempts from public.jobs where id = $1`,
      [long.id],
    );
    expect(l).toEqual({ status: 'queued', attempts: 0 });
  });

  it('a long job is not starved: the next invocation, with a full budget, claims it', async () => {
    const t = tag();
    const kinds = [`bthree_long_${t}`];
    const long = await job(kinds[0]!, 45, '1990-01-01');
    expect(await claim(kinds, 44)).toEqual([]);
    expect((await claim(kinds, 45)).map((r) => r.id)).toEqual([long.id]);
  });

  it('the claimed lease never outlives the budget it was claimed within', async () => {
    const t = tag();
    const kinds = [`lease_${t}`];
    await job(kinds[0]!, 20, '1990-01-01');
    const before = await one<{ now: string }>(`select app.now() as now`);
    const [c] = await claim(kinds, 25);
    expect(new Date(c!.locked_until).getTime() - new Date(before.now).getTime()).toBeLessThanOrEqual(25_000);
  });

  it('a budget below one second claims nothing; no budget (tools, tests) claims anything due', async () => {
    const t = tag();
    const kinds = [`nobudget_${t}`];
    const j = await job(kinds[0]!, 45, '1990-01-01');
    expect(await claim(kinds, 0)).toEqual([]);
    expect((await claim(kinds, null)).map((r) => r.id)).toEqual([j.id]);
  });

  it('switching strict_claim_filter off restores the Milestone 2 ordering behaviour (rollback path)', async () => {
    const t = tag();
    const kinds = [`flag_long_${t}`, `flag_short_${t}`];
    const long = await job(kinds[0]!, 45, '1990-01-01');
    const short = await job(kinds[1]!, 10, '1991-01-01');
    await setStrict(false);
    try {
      expect((await claim(kinds, 15)).map((r) => r.id)).toEqual([short.id]);
      expect((await claim(kinds, 15)).map((r) => r.id)).toEqual([long.id]);
    } finally {
      await setStrict(true);
    }
  });
});

describe('the real runner with the default configuration', () => {
  it('claims and completes a job of the longest allowed timeout although time has passed since start-up', async () => {
    // Regression: with budget 50 and margin 5 the first claim offered 44 s, so no 45 s job (scans,
    // generation) was ever claimed. The defaults now leave start-up headroom.
    const env = serverEnvSchema.parse(process.env);
    const key = `noop_${randomUUID()}`;
    await sql(`select public.enqueue_job('noop', null, '{}', $1, '1990-01-01', 3, $2)`, [key, JOB_MAX_TIMEOUT_SECONDS]);
    const startedAt = Date.now() - 2_000; // the invocation began two seconds ago
    await drainJobs(db, {
      worker: 'w41-real',
      kinds: ['noop'],
      budgetSeconds: env.JOB_DRAIN_BUDGET_SECONDS,
      marginSeconds: env.JOB_CLAIM_MARGIN_SECONDS,
      startedAt,
    });
    const j = await one<{ status: string }>(`select status::text from public.jobs where idempotency_key = $1`, [key]);
    expect(j.status).toBe('succeeded');
  });
});

describe('job timeout ceiling (Stage 4.1)', () => {
  it('the TypeScript and SQL ceilings agree', async () => {
    const r = await one<{ max: number }>(`select app.job_max_timeout_seconds() as max`);
    expect(r.max).toBe(JOB_MAX_TIMEOUT_SECONDS);
  });

  it('enqueue_job refuses a timeout above the ceiling or below one second, and defaults to the ceiling', async () => {
    for (const bad of [46, 120, 0]) {
      await expect(
        sql(`select public.enqueue_job('noop', null, '{}', $1, null, 3, $2)`, [randomUUID(), bad]),
      ).rejects.toThrow(/JOB_TIMEOUT_OUT_OF_RANGE/);
    }
    const key = randomUUID();
    await sql(`select public.enqueue_job('noop', null, '{}', $1)`, [key]);
    expect(
      (await one<{ t: number }>(`select timeout_seconds as t from public.jobs where idempotency_key = $1`, [key])).t,
    ).toBe(JOB_MAX_TIMEOUT_SECONDS);
  });

  it('every job kind is enqueued with a timeout inside the ceiling (SQL call sites)', async () => {
    const fns = await sql<{ name: string; src: string }>(
      `select p.proname as name, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app') and p.proname <> 'enqueue_job' and p.prosrc like '%enqueue_job(%'`,
    );
    expect(fns.length).toBeGreaterThanOrEqual(4);
    for (const f of fns) {
      for (const m of f.src.matchAll(/enqueue_job\(([\s\S]*?)\);/g)) {
        const timeout = Number(/,\s*(\d+)\s*\)?\s*$/.exec(m[1]!)?.[1]);
        expect(timeout, `${f.name}: ${m[0]}`).toBeGreaterThan(0);
        expect(timeout, `${f.name}: ${m[0]}`).toBeLessThanOrEqual(JOB_MAX_TIMEOUT_SECONDS);
      }
    }
  });

  it('every job kind is enqueued with a timeout inside the ceiling (TypeScript call sites)', () => {
    const files = ['lib/payments/emails.ts', 'lib/payments/jobs.ts', 'lib/documents/jobs.ts'];
    let sites = 0;
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/rpc\('enqueue_job',\s*\{([\s\S]*?)\}\)/g)) {
        sites++;
        const t = /p_timeout_seconds:\s*(\d+)/.exec(m[1]!);
        expect(t, `${f}: explicit p_timeout_seconds`).not.toBeNull();
        expect(Number(t![1]), f).toBeLessThanOrEqual(JOB_MAX_TIMEOUT_SECONDS);
      }
    }
    expect(sites).toBeGreaterThanOrEqual(4);
  });
});

describe('migration 2500 privileges and rollback', () => {
  it('only the service role may execute the queue functions', async () => {
    for (const sig of [
      'public.claim_jobs(text, integer, text[], integer)',
      'public.enqueue_job(text, uuid, jsonb, text, timestamptz, integer, integer)',
      'app.job_max_timeout_seconds()',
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
  });

  it('the rollback migration applies cleanly and restores the previous functions', async () => {
    const down = readFileSync('supabase/rollback/20261216002500_claim_deadlines.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(down);
      const args = await c.query(
        `select pg_get_function_arguments('public.claim_jobs(text, integer, text[], integer)'::regprocedure) as a`,
      );
      expect(args.rows[0].a).toMatch(/p_prefer_within_seconds/);
      await c.query(`select public.enqueue_job('noop', null, '{}', $1, null, 3, 60)`, [randomUUID()]);
      const flag = await c.query(`select 1 from app.feature_flags where key = 'strict_claim_filter'`);
      expect(flag.rowCount).toBe(0);
      const max = await c.query(`select 1 from pg_proc where proname = 'job_max_timeout_seconds'`);
      expect(max.rowCount).toBe(0);
    } finally {
      await c.query('rollback');
      c.release();
    }
    const args = await one<{ a: string }>(
      `select pg_get_function_arguments('public.claim_jobs(text, integer, text[], integer)'::regprocedure) as a`,
    );
    expect(args.a).toMatch(/p_within_seconds/);
  });
});
