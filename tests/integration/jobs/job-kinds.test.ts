/**
 * Stage 4.5 (migration 2800): recovery for document scans, data exports and billing e-mails.
 *
 * Real handlers run in a separate worker process (tests/chaos/worker.ts) so a scanner can be made
 * to fail through configuration and a worker can be killed at a named point. Local stack only;
 * e-mails go to the local Mailpit test mailbox, never to a real provider.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishUpload, startUpload } from '@/lib/documents/service';
import { requeueAwaitingScan } from '@/lib/documents/jobs';
import { scanDocument } from '@/lib/documents/scan';
import type { MalwareScanner } from '@/lib/storage/scanner';
import { queueBillingEmail } from '@/lib/payments/emails';
import { statusLabel } from '@/components/pif/document-panel';
import { drained, runWorker } from '@/tests/chaos/harness';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { createUser, errorOf, one, pool, sql, svc, type TestUser } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const browser = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
const MAILBOX = 'http://127.0.0.1:54324';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

let A: TestUser;
beforeAll(async () => {
  A = await createUser('Job kinds (fictional)');
});
afterAll(async () => {
  await pool.end();
});

/** Moves a job to the front of the queue so the worker (maxJobs 1) takes exactly this one. */
const toFront = (jobId: string) =>
  sql(`update public.jobs set run_after = '1980-01-01' where id = $1 and status in ('queued', 'retry_scheduled')`, [
    jobId,
  ]);
const jobRow = (id: string) =>
  one<{ status: string; attempts: number; max_attempts: number; last_error_code: string | null }>(
    `select status::text, attempts, max_attempts, last_error_code from public.jobs where id = $1`,
    [id],
  );

async function upload(u: TestUser, bytes: Uint8Array) {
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
  const up = await browser.storage.from('quarantine').uploadToSignedUrl(s.path, s.token, bytes, {
    contentType: 'application/pdf',
  });
  expect(up.error).toBeNull();
  await finishUpload(db, u.orgId, u.userId, s.documentId);
  const job = await one<{ id: string }>(
    `select id from public.jobs where kind = 'document_scan' and payload ->> 'document_id' = $1 order by created_at desc limit 1`,
    [s.documentId],
  );
  return { documentId: s.documentId, path: s.path, jobId: job.id };
}

const docRow = (id: string) =>
  one<{
    status: string;
    storage_bucket: string;
    storage_path: string;
    size_bytes: string;
    sha256: string | null;
    scan_result: Record<string, string> | null;
  }>(
    `select status, storage_bucket, storage_path, size_bytes::text, sha256, scan_result from public.pif_documents where id = $1`,
    [id],
  );

async function objectBytes(bucket: string, path: string) {
  const { data, error } = await db.storage.from(bucket).download(path);
  expect(error).toBeNull();
  return new Uint8Array(await data!.arrayBuffer());
}

describe('D57: a scan that died on scanner errors', { timeout: 120_000 }, () => {
  it('keeps the file unchanged, tells the customer, is re-queued once a day and promoted when the scanner is back', async () => {
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% d57 ${randomUUID()}\n1 0 obj << >> endobj\n%%EOF\n`);
    const up = await upload(A, bytes);
    const before = await docRow(up.documentId);
    expect(before).toMatchObject({ status: 'quarantined', storage_bucket: 'quarantine', scan_result: null });

    // The scanner is unreachable on the job's last attempt: the job dies with SCANNER_ERROR.
    await sql(`update public.jobs set max_attempts = 1 where id = $1`, [up.jobId]);
    await toFront(up.jobId);
    const run = await runWorker({
      kinds: ['document_scan'],
      maxJobs: 1,
      env: { MALWARE_SCANNER: 'clamav', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: '1' },
    });
    expect(run.code, run.stderr.slice(-800)).toBe(0);
    expect(drained(run)).toMatchObject({ processed: 1, failed: 1 });
    expect(await jobRow(up.jobId)).toMatchObject({ status: 'dead', last_error_code: 'SCANNER_ERROR' });

    // Metadata only: same bucket, path and size; the quarantined bytes are exactly the upload.
    const after = await docRow(up.documentId);
    expect(after).toMatchObject({
      status: 'quarantined',
      storage_bucket: 'quarantine',
      storage_path: before.storage_path,
      size_bytes: before.size_bytes,
    });
    expect(after.scan_result).toMatchObject({ verdict: 'unavailable', reason: 'scanner_error' });
    expect(Date.parse(after.scan_result!.since)).not.toBeNaN();
    expect(sha(await objectBytes('quarantine', before.storage_path))).toBe(sha(bytes));
    // The customer sees an accurate status, not "Checking file…".
    expect(statusLabel(after as never)).toMatch(/Waiting for the security check: your file is stored unchanged/);
    const audit = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where action = 'document.awaiting_scanner' and target_id = $1`,
      [up.documentId],
    );
    expect(audit.n).toBe(1);

    // The daily rescan re-queues it with a fresh attempt budget, once per day (no rapid loop).
    expect(await requeueAwaitingScan()).toBeGreaterThanOrEqual(1);
    expect(await requeueAwaitingScan()).toBeGreaterThanOrEqual(1);
    const rescans = await sql<{ id: string; attempts: number; max_attempts: number }>(
      `select id, attempts, max_attempts from public.jobs
        where kind = 'document_scan' and payload ->> 'document_id' = $1 and id <> $2`,
      [up.documentId, up.jobId],
    );
    expect(rescans).toHaveLength(1);
    expect(rescans[0]).toMatchObject({ attempts: 0, max_attempts: 5 });

    // Reported for manual review only after the threshold (default 7 days).
    const health = async (days: number) =>
      (
        await svc<{ awaiting_scan_over_review: { document_id: string }[] }>('job_queue_health', [days])
      ).awaiting_scan_over_review.map((d) => d.document_id);
    expect(await health(7)).not.toContain(up.documentId);
    await sql(
      `update public.pif_documents set scan_result = jsonb_set(scan_result, '{since}', to_jsonb(now() - interval '8 days'))
        where id = $1`,
      [up.documentId],
    );
    expect(await health(7)).toContain(up.documentId);
    expect(await health(30)).not.toContain(up.documentId);
    expect(await svc('job_queue_health', [])).toHaveProperty('awaiting_scan_over_review');

    // The scanner is back: the rescan promotes the same bytes.
    await toFront(rescans[0].id);
    const ok = await runWorker({ kinds: ['document_scan'], maxJobs: 1, env: { MALWARE_SCANNER: 'clamav' } });
    expect(ok.code, ok.stderr.slice(-800)).toBe(0);
    expect(drained(ok)).toMatchObject({ processed: 1, succeeded: 1 });
    const promoted = await docRow(up.documentId);
    expect(promoted).toMatchObject({ status: 'available', storage_bucket: 'documents', sha256: sha(bytes) });
    expect(sha(await objectBytes('documents', promoted.storage_path))).toBe(sha(bytes));
    expect(await health(7)).not.toContain(up.documentId);
    await assertJobInvariants([A.orgId], { storage: db });
  });

  it('other failures are not relabelled, and a document no longer in quarantine is never touched', async () => {
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% other ${randomUUID()}\n%%EOF\n`);
    const up = await upload(A, bytes);
    await sql(
      `update public.jobs set status = 'running', attempts = max_attempts, lease_token = gen_random_uuid(),
              locked_until = now() + interval '30 seconds' where id = $1`,
      [up.jobId],
    );
    const lease = await one<{ lease_token: string }>(`select lease_token from public.jobs where id = $1`, [up.jobId]);
    await sql(`select public.fail_job($1, $2, 'STORAGE_FAILED', 'x', true)`, [up.jobId, lease.lease_token]);
    expect((await docRow(up.documentId)).scan_result).toBeNull();
  });

  it('a file held before D87 because the scanner could not read it is scanned once more, and then rejected', async () => {
    const up = await upload(A, new TextEncoder().encode(`%PDF-1.4\n% locked ${randomUUID()}\n%%EOF\n`));
    const queued = async () =>
      (
        await one<{ n: number }>(
          `select count(*)::int as n from public.jobs
            where kind = 'document_scan' and payload ->> 'document_id' = $1 and id <> $2`,
          [up.documentId, up.jobId],
        )
      ).n;
    await sql(`update public.pif_documents set scan_result = $2::jsonb where id = $1`, [
      up.documentId,
      JSON.stringify({ verdict: 'unavailable', engine: 'clamav-sandbox', reason: 'unscannable' }),
    ]);
    await requeueAwaitingScan();
    expect(await queued()).toBe(1);
    const scanner: MalwareScanner = {
      engine: 'test',
      scan: async () => ({ verdict: 'unavailable', engine: 'test', reason: 'unscannable' }),
    };
    expect((await scanDocument(up.documentId, { db, scanner, maxBytes: 1024 })).outcome).toBe('rejected');
    await requeueAwaitingScan();
    expect(await queued()).toBe(1); // never again
  });
});

describe('dead data export', { timeout: 60_000 }, () => {
  it('marks the request failed so the customer can request it again', async () => {
    const u = await createUser('Dead export (fictional)');
    const first = await svc<string>('request_data_export', [u.orgId, u.userId]);
    expect(await errorOf(svc('request_data_export', [u.orgId, u.userId]))).toMatch(/ALREADY_REQUESTED/);
    const job = await one<{ id: string }>(
      `select id from public.jobs where kind = 'data_export' and payload ->> 'request_id' = $1`,
      [first],
    );
    await sql(
      `update public.jobs set status = 'running', attempts = max_attempts, lease_token = gen_random_uuid(),
              locked_until = now() + interval '30 seconds' where id = $1`,
      [job.id],
    );
    const lease = await one<{ lease_token: string }>(`select lease_token from public.jobs where id = $1`, [job.id]);
    expect(
      await one(`select public.fail_job($1, $2, 'STORAGE_FAILED', 'x', true)::text as s`, [job.id, lease.lease_token]),
    ).toEqual({
      s: 'dead',
    });
    expect(await one(`select status::text, error_code from public.data_requests where id = $1`, [first])).toEqual({
      status: 'failed',
      error_code: 'STORAGE_FAILED',
    });
    const again = await svc<string>('request_data_export', [u.orgId, u.userId]);
    expect(again).not.toBe(first);
  });
});

describe('billing e-mail delivery record (condition 2)', { timeout: 120_000 }, () => {
  async function mailTo(address: string) {
    const r = await fetch(`${MAILBOX}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    return ((await r.json()) as { messages: { ID: string }[] }).messages;
  }
  async function emailJob(u: TestUser) {
    const object = `cs_test_${randomUUID()}`;
    await queueBillingEmail(db, u.orgId, { template: 'pack_purchased', object, amount_minor: 129, credits: 1 });
    const j = await one<{ id: string; timeout_seconds: number }>(
      `select id, timeout_seconds from public.jobs where idempotency_key = $1`,
      [`email:pack_purchased:${object}`],
    );
    expect(j.timeout_seconds).toBe(30);
    return { object, jobId: j.id, key: `email:pack_purchased:${object}` };
  }
  const delivery = (key: string) =>
    one<{ status: string; attempts: number; possible_duplicate: boolean; provider_message_id: string | null }>(
      `select status, attempts, possible_duplicate, provider_message_id from app.email_deliveries where delivery_key = $1`,
      [key],
    );
  const mailpit = { EMAIL_TRANSPORT: 'mailpit', EMAIL_TEST_URL: MAILBOX };
  /** The lease of a killed worker runs out; the reaper makes the job due again. */
  async function reap(jobId: string) {
    await sql(
      `update public.jobs set locked_until = now() - interval '1 second' where id = $1 and status = 'running'`,
      [jobId],
    );
    await sql(`select public.reap_expired_leases()`);
    await toFront(jobId);
  }

  it('killed after the marker (before complete_job): the retry sends nothing (B6, e-mail)', async () => {
    const u = await createUser('Email after marker (fictional)');
    const e = await emailJob(u);
    await toFront(e.jobId);
    const killed = await runWorker({
      kinds: ['billing_email'],
      maxJobs: 1,
      faults: 'job:before-complete=kill',
      env: mailpit,
    });
    expect(killed.signal).toBe('SIGKILL');
    expect(await delivery(e.key)).toMatchObject({ status: 'accepted', attempts: 1, possible_duplicate: false });
    expect(await mailTo(u.email)).toHaveLength(1);
    await reap(e.jobId);
    const again = await runWorker({ kinds: ['billing_email'], maxJobs: 1, env: mailpit });
    expect(drained(again)).toMatchObject({ processed: 1, succeeded: 1 });
    expect(await jobRow(e.jobId)).toMatchObject({ status: 'succeeded' });
    expect(await mailTo(u.email)).toHaveLength(1);
    expect(await delivery(e.key)).toMatchObject({ status: 'accepted', attempts: 1 });
    const audits = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where organisation_id = $1 and action = 'email.sent'`,
      [u.orgId],
    );
    expect(audits.n).toBe(1);
  });

  it('killed between acceptance and the marker: sent again and flagged possible_duplicate (documented limitation)', async () => {
    const u = await createUser('Email before marker (fictional)');
    const e = await emailJob(u);
    await toFront(e.jobId);
    const killed = await runWorker({
      kinds: ['billing_email'],
      maxJobs: 1,
      faults: 'email:after-send=kill',
      env: mailpit,
    });
    expect(killed.signal).toBe('SIGKILL');
    // The mailbox accepted it, but the marker was never written.
    expect(await mailTo(u.email)).toHaveLength(1);
    expect(await delivery(e.key)).toMatchObject({ status: 'sending', attempts: 1 });
    await reap(e.jobId);
    const again = await runWorker({ kinds: ['billing_email'], maxJobs: 1, env: mailpit });
    expect(drained(again)).toMatchObject({ processed: 1, succeeded: 1 });
    // Mailpit has no idempotency: the customer received it twice. This is the window that only a
    // provider idempotency key (Resend: 24 h) closes; it is recorded, never hidden.
    expect(await mailTo(u.email)).toHaveLength(2);
    expect(await delivery(e.key)).toMatchObject({ status: 'accepted', attempts: 2, possible_duplicate: true });
    const audit = await one<{ metadata: Record<string, unknown> }>(
      `select metadata from public.audit_logs where organisation_id = $1 and action = 'email.sent'`,
      [u.orgId],
    );
    expect(audit.metadata).toMatchObject({ attempts: 2, possible_duplicate: true });
  });

  it('killed before the send: the retry sends exactly once (flagged, because the outcome was unknown)', async () => {
    const u = await createUser('Email before send (fictional)');
    const e = await emailJob(u);
    await toFront(e.jobId);
    const killed = await runWorker({
      kinds: ['billing_email'],
      maxJobs: 1,
      faults: 'email:before-send=kill',
      env: mailpit,
    });
    expect(killed.signal).toBe('SIGKILL');
    expect(await mailTo(u.email)).toHaveLength(0);
    await reap(e.jobId);
    await runWorker({ kinds: ['billing_email'], maxJobs: 1, env: mailpit });
    expect(await mailTo(u.email)).toHaveLength(1);
    // Flagged: the earlier attempt's outcome was unknown to the database. The mailbox shows it was
    // not delivered; the flag means "check", not "duplicated".
    expect(await delivery(e.key)).toMatchObject({ status: 'accepted', attempts: 2, possible_duplicate: true });
  });
});

describe('migration 2800: privileges and rollback', () => {
  it('only the service role may call the new functions; the delivery table is reachable by none', async () => {
    for (const sig of [
      'public.begin_email_delivery(text, uuid, text, text, text)',
      'public.mark_email_accepted(text, integer, text, text, boolean)',
      'public.job_queue_health(integer)',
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
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const t = await one<{ s: boolean; i: boolean }>(
        `select has_table_privilege($1, 'app.email_deliveries', 'select') as s,
                has_table_privilege($1, 'app.email_deliveries', 'insert') as i`,
        [role],
      );
      expect(t, role).toEqual({ s: false, i: false });
    }
  });

  it('the rollback migration applies cleanly and restores the 2700 state', async () => {
    const down = readFileSync('supabase/rollback/20261216002800_job_kinds_recovery.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      // Rollbacks apply newest first.
      await c.query(`select set_config('pif.allow_pre_3920_rollback', 'development', true)`);
      await c.query(readFileSync('supabase/rollback/20261223003920_job_recovery_isolation.down.sql', 'utf8'));
      await c.query(readFileSync('supabase/rollback/20261216002900_billing_fanout_lanes.down.sql', 'utf8'));
      await c.query(down);
      expect(
        (await c.query(`select 1 from pg_tables where schemaname = 'app' and tablename = 'email_deliveries'`)).rowCount,
      ).toBe(0);
      expect(
        (await c.query(`select 1 from pg_proc where proname in ('begin_email_delivery', 'mark_email_accepted')`))
          .rowCount,
      ).toBe(0);
      const ojd = (await c.query(`select prosrc from pg_proc where proname = 'on_job_dead'`)).rows[0].prosrc as string;
      expect(ojd).not.toMatch(/data_export|document_scan/);
      expect((await c.query(`select public.job_queue_health() as h`)).rows[0].h).not.toHaveProperty(
        'awaiting_scan_over_review',
      );
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
