/** lib/pif/documents.ts: the same answers as app.current_cpsr (tests/integration/db/release-blockers.test.ts). */
import { describe, expect, it } from 'vitest';
import { currentCpsrId, currentDocuments, replacedIds } from '@/lib/pif/documents';
import type { DocumentRow } from '@/lib/pif/records';

const doc = (id: string, day: number, extra: Partial<DocumentRow> = {}) =>
  ({
    id,
    kind: 'cpsr',
    status: 'available',
    storage_bucket: 'documents',
    uploaded_at: `2026-12-0${day}T10:00:00.00000${day}+00:00`,
    supersedes_id: null,
    deletion_requested_at: null,
    ...extra,
  }) as DocumentRow;
const ids = (...docs: DocumentRow[]) => currentDocuments(docs).map((d) => d.id);
const withheld = { status: 'integrity_failed' } as const;
const gone = { deletion_requested_at: '2026-12-09T10:00:00Z' };

describe('the documents a new PIF contains', () => {
  it('of several CPSRs only the newest, in any order', () => {
    expect(ids(doc('a', 1), doc('b', 3), doc('c', 2))).toEqual(['b']);
    expect(currentCpsrId([doc('b', 3), doc('a', 1)])).toBe('b');
    // At the same moment: the same choice as the database (lowest id).
    expect(currentCpsrId([doc('y', 1), doc('x', 1)])).toBe('x');
  });

  it('a withheld CPSR leaves none; the earlier one does not come back', () => {
    expect(ids(doc('a', 1), doc('b', 2, { ...withheld, supersedes_id: 'a' }))).toEqual([]);
    expect(ids(doc('a', 1), doc('b', 2, withheld))).toEqual([]);
    expect(ids(doc('a', 1), doc('b', 2, withheld), doc('c', 3))).toEqual(['c']);
    expect(ids(doc('a', 1), doc('b', 2, { ...withheld, ...gone, supersedes_id: 'a' }))).toEqual(['a']);
  });

  it('an upload that was never in use changes nothing', () => {
    for (const status of ['quarantined', 'rejected', 'integrity_failed'] as const) {
      expect(ids(doc('a', 1), doc('b', 2, { status, storage_bucket: 'quarantine', supersedes_id: 'a' }))).toEqual([
        'a',
      ]);
    }
  });

  it('other documents: all of them, except those that were replaced', () => {
    const gmp = (id: string, day: number, extra: Partial<DocumentRow> = {}) => doc(id, day, { kind: 'gmp', ...extra });
    expect(ids(gmp('a', 1), gmp('b', 2))).toEqual(['a', 'b']);
    expect(ids(gmp('a', 1), gmp('b', 2, { supersedes_id: 'a' }))).toEqual(['b']);
    expect(ids(gmp('a', 1), gmp('b', 2, { ...withheld, supersedes_id: 'a' }))).toEqual([]);
    expect([...replacedIds([gmp('b', 2, { supersedes_id: 'a', ...gone })])]).toEqual([]);
  });
});
