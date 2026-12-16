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

  it('rotates: the next batch starts with documents not yet verified', async () => {
    const fresh = await storedDocument('added later');
    const r = await runIntegritySweep(db, { batch: 1, organisationId: A.orgId });
    expect(r.checked).toBe(1);
    expect(await statusOf(fresh.id)).toEqual({ status: 'available', verified: true });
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
      'integrity_sweep_batch(integer, uuid)',
      'integrity_orphan_report(integer, uuid, integer)',
      'record_integrity_sweep(integer, integer, integer, integer, jsonb)',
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
