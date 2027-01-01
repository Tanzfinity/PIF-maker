/**
 * Final PIF pipeline against the LOCAL stack (Milestone 5): a complete fictional record (real
 * uploads, ClamAV scan, signed sample CPSR) → eligibility → charge preview and confirmation → the
 * real generation job (Chromium) → commit and credit consumption → identical regeneration (free)
 * → re-render (free) → export package with byte-identical originals and SHA-256 manifest →
 * integrity verification, including tampering. Synthetic data only.
 * Set PDF_SAMPLE_DIR to keep the generated PDF and package.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClaimedJob } from '@/lib/jobs/errors';
import { JobError } from '@/lib/jobs/errors';
import { pifGenerationHandler, verifyOriginals } from '@/lib/pdf/generate';
import { requireGenerationOn } from '@/lib/pdf/jobs';
import { pifExportHandler, verifyPackage } from '@/lib/pdf/package';
import { pdfPageTexts } from '@/lib/pdf/render';
import { buildGenerationInput } from '@/lib/pif/generation';
import { packageMatchesRecords } from '@/lib/pif/package-check';
import { toDbItems, MATERIALITY_RULES_VERSION } from '@/lib/regulatory/materiality/v1';
import { readObject } from '@/lib/storage';
import { sha256Hex } from '@/lib/storage/inspect';
import {
  balance,
  buyPack,
  claimJob,
  createUser,
  errorOf,
  one,
  pool,
  setGenerationEnabled,
  sql,
  svc,
  type TestUser,
} from '../db/helpers';
import { buildSampleRecord, fixtureBytes, SAMPLE_CPSR_FILE } from '@/tests/support/pif-record';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('pipeline tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const browser: SupabaseClient = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const squash = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function keep(name: string, bytes: Uint8Array) {
  const dir = process.env.PDF_SAMPLE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
}

/** Claims a job (ahead of anything else in the queue) and returns it as the runner would. */
async function claimed(jobId: string): Promise<ClaimedJob> {
  const c = await claimJob(jobId);
  const j = await one<Omit<ClaimedJob, 'lease_token'>>(
    `select id, kind, organisation_id, payload, attempts, timeout_seconds from public.jobs where id = $1`,
    [jobId],
  );
  return { ...j, lease_token: c.lease_token };
}

async function runGenerationJob(generationJobId: string) {
  const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [generationJobId]);
  const job = await claimed(g.job_id);
  const started = performance.now();
  const out = await pifGenerationHandler(job, { db, executablePath, timeoutSeconds: 30 });
  return { ...out, wallMs: Math.round(performance.now() - started), job };
}

async function runExportJob(exportId: string) {
  const e = await one<{ job_id: string }>(`select job_id from public.pif_exports where id = $1`, [exportId]);
  const job = await claimed(e.job_id);
  try {
    return await pifExportHandler(job, { db, maxBytes: 50 * 1024 * 1024 });
  } catch (err) {
    // As the runner does: a permanent failure kills the job (on_job_dead marks the export failed).
    if (err instanceof JobError && !err.retryable) {
      await svc('fail_job', [job.id, job.lease_token, err.code, err.message, false]);
    }
    throw err;
  }
}

async function generate(u: TestUser, recordId: string, opts: { confirm?: boolean; declare?: string } = {}) {
  let input = await buildGenerationInput(db, u.orgId, recordId);
  const { declare: reason } = opts;
  if (reason)
    input = await buildGenerationInput(
      db,
      u.orgId,
      recordId,
      input.items.map((i) => ({ key: i.key, reason, confirmed: true })),
    );
  const changes = JSON.stringify(toDbItems(input.items));
  const preview = await svc<{ outcome: string; credit_required: boolean; token: string }>('preview_generation', [
    u.orgId,
    u.userId,
    recordId,
    input.hashes.contentHash,
    input.hashes.materialHash,
    changes,
  ]);
  const request = () =>
    svc<{ outcome: string; version_id: string; generation_job_id?: string; charged: boolean }>('request_generation', [
      u.orgId,
      u.userId,
      recordId,
      JSON.stringify(input.snapshot),
      input.hashes.contentHash,
      input.hashes.materialHash,
      MATERIALITY_RULES_VERSION,
      changes,
      input.snapshot.documents.map((d) => d.id),
      preview.token,
      opts.confirm ?? true,
      `gen_${randomUUID()}`,
    ]);
  return { input, preview, request };
}

let U: TestUser;
let rec: Awaited<ReturnType<typeof buildSampleRecord>>;
let firstPdfId: string;
const timings: Record<string, number> = {};

beforeAll(async () => {
  await setGenerationEnabled(true);
  U = await createUser('Hedgerow & Thyme Botanicals Ltd (fictional)');
  await buyPack(U.orgId, 'credits_5', 645);
  rec = await buildSampleRecord(db, browser, U);
}, 120_000);

afterAll(async () => {
  await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);
  await setGenerationEnabled(false);
  if (process.env.PDF_SAMPLE_DIR) {
    writeFileSync(join(process.env.PDF_SAMPLE_DIR, 'pipeline-timings.json'), JSON.stringify(timings, null, 2));
  }
  await pool.end();
});

describe('final PIF generation pipeline', { timeout: 120_000 }, () => {
  it('the complete fictional record is eligible: documentation supplied, CPSR declared and signed', async () => {
    const r = await one(`select documentation_status, cpsr_status from public.pif_records where id = $1`, [
      rec.recordId,
    ]);
    expect(r).toEqual({ documentation_status: 'documentation_supplied', cpsr_status: 'uploaded_declared_signed' });
    const cpsr = await one(`select signature_present, sha256 from public.pif_documents where id = $1`, [rec.cpsrId]);
    expect(cpsr).toEqual({ signature_present: true, sha256: sha256Hex(fixtureBytes('sample-cpsr-signed.pdf')) });
  });

  it('a new major version needs explicit confirmation, then reserves exactly one credit', async () => {
    const g = await generate(U, rec.recordId, { confirm: false });
    expect(g.preview).toMatchObject({ outcome: 'credit', credit_required: true });
    expect(await errorOf(g.request())).toMatch(/^CONFIRMATION_REQUIRED/);
    expect(await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [rec.recordId])).toHaveLength(0);

    const ok = await (await generate(U, rec.recordId)).request();
    expect(ok).toMatchObject({ outcome: 'credit', charged: true });
    expect(await balance(U.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 1 });

    const run = await runGenerationJob(ok.generation_job_id!);
    timings.first_generation_handler_ms = run.wallMs;
    timings.first_generation_render_ms = run.duration_ms as number;
    firstPdfId = run.document_id as string;
    // Charged once, on commit.
    expect(await balance(U.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 0 });
    const doc = await one<{
      storage_path: string;
      sha256: string;
      size_bytes: string;
      render_metadata: Record<string, unknown>;
      original_filename: string;
    }>(
      `select storage_path, sha256, size_bytes, render_metadata, original_filename from public.pif_documents where id = $1`,
      [firstPdfId],
    );
    expect(doc.original_filename).toBe('PIF-v1.0-r1.pdf');
    expect(doc.render_metadata).toMatchObject({ template: 'pif-template-v1', renderer: 'chromium', passes: 2 });
    const bytes = await readObject('generated', doc.storage_path, db);
    expect(sha256Hex(bytes)).toBe(doc.sha256);
    keep('acceptance-PIF-v1.0.pdf', bytes);
    const pages = await pdfPageTexts(bytes);
    expect(pages[0]).toContain(squash('Calendula & Oat Restoring Night Balm'));
    expect(pages[0]).toContain(squash('Great Britain'));
    const all = pages.join('');
    expect(all).toContain(squash(`originals/cpsr/${rec.cpsrId.slice(0, 8)}-${SAMPLE_CPSR_FILE}`));
    expect(all).toContain(sha256Hex(fixtureBytes('sample-cpsr-signed.pdf')));
    expect(all).toContain(squash('A digital signature was detected in the file.'));
    const status = await one(`select lifecycle_status from public.pif_records where id = $1`, [rec.recordId]);
    expect(status.lifecycle_status).toBe('generated');
  });

  it('regenerating identical content is free and creates nothing new', async () => {
    const g = await generate(U, rec.recordId);
    expect(g.preview).toMatchObject({ outcome: 'identical', credit_required: false });
    const r = await g.request();
    expect(r.outcome).toBe('identical');
    expect(r.generation_job_id ?? null).toBeNull();
    expect(await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [rec.recordId])).toHaveLength(1);
    expect(await balance(U.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 0 });
  });

  it('a re-render of a paid version is free and adds a rendition; the first stays unchanged', async () => {
    const v = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [rec.recordId]);
    const r = await svc<{ generation_job_id: string }>('request_rerender', [
      U.orgId,
      U.userId,
      v.id,
      `rr_${randomUUID()}`,
    ]);
    const run = await runGenerationJob(r.generation_job_id);
    timings.rerender_handler_ms = run.wallMs;
    const docs = await sql<{ rendition_no: number; original_filename: string }>(
      `select rendition_no, original_filename from public.pif_documents where pif_version_id = $1 order by rendition_no`,
      [v.id],
    );
    expect(docs.map((d) => d.original_filename)).toEqual(['PIF-v1.0-r1.pdf', 'PIF-v1.0-r2.pdf']);
    expect(await balance(U.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 0 });
  });

  it('a minor change is a free minor revision; a material change costs one credit after confirmation', async () => {
    await pool.query(
      `update public.pif_sections set data = data || '{"description":"An anhydrous balm with calendula and oat kernel oil, in a 50 ml tin."}' where pif_record_id = $1 and step = 1`,
      [rec.recordId],
    );
    const minor = await generate(U, rec.recordId);
    expect(minor.preview).toMatchObject({ outcome: 'free_minor_revision', credit_required: false });
    const m = await minor.request();
    await runGenerationJob(m.generation_job_id!);
    expect(await balance(U.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 0 });

    // A new claim category is material (D33).
    await pool.query(
      `update public.pif_sections set data = data || '{"claim_categories":"moisturising,natural_organic,anti_ageing"}' where pif_record_id = $1 and step = 6`,
      [rec.recordId],
    );
    const major = await generate(U, rec.recordId, { confirm: false });
    expect(major.preview).toMatchObject({ outcome: 'credit', credit_required: true });
    expect(major.input.items.map((i) => i.area)).toContain('claims');
    expect(await errorOf(major.request())).toMatch(/^CONFIRMATION_REQUIRED/);
    const versions = await sql<{ label: string }>(
      `select major_no || '.' || minor_no as label from public.pif_versions where pif_record_id = $1 order by created_at`,
      [rec.recordId],
    );
    expect(versions.map((v) => v.label)).toEqual(['1.0', '1.1']);
  });

  it('exports a package with the PDF, byte-identical originals, document index and a verifiable SHA-256 manifest', async () => {
    const r = await svc<{ export_id: string; status: string }>('request_pif_export', [U.orgId, U.userId, firstPdfId]);
    expect(r.status).toBe('queued');
    // Requesting it again while it is queued returns the same package.
    expect((await svc<{ export_id: string }>('request_pif_export', [U.orgId, U.userId, firstPdfId])).export_id).toBe(
      r.export_id,
    );
    const started = performance.now();
    await runExportJob(r.export_id);
    timings.export_handler_ms = Math.round(performance.now() - started);

    const e = await one<{
      status: string;
      storage_path: string;
      sha256: string;
      file_count: number;
      manifest_sha256: string;
    }>(`select status, storage_path, sha256, file_count, manifest_sha256 from public.pif_exports where id = $1`, [
      r.export_id,
    ]);
    expect(e.status).toBe('ready');
    const zip = await readObject('generated', e.storage_path, db);
    expect(sha256Hex(zip)).toBe(e.sha256);
    keep('acceptance-package.zip', zip);
    const entries = unzipSync(zip);
    expect(Object.keys(entries)).toHaveLength(e.file_count);
    expect(sha256Hex(entries['manifest.json'])).toBe(e.manifest_sha256);

    // Every original is byte-identical to the uploaded fixture, the CPSR included, as its own file.
    for (const u of Object.values(rec.uploaded)) {
      const path = `originals/${u.kind}/${u.documentId.slice(0, 8)}-${u.filename}`;
      expect(entries[path], path).toBeDefined();
      expect(Buffer.compare(Buffer.from(entries[path]), Buffer.from(u.bytes)), path).toBe(0);
    }
    const cpsrPath = `originals/cpsr/${rec.cpsrId.slice(0, 8)}-${SAMPLE_CPSR_FILE}`;
    expect(sha256Hex(entries[cpsrPath])).toBe(sha256Hex(fixtureBytes('sample-cpsr-signed.pdf')));
    expect(Object.keys(entries).filter((p) => p.endsWith('.pdf') && !p.startsWith('originals/'))).toEqual([
      'PIF-v1.0-Calendula-&-Oat-Restoring-Night-Balm.pdf',
    ]);
    for (const f of ['document-index.csv', 'metadata.json', 'manifest.json', 'SHA256SUMS', 'README.txt']) {
      expect(entries[f], f).toBeDefined();
    }
    expect(verifyPackage(zip).files).toBe(e.file_count);
    // The check run before every download link: the stored package against the version snapshot
    // and the document records. An extra file, or a changed original, is refused.
    expect(await packageMatchesRecords(db, r.export_id, zip)).toBe(true);
    expect(
      await packageMatchesRecords(db, r.export_id, zipSync({ ...entries, 'originals/extra.txt': new Uint8Array([1]) })),
    ).toBe(false);
    expect(await packageMatchesRecords(db, r.export_id, zipSync({ ...entries, [cpsrPath]: new Uint8Array([1]) }))).toBe(
      false,
    );

    // Independent check with the standard tool: `sha256sum -c SHA256SUMS` in the unpacked folder.
    const dir = mkdtempSync(join(tmpdir(), 'pif-pkg-'));
    try {
      for (const [p, bytes] of Object.entries(entries)) {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), bytes);
      }
      const out = execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: dir }).toString();
      expect(
        out
          .trim()
          .split('\n')
          .every((l) => l.endsWith(': OK')),
      ).toBe(true);
      // The sample CPSR's digital signature still verifies inside the package (bytes untouched).
      const signed = entries[cpsrPath];
      const text = Buffer.from(signed).toString('latin1');
      const [, a, b] = /\/ByteRange \[0 (\d+) (\d+) (\d+)\]/.exec(text)!.map(Number);
      const der = Buffer.from(text.slice(a + 1, b - 1).replace(/(00)+$/, ''), 'hex');
      writeFileSync(join(dir, 'sig.der'), der);
      writeFileSync(join(dir, 'data.bin'), Buffer.concat([signed.subarray(0, a), signed.subarray(b)]));
      execFileSync(
        'openssl',
        [
          'cms',
          '-verify',
          '-binary',
          '-inform',
          'DER',
          '-in',
          'sig.der',
          '-content',
          'data.bin',
          '-noverify',
          '-out',
          '/dev/null',
        ],
        {
          cwd: dir,
          stdio: 'pipe',
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const audit = await sql(`select action from public.audit_logs where target_id = $1 order by created_at`, [
      r.export_id,
    ]);
    expect(audit.map((a) => a.action)).toEqual(['pif_export.requested', 'pif_export.ready']);
  });

  it('a tampered original fails the export permanently and is recorded; nothing is packaged', async () => {
    const docs = await sql<{ id: string }>(
      `select id from public.pif_documents where pif_record_id = $1 and kind = 'generated_pif' order by created_at desc limit 1`,
      [rec.recordId],
    );
    const stab = await one<{ id: string; storage_path: string }>(
      `select id, storage_path from public.pif_documents where pif_record_id = $1 and kind = 'stability'`,
      [rec.recordId],
    );
    await pool.query(`update app.feature_flags set enabled = false where key = 'storage_object_guard'`);
    await db.storage.from('documents').upload(stab.storage_path, new Blob(['tampered']), { upsert: true });
    await pool.query(`update app.feature_flags set enabled = true where key = 'storage_object_guard'`);

    const r = await svc<{ export_id: string }>('request_pif_export', [U.orgId, U.userId, docs[0].id]);
    const err = await errorOf(runExportJob(r.export_id));
    expect(err).toMatch(/does not match/);
    expect(await one(`select status, error_code from public.pif_exports where id = $1`, [r.export_id])).toEqual({
      status: 'failed',
      error_code: 'INTEGRITY_FAILED',
    });
    expect((await one(`select status from public.pif_documents where id = $1`, [stab.id])).status).toBe(
      'integrity_failed',
    );
  });

  it('switched off while an attempt waits, or just before the commit: no PDF, and the credit is returned', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const other = await buildSampleRecord(db, browser, u);
    try {
      for (const offAt of [1, 2]) {
        const r = await (await generate(u, other.recordId)).request();
        expect(r).toMatchObject({ outcome: 'credit', charged: true });
        expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
        const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
          r.generation_job_id,
        ]);
        const job = await claimed(g.job_id);
        let asked = 0;
        const error = await pifGenerationHandler(job, {
          db,
          executablePath,
          timeoutSeconds: 30,
          checkSwitch: async () => {
            if (++asked === offAt) await setGenerationEnabled(false);
            await requireGenerationOn(db);
          },
        }).then(
          () => null,
          (e: JobError) => e,
        );
        expect(asked).toBe(offAt);
        expect(error).toMatchObject({ code: 'GENERATION_OFF', retryable: false });
        await svc('fail_job', [job.id, job.lease_token, error!.code, error!.message, error!.retryable]);
        expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
        expect(
          await sql(`select 1 from public.pif_documents where pif_record_id = $1 and kind = 'generated_pif'`, [
            other.recordId,
          ]),
        ).toHaveLength(0);
        await setGenerationEnabled(true);
      }
    } finally {
      await setGenerationEnabled(true);
    }
  });

  it('checks the originals of a PIF with several hundred documents', async () => {
    const u = await createUser();
    const other = await buildSampleRecord(db, browser, u);
    await pool.query(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status)
       select $1::uuid, $2::uuid, 'other', 'documents', $1::text || '/many-' || n || '.pdf', 'many-' || n || '.pdf', 'application/pdf', 10,
              encode(extensions.digest(n::text, 'sha256'), 'hex'), 'available' from generate_series(1, 450) n`,
      [u.orgId, other.recordId],
    );
    const { snapshot } = await buildGenerationInput(db, u.orgId, other.recordId);
    expect(snapshot.documents.length).toBeGreaterThan(450);
    await verifyOriginals(db, snapshot, { rehash: 'cpsr', context: 'generation' });
    // One that is missing is found wherever it is in the list.
    const missing = { ...snapshot, documents: [...snapshot.documents, { ...snapshot.documents[0], id: randomUUID() }] };
    await expect(verifyOriginals(db, missing, { rehash: 'cpsr', context: 'generation' })).rejects.toMatchObject({
      code: 'DOCUMENT_CHANGED',
    });
  });

  it('T-100, T-101 the printed history lists only generated versions, for a correction and for a new copy', async () => {
    const { recordId } = await buildSampleRecord(db, browser, U);
    const request = async (opts: Parameters<typeof generate>[2] = {}) =>
      (await (await generate(U, recordId, opts)).request()) as { version_id: string; generation_job_id: string };
    const printed = async (genId: string) => {
      const run = await runGenerationJob(genId);
      const doc = await one<{ storage_path: string }>(`select storage_path from public.pif_documents where id = $1`, [
        run.document_id,
      ]);
      const text = (await pdfPageTexts(await readObject('generated', doc.storage_path, db))).join('');
      // The last heading of that name is the section itself, not the contents page.
      const history = text.slice(text.lastIndexOf(squash('Changes recorded')));
      return {
        text,
        versions: ['1.0', '1.1', '2.0', '3.0'].filter((v) =>
          new RegExp(`${v.replace('.', '[.]')}\\d{1,2}[a-z]{3}`).test(history),
        ),
      };
    };
    const rename = (name: string) =>
      pool.query(
        `update public.pif_sections set data = data || jsonb_build_object('name', $2::text) where pif_record_id = $1 and step = 1`,
        [recordId, name],
      );

    const first = await request();
    expect((await printed(first.generation_job_id)).versions).toEqual(['1.0']);
    await rename('Another Balm Altogether (fictional)');
    const failed = await request();
    const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      failed.generation_job_id,
    ]);
    const job = await claimed(job_id);
    await svc('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'test failure', false]);

    const reason = 'The name was typed wrongly at first';
    const correction = await request({ declare: reason });
    const pdf = await printed(correction.generation_job_id);
    expect(pdf.text).toContain(squash('PIF version 1.1 (Correction)'));
    expect(pdf.versions).toEqual(['1.0', '1.1']);
    expect(
      await one(
        `select charge_type::text, material_changes #>> '{0,reason}' as reason from public.pif_versions where id = $1`,
        [correction.version_id],
      ),
    ).toEqual({ charge_type: 'free_correction', reason });

    await rename('A Third Balm (fictional)');
    const second = await request();
    expect((await printed(second.generation_job_id)).versions).toEqual(['1.0', '1.1', '3.0']);
    const copy = await svc<{ generation_job_id: string }>('request_rerender', [
      U.orgId,
      U.userId,
      first.version_id,
      `rr_${randomUUID()}`,
    ]);
    expect((await printed(copy.generation_job_id)).versions).toEqual(['1.0']);
  });
});
