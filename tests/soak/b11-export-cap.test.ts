/**
 * B11 (Stage 4.7): a PIF export package close to the 50 MiB cap, built by a real worker process.
 * Records the worker's peak resident memory; checks the package with `sha256sum -c SHA256SUMS`
 * and that every original is byte-identical. A package over the cap fails cleanly
 * (EXPORT_TOO_LARGE, not retried).
 *
 * Manual only (SOAK=1; .github/workflows/soak.yml). Local stack, synthetic files, real Chromium;
 * final generation is switched on only inside this throwaway database for the run (D37).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readObject } from '@/lib/storage';
import { sha256Hex } from '@/lib/storage/inspect';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { drained, runWorker } from '@/tests/chaos/harness';
import { requestFinalGeneration } from '@/tests/support/generation';
import { buildSampleRecord, uploadFixture } from '@/tests/support/pif-record';
import { recomputeCompleteness } from '@/lib/pif/records';
import {
  buyPack,
  createUser,
  one,
  pool,
  setGenerationEnabled,
  sql,
  svc,
  type TestUser,
} from '../integration/db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('soak tests need the local stack');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const browser = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
const chromium = process.env.PDF_CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH;
const workerEnv = chromium ? { PDF_CHROMIUM_PATH: chromium } : undefined;
const CAP = 50 * 1024 * 1024;

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

/** A synthetic, incompressible PDF of the given size (random bytes in a stream). */
function bigPdf(bytes: number): Uint8Array<ArrayBuffer> {
  const head = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 0 >>\nstream\n');
  const tail = Buffer.from('\nendstream\nendobj\ntrailer\n<< >>\n%%EOF\n');
  const out = new Uint8Array(new ArrayBuffer(bytes));
  out.set(Buffer.concat([head, randomBytes(bytes - head.length - tail.length), tail]));
  return out;
}

async function recordWithLargeOriginals(name: string, sizes: number[]) {
  const u: TestUser = await createUser(name);
  await buyPack(u.orgId, 'credits_5', 645);
  const rec = await buildSampleRecord(db, browser, u);
  const large: Array<{ documentId: string; bytes: Uint8Array }> = [];
  for (const [i, size] of sizes.entries()) {
    const up = { kind: 'other', file: '', filename: `Supplier dossier ${i + 1} (synthetic).pdf` };
    large.push(await uploadFixture(db, browser, u, rec.recordId, up, bigPdf(size)));
  }
  await recomputeCompleteness(db, u.orgId, rec.recordId);
  const g = await requestFinalGeneration(db, u, rec.recordId);
  expect(g).toMatchObject({ outcome: 'credit', charged: true });
  const job = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
    g.generation_job_id,
  ]);
  await sql(`update public.jobs set run_after = '1980-01-01' where id = $1`, [job.job_id]);
  const run = await runWorker({ kinds: ['pif_generation'], maxJobs: 1, env: workerEnv, timeoutMs: 300_000 });
  expect(drained(run), run.stderr.slice(-800)).toMatchObject({ succeeded: 1 });
  const pdf = await one<{ id: string }>(`select output_document_id as id from public.generation_jobs where id = $1`, [
    g.generation_job_id,
  ]);
  return { u, pdfId: pdf.id, large };
}

async function exportPackage(u: TestUser, pdfId: string) {
  const r = await svc<{ export_id: string }>('request_pif_export', [u.orgId, u.userId, pdfId]);
  const e = await one<{ job_id: string }>(`select job_id from public.pif_exports where id = $1`, [r.export_id]);
  await sql(`update public.jobs set run_after = '1980-01-01' where id = $1`, [e.job_id]);
  const started = performance.now();
  const run = await runWorker({ kinds: ['pif_export'], maxJobs: 1, env: workerEnv, timeoutMs: 300_000 });
  const ms = performance.now() - started;
  return { exportId: r.export_id, jobId: e.job_id, run, ms, result: drained(run) as Record<string, number> | null };
}

describe('B11: export package at the size cap', () => {
  it('a package just under 50 MiB is built within its lease, verifies with sha256sum -c, originals unchanged', async () => {
    // Two 22 MiB originals plus the sample record: about 44 MiB of originals, under the cap.
    const { u, pdfId, large } = await recordWithLargeOriginals('B11 at cap (fictional)', [
      22 * 1024 * 1024,
      22 * 1024 * 1024,
    ]);
    const x = await exportPackage(u, pdfId);
    expect(x.result, x.run.stderr.slice(-800)).toMatchObject({ processed: 1, succeeded: 1 });
    const e = await one<{ status: string; storage_path: string; sha256: string; size_bytes: string }>(
      `select status, storage_path, sha256, size_bytes::text from public.pif_exports where id = $1`,
      [x.exportId],
    );
    expect(e.status).toBe('ready');
    const zip = await readObject('generated', e.storage_path, db);
    expect(sha256Hex(zip)).toBe(e.sha256);
    expect(zip.length).toBeLessThanOrEqual(CAP);
    const entries = unzipSync(zip);
    const dir = mkdtempSync(join(tmpdir(), 'pif-b11-'));
    try {
      for (const [p, bytes] of Object.entries(entries)) {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), bytes);
      }
      const out = execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: dir }).toString().trim().split('\n');
      expect(out.every((l) => l.endsWith(': OK'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const l of large) {
      const hit = Object.entries(entries).find(([p]) => p.startsWith(`originals/other/${l.documentId.slice(0, 8)}-`));
      expect(hit, l.documentId).toBeDefined();
      expect(Buffer.compare(Buffer.from(hit![1]), Buffer.from(l.bytes))).toBe(0);
    }
    console.log(
      JSON.stringify({
        B11: {
          package_mib: +(zip.length / 1024 / 1024).toFixed(2),
          files: Object.keys(entries).length,
          export_job_ms: Math.round(x.ms),
          worker_peak_rss_mib: x.result?.maxRssKb ? +(x.result.maxRssKb / 1024).toFixed(1) : null,
        },
      }),
    );
    await assertJobInvariants([u.orgId], { storage: db });
  });

  it('a package over the cap fails once with EXPORT_TOO_LARGE and is not retried', async () => {
    const { u, pdfId } = await recordWithLargeOriginals('B11 over cap (fictional)', [
      24 * 1024 * 1024,
      24 * 1024 * 1024,
      4 * 1024 * 1024,
    ]);
    const x = await exportPackage(u, pdfId);
    expect(x.result).toMatchObject({ processed: 1, failed: 1 });
    expect(await one(`select status::text, attempts from public.jobs where id = $1`, [x.jobId])).toEqual({
      status: 'dead',
      attempts: 1,
    });
    expect(await one(`select status, error_code from public.pif_exports where id = $1`, [x.exportId])).toEqual({
      status: 'failed',
      error_code: 'EXPORT_TOO_LARGE',
    });
    await assertJobInvariants([u.orgId], { storage: db });
  });
});
