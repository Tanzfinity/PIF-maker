/**
 * Archive integrity (Milestone 6 Stage 2 follow-up). One check for every ZIP the platform hands to a
 * customer: the PIF export package (`lib/pdf/package.ts`) and the organisation data export
 * (`lib/documents/export.ts`). It runs after an archive is built, before it is stored, and again
 * on the stored bytes before a download link is issued.
 *
 * It confirms that:
 *   - the archive unpacks, with no duplicate entry names and no unsafe paths;
 *   - every file the manifest lists is present, with the listed size and SHA-256;
 *   - nothing is present that the manifest does not list (other than the named control files);
 *   - SHA256SUMS, where the format has one, lists exactly the other entries with matching hashes;
 *   - every original source document in the manifest carries exactly the SHA-256 the caller
 *     expects (the version snapshot or the document record), and none is missing or added.
 *
 * It never changes the archive or its structure: it reads and reports.
 */
import { unzipSync } from 'fflate';
import { sha256Hex } from './inspect';

export type ArchiveFailure =
  | 'unreadable'
  | 'duplicate_entry'
  | 'unsafe_path'
  | 'manifest_missing'
  | 'manifest_invalid'
  | 'file_missing'
  | 'file_mismatch'
  | 'unexpected_file'
  | 'sums_mismatch'
  | 'original_mismatch';

export class ArchiveIntegrityError extends Error {
  constructor(
    public readonly failure: ArchiveFailure,
    public readonly path?: string,
  ) {
    super(`archive integrity check failed: ${failure}`);
    this.name = 'ArchiveIntegrityError';
  }
}

type Entry = { path: string; sha256: string; size: number; document_id?: string; role?: string; type?: string };

export type ArchiveExpectation = {
  /** Whether the format carries a SHA256SUMS file covering every other entry. */
  sums: boolean;
  /** Entries allowed besides the manifest's files, manifest.json and SHA256SUMS. */
  unlisted?: readonly string[];
  /**
   * The SHA-256 each original source document must have, by document id. When given, the set of
   * originals in the manifest must match it exactly, and so must every hash.
   */
  originals?: ReadonlyMap<string, string>;
  /** Which manifest entries are originals (default: role `original` or type `original`). */
  isOriginal?: (e: Entry) => boolean;
};

const isUnsafe = (p: string) =>
  p === '' || p.startsWith('/') || p.includes('\\') || p.includes('\0') || p.split('/').some((s) => s === '..');

export function verifyArchive(zip: Uint8Array, expect: ArchiveExpectation) {
  const names: string[] = [];
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        names.push(f.name);
        return true;
      },
    });
  } catch {
    throw new ArchiveIntegrityError('unreadable');
  }
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) throw new ArchiveIntegrityError('duplicate_entry', n);
    seen.add(n);
    if (isUnsafe(n)) throw new ArchiveIntegrityError('unsafe_path', n);
  }

  const manifestBytes = entries['manifest.json'];
  if (!manifestBytes) throw new ArchiveIntegrityError('manifest_missing');
  let files: Entry[];
  try {
    const parsed = JSON.parse(new TextDecoder().decode(manifestBytes)) as { files?: unknown };
    if (!Array.isArray(parsed.files)) throw new Error('no files');
    files = parsed.files as Entry[];
  } catch {
    throw new ArchiveIntegrityError('manifest_invalid');
  }

  const allowed = new Set<string>(['manifest.json', ...(expect.unlisted ?? [])]);
  if (expect.sums) allowed.add('SHA256SUMS');
  const listed = new Set<string>();
  for (const f of files) {
    if (typeof f?.path !== 'string' || typeof f.sha256 !== 'string' || typeof f.size !== 'number')
      throw new ArchiveIntegrityError('manifest_invalid');
    if (listed.has(f.path) || allowed.has(f.path)) throw new ArchiveIntegrityError('manifest_invalid', f.path);
    listed.add(f.path);
    const bytes = entries[f.path];
    if (!bytes) throw new ArchiveIntegrityError('file_missing', f.path);
    if (bytes.length !== f.size || sha256Hex(bytes) !== f.sha256)
      throw new ArchiveIntegrityError('file_mismatch', f.path);
  }
  for (const n of names) {
    if (!listed.has(n) && !allowed.has(n)) throw new ArchiveIntegrityError('unexpected_file', n);
  }
  for (const n of allowed) {
    if (n !== 'manifest.json' && !entries[n]) throw new ArchiveIntegrityError('file_missing', n);
  }

  if (expect.sums) {
    const lines = new TextDecoder().decode(entries['SHA256SUMS']).trim().split('\n');
    const covered = new Set<string>();
    for (const line of lines) {
      const [hash, ...rest] = line.split('  ');
      const p = rest.join('  ');
      if (covered.has(p) || !entries[p] || p === 'SHA256SUMS' || sha256Hex(entries[p]) !== hash)
        throw new ArchiveIntegrityError('sums_mismatch', p);
      covered.add(p);
    }
    for (const n of names) {
      if (n !== 'SHA256SUMS' && !covered.has(n)) throw new ArchiveIntegrityError('sums_mismatch', n);
    }
  }

  if (expect.originals) {
    const isOriginal = expect.isOriginal ?? ((e: Entry) => e.role === 'original' || e.type === 'original');
    const found = new Set<string>();
    for (const f of files.filter(isOriginal)) {
      const want = f.document_id ? expect.originals.get(f.document_id) : undefined;
      if (!f.document_id || found.has(f.document_id) || want !== f.sha256)
        throw new ArchiveIntegrityError('original_mismatch', f.path);
      found.add(f.document_id);
    }
    if (found.size !== expect.originals.size) throw new ArchiveIntegrityError('original_mismatch');
  }

  return { files: names.length, manifest: files, manifestSha256: sha256Hex(manifestBytes) };
}
