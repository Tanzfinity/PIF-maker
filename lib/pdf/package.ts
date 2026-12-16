/**
 * PIF export package (kind `pif_export`, Milestone 5). A ZIP containing:
 *
 *   PIF-v<major>.<minor>-<product>.pdf   the final PIF rendition
 *   originals/<kind>/<id8>-<filename>    every supporting document, byte-identical to the upload,
 *                                        including the original signed CPSR as its own file
 *   document-index.csv                   one line per file: path, type, SHA-256, size, dates, source
 *   metadata.json                        version, generation, market, profile and fingerprints
 *   manifest.json                        every file with SHA-256, size and provenance
 *   SHA256SUMS                           `sha256sum -c` compatible list of every other file
 *   README.txt                           what the package is and how to check it
 *
 * Integrity: the PDF and every original are re-read from storage and re-hashed against both the
 * version snapshot and the database record before they are added; any mismatch fails the export
 * permanently (INTEGRITY_FAILED) and is recorded. The finished ZIP is then unpacked in memory and
 * checked (`verifyPackage`) before it is stored, and again before every download link is issued. Files are stored
 * without recompression (level 0), so each entry's bytes are the original bytes.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { zipSync, type Zippable } from 'fflate';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import { safeFilename, sha256Hex } from '@/lib/storage/inspect';
import { fault } from '@/lib/jobs/faults';
import { checkDeadline, type JobContext } from '@/lib/jobs/deadline';
import { hashObject, readObject, StorageError, writeGenerated } from '@/lib/storage';
import { ArchiveIntegrityError, verifyArchive } from '@/lib/storage/archive';
import { snapshotCpsr, type FinalSnapshot } from '@/lib/pif/snapshot';
import { loadVersion, verifyOriginals } from './generate';
import { MARKET_NAME, TEMPLATE_VERSION } from './template';

export const PACKAGE_VERSION = 'pif-package-v1';

export type ManifestFile = {
  path: string;
  sha256: string;
  size: number;
  role: 'pif' | 'original' | 'index' | 'metadata' | 'readme';
  document_id?: string;
  kind?: string;
  filename?: string;
  uploaded_at?: string;
  source_type?: string;
  source_name?: string | null;
  signature_present?: boolean | null;
  cpsr_declared?: boolean;
  cpsr_assessor_name?: string | null;
};

const enc = (s: string) => new TextEncoder().encode(s);
const csvCell = (v: unknown) => {
  const t = String(v ?? '');
  // Quote everything; neutralise spreadsheet formula prefixes (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function pdfFilename(s: FinalSnapshot, major: number, minor: number) {
  const name = safeFilename(s.product.name).replace(/\s+/g, '-').slice(0, 80);
  return `PIF-v${major}.${minor}-${name}.pdf`;
}

export type PackageInput = {
  snapshot: FinalSnapshot;
  version: {
    id: string;
    recordId: string;
    majorNo: number;
    minorNo: number;
    contentHash: string;
    materialHash: string;
  };
  pdf: { documentId: string; bytes: Uint8Array; sha256: string; rendition: number; generatedAt: string | null };
  originals: Map<string, Uint8Array>;
  createdAt: string;
};

/** Builds the ZIP in memory. Pure: everything it needs is passed in and already verified. */
export function buildPackage(input: PackageInput) {
  const { snapshot: s, version: v, pdf } = input;
  const files: Zippable = {};
  const manifest: ManifestFile[] = [];
  const add = (path: string, bytes: Uint8Array, entry: Omit<ManifestFile, 'path' | 'sha256' | 'size'>) => {
    if (files[path]) throw new JobError('PACKAGE_INVALID', 'duplicate path in package', false);
    files[path] = [bytes, { level: 0 }];
    manifest.push({ path, sha256: sha256Hex(bytes), size: bytes.length, ...entry });
  };

  const pdfName = pdfFilename(s, v.majorNo, v.minorNo);
  add(pdfName, pdf.bytes, { role: 'pif', document_id: pdf.documentId });
  for (const d of s.documents) {
    const bytes = input.originals.get(d.id);
    if (!bytes) throw new JobError('PACKAGE_INVALID', 'an original is missing from the package', false);
    add(d.packagePath, bytes, {
      role: 'original',
      document_id: d.id,
      kind: d.kind,
      filename: d.filename,
      uploaded_at: d.uploadedAt,
      source_type: d.sourceType,
      source_name: d.sourceName,
      signature_present: d.signaturePresent,
      ...(d.cpsr ? { cpsr_declared: d.cpsr.declared, cpsr_assessor_name: d.cpsr.assessorName } : {}),
    });
  }

  const index = [
    ['path', 'type', 'original filename', 'sha256', 'size_bytes', 'uploaded_at', 'source', 'source_reference']
      .map(csvCell)
      .join(','),
    [
      pdfName,
      'Final PIF (PDF)',
      pdfName,
      sha256Hex(pdf.bytes),
      pdf.bytes.length,
      pdf.generatedAt ?? '',
      'PIF Studio',
      '',
    ]
      .map(csvCell)
      .join(','),
    ...s.documents.map((d) =>
      [
        d.packagePath,
        d.kindLabel,
        d.filename,
        d.sha256,
        d.sizeBytes,
        d.uploadedAt,
        d.sourceName ?? d.sourceType,
        d.sourceReference ?? '',
      ]
        .map(csvCell)
        .join(','),
    ),
  ].join('\r\n');
  add('document-index.csv', enc(`${index}\r\n`), { role: 'index' });

  const cpsr = snapshotCpsr(s);
  const metadata = {
    package_version: PACKAGE_VERSION,
    package_created_at: input.createdAt,
    product: s.product.name,
    organisation: s.organisationName,
    market: s.market,
    market_name: MARKET_NAME[s.market],
    regulatory_profile: s.profile,
    pif_record_id: v.recordId,
    pif_version_id: v.id,
    pif_version: `${v.majorNo}.${v.minorNo}`,
    rendition: pdf.rendition,
    pdf_generated_at: pdf.generatedAt,
    content_hash: v.contentHash,
    material_hash: v.materialHash,
    snapshot_version: s.snapshotVersion,
    template_version: TEMPLATE_VERSION,
    documentation_status: s.completeness.documentationStatus,
    cpsr: cpsr ? { path: cpsr.packagePath, sha256: cpsr.sha256, declared: cpsr.cpsr?.declared ?? false } : null,
    statement:
      'Documentation completeness (presence of required items) only. Not a safety assessment, compliance determination or certificate.',
  };
  add('metadata.json', enc(JSON.stringify(metadata, null, 2)), { role: 'metadata' });

  const readme =
    `PIF export package — ${s.product.name} — PIF version ${v.majorNo}.${v.minorNo}\n\n` +
    `${pdfName}\n  The final Product Information File (PDF).\n\n` +
    'originals/\n  Every supporting document, exactly as uploaded (byte-identical), including the original\n' +
    `  signed CPSR${cpsr ? ` at ${cpsr.packagePath}` : ''}. The CPSR has not been modified, merged or re-saved.\n\n` +
    'document-index.csv, metadata.json\n  The document index and the version and generation details.\n\n' +
    'manifest.json, SHA256SUMS\n  The SHA-256 fingerprint of every file. To check the package on a computer with\n' +
    '  sha256sum, run `sha256sum -c SHA256SUMS` in the unpacked folder.\n\n' +
    'This package was prepared from information supplied by the business. PIF Studio checked that the required\n' +
    'items are present; it did not review their content. It is not a certificate, and not a safety or\n' +
    'compliance determination. The Responsible Person remains responsible for the Product Information File\n' +
    'and must keep it readily accessible at the Responsible Person address for ten years after the last\n' +
    'batch of the product was placed on the market.\n';
  add('README.txt', enc(readme), { role: 'readme' });

  const manifestBytes = enc(JSON.stringify({ ...metadata, files: manifest }, null, 2));
  files['manifest.json'] = [manifestBytes, { level: 0 }];
  const sums = [...manifest.map((m) => `${m.sha256}  ${m.path}`), `${sha256Hex(manifestBytes)}  manifest.json`].join(
    '\n',
  );
  files['SHA256SUMS'] = [enc(`${sums}\n`), { level: 0 }];

  // A fixed timestamp per entry keeps the archive layout independent of the build clock.
  const zip = zipSync(files, { mtime: new Date(input.createdAt) });
  return { zip, manifest, manifestSha256: sha256Hex(manifestBytes), fileCount: Object.keys(files).length };
}

/**
 * Unpacks the ZIP and checks it against its manifest and SHA256SUMS: every listed file present and
 * matching, nothing unlisted, no duplicate or unsafe paths (`lib/storage/archive.ts`). With
 * `expected`, the PIF PDF and every original must also carry exactly the SHA-256 recorded for that
 * document, and no document may be missing or added.
 */
export function verifyPackage(zip: Uint8Array, expected?: ReadonlyMap<string, string>) {
  try {
    const r = verifyArchive(zip, {
      sums: true,
      originals: expected,
      isOriginal: (e) => e.role === 'original' || e.role === 'pif',
    });
    return { files: r.files, manifest: r.manifest as ManifestFile[], manifestSha256: r.manifestSha256 };
  } catch (err) {
    if (err instanceof ArchiveIntegrityError) {
      throw new JobError('PACKAGE_INVALID', `the package failed its integrity check (${err.failure})`, false);
    }
    throw err;
  }
}

/** The SHA-256 each document in a package must carry: the PIF PDF and every snapshot original. */
export function expectedPackageHashes(s: FinalSnapshot, pdf: { documentId: string; sha256: string }) {
  return new Map<string, string>([[pdf.documentId, pdf.sha256], ...s.documents.map((d) => [d.id, d.sha256] as const)]);
}

export async function pifExportHandler(
  job: ClaimedJob,
  deps: { db: SupabaseClient; maxBytes: number },
  ctx?: JobContext,
) {
  const signal = ctx?.signal;
  const exportId = job.payload.export_id;
  if (typeof exportId !== 'string') throw new JobError('BAD_PAYLOAD', 'export_id missing', false);
  const { db } = deps;
  const { data: e, error } = await db
    .from('pif_exports')
    .select('id, organisation_id, pif_record_id, pif_version_id, document_id, status')
    .eq('id', exportId)
    .maybeSingle();
  if (error) throw new JobError('LOAD_FAILED', 'could not load export');
  if (!e) throw new JobError('NOT_FOUND', 'export not found', false);
  if (e.status !== 'queued') return { status: e.status };

  const v = await loadVersion(db, e.pif_version_id as string);
  const s = v.snapshot;
  const { data: pdfDoc, error: pdfError } = await db
    .from('pif_documents')
    .select('id, storage_path, sha256, size_bytes, status, rendition_no, render_metadata')
    .eq('id', e.document_id)
    .maybeSingle();
  if (pdfError) throw new JobError('LOAD_FAILED', 'could not load the PIF');
  if (!pdfDoc || pdfDoc.status !== 'available') throw new JobError('NOT_AVAILABLE', 'the PIF is not available', false);

  // Size check before reading anything (D34).
  const estimate = Number(pdfDoc.size_bytes) + s.documents.reduce((n, d) => n + d.sizeBytes, 0) + 1_000_000;
  if (estimate > deps.maxBytes)
    throw new JobError('EXPORT_TOO_LARGE', 'the package exceeds the configured size', false);

  // The PDF and every original: re-read and re-hashed (database record and snapshot).
  checkDeadline(signal);
  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await readObject('generated', pdfDoc.storage_path as string, db);
  } catch {
    throw new JobError('STORAGE_FAILED', 'could not read the PIF');
  }
  const pdfOk = sha256Hex(pdfBytes) === pdfDoc.sha256;
  await db.rpc('record_integrity_check', { p_document: pdfDoc.id, p_ok: pdfOk, p_context: 'pif_export' });
  if (!pdfOk) throw new JobError('INTEGRITY_FAILED', 'the stored PIF does not match its recorded hash', false);

  const originals = new Map<string, Uint8Array>();
  await verifyOriginals(db, s, {
    rehash: 'all',
    context: 'pif_export',
    onBytes: (id, b) => originals.set(id, b),
    signal,
  });
  checkDeadline(signal);

  const createdAt = new Date().toISOString();
  const pkg = buildPackage({
    snapshot: s,
    version: {
      id: v.id,
      recordId: v.pif_record_id,
      majorNo: v.major_no,
      minorNo: v.minor_no,
      contentHash: v.content_hash,
      materialHash: v.material_hash,
    },
    pdf: {
      documentId: pdfDoc.id as string,
      bytes: pdfBytes,
      sha256: pdfDoc.sha256 as string,
      rendition: pdfDoc.rendition_no as number,
      generatedAt: ((pdfDoc.render_metadata as { rendered_at?: string } | null)?.rendered_at ?? null) as string | null,
    },
    originals,
    createdAt,
  });
  if (pkg.zip.length > deps.maxBytes)
    throw new JobError('EXPORT_TOO_LARGE', 'the package exceeds the configured size', false);
  const expected = expectedPackageHashes(s, { documentId: pdfDoc.id as string, sha256: pdfDoc.sha256 as string });
  verifyPackage(pkg.zip, expected);
  checkDeadline(signal);

  const path = `${e.organisation_id}/${e.pif_record_id}/${e.pif_version_id}/package-${e.id}.zip`;
  let sha256 = sha256Hex(pkg.zip);
  let size = pkg.zip.length;
  let fileCount = pkg.fileCount;
  let manifestSha = pkg.manifestSha256;
  try {
    await writeGenerated(path, pkg.zip, 'application/zip', db);
  } catch (err) {
    if (!(err instanceof StorageError) || err.code !== 'ALREADY_EXISTS') {
      throw new JobError('STORAGE_FAILED', 'could not store the package');
    }
    // An earlier attempt stored the package but did not record it: verify and record that object.
    const existing = await hashObject('generated', path, db);
    const checked = verifyPackage(existing.bytes, expected);
    sha256 = existing.sha256;
    size = existing.size;
    fileCount = checked.files;
    manifestSha = checked.manifestSha256;
  }
  await fault('export:after-upload');
  checkDeadline(signal);
  const { error: recError } = await db.rpc('record_pif_export', {
    p_export: e.id,
    p_lease: job.lease_token,
    p_storage_path: path,
    p_sha256: sha256,
    p_size_bytes: size,
    p_file_count: fileCount,
    p_manifest_sha256: manifestSha,
  });
  if (recError) {
    if (/STALE_LEASE/.test(recError.message)) throw new JobError('STALE_LEASE', 'lease lost', false);
    throw new JobError('RECORD_FAILED', 'could not record the package');
  }
  return { export_id: e.id, size, files: fileCount };
}
