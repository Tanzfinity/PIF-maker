/**
 * Storage round trip against the LOCAL Supabase Storage API and the local ClamAV scanner (D4):
 * upload → scan → promotion → verified download, immutability of originals (application layer
 * and the D20 database guard), replacement, tamper detection and the data export.
 * Requires the local stack (.env.local) and clamd on 127.0.0.1:3310 (CI starts both).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { statusLabel } from '@/components/pif/document-panel';
import { scanDocument } from '@/lib/documents/scan';
import { buildExport, dataExportIntact, verifyDataExport } from '@/lib/documents/export';
import { writeExport } from '@/lib/storage';
import { finishUpload, startUpload, verifiedDownloadUrl } from '@/lib/documents/service';
import { sha256Hex } from '@/lib/storage/inspect';
import { clamavScanner, noScanner, type MalwareScanner } from '@/lib/storage/scanner';
import { addMember, createPifRecord, createUser, errorOf, one, pool, svc, type TestUser } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('storage tests need the local stack');
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const browser: SupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
const clamav = clamavScanner(process.env.CLAMAV_HOST ?? '127.0.0.1', Number(process.env.CLAMAV_PORT ?? 3310));
const MAX = 25 * 1024 * 1024;

afterAll(async () => {
  await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);
  await pool.end();
});

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n1 0 obj << >> endobj\n%%EOF\n`);

/** A synthetic signed PDF: a /Sig dictionary whose /ByteRange covers the whole file except /Contents. */
function signedPdf() {
  const head = '%PDF-1.7\n1 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [';
  const contents = '<' + '0'.repeat(64) + '>';
  const pad = (n: number) => String(n).padStart(10, '0');
  const build = (a: number, b: number, c: number) =>
    `${head}0 ${pad(a)} ${pad(b)} ${pad(c)}] /Contents ${contents} >>\nendobj\n%%EOF\n`;
  const draft = build(0, 0, 0);
  const a = draft.indexOf('<0');
  const b = a + contents.length;
  const c = draft.length - b;
  return new TextEncoder().encode(build(a, b, c));
}

// The EICAR anti-virus test string, assembled at runtime so the repository holds no test signature.
const eicar = () =>
  new TextEncoder().encode(['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join(''));

let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  A = await createUser('Storage A');
  B = await createUser('Storage B');
});

async function upload(
  u: TestUser,
  bytes: Uint8Array,
  opts: { kind?: string; mime?: string; recordId?: string | null; supersedes?: string } = {},
) {
  const mime = opts.mime ?? 'application/pdf';
  const s = await startUpload(db, {
    organisationId: u.orgId,
    actorId: u.userId,
    recordId: opts.recordId ?? null,
    kind: opts.kind ?? 'other',
    filename: 'My file (final).pdf',
    mimeType: mime,
    size: bytes.length,
    sourceType: 'customer',
    supersedesId: opts.supersedes ?? null,
    quotaBytes: 100 * 1024 * 1024,
    maxFileBytes: MAX,
  });
  // The browser uploads directly to Storage with the one-time token (anon key, no service key).
  const up = await browser.storage.from('quarantine').uploadToSignedUrl(s.path, s.token, bytes, { contentType: mime });
  expect(up.error).toBeNull();
  await finishUpload(db, u.orgId, u.userId, s.documentId);
  return s;
}

const doc = (id: string) =>
  one<{
    status: string;
    storage_bucket: string;
    storage_path: string;
    sha256: string | null;
    signature_present: boolean | null;
    signature_integrity: string;
    scan_result: Record<string, unknown> | null;
  }>(
    `select status, storage_bucket, storage_path, sha256, signature_present, signature_integrity, scan_result
       from public.pif_documents where id = $1`,
    [id],
  );

async function download(u: TestUser, id: string) {
  const signed = await verifiedDownloadUrl(db, u.orgId, u.userId, id);
  const res = await fetch(signed);
  expect(res.headers.get('content-disposition') ?? '').toMatch(/attachment/);
  return new Uint8Array(await res.arrayBuffer());
}

describe('upload, scan and promotion', () => {
  it('a clean PDF is promoted under {org}/{id}/{sha256} and downloads byte-identical', async () => {
    const bytes = pdf(randomUUID());
    const s = await upload(A, bytes);
    expect(s.path).toBe(`${A.orgId}/${s.documentId}/original`);
    expect((await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX })).outcome).toBe('promoted');
    const d = await doc(s.documentId);
    const sha = sha256Hex(bytes);
    expect(d).toMatchObject({
      status: 'available',
      storage_bucket: 'documents',
      storage_path: `${A.orgId}/${s.documentId}/${sha}`,
      sha256: sha,
      signature_present: false,
      signature_integrity: 'not_signed',
    });
    expect(d.scan_result?.engine).toBe('clamav');
    expect(sha256Hex(await download(A, s.documentId))).toBe(sha);
    // The quarantine staging copy is gone; the original lives on in `documents`.
    expect((await db.storage.from('quarantine').exists(s.path)).data).toBe(false);
  });

  it('a second upload to the same one-time URL fails (no overwrite)', async () => {
    const bytes = pdf('first');
    const s = await startUpload(db, {
      organisationId: A.orgId,
      actorId: A.userId,
      recordId: null,
      kind: 'other',
      filename: 'a.pdf',
      mimeType: 'application/pdf',
      size: bytes.length,
      sourceType: 'customer',
      quotaBytes: null,
      maxFileBytes: MAX,
    });
    expect(
      (
        await browser.storage
          .from('quarantine')
          .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' })
      ).error,
    ).toBeNull();
    const again = await browser.storage.from('quarantine').uploadToSignedUrl(s.path, s.token, pdf('second'), {
      contentType: 'application/pdf',
    });
    expect(again.error?.message).toMatch(/exists/);
  });

  it('malware (EICAR test file) is rejected and never served', async () => {
    const s = await upload(A, eicar(), { mime: 'text/csv' });
    expect((await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX })).outcome).toBe('rejected');
    const d = await doc(s.documentId);
    expect(d.status).toBe('rejected');
    expect(d.scan_result).toMatchObject({ reason: 'malware', engine: 'clamav' });
    expect(await errorOf(verifiedDownloadUrl(db, A.orgId, A.userId, s.documentId))).toMatch(/NOT_AVAILABLE/);
  });

  it('a file whose content does not match its declared type is rejected', async () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const s = await upload(A, html, { mime: 'text/csv' });
    expect((await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX })).outcome).toBe('rejected');
    const png = await upload(A, pdf('really a pdf'), { mime: 'image/png' });
    await scanDocument(png.documentId, { db, scanner: clamav, maxBytes: MAX });
    expect((await doc(png.documentId)).scan_result).toMatchObject({ reason: 'type_mismatch' });
  });

  it('a file the scanner cannot read in full is rejected with a clear message and never served (D87)', async () => {
    const s = await upload(A, pdf(`locked ${randomUUID()}`));
    const scanner: MalwareScanner = {
      engine: 'test',
      scan: async () => ({ verdict: 'unavailable', engine: 'test', reason: 'unscannable' }),
    };
    expect((await scanDocument(s.documentId, { db, scanner, maxBytes: MAX })).outcome).toBe('rejected');
    const d = await doc(s.documentId);
    expect(d).toMatchObject({ status: 'rejected', storage_bucket: 'quarantine' });
    expect(d.scan_result).toMatchObject({ verdict: 'rejected', reason: 'unscannable' });
    expect(statusLabel(d as never)).toMatch(
      /^Rejected: .*locked with a password\. Upload a version that opens without/,
    );
    expect(await errorOf(verifiedDownloadUrl(db, A.orgId, A.userId, s.documentId))).toMatch(/NOT_AVAILABLE/);
  });

  it('without a scanner the upload stays quarantined, is never marked clean, and is promoted once scanned', async () => {
    const bytes = pdf(randomUUID());
    const s = await upload(A, bytes);
    expect((await scanDocument(s.documentId, { db, scanner: noScanner, maxBytes: MAX })).outcome).toBe(
      'awaiting_scanner',
    );
    const d = await doc(s.documentId);
    expect(d).toMatchObject({ status: 'quarantined', storage_bucket: 'quarantine' });
    expect(d.scan_result).toMatchObject({ verdict: 'unavailable' });
    expect(await errorOf(verifiedDownloadUrl(db, A.orgId, A.userId, s.documentId))).toMatch(/NOT_AVAILABLE/);
    // Later, with a scanner configured, the same bytes are scanned and promoted.
    expect((await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX })).outcome).toBe('promoted');
  });

  it('a signed CPSR keeps its exact bytes; the signature is detected, not claimed valid', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const bytes = signedPdf();
    const s = await upload(A, bytes, { kind: 'cpsr', recordId });
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const d = await doc(s.documentId);
    expect(d).toMatchObject({ status: 'available', signature_present: true, signature_integrity: 'unknown' });
    expect(sha256Hex(await download(A, s.documentId))).toBe(sha256Hex(bytes));
    const info = await one<{ signature_info: Record<string, unknown> }>(
      `select signature_info from public.pif_documents where id = $1`,
      [s.documentId],
    );
    expect(info.signature_info).toMatchObject({
      count: 1,
      sub_filters: ['adbe.pkcs7.detached'],
      last_covers_whole_file: true,
    });
  });
});

describe('declared size versus stored size (Milestone 6 Stage 1)', () => {
  async function start(u: TestUser, declared: number) {
    return startUpload(db, {
      organisationId: u.orgId,
      actorId: u.userId,
      recordId: null,
      kind: 'other',
      filename: 'size.pdf',
      mimeType: 'application/pdf',
      size: declared,
      sourceType: 'customer',
      quotaBytes: 100 * 1024 * 1024,
      maxFileBytes: MAX,
    });
  }

  it('an upload larger than declared is refused at completion and never scanned or served', async () => {
    const bytes = pdf(`bigger ${randomUUID()}`);
    const s = await start(A, 10); // declares 10 bytes, uploads more
    const up = await browser.storage.from('quarantine').uploadToSignedUrl(s.path, s.token, bytes, {
      contentType: 'application/pdf',
    });
    expect(up.error).toBeNull();
    expect(await errorOf(finishUpload(db, A.orgId, A.userId, s.documentId))).toMatch(/UPLOAD_SIZE_MISMATCH/);
    const d = await one<{ status: string; size_bytes: string; scan_result: Record<string, unknown> }>(
      `select status, size_bytes, scan_result from public.pif_documents where id = $1`,
      [s.documentId],
    );
    expect(d.status).toBe('rejected');
    // The real size is recorded, so quota accounting cannot be under-reported.
    expect(Number(d.size_bytes)).toBe(bytes.length);
    expect(d.scan_result).toMatchObject({ reason: 'size_mismatch', declared_size: 10, actual_size: bytes.length });
    const jobs = await one<{ n: string }>(
      `select count(*) as n from public.jobs where kind = 'document_scan' and payload->>'document_id' = $1`,
      [s.documentId],
    );
    expect(Number(jobs.n)).toBe(0);
    expect(await errorOf(verifiedDownloadUrl(db, A.orgId, A.userId, s.documentId))).toBeTruthy();
    const audit = await one<{ n: string }>(
      `select count(*) as n from public.audit_logs where action = 'document.rejected' and target_id = $1::text`,
      [s.documentId],
    );
    expect(Number(audit.n)).toBe(1);
  });

  it('the scan job checks the size again before promotion', async () => {
    const bytes = pdf(`scan ${randomUUID()}`);
    const s = await start(A, bytes.length + 5);
    await browser.storage
      .from('quarantine')
      .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' });
    // Simulate a completion that skipped the first check: queue the scan directly.
    await svc('record_upload_completed', [A.orgId, A.userId, s.documentId]);
    expect((await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX })).outcome).toBe('rejected');
    expect((await doc(s.documentId)).scan_result).toMatchObject({ reason: 'size_mismatch' });
    expect((await doc(s.documentId)).status).toBe('rejected');
  });

  it('only a quarantined, unscanned upload can be rejected this way', async () => {
    const bytes = pdf(`ok ${randomUUID()}`);
    const s = await upload(A, bytes);
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    expect(await errorOf(svc('reject_upload', [A.orgId, A.userId, s.documentId, 'size_mismatch', 1]))).toMatch(
      /INVALID_STATE/,
    );
    expect(await errorOf(svc('reject_upload', [B.orgId, B.userId, s.documentId, 'size_mismatch', 1]))).toMatch(
      /NOT_FOUND/,
    );
  });
});

describe('download filenames', () => {
  it('are sanitised in the Content-Disposition header', async () => {
    const bytes = pdf(`name ${randomUUID()}`);
    const s = await startUpload(db, {
      organisationId: A.orgId,
      actorId: A.userId,
      recordId: null,
      kind: 'other',
      filename: '../../evil"\r\nX-Injected: 1;.pdf',
      mimeType: 'application/pdf',
      size: bytes.length,
      sourceType: 'customer',
      quotaBytes: 100 * 1024 * 1024,
      maxFileBytes: MAX,
    });
    await browser.storage
      .from('quarantine')
      .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' });
    await finishUpload(db, A.orgId, A.userId, s.documentId);
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const res = await fetch(await verifiedDownloadUrl(db, A.orgId, A.userId, s.documentId));
    const cd = res.headers.get('content-disposition') ?? '';
    expect(cd).toMatch(/attachment/);
    expect(cd).not.toMatch(/\.\.\//);
    expect(cd).not.toMatch(/[\r\n]/);
    expect(res.headers.get('x-injected')).toBeNull();
  });
});

describe('immutability of stored originals', () => {
  it('nobody can overwrite, move or delete a referenced original, not even with the service key (D20)', async () => {
    const bytes = pdf(randomUUID());
    const s = await upload(A, bytes);
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const { storage_path: path } = await doc(s.documentId);
    const docs = db.storage.from('documents');
    // supabase-js `upsert: true` is banned in application code by ESLint; the database refuses it anyway.
    const evil = new Blob([pdf('tampered')], { type: 'application/pdf' });
    expect((await docs.upload(path, evil, { upsert: true })).error?.message).toMatch(/IMMUTABLE_OBJECT/);
    expect((await docs.update(path, evil)).error?.message).toMatch(/IMMUTABLE_OBJECT/);
    expect((await docs.move(path, `${path}-moved`)).error?.message).toMatch(/IMMUTABLE_OBJECT/);
    expect((await docs.remove([path])).error?.message).toMatch(/OBJECT_REFERENCED/);
    expect((await docs.upload(path, evil)).error?.message).toMatch(/exists/);
    expect(sha256Hex(await download(A, s.documentId))).toBe(sha256Hex(bytes));
  });

  it('customers have no direct storage access with their own session', async () => {
    const email = `storage-${randomUUID()}@example.test`;
    const client = createClient(url, anonKey, { auth: { persistSession: false } });
    const signUp = await client.auth.signUp({ email, password: 'a-long-test-password-123' });
    expect(signUp.error).toBeNull();
    const userOrg = await one<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [signUp.data.user!.id],
    );
    for (const bucket of ['quarantine', 'documents', 'generated', 'exports']) {
      const up = await client.storage.from(bucket).upload(`${userOrg.organisation_id}/x.pdf`, pdf('x'));
      expect(up.error, bucket).not.toBeNull();
      const list = await client.storage.from(bucket).list(userOrg.organisation_id);
      expect(list.data ?? [], bucket).toEqual([]);
    }
  });

  it('Storage operations the platform relies on keep working with the guard in place', async () => {
    // Unreferenced objects in `documents` (a failed promotion) can be cleaned up; copies work;
    // quarantine is not guarded. Storage's own role (no API role) is never affected.
    const orphan = `${A.orgId}/${randomUUID()}/orphan`;
    expect(
      (await db.storage.from('quarantine').upload(orphan, pdf('o'), { contentType: 'application/pdf' })).error,
    ).toBeNull();
    expect(
      (await db.storage.from('quarantine').upload(orphan, pdf('o2'), { upsert: true, contentType: 'application/pdf' }))
        .error,
    ).toBeNull();
    expect(
      (await db.storage.from('quarantine').copy(orphan, orphan, { destinationBucket: 'documents' })).error,
    ).toBeNull();
    expect((await db.storage.from('documents').createSignedUrl(orphan, 60)).error).toBeNull();
    expect((await db.storage.from('documents').remove([orphan])).error).toBeNull();
    expect((await db.storage.from('quarantine').remove([orphan])).error).toBeNull();
    const internal = await pool.query(
      `select tgname from pg_trigger where tgrelid = 'storage.objects'::regclass and tgname = 'pif_guard_stored_originals'`,
    );
    expect(internal.rowCount).toBe(1);
  });
});

describe('replacement and tamper detection', () => {
  it('replacing a CPSR leaves the original object byte-identical and needs a new declaration', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const v1 = pdf(`cpsr v1 ${randomUUID()}`);
    const first = await upload(A, v1, { kind: 'cpsr', recordId });
    await scanDocument(first.documentId, { db, scanner: clamav, maxBytes: MAX });
    await svc('declare_cpsr', [A.orgId, A.userId, first.documentId, 'Dr First', true]);
    const second = await upload(A, pdf(`cpsr v2 ${randomUUID()}`), {
      kind: 'cpsr',
      recordId,
      supersedes: first.documentId,
    });
    await scanDocument(second.documentId, { db, scanner: clamav, maxBytes: MAX });
    expect(sha256Hex(await download(A, first.documentId))).toBe(sha256Hex(v1));
    const r = await one<{ cpsr_status: string }>(`select cpsr_status from public.pif_records where id = $1`, [
      recordId,
    ]);
    expect(r.cpsr_status).toBe('uploaded_pending_declaration');
  });

  it('bytes changed in storage are detected at download and at export, and alert administrators', async () => {
    const bytes = pdf(randomUUID());
    const s = await upload(B, bytes);
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const { storage_path: path } = await doc(s.documentId);
    // Simulate storage-level tampering: the database owner switches the D20 guard off (owner-only
    // switch) and the object is overwritten, then the guard is switched back on.
    await pool.query(`update app.feature_flags set enabled = false where key = 'storage_object_guard'`);
    await db.storage.from('documents').upload(path, new Blob([pdf('tampered')]), { upsert: true });
    await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);

    const exportId = await svc<string>('request_data_export', [B.orgId, B.userId]);
    expect(await errorOf(buildExport(db, exportId, { maxBytes: 50 * 1024 * 1024, linkDays: 7 }))).toMatch(
      /does not match/,
    );
    expect((await doc(s.documentId)).status).toBe('integrity_failed');
    expect(await errorOf(verifiedDownloadUrl(db, B.orgId, B.userId, s.documentId))).toMatch(/NOT_AVAILABLE/);
    const alerts = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where action = 'document.integrity_failed' and target_id = $1`,
      [s.documentId],
    );
    expect(alerts.n).toBe(1);
  });

  it('a download right after tampering is refused before any URL is issued', async () => {
    const s = await upload(B, pdf(randomUUID()));
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const { storage_path: path } = await doc(s.documentId);
    await pool.query(`update app.feature_flags set enabled = false where key = 'storage_object_guard'`);
    await db.storage.from('documents').upload(path, new Blob([pdf('changed')]), { upsert: true });
    await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);
    expect(await errorOf(verifiedDownloadUrl(db, B.orgId, B.userId, s.documentId))).toMatch(/INTEGRITY_FAILED/);
  });
});

describe('data export', () => {
  it('contains the organisation’s data and byte-identical originals listed with their hashes', async () => {
    const u = await createUser('Export org');
    const viewer = await createUser();
    await addMember(u.orgId, viewer.userId, 'viewer');
    const bytes = signedPdf();
    const s = await upload(u, bytes);
    await scanDocument(s.documentId, { db, scanner: clamav, maxBytes: MAX });
    const id = await svc<string>('request_data_export', [u.orgId, u.userId]);
    const out = await buildExport(db, id, { maxBytes: 50 * 1024 * 1024, linkDays: 7 });
    const zipBytes = new Uint8Array(await (await db.storage.from('exports').download(out.path)).data!.arrayBuffer());
    expect(sha256Hex(zipBytes)).toBe(out.sha256);
    const files = unzipSync(zipBytes);
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json'])) as {
      files: { path: string; sha256: string; type: string }[];
    };
    const original = manifest.files.find((f) => f.type === 'original')!;
    expect(original.path).toBe(`documents/${s.documentId}/My file (final).pdf`);
    expect(sha256Hex(files[original.path])).toBe(sha256Hex(bytes));
    for (const f of manifest.files) expect(sha256Hex(files[f.path]), f.path).toBe(f.sha256);
    const products = JSON.parse(new TextDecoder().decode(files['data/organisations.json'])) as { id: string }[];
    expect(products.map((p) => p.id)).toEqual([u.orgId]);
    // Another organisation's export never contains this organisation's data.
    expect(
      JSON.stringify(
        files['data/pif_documents.json'] ? new TextDecoder().decode(files['data/pif_documents.json']) : '',
      ),
    ).not.toContain(A.orgId);
    const req = await one(`select status, export_sha256 from public.data_requests where id = $1`, [id]);
    expect(req).toEqual({ status: 'completed', export_sha256: out.sha256 });
    expect(await errorOf(svc('authorise_export_download', [u.orgId, viewer.userId, id]))).toMatch(/FORBIDDEN/);
    expect(await svc('authorise_export_download', [u.orgId, u.userId, id])).toMatchObject({ path: out.path });

    // The check run before every download link (Stage 2 follow-up).
    expect(await dataExportIntact(db, out.path, out.sha256)).toBe(true);
    expect(await dataExportIntact(db, out.path, 'f'.repeat(64))).toBe(false);
    expect(await dataExportIntact(db, out.path, null)).toBe(false);
    // A stored archive with a file the manifest does not list is refused even with a matching hash.
    const extra = zipSync({ ...files, 'documents/smuggled.pdf': new Uint8Array([1, 2, 3]) });
    const extraPath = `${u.orgId}/tampered-${randomUUID()}.zip`;
    await writeExport(extraPath, extra, db);
    expect(await dataExportIntact(db, extraPath, sha256Hex(extra))).toBe(false);
    // So is one whose original no longer matches the document record.
    const changed = zipSync({ ...files, [original.path]: new Uint8Array([9]) });
    expect(() => verifyDataExport(changed)).toThrow(/file_mismatch/);
  });
});
