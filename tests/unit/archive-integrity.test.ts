/**
 * Archive integrity (Stage 2 follow-up): the checks run on every PIF export package and data export
 * after it is built and before a download link is issued. Each case alters one thing in an otherwise
 * valid archive and expects exactly that failure.
 */
import { describe, expect, it, vi } from 'vitest';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

vi.mock('server-only', () => ({}));

import { expectedPackageHashes, buildPackage, verifyPackage, type PackageInput } from '@/lib/pdf/package';
import { ArchiveIntegrityError, verifyArchive, type ArchiveFailure } from '@/lib/storage/archive';
import { sha256Hex } from '@/lib/storage/inspect';
import { sampleSnapshot } from '@/tests/fixtures/pif/sample';

const base = sampleSnapshot();
const bytesOf = new Map(base.documents.map((d, i) => [d.id, strToU8(`original ${i} ${d.filename}`)]));
// Snapshot hashes that match the bytes, as they do for a real version.
const s = { ...base, documents: base.documents.map((d) => ({ ...d, sha256: sha256Hex(bytesOf.get(d.id)!) })) };
const pdf = strToU8('%PDF-1.7 fictional');
const input: PackageInput = {
  snapshot: s,
  version: {
    id: 'v1',
    recordId: 'r1',
    majorNo: 1,
    minorNo: 0,
    contentHash: 'c'.repeat(64),
    materialHash: 'm'.repeat(64),
  },
  pdf: { documentId: 'pdf1', bytes: pdf, sha256: sha256Hex(pdf), rendition: 1, generatedAt: '2026-12-16T10:00:00Z' },
  originals: bytesOf,
  createdAt: '2026-12-16T10:05:00Z',
};
const expected = expectedPackageHashes(s, { documentId: 'pdf1', sha256: sha256Hex(pdf) });
const good = buildPackage(input).zip;
const entries = () => unzipSync(good) as Record<string, Uint8Array>;
const failure = (fn: () => unknown): ArchiveFailure | 'none' | 'other' => {
  try {
    fn();
    return 'none';
  } catch (err) {
    return err instanceof ArchiveIntegrityError ? err.failure : 'other';
  }
};
const pkgCheck = (zip: Uint8Array) =>
  failure(() =>
    verifyArchive(zip, {
      sums: true,
      originals: expected,
      isOriginal: (e) => e.role === 'original' || e.role === 'pif',
    }),
  );

describe('PIF export package integrity', () => {
  it('accepts the package as built, with the expected document hashes', () => {
    expect(pkgCheck(good)).toBe('none');
    expect(verifyPackage(good, expected).files).toBe(s.documents.length + 6);
  });

  it('rejects a file that is not listed in the manifest', () => {
    const f = entries();
    f['originals/extra.pdf'] = strToU8('smuggled');
    expect(pkgCheck(zipSync(f))).toBe('unexpected_file');
    expect(() => verifyPackage(zipSync(f))).toThrow(/unexpected_file/);
  });

  it('rejects a missing listed file', () => {
    const f = entries();
    delete f[s.documents[0].packagePath];
    expect(pkgCheck(zipSync(f))).toBe('file_missing');
  });

  it('rejects a changed file', () => {
    const f = entries();
    f[s.documents[0].packagePath] = strToU8('tampered');
    expect(pkgCheck(zipSync(f))).toBe('file_mismatch');
  });

  it('rejects a changed original even when the manifest and SHA256SUMS were rewritten to match', () => {
    // An attacker who rewrites the manifest consistently is still caught by the recorded hashes.
    const f = entries();
    const target = s.documents[0].packagePath;
    const forged = strToU8('forged original');
    f[target] = forged;
    const manifest = JSON.parse(new TextDecoder().decode(f['manifest.json']));
    for (const m of manifest.files)
      if (m.path === target) Object.assign(m, { sha256: sha256Hex(forged), size: forged.length });
    f['manifest.json'] = strToU8(JSON.stringify(manifest));
    f['SHA256SUMS'] = strToU8(
      Object.keys(f)
        .filter((n) => n !== 'SHA256SUMS')
        .map((n) => `${sha256Hex(f[n])}  ${n}`)
        .join('\n'),
    );
    const zip = zipSync(f);
    expect(failure(() => verifyArchive(zip, { sums: true }))).toBe('none');
    expect(pkgCheck(zip)).toBe('original_mismatch');
  });

  it('rejects a package whose originals differ from the expected set', () => {
    const fewer = new Map(expected);
    fewer.delete(s.documents[0].id);
    expect(failure(() => verifyPackage(good, fewer))).toBe('other'); // wrapped as a JobError
    expect(() => verifyPackage(good, fewer)).toThrow(/original_mismatch/);
    const more = new Map(expected).set('another-document', 'f'.repeat(64));
    expect(() => verifyPackage(good, more)).toThrow(/original_mismatch/);
  });

  it('rejects an incomplete or wrong SHA256SUMS', () => {
    const f = entries();
    f['SHA256SUMS'] = strToU8(new TextDecoder().decode(f['SHA256SUMS']).split('\n').slice(1).join('\n'));
    expect(pkgCheck(zipSync(f))).toBe('sums_mismatch');
    const g = entries();
    g['SHA256SUMS'] = strToU8(`${'0'.repeat(64)}  README.txt\n`);
    expect(pkgCheck(zipSync(g))).toBe('sums_mismatch');
  });

  it('rejects a missing or malformed manifest', () => {
    const f = entries();
    delete f['manifest.json'];
    expect(pkgCheck(zipSync(f))).toBe('manifest_missing');
    const g = entries();
    g['manifest.json'] = strToU8('{"files": "no"}');
    expect(pkgCheck(zipSync(g))).toBe('manifest_invalid');
  });

  it('rejects unsafe paths and unreadable archives', () => {
    const f = entries() as Zippable;
    f['../escape.txt'] = strToU8('x');
    expect(pkgCheck(zipSync(f))).toBe('unsafe_path');
    expect(pkgCheck(good.slice(0, good.length - 30))).toBe('unreadable');
  });

  it('rejects duplicate entry names', () => {
    // Two central-directory records with the same name: built by concatenating two one-file
    // archives' records is fiddly, so rename one entry in place to an existing name.
    const a = zipSync({ 'a.txt': [strToU8('one'), { level: 0 }], 'b.txt': [strToU8('two'), { level: 0 }] });
    const bytes = new Uint8Array(a);
    const b = strToU8('b.txt');
    const aName = strToU8('a.txt');
    // Replace every occurrence of the name "b.txt" (local header and central directory) with "a.txt".
    for (let i = 0; i + b.length <= bytes.length; i++) {
      if (b.every((c, j) => bytes[i + j] === c)) bytes.set(aName, i);
    }
    expect(failure(() => verifyArchive(bytes, { sums: false }))).toBe('duplicate_entry');
  });
});

describe('data export integrity', () => {
  const doc = strToU8('uploaded original');
  const build = (extra: Record<string, Uint8Array> = {}, manifestFiles?: unknown[]) => {
    const data = strToU8('[]');
    const files: Record<string, Uint8Array> = {
      'data/products.json': data,
      'documents/doc1/file.pdf': doc,
      'README.txt': strToU8('readme'),
      ...extra,
    };
    files['manifest.json'] = strToU8(
      JSON.stringify({
        files: manifestFiles ?? [
          { path: 'data/products.json', sha256: sha256Hex(data), size: data.length, type: 'data' },
          {
            path: 'documents/doc1/file.pdf',
            sha256: sha256Hex(doc),
            size: doc.length,
            type: 'original',
            document_id: 'doc1',
          },
        ],
      }),
    );
    return zipSync(files);
  };
  const check = (zip: Uint8Array, originals?: Map<string, string>) =>
    failure(() => verifyArchive(zip, { sums: false, unlisted: ['README.txt'], originals }));

  it('accepts the layout with README.txt unlisted', () => {
    expect(check(build(), new Map([['doc1', sha256Hex(doc)]]))).toBe('none');
  });

  it('rejects unexpected files and changed originals', () => {
    expect(check(build({ 'documents/doc2/other.pdf': strToU8('x') }))).toBe('unexpected_file');
    expect(check(build(), new Map([['doc1', 'a'.repeat(64)]]))).toBe('original_mismatch');
    expect(check(build(), new Map())).toBe('original_mismatch');
  });
});
