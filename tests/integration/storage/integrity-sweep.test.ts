/**
 * Milestone 6 Stage 2C: the integrity sweep re-hashes stored documents against the LOCAL Supabase
 * Storage API, flags corrupted and missing objects, reports orphans and stale quarantine uploads, and
 * deletes nothing. The sweep is scoped to a test organisation so other tests' rows are untouched.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runIntegritySweep } from '@/lib/documents/integrity';
import { enqueueDailyIntegritySweep } from '@/lib/documents/jobs';
import { sha256Hex } from '@/lib/storage/inspect';
import { createPifRecord, createUser, one, pool, sql, type TestUser } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('storage tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

afterAll(async () => {
  await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);
  await pool.end();
});

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

let A: TestUser;
let recordId: string;

/** Stores bytes in `documents` and records an available document with their hash. */
async function storedDocument(text: string, opts: { store?: boolean } = {}) {
  const bytes = pdf(text);
  const path = `${A.orgId}/${randomUUID()}/${sha256Hex(bytes)}`;
  if (opts.store !== false) {
    const up = await db.storage.from('documents').upload(path, new Blob([bytes]), { contentType: 'application/pdf' });
    expect(up.error).toBeNull();
  }
  const row = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256, status)
     values ($1, $2, 'supplier_spec', 'documents', $3, 'spec.pdf', 'application/pdf', $4, $5, 'available') returning id`,
    [A.orgId, recordId, path, bytes.length, sha256Hex(bytes)],
  );
  return { id: row.id, path };
}

const statusOf = async (id: string) =>
  one<{ status: string; verified: boolean }>(
    `select status, last_verified_at is not null as verified from public.pif_documents where id = $1`,
    [id],
  );

describe('integrity sweep', () => {
  let good: { id: string; path: string };
  let corrupted: { id: string; path: string };
  let missing: { id: string; path: string };
  let orphanPath: string;

  beforeAll(async () => {
    A = await createUser('Sweep A');
    ({ recordId } = await createPifRecord(A.orgId));
    good = await storedDocument('intact');
    corrupted = await storedDocument('original bytes');
    missing = await storedDocument('never stored', { store: false });
    // Corrupt one object at the storage level (the owner switches the D20 guard off for a moment).
    await pool.query(`update app.feature_flags set enabled = false where key = 'storage_object_guard'`);
    await db.storage.from('documents').upload(corrupted.path, new Blob([pdf('bit rot')]), { upsert: true });
    await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);
    // An object no record points to.
    orphanPath = `${A.orgId}/${randomUUID()}/orphan`;
    expect((await db.storage.from('documents').upload(orphanPath, new Blob([pdf('orphan')]))).error).toBeNull();
  });

  it('detects the corrupted and the missing object, verifies the intact one, and audits the run', async () => {
    const r = await runIntegritySweep(db, { batch: 50, organisationId: A.orgId });
    expect(r).toMatchObject({ checked: 3, failed: 2, missing: 1, unreadable: 0 });
    expect(await statusOf(good.id)).toEqual({ status: 'available', verified: true });
    expect((await statusOf(corrupted.id)).status).toBe('integrity_failed');
    expect((await statusOf(missing.id)).status).toBe('integrity_failed');

    const alerts = await sql<{ target_id: string; stage: string }>(
      `select target_id, metadata ->> 'stage' as stage from public.audit_logs
        where organisation_id = $1 and action = 'document.integrity_failed' order by target_id`,
      [A.orgId],
    );
    expect(alerts.map((a) => a.target_id).sort()).toEqual([corrupted.id, missing.id].sort());
    expect(alerts.every((a) => a.stage === 'integrity_sweep')).toBe(true);
    const run = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs
        where action = 'integrity.sweep_completed' and metadata ->> 'checked' = '3' and metadata ->> 'failed' = '2'
          and created_at > now() - interval '5 minutes'`,
    );
    expect(run.n).toBeGreaterThan(0);
  });

  it('reports the orphan and deletes nothing', async () => {
    const r = await runIntegritySweep(db, { batch: 50, organisationId: A.orgId });
    const originals = r.report.unreferenced_originals as { count: number; sample: { path: string }[] };
    expect(originals.count).toBe(1);
    expect(originals.sample.map((s) => s.path)).toEqual([orphanPath]);
    // The orphan, the corrupted object and the failed rows are all still there.
    expect((await db.storage.from('documents').exists(orphanPath)).data).toBe(true);
    expect((await db.storage.from('documents').exists(corrupted.path)).data).toBe(true);
    expect((await statusOf(corrupted.id)).status).toBe('integrity_failed');
  });

  it('re-checks previously flagged failures and reports them without changing them (D54)', async () => {
    const before = await sql<{ id: string; status: string; updated_at: string; last_verified_at: string | null }>(
      `select id, status, updated_at::text, last_verified_at::text from public.pif_documents where id = any($1) order by id`,
      [[corrupted.id, missing.id]],
    );
    const alertsBefore = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where organisation_id = $1 and action = 'document.integrity_failed'`,
      [A.orgId],
    );
    const r = await runIntegritySweep(db, { batch: 4, organisationId: A.orgId });
    expect(r.metrics).toMatchObject({ flagged_checked: 2, flagged_still_failing: 2, flagged_now_matching: 0 });
    expect(r.failed).toBe(0);
    // Status and timestamps exactly as they were; no repeated alert.
    expect(
      await sql(
        `select id, status, updated_at::text, last_verified_at::text from public.pif_documents where id = any($1) order by id`,
        [[corrupted.id, missing.id]],
      ),
    ).toEqual(before);
    expect(
      await one(
        `select count(*)::int as n from public.audit_logs where organisation_id = $1 and action = 'document.integrity_failed'`,
        [A.orgId],
      ),
    ).toEqual(alertsBefore);
  });

  it('prioritises recent uploads, keeps at least half the batch for the rotation (D54)', async () => {
    // A recent upload already verified at promotion (last_verified_at = scan_completed_at), and a
    // never-verified older document waiting in the rotation.
    const recent = await storedDocument('just uploaded');
    await pool.query(
      `update public.pif_documents set scan_completed_at = now(), last_verified_at = now() where id = $1`,
      [recent.id],
    );
    const waiting = await storedDocument('added later');
    // Batch 4: priority gets ceil(4/2) = 2 slots (two flagged fill them first), rotation keeps 2.
    const batch = await sql<{ id: string; reason: string }>(
      `select id, reason from public.integrity_sweep_batch(4, $1)`,
      [A.orgId],
    );
    expect(
      batch
        .filter((b) => b.reason === 'flagged')
        .map((b) => b.id)
        .sort(),
    ).toEqual([corrupted.id, missing.id].sort());
    expect(batch.filter((b) => b.reason === 'rotation').map((b) => b.id)).toContain(waiting.id);
    expect(batch.find((b) => b.id === recent.id)).toBeUndefined();
    // Batch 6: room for the recent tier too.
    const wider = await sql<{ id: string; reason: string }>(
      `select id, reason from public.integrity_sweep_batch(6, $1)`,
      [A.orgId],
    );
    expect(wider.find((b) => b.id === recent.id)?.reason).toBe('recent');

    const r = await runIntegritySweep(db, { batch: 6, organisationId: A.orgId });
    expect(r.metrics.recent_checked).toBe(1);
    expect(await statusOf(waiting.id)).toEqual({ status: 'available', verified: true });
    // Once re-verified, the recent upload drops back into the rotation.
    const after = await sql<{ id: string; reason: string }>(
      `select id, reason from public.integrity_sweep_batch(6, $1)`,
      [A.orgId],
    );
    expect(after.find((b) => b.id === recent.id)?.reason).not.toBe('recent');
  });

  it('records execution time, documents and bytes checked, failures and storage usage (D54)', async () => {
    const r = await runIntegritySweep(db, { batch: 50, organisationId: A.orgId });
    expect(r.metrics.batch_limit).toBe(50);
    expect(r.metrics.duration_ms).toBeGreaterThanOrEqual(0);
    expect(r.metrics.bytes_checked).toBeGreaterThan(0);
    expect(r.metrics.stopped_at_deadline).toBe(false);
    const stats = r.report.stats as { documents_available: number; storage: Record<string, { bytes: number }> };
    expect(stats.documents_available).toBeGreaterThan(0);
    expect(stats.storage.documents.bytes).toBeGreaterThan(0);
    const row = await one<{ m: Record<string, unknown> }>(
      `select metadata as m from public.audit_logs where action = 'integrity.sweep_completed' order by created_at desc limit 1`,
    );
    expect(row.m).toMatchObject({
      checked: r.checked,
      batch_limit: 50,
      bytes_checked: r.metrics.bytes_checked,
      duration_ms: r.metrics.duration_ms,
      flagged_checked: 2,
    });
    expect((row.m.stats as { storage: unknown }).storage).toBeDefined();
    // Malformed metrics are refused.
    await expect(
      pool.query(`select public.record_integrity_sweep(0, 0, 0, 0, '{}'::jsonb, '{"duration_ms": "x"}'::jsonb)`),
    ).rejects.toThrow(/INVALID_INPUT/);
  });

  it('stops at the deadline and says so', async () => {
    const r = await runIntegritySweep(db, { batch: 50, organisationId: A.orgId, deadline: Date.now() - 1 });
    expect(r.checked).toBe(0);
    expect(r.metrics.stopped_at_deadline).toBe(true);
  });

  it('counts stale quarantine uploads by the state of their record', async () => {
    const path = `${A.orgId}/${randomUUID()}`;
    expect(
      (
        await db.storage
          .from('quarantine')
          .upload(path, new Blob([pdf('abandoned')], { type: 'application/pdf' }), { contentType: 'application/pdf' })
      ).error,
    ).toBeNull();
    await pool.query(
      `update storage.objects set created_at = now() - interval '2 days' where bucket_id = 'quarantine' and name = $1`,
      [path],
    );
    const r = await runIntegritySweep(db, { batch: 1, organisationId: A.orgId });
    expect(r.report.stale_quarantine).toMatchObject({ count: 1, no_record: 1 });
    expect((await db.storage.from('quarantine').exists(path)).data).toBe(true);
  });

  it('is scoped: another organisation’s documents are not touched', async () => {
    const other = await createUser('Sweep B');
    const r = await runIntegritySweep(db, { batch: 50, organisationId: other.orgId });
    expect(r.checked).toBe(0);
    expect((r.report.unreferenced_originals as { count: number }).count).toBe(0);
  });

  it('only the server can run the sweep functions', async () => {
    for (const fn of [
      'integrity_sweep_batch(integer, uuid, integer)',
      'integrity_orphan_report(integer, uuid, integer)',
      'integrity_sweep_stats(uuid)',
      'record_integrity_sweep(integer, integer, integer, integer, jsonb, jsonb)',
    ]) {
      const r = await one<{ auth: boolean; anon: boolean; svc: boolean }>(
        `select has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                has_function_privilege('service_role', $1::regprocedure, 'execute') as svc`,
        [`public.${fn}`],
      );
      expect(r, fn).toEqual({ auth: false, anon: false, svc: true });
    }
  });

  it('is queued once per UTC day by the cron tick', async () => {
    // A day long past, so the probe job cannot collide with a real one; cancelled straight away so
    // no worker in another test picks it up.
    const day = new Date('2001-02-03T12:00:00Z');
    await enqueueDailyIntegritySweep(day);
    await enqueueDailyIntegritySweep(day);
    const rows = await sql<{ id: string }>(
      `select id from public.jobs where kind = 'integrity_sweep' and idempotency_key = 'integrity_sweep:2001-02-03'`,
    );
    expect(rows.length).toBe(1);
    await pool.query(`update public.jobs set status = 'cancelled' where id = $1`, [rows[0].id]);
  });
});
