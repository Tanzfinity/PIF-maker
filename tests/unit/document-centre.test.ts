import { describe, expect, it } from 'vitest';
import { createT } from '@/lib/i18n/translate';
import {
  containsPattern,
  documentsHref,
  managedAt,
  parseDocumentFilters,
  statusDetail,
  statusKey,
} from '@/lib/pif/document-centre';

const t = createT('en', {});
const ID = '0b6c6d2e-0000-4000-8000-000000000000';
const pif = { id: ID, market: 'GB' as const, products: { name: 'Oat Cream' } };

describe('document centre', () => {
  it('reads known filters and ignores everything else', () => {
    expect(parseDocumentFilters({ type: 'cpsr', status: 'withheld', product: ID, q: ' oat ', page: '3' })).toEqual({
      kind: 'cpsr',
      status: 'withheld',
      product: ID,
      q: 'oat',
      page: 3,
    });
    expect(
      parseDocumentFilters({ type: 'constructor', status: 'toString', product: '1,or(id.neq.0)', q: ' ', page: '-1' }),
    ).toEqual({ kind: undefined, status: undefined, product: undefined, q: undefined, page: 1 });
    expect(parseDocumentFilters({ type: ['gmp', 'cpsr'], page: '1.5' })).toMatchObject({ kind: 'gmp', page: 1 });
  });

  it('keeps the filters in the page links', () => {
    const f = parseDocumentFilters({ type: 'gmp', q: 'a&b', page: '2' });
    const href = documentsHref(f);
    expect(parseDocumentFilters(Object.fromEntries(new URL(href, 'http://x').searchParams))).toEqual(f);
    expect(documentsHref({ page: 1 })).toBe('/dashboard/documents');
  });

  it('searches for the typed text, not for a pattern', () => {
    expect(containsPattern('100%_a\\b')).toBe('%100\\%\\_a\\\\b%');
    expect(containsPattern('a*b')).toBe('%a_b%');
  });

  it('links each type to the page where it is managed', () => {
    const at = (kind: string) => managedAt({ kind, pif_records: pif });
    expect(at('formula_sheet')).toBe(`/dashboard/pifs/${ID}/3`);
    expect(at('gmp')).toBe(`/dashboard/pifs/${ID}/4`);
    expect(at('cpsr')).toBe(`/dashboard/pifs/${ID}/5`);
    expect(at('claims_evidence')).toBe(`/dashboard/pifs/${ID}/6`);
    expect(at('generated_pif')).toBe(`/dashboard/pifs/${ID}/versions`);
    expect(at('sds')).toBe(`/dashboard/pifs/${ID}/7`);
    expect(managedAt({ kind: 'other', pif_records: null })).toBeNull();
  });

  it('explains a status without showing an unknown scan code', () => {
    expect(statusKey('integrity_failed')).toBe('withheld');
    expect(statusDetail({ status: 'quarantined', reason: null, verdict: null }, t)).toBeNull();
    expect(statusDetail({ status: 'quarantined', reason: 'no_scanner', verdict: 'unavailable' }, t)).toMatch(/^Held/);
    expect(statusDetail({ status: 'rejected', reason: 'malware', verdict: 'rejected' }, t)).toMatch(/security check/);
    expect(statusDetail({ status: 'rejected', reason: 'unscannable', verdict: 'rejected' }, t)).toMatch(/password/);
    expect(statusDetail({ status: 'rejected', reason: 'internal_code', verdict: 'rejected' }, t)).toBeNull();
  });
});
