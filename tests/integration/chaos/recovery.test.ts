/**
 * Stage 4.7: recovery after real crashes and outages (B2, B5, B6). Real handlers, real Chromium,
 * real storage, synthetic records; each crash in its own worker process (lib/jobs/faults.ts).
 *
 *  - B2: a worker SIGKILLed before upload, after upload and after commit; the upload variant
 *    (killed after the quarantine copy, before the record is promoted).
 *  - B5: the local Storage container is stopped during generation, the integrity re-hash and a
 *    data export read: every failure is retryable STORAGE_FAILED (or counted as unreadable), never
 *    a false `integrity_failed`; everything recovers once Storage is back.
 *  - B6: the local REST container is paused while the runner reports complete_job and fail_job;
 *    the runner cannot tell whether the call took effect, and the job still ends exactly once.
 *
 * Containers are stopped or paused only on the local or CI throwaway stack.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainJobs } from '@/lib/jobs/runner';
import { runIntegritySweep } from '@/lib/documents/integrity';
import { finishUpload, startUpload } from '@/lib/documents/service';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { drained, runWorker } from '@/tests/chaos/harness';
import { requestFinalGeneration } from '@/tests/support/generation';
import { buildSampleRecord } from '@/tests/support/pif-record';
import { balance, buyPack, createUser, one, pool, setGenerationEnabled, sql, svc, type TestUser } from '../db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const db: SupabaseClient = createClient(url, KEY, { auth: { persistSession: false } });
const browser: SupabaseClient = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});
const chromium = process.env.PDF_CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH;
const workerEnv = chromium ? { PDF_CHROMIUM_PATH: chromium } : undefined;
const STORAGE = process.env.SUPABASE_STORAGE_CONTAINER ?? 'supabase_storage_pif-studio';
const REST = process.env.SUPABASE_REST_CONTAINER ?? 'supabase_rest_pif-studio';
const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe', timeout: 60_000 }).toString();

const orgs: string[] = [];
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  // Never leave the stack broken for the next file.
  try {
    docker('unpause', REST);
  } catch {
    // not paused
  }
  docker('start', STORAGE);
  await storageUp();
  await setGenerationEnabled(false);
  await pool.end();
});

async function storageStatus(): Promise<number> {
  try {
    const r = await fetch(`${url}/storage/v1/bucket`, {
      headers: { apikey: KEY, authorization: `Bearer ${KEY}` },
      signal: AbortSignal.timeout(90_000),
    });
    return r.status;
  } catch {
    return 0;
  }
}
async function storageUp() {
  for (let i = 0; i < 120; i++) {
    if ((await storageStatus()) === 200) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('storage did not come back');
}
/** Stops Storage and waits until the gateway answers its requests with an error at once. */
async function storageDown() {
  docker('stop', '-t', '2', STORAGE);
  // The first request after the stop waits for the gateway's connect timeout; later ones fail fast.
  for (let i = 0; i < 5; i++) if ((await storageStatus()) !== 200) break;
  const t = performance.now();
  expect(await storageStatus()).not.toBe(200);
  expect(performance.now() - t).toBeLessThan(5_000);
}

const jobRow = (id: string) =>
  one<{ status: string; attempts: number; last_error_code: string | null }>(
    `select status::text, attempts, last_error_code from public.jobs where id = $1`,
    [id],
  );
const docsFor = (genId: string) =>
  sql<{ id: string }>(`select id from public.pif_documents where storage_path like '%/' || $1 || '.pdf'`, [genId]);
const consumptions = (genId: string) =>
  one<{ n: number }>(
    `select count(*)::int as n from public.credit_transactions t
       join public.generation_jobs g on g.reservation_id = t.reservation_id
      where g.id = $1 and t.type = 'pif_generation'`,
    [genId],
  );
/** The lease of a killed worker runs out (instead of waiting for it). */
const expireLease = (jobId: string) =>
  sql(`update public.jobs set locked_until = app.now() - interval '1 second' where id = $1 and status = 'running'`, [
    jobId,
  ]);
const dueNow = (jobId: string) =>
  sql(`update public.jobs set run_after = '1980-01-01' where id = $1 and status in ('queued', 'retry_scheduled')`, [
    jobId,
  ]);

/** Ahead of every other due job of its kind, including ones another test made due with dueNow. */
const firstInLine = (jobId: string) =>
  sql(`update public.jobs set run_after = '1970-01-01' where id = $1 and status in ('queued', 'retry_scheduled')`, [
    jobId,
  ]);

async function pendingGeneration(name: string, timeout = 30) {
  const u: TestUser = await createUser(name);
  orgs.push(u.orgId);
  await buyPack(u.orgId, 'credits_1', 129);
  const rec = await buildSampleRecord(db, browser, u);
  const r = await requestFinalGeneration(db, u, rec.recordId);
  expect(r).toMatchObject({ outcome: 'credit', charged: true });
  const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
    r.generation_job_id,
  ]);
  await sql(`update public.jobs set timeout_seconds = $2, run_after = '1980-01-01' where id = $1`, [g.job_id, timeout]);
  return { u, genId: r.generation_job_id as string, jobId: g.job_id };
}
const generate = (faults?: string) =>
  runWorker({ kinds: ['pif_generation'], maxJobs: 1, faults, env: workerEnv, timeoutMs: 180_000 });

describe('B2: a worker killed at each step of a generation', { timeout: 240_000 }, () => {
  for (const point of ['generation:after-render', 'generation:after-upload'] as const) {
    it(`killed at ${point}: the next worker completes it once (one document, one consumption)`, async () => {
      const p = await pendingGeneration(`B2 ${point} (fictional)`);
      const killed = await generate(`${point}=kill`);
      expect(killed.signal).toBe('SIGKILL');
      expect(await jobRow(p.jobId)).toMatchObject({ status: 'running', attempts: 1 });
      expect(await docsFor(p.genId)).toHaveLength(0);
      expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });

      await expireLease(p.jobId);
      // Reap explicitly and put this job first in line: the worker claims the oldest due
      // pif_generation job, and another file may have left one due (CI orders files differently).
      expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(1);
      await firstInLine(p.jobId);
      const next = await generate();
      expect(next.code, next.stderr.slice(-800)).toBe(0);
      expect(drained(next), JSON.stringify({ job: await jobRow(p.jobId), out: next.stdout.slice(-800) })).toMatchObject(
        {
          processed: 1,
          succeeded: 1,
        },
      );
      expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 2 });
      expect(await docsFor(p.genId)).toHaveLength(1);
      expect((await consumptions(p.genId)).n).toBe(1);
      expect(await balance(p.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
      const m = await one<{ m: Record<string, unknown> }>(
        `select d.render_metadata as m from public.pif_documents d
           join public.generation_jobs g on g.output_document_id = d.id where g.id = $1`,
        [p.genId],
      );
      // After an upload the stored object is committed as it is (the reuse path).
      if (point === 'generation:after-upload') expect(m.m).toMatchObject({ reused_object: true });
      else expect(m.m).not.toHaveProperty('reused_object');
      await assertJobInvariants([p.u.orgId], { storage: db });
    });
  }

  it('killed after the commit: the job is already complete; nothing runs again', async () => {
    const p = await pendingGeneration('B2 after commit (fictional)');
    const killed = await generate('generation:after-commit=kill');
    expect(killed.signal).toBe('SIGKILL');
    // The commit completed the job in the same transaction.
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(0);
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(await docsFor(p.genId)).toHaveLength(1);
    expect((await consumptions(p.genId)).n).toBe(1);
    await assertJobInvariants([p.u.orgId], { storage: db });
  });

  it('upload variant: killed after the quarantine copy, the next scan promotes exactly once', async () => {
    const u = await createUser('B2 upload (fictional)');
    orgs.push(u.orgId);
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% synthetic supplier certificate ${randomUUID()}\n%%EOF\n`);
    const s = await startUpload(db, {
      organisationId: u.orgId,
      actorId: u.userId,
      recordId: null,
      kind: 'other',
      filename: 'Supplier certificate.pdf',
      mimeType: 'application/pdf',
      size: bytes.length,
      sourceType: 'customer',
      supersedesId: null,
      quotaBytes: 100 * 1024 * 1024,
      maxFileBytes: 25 * 1024 * 1024,
    });
    const up = await browser.storage
      .from('quarantine')
      .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' });
    expect(up.error).toBeNull();
    await finishUpload(db, u.orgId, u.userId, s.documentId);
    const job = await one<{ id: string }>(
      `select id from public.jobs where kind = 'document_scan' and payload ->> 'document_id' = $1`,
      [s.documentId],
    );
    await dueNow(job.id);
    const killed = await runWorker({ kinds: ['document_scan'], maxJobs: 1, faults: 'scan:after-copy=kill' });
    expect(killed.signal).toBe('SIGKILL');
    expect(await one(`select status::text from public.pif_documents where id = $1`, [s.documentId])).toEqual({
      status: 'quarantined',
    });
    await expireLease(job.id);
    expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(1);
    await dueNow(job.id); // ahead of other due scans
    const next = await runWorker({ kinds: ['document_scan'], maxJobs: 1 });
    expect(next.code, next.stderr.slice(-800)).toBe(0);
    expect(await jobRow(job.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
    const d = await one<{ status: string; storage_bucket: string }>(
      `select status::text, storage_bucket from public.pif_documents where id = $1`,
      [s.documentId],
    );
    expect(d).toEqual({ status: 'available', storage_bucket: 'documents' });
    expect(
      await sql(`select 1 from public.audit_logs where action = 'document.promoted' and target_id = $1`, [
        s.documentId,
      ]),
    ).toHaveLength(1);
    await assertJobInvariants([u.orgId], { storage: db });
  });
});

describe('B5: Storage outage', { timeout: 420_000 }, () => {
  it('generation, re-hash and export reads fail retryably with no false integrity failure, then recover', async () => {
    const p = await pendingGeneration('B5 generation (fictional)');
    const exp = await createUser('B5 export (fictional)');
    orgs.push(exp.orgId);
    await buildSampleRecord(db, browser, exp);
    const reqId = await svc<string>('request_data_export', [exp.orgId, exp.userId]);
    const exportJob = await one<{ id: string }>(
      `select id from public.jobs where kind = 'data_export' and payload ->> 'request_id' = $1`,
      [reqId],
    );
    const statusesBefore = await sql(
      `select id, status::text from public.pif_documents where organisation_id = any($1) order by id`,
      [[p.u.orgId, exp.orgId]],
    );
    const integrityAudits = () =>
      sql(`select 1 from public.audit_logs where action like '%integrity%' and organisation_id = any($1)`, [
        [p.u.orgId, exp.orgId],
      ]);
    const auditsBefore = (await integrityAudits()).length;

    await storageDown();
    try {
      // Generation: the stored originals cannot be read (or the PDF cannot be stored).
      const g = await generate();
      expect(g.code, g.stderr.slice(-800)).toBe(0);
      expect(drained(g)).toMatchObject({ processed: 1, failed: 1 });
      expect(await jobRow(p.jobId)).toMatchObject({ status: 'retry_scheduled', last_error_code: 'STORAGE_FAILED' });
      expect(await docsFor(p.genId)).toHaveLength(0);

      // Integrity re-hash: unreadable, never "missing" or "failed".
      const sweep = await runIntegritySweep(db, { batch: 50, organisationId: exp.orgId });
      expect(sweep).toMatchObject({ failed: 0, missing: 0 });
      expect(sweep.unreadable).toBeGreaterThan(0);

      // Data export: the originals cannot be read; the request stays retryable.
      await dueNow(exportJob.id);
      const e = await runWorker({ kinds: ['data_export'], maxJobs: 1 });
      expect(e.code, e.stderr.slice(-800)).toBe(0);
      const ej = await jobRow(exportJob.id);
      expect(ej).toMatchObject({ status: 'retry_scheduled', last_error_code: 'STORAGE_FAILED' });

      // No document changed status and no integrity alert was raised.
      expect(
        await sql(`select id, status::text from public.pif_documents where organisation_id = any($1) order by id`, [
          [p.u.orgId, exp.orgId],
        ]),
      ).toEqual(statusesBefore);
      expect((await integrityAudits()).length).toBe(auditsBefore);
      console.log(JSON.stringify({ B5: { generation: 'STORAGE_FAILED', sweep, export_error: ej.last_error_code } }));
    } finally {
      docker('start', STORAGE);
      await storageUp();
    }

    // Storage is back: everything completes, exactly once.
    await dueNow(p.jobId);
    const g2 = await generate();
    expect(g2.code, g2.stderr.slice(-800)).toBe(0);
    expect(await jobRow(p.jobId)).toMatchObject({ status: 'succeeded' });
    expect(await docsFor(p.genId)).toHaveLength(1);
    expect((await consumptions(p.genId)).n).toBe(1);
    const sweep2 = await runIntegritySweep(db, { batch: 50, organisationId: exp.orgId });
    expect(sweep2).toMatchObject({ failed: 0, missing: 0, unreadable: 0 });
    await dueNow(exportJob.id);
    const e2 = await runWorker({ kinds: ['data_export'], maxJobs: 1 });
    expect(e2.code, e2.stderr.slice(-800)).toBe(0);
    expect(await jobRow(exportJob.id)).toMatchObject({ status: 'succeeded' });
    expect(await one(`select status::text from public.data_requests where id = $1`, [reqId])).toEqual({
      status: 'completed',
    });
    await assertJobInvariants([p.u.orgId, exp.orgId], { storage: db });
  });
});

describe('B6: REST interruption while the runner reports', { timeout: 120_000 }, () => {
  // Pausing PostgREST holds the request at the gateway: the runner's call times out (it cannot
  // tell whether the call took effect), and the request is delivered when REST resumes. The
  // other case, a request that never arrives, is covered in tests/integration/jobs/liveness.test.ts
  // (B6). Either way the job ends in one final state, never two.
  /** A service client whose requests give up after 3 s, as a platform fetch would on a dead connection. */
  const impatient = createClient(url, KEY, {
    auth: { persistSession: false },
    global: { fetch: (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(3_000) }) },
  });
  /** Pauses PostgREST just before the named RPC, so that call (and only that) meets the outage. */
  function interruptBefore(name: string): SupabaseClient {
    return new Proxy(impatient, {
      get(target, prop, receiver) {
        if (prop === 'rpc') {
          return async (fn: string, args?: Record<string, unknown>) => {
            if (fn !== name) return target.rpc(fn, args);
            docker('pause', REST);
            try {
              return await target.rpc(fn, args);
            } finally {
              docker('unpause', REST);
            }
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  /** Waits until the held request has been processed after the outage. */
  async function settled(id: string) {
    for (let i = 0; i < 100; i++) {
      const j = await jobRow(id);
      if (j.status !== 'running') return j;
      await new Promise((r) => setTimeout(r, 100));
    }
    return jobRow(id);
  }

  it('complete_job during the outage: the runner cannot tell, the job completes exactly once', async () => {
    const id = await svc<string>('enqueue_job', ['noop', null, '{}', `b6db_${randomUUID()}`, '1980-01-01', 3, 30]);
    const r1 = await drainJobs(interruptBefore('complete_job'), {
      worker: 'b6-db',
      budgetSeconds: 55,
      kinds: ['noop'],
      maxJobs: 1,
    });
    // The runner saw an error and logged the outcome as unreported.
    expect(r1).toMatchObject({ processed: 1, succeeded: 0, unreported: 1 });
    // The held request arrived after the outage: the job completed once, with its first attempt.
    expect(await settled(id)).toEqual({ status: 'succeeded', attempts: 1, last_error_code: null });
    // Nothing is left for the reaper or a later worker.
    await svc<number>('reap_expired_leases', []);
    await drainJobs(db, { worker: 'b6-db-next', budgetSeconds: 55, kinds: ['noop'], maxJobs: 5 });
    expect(await jobRow(id)).toEqual({ status: 'succeeded', attempts: 1, last_error_code: null });
  });

  it('fail_job during the outage: the failure is recorded once, not lost or doubled', async () => {
    // An invalid batch payload fails without retry (INVALID_PAYLOAD).
    const id = await svc<string>('enqueue_job', [
      'billing_allowance_batch',
      null,
      '{"organisation_ids": "not-a-list"}',
      `b6db_${randomUUID()}`,
      '1980-01-01',
      3,
      30,
    ]);
    const r1 = await drainJobs(interruptBefore('fail_job'), {
      worker: 'b6-db',
      budgetSeconds: 55,
      kinds: ['billing_allowance_batch'],
      maxJobs: 1,
    });
    expect(r1).toMatchObject({ processed: 1, failed: 1, unreported: 1 });
    expect(await settled(id)).toEqual({ status: 'dead', attempts: 1, last_error_code: 'INVALID_PAYLOAD' });
    await svc<number>('reap_expired_leases', []);
    expect(await jobRow(id)).toEqual({ status: 'dead', attempts: 1, last_error_code: 'INVALID_PAYLOAD' });
  });
});

describe('invariants', () => {
  it('all job invariants hold for every organisation in this file', async () => {
    await assertJobInvariants(orgs, { storage: db });
  });
});
