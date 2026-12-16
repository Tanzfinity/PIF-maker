import { describe, expect, it } from 'vitest';
import { buildXmp, markUntaggedAsArtifact, tokenizeContent } from '@/lib/pdf/conformance';

const ops = (s: string) => tokenizeContent(s).map((o) => o.op);

describe('content stream tokenizer', () => {
  it('keeps strings, escapes, nested parentheses, hex strings, arrays and dictionaries whole', () => {
    const src = 'BT /F1 12 Tf (a \\) b (nested) c) Tj [(x) -250 <41 42>] TJ ET /P <</MCID 3>> BDC EMC';
    expect(ops(src)).toEqual(['BT', 'Tf', 'Tj', 'TJ', 'ET', 'BDC', 'EMC']);
    const tj = tokenizeContent(src)[2];
    expect(tj.raw).toBe('(a \\) b (nested) c) Tj');
  });
  it('ignores comments and keeps inline images as one operation', () => {
    const src = '% comment Tj\nq BI /W 1 /H 1 ID \x00\xff EI Q';
    expect(ops(src)).toEqual(['q', 'BI…EI', 'Q']);
    expect(tokenizeContent(src)[1].raw).toBe('BI /W 1 /H 1 ID \x00\xff EI');
  });
  it('round-trips every operator byte-for-byte', () => {
    const src = 'q 1 0 0 1 0 0 cm /Span <</MCID 0>> BDC BT (Rose & Oat) Tj ET EMC Q';
    expect(
      tokenizeContent(src)
        .map((o) => o.raw)
        .join(' '),
    ).toBe(src);
  });
});

describe('untagged content becomes artifacts (PDF/UA 7.1)', () => {
  it('wraps untagged drawing and text, leaving tagged content unchanged', () => {
    const src = '0 0 m 10 0 l S /P <</MCID 0>> BDC BT (Tagged) Tj ET EMC BT (Footer) Tj ET';
    const { content, wrapped } = markUntaggedAsArtifact(src);
    expect(wrapped).toBe(2);
    expect(content).toContain('/Artifact BMC\n0 0 m\n10 0 l\nS\nEMC');
    expect(content).toContain('/P <</MCID 0>> BDC\nBT\n(Tagged) Tj\nET\nEMC');
    expect(content).toContain('BT\n/Artifact BMC\n(Footer) Tj\nEMC\nET');
  });
  it('never crosses q/Q or BT/ET boundaries and leaves non-marking runs alone', () => {
    const { content, wrapped } = markUntaggedAsArtifact('q 1 0 0 rg Q q 0 0 10 10 re f Q');
    expect(wrapped).toBe(1);
    expect(content).toBe('q\n1 0 0 rg\nQ\nq\n/Artifact BMC\n0 0 10 10 re\nf\nEMC\nQ\n');
  });
  it('is idempotent: already-marked artifacts are not wrapped again', () => {
    const once = markUntaggedAsArtifact('0 0 m 1 1 l S').content;
    expect(markUntaggedAsArtifact(once)).toEqual({ content: once, wrapped: 0 });
  });
});

describe('XMP identification', () => {
  it('identifies PDF/A-2b and PDF/UA-1 and escapes customer text', () => {
    const xml = buildXmp({
      title: 'Rose <Cream> & “Oat”',
      author: 'A & B Ltd',
      subject: 'Product Information File, Great Britain',
      date: new Date('2026-12-15T14:32:05.000Z'),
      producer: 'PIF Studio',
      creatorTool: 'PIF Studio',
      documentId: 'uuid:00000000-0000-4000-8000-000000000501',
    });
    expect(xml).toContain('<pdfaid:part>2</pdfaid:part>');
    expect(xml).toContain('<pdfaid:conformance>B</pdfaid:conformance>');
    expect(xml).toContain('<pdfuaid:part>1</pdfuaid:part>');
    expect(xml).toContain('Rose &lt;Cream&gt; &amp; “Oat”');
    expect(xml).toContain('2026-12-15T14:32:05Z');
  });
});
