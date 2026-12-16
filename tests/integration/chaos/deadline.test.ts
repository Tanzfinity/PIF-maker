/**
 * Stage 4.2 (D55): one execution deadline per job, derived from the lease minus a safety margin,
 * passed as an AbortSignal through the renderer. Real Chromium, real storage, real records
 * (synthetic data), each fault in its own worker process (lib/jobs/faults.ts).
 *
 * Leases are shortened to 12 s for these tests (deadline 7 s) so a hang does not take 40 s.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainJobs } from '@/lib/jobs/runner';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { runWorker, drained } from '@/tests/chaos/harness';
import { requestFinalGeneration } from '@/tests/support/generation';
import { buildSampleRecord } from '@/tests/support/pif-record';
import { balance, buyPack, createUser, one, pool, setGenerationEnabled, sql, svc, type TestUser } from '../db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const browser: SupabaseClient = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});
const chromium = process.env.PDF_CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH;
const workerEnv = chromium ? { PDF_CHROMIUM_PATH: chromium } : undefined;
const LEASE = 12;

const orgs: string[] = [];
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

/** Live Chromium processes started by Playwright (any process, any parent). */
function chromiumProcesses(): number {
  let n = 0;
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('playwright_chromiumdev_profile')) n++;
    } catch {
      // ended meanwhile
    }
  }
  return n;
}

/** A charged generation request for a fresh real record, its job first in the queue with a short lease. */
async function pendingGeneration(name: string, opts: { maxAttempts?: number } = {}) {
  const u: TestUser = await createUser(name);
  orgs.push(u.orgId);
  await buyPack(u.orgId, 'credits_1', 129);
  const rec = await buildSampleRecord(db, browser, u);
  const r = await requestFinalGeneration(db, u, rec.recordId);
  expect(r).toMatchObject({ outcome: 'credit', charged: true });
  const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
    r.generation_job_id,
  ]);
  await sql(`update public.jobs set timeout_seconds = $2, run_after = '1980-01-01', max_attempts = $3 where id = $1`, [
    g.job_id,
    LEASE,
    opts.maxAttempts ?? 3,
  ]);
  return { u, genId: r.generation_job_id, jobId: g.job_id };
}

const jobRow = (id: string) =>
  one<{
    status: string;
    attempts: number;
    last_error_code: string | null;
    lease: boolean;
    updated_at: string;
    locked_until: string | null;
  }>(
    `select status::text, attempts, last_error_code, lease_token is not null as lease, updated_at, locked_until
       from public.jobs where id = $1`,
    [id],
  );
const docsFor = (genId: string) =>
  sql<{ id: string }>(`select id from public.pif_documents where storage_path like '%/' || $1 || '.pdf'`, [genId]);

/** Runs a worker for one job while recording the job's lease end. */
async function runOne(jobId: string, faults?: string) {
  let leaseEnd: string | null = null;
  const poll = setInterval(async () => {
    const r = await jobRow(jobId).catch(() => null);
    if (r?.status === 'running' && r.locked_until) leaseEnd = r.locked_until;
  }, 100);
  const started = Date.now();
  const run = await runWorker({ kinds: ['pif_generation'], maxJobs: 1, faults, env: workerEnv });
  clearInterval(poll);
  return { run, leaseEnd: leaseEnd as string | null, wallMs: Date.now() - started };
}

/** Makes a scheduled retry due now and runs it with no fault. */
async function completeWithoutFaults(jobId: string) {
  await sql(`update public.jobs set run_after = '1980-01-01' where id = $1 and status = 'retry_scheduled'`, [jobId]);
  const { run } = await runOne(jobId);
  expect(run.code, run.stderr.slice(-800)).toBe(0);
}

describe('execution deadline (Stage 4.2, D55)', { timeout: 180_000 }, () => {
  it('a hanging print is abandoned at the deadline: DEADLINE_EXCEEDED, retryable, reported inside the lease', async () => {
    const before = chromiumProcesses();
    const p = await pendingGeneration('Deadline hang (fictional)');
    const { run, leaseEnd } = await runOne(p.jobId, 'render:print=hang');
    expect(run.code, run.stderr.slice(-800)).toBe(0);
    expect(drained(run)).toMatchObject({ processed: 1, failed: 1 });
    const j = await jobRow(p.jobId);
    expect(j).toMatchObject({
      status: 'retry_scheduled',
      attempts: 1,
      last_error_code: 'DEADLINE_EXCEEDED',
      lease: false,
    });
    // fail_job ran (the row's last update) before the lease would have expired.
    expect(leaseEnd).not.toBeNull();
    expect(new Date(j.updated_at).getTime()).toBeLessThan(new Date(leaseEnd!).getTime());
    // The browser was closed: no Chromium left behind by the worker.
    expect(chromiumProcesses()).toBe(before);
    // Nothing stored, nothing charged yet; the credit is still held for the retry.
    expect(await docsFor(p.genId)).toEqual([]);
    expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await assertJobInvariants([p.u.orgId], { storage: db });

    // The next attempt, without the fault, completes: one document, one consumption.
    await completeWithoutFaults(p.jobId);
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(await docsFor(p.genId)).toHaveLength(1);
    expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await assertJobInvariants([p.u.orgId], { storage: db });
  });

  it('Chromium killed mid-print: a retryable render failure, then a clean retry', async () => {
    const before = chromiumProcesses();
    const p = await pendingGeneration('Deadline chromium crash (fictional)');
    const { run } = await runOne(p.jobId, 'render:print=kill-children');
    expect(run.code, run.stderr.slice(-800)).toBe(0);
    expect(await jobRow(p.jobId)).toMatchObject({
      status: 'retry_scheduled',
      attempts: 1,
      last_error_code: 'RENDER_FAILED',
    });
    expect(chromiumProcesses()).toBe(before);
    expect(await docsFor(p.genId)).toEqual([]);
    await assertJobInvariants([p.u.orgId], { storage: db });

    await completeWithoutFaults(p.jobId);
    expect(await docsFor(p.genId)).toHaveLength(1);
    expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await assertJobInvariants([p.u.orgId], { storage: db });
  });

  it('temporary storage exhausted (ENOSPC) on the last attempt: the job dies and the credit is restored', async () => {
    const before = chromiumProcesses();
    const p = await pendingGeneration('Deadline ENOSPC (fictional)', { maxAttempts: 1 });
    const { run } = await runOne(p.jobId, 'render:print=enospc');
    expect(run.code, run.stderr.slice(-800)).toBe(0);
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'dead', last_error_code: 'RENDER_FAILED' });
    expect(chromiumProcesses()).toBe(before);
    expect(await docsFor(p.genId)).toEqual([]);
    const g = await one(`select status::text from public.generation_jobs where id = $1`, [p.genId]);
    expect(g).toEqual({ status: 'dead' });
    // Nothing charged: the reserved credit is back.
    expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await assertJobInvariants([p.u.orgId], { storage: db });
  });

  it('a stalled worker that wakes after its lease expired cannot commit; the new owner completes exactly once', async () => {
    const p = await pendingGeneration('Deadline late worker (fictional)');
    // Worker A renders and stores the PDF, then its whole process stalls for 25 s before commit.
    const a = runOne(p.jobId, 'generation:before-commit=stall:25000');
    // Wait for A's lease to run out (12 s), then the reaper reschedules the job.
    let reaped = false;
    for (let i = 0; i < 300 && !reaped; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const j = await jobRow(p.jobId);
      if (j.status === 'running' && j.locked_until && new Date(j.locked_until).getTime() < Date.now() - 200) {
        expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(1);
        reaped = true;
      }
    }
    expect(reaped).toBe(true);
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'retry_scheduled', last_error_code: 'LEASE_EXPIRED' });
    // Worker B (here, in this process) takes the job over and completes it while A is still stalled.
    await sql(`update public.jobs set run_after = '1980-01-01' where id = $1`, [p.jobId]);
    const b = await drainJobs(db, { worker: 'owner-b', budgetSeconds: 55, kinds: ['pif_generation'], maxJobs: 1 });
    expect(b).toMatchObject({ processed: 1, succeeded: 1 });
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 2 });
    // A wakes, tries to commit with its old lease and is refused.
    const { run } = await a;
    expect(run.code, run.stderr.slice(-800)).toBe(0);
    expect(drained(run)).toMatchObject({ processed: 1, failed: 1 });
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 2 });
    // Exactly one document (A's stored object, reused by B) and exactly one consumption.
    expect(await docsFor(p.genId)).toHaveLength(1);
    // B's own render was discarded: the metadata describes the stored object (Stage 4.4).
    const doc = await one<{ sha256: string; size_bytes: string; m: Record<string, unknown> }>(
      `select d.sha256, d.size_bytes::text, d.render_metadata as m from public.pif_documents d
         join public.generation_jobs g on g.output_document_id = d.id where g.id = $1`,
      [p.genId],
    );
    expect(doc.m).toMatchObject({ reused_object: true, sha256: doc.sha256, size_bytes: Number(doc.size_bytes) });
    expect(doc.m).not.toHaveProperty('pages');
    const consumed = await one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions t
         join public.generation_jobs g on g.reservation_id = t.reservation_id
        where g.id = $1 and t.type = 'pif_generation'`,
      [p.genId],
    );
    expect(consumed.n).toBe(1);
    expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    await assertJobInvariants([p.u.orgId], { storage: db });
  });

  it('all job invariants hold for every organisation in this file', async () => {
    await assertJobInvariants(orgs, { storage: db });
  });
});
