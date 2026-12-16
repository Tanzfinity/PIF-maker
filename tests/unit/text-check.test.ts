/**
 * S3-U4: saved text a PIF cannot print (values from before the D44 input check) is found in every
 * printed field, reported with where to correct it, and never changed.
 */
import { describe, expect, it } from 'vitest';
import { documentIssues, snapshotTextIssues, stepFieldIssues } from '@/lib/pif/text-check';
import { multilingualSnapshot } from '../fixtures/pif/stage3';

const ctx = {
  recordId: '00000000-0000-4000-8000-000000000001',
  productId: '00000000-0000-4000-8000-000000000002',
  formulationId: '00000000-0000-4000-8000-000000000003',
};
const HAN = '字';

describe('S3-U4 legacy unsupported text', () => {
  it('finds nothing in accepted Latin, Greek and Cyrillic text', () => {
    expect(snapshotTextIssues(multilingualSnapshot(), ctx)).toEqual([]);
  });

  it('reports each printed field with its place, and leaves the snapshot unchanged', () => {
    const s = multilingualSnapshot();
    s.organisationName = `Acme ${HAN}`;
    s.product.description = `Cream ${HAN}`;
    s.manufacturer.gmpStatement = `GMP ${HAN}`;
    s.responsiblePerson.address = `Street ${HAN}`;
    s.ingredients[0] = { ...s.ingredients[0], inci: `AQUA ${HAN}` };
    s.claimsText = `Claim ${HAN}`;
    const before = JSON.stringify(s);
    const issues = snapshotTextIssues(s, ctx);
    expect(JSON.stringify(s)).toBe(before);
    const by = Object.fromEntries(issues.map((i) => [i.label, i]));
    expect(Object.keys(by).sort()).toEqual(
      [
        'Business name',
        'Product description',
        'Statement on Good Manufacturing Practice',
        'Responsible Person address',
        'Ingredient 1, INCI name',
        'Product claims',
      ].sort(),
    );
    expect(by['Product description']).toMatchObject({
      step: 1,
      field: 'description',
      href: `/dashboard/pifs/${ctx.recordId}/1`,
    });
    expect(by['Statement on Good Manufacturing Practice']).toMatchObject({ step: 4, field: 'gmp_statement' });
    expect(by['Product claims']).toMatchObject({ step: 6, field: 'claims' });
    expect(by['Business name'].href).toBe('/dashboard/business');
    expect(by['Responsible Person address'].href).toBe('/dashboard/business');
    expect(by['Ingredient 1, INCI name'].href).toBe(
      `/dashboard/products/${ctx.productId}/formulations/${ctx.formulationId}`,
    );
    for (const i of issues) {
      expect(i.message).toContain('U+5B57');
      expect(i.message).toContain('before generating the final PIF');
      expect(i.message).not.toContain('Nothing was saved');
    }
    expect(stepFieldIssues(issues, 1)).toEqual({ description: by['Product description'].message });
    expect(stepFieldIssues(issues, 2)).toEqual({});
  });

  it('reports document source details and the assessor name per document, without refusing file names', () => {
    const s = multilingualSnapshot();
    const d = s.documents[0];
    s.documents[0] = { ...d, filename: `${HAN}‮report.pdf`, sourceName: `Lab ${HAN}` };
    const issues = snapshotTextIssues(s, ctx);
    expect(issues).toHaveLength(1);
    expect(issues[0].documentId).toBe(d.id);
    // The file name is only shown, with unprintable and bidirectional characters as their code.
    expect(issues[0].label).toBe('Source name of [U+5B57][U+202E]report.pdf');
    expect(issues[0].message).toContain('Correct source details');
    expect(documentIssues(issues)).toEqual({ [d.id]: [issues[0].message] });
  });

  it('points a CPSR assessor name to a new upload and declaration, not an edit of the recorded one', () => {
    const s = multilingualSnapshot();
    const n = s.documents.findIndex((x) => x.cpsr);
    expect(n).toBeGreaterThanOrEqual(0);
    s.documents[n] = { ...s.documents[n], cpsr: { ...s.documents[n].cpsr!, assessorName: `Dr ${HAN}` } };
    const [issue] = snapshotTextIssues(s, ctx);
    expect(issue.label).toMatch(/^Safety assessor name for /);
    expect(issue.message).toContain('A recorded CPSR declaration is not changed');
  });
});
