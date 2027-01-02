/**
 * Milestone 5 unit tests: HTML escaping, PIF template structure and wording, claim categories,
 * document ordering and package paths, export package build and verification. Synthetic data only.
 */
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { esc, h, multiline, raw } from '@/lib/pdf/html';
import { buildPackage, pdfFilename, verifyPackage, type PackageInput } from '@/lib/pdf/package';
import {
  formatBytes,
  formatConcentration,
  MARKET_NAME,
  PIF_FIXED_TEXT,
  renderPifHtml,
  SECTIONS,
  TEMPLATE_VERSION,
} from '@/lib/pdf/template';
import { isValidClaimCategories, parseClaimCategories, serialiseClaimCategories } from '@/lib/pif/claims';
import { DOCUMENT_KIND_ORDER, packagePath, snapshotCpsr, sortDocuments } from '@/lib/pif/snapshot';
import { findStatusAssertions } from '@/lib/regulatory/status';
import { sha256Hex } from '@/lib/storage/inspect';
import { sampleDocuments, sampleMeta, sampleSnapshot } from '@/tests/fixtures/pif/sample';

const text = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    // <wbr> is a zero-width line-break opportunity: it adds no character to the PDF text.
    .replace(/<wbr>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ');

describe('HTML escaping', () => {
  it('escapes every interpolated value and keeps raw fragments', () => {
    expect(esc(`<script>alert("x") & 'y'</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;',
    );
    expect(h`<p>${'<b>'}</p>${raw('<i>ok</i>')}`.toString()).toBe('<p>&lt;b&gt;</p><i>ok</i>');
    expect(esc(null)).toBe('');
    expect(multiline('a\n<b>').toString()).toContain('&lt;b&gt;');
  });

  it('customer text cannot inject markup or scripts into the PIF', () => {
    const s = sampleSnapshot({
      product: { ...sampleSnapshot().product, name: '<img src=x onerror=alert(1)> Balm & “Co”' },
    });
    const html = renderPifHtml(s, sampleMeta());
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; Balm &amp; “Co”');
    expect(html).toMatch(/Content-Security-Policy/);
    expect(html).not.toMatch(/<script/i);
  });
});

describe('PIF template', () => {
  const html = renderPifHtml(sampleSnapshot(), sampleMeta(), { tocPages: { s1: 3 } });
  const t = text(html);

  it('contains the cover, every section and the version and generation information', () => {
    expect(TEMPLATE_VERSION).toBe('pif-template-v1');
    expect(t).toContain(PIF_FIXED_TEXT.coverTitle);
    expect(t).toContain('Calendula & Oat Restoring Night Balm');
    for (const sec of SECTIONS) expect(t).toContain(sec.title);
    expect(t).toContain('2.1');
    expect(t).toContain(PIF_FIXED_TEXT.notVerified);
    expect(t).toContain(PIF_FIXED_TEXT.cpsrReference);
    expect(t).toContain(PIF_FIXED_TEXT.profileDraft);
  });

  it('references the CPSR by package location and SHA-256, without reproducing it', () => {
    const cpsr = snapshotCpsr(sampleSnapshot())!;
    expect(t).toContain(cpsr.packagePath);
    expect(t).toContain(cpsr.sha256);
  });

  it.each(['GB', 'NI', 'EU'] as const)('names the selected market (%s)', (market) => {
    const tm = text(renderPifHtml(sampleSnapshot({ market }), sampleMeta()));
    expect(tm).toContain(MARKET_NAME[market]);
    for (const other of (['GB', 'NI', 'EU'] as const).filter((m) => m !== market)) {
      expect(tm).not.toContain(`Market: ${MARKET_NAME[other]}`);
    }
  });

  it('never asserts safety, compliance, approval or certification', () => {
    for (const v of Object.values(PIF_FIXED_TEXT)) expect(findStatusAssertions(v), v).toEqual([]);
    expect(findStatusAssertions(t)).toEqual([]);
  });

  it('keeps concentrations exactly as entered, with their units', () => {
    expect(formatConcentration('4,5', '% w/w')).toBe('4,5 % w/w');
    expect(formatConcentration('<0.001', '% w/w')).toBe('<0.001 % w/w');
    expect(formatConcentration('120', 'ppm')).toBe('120 ppm');
    expect(formatConcentration(null, null)).toBe('');
    expect(t).toContain('4,5 % w/w');
    expect(formatBytes(1536)).toMatch(/KB/);
  });

  // Regression: "<0.03 %" stored as typed with the unit "%" printed as "<0.03 % %".
  it.each([
    ['<0.03 %', '%', '<0.03 %'],
    ['<0.03', '%', '<0.03 %'],
    ['0.5%', '%', '0.5%'],
    ['0.5', '%', '0.5 %'],
    ['4,5', '%', '4,5 %'],
    ['4 %', '% w/w', '4 % w/w'],
    ['4% w/w', '% w/w', '4% w/w'],
    ['4 % W/W', '% w/w', '4 % W/W'],
    ['120 ppm', 'ppm', '120 ppm'],
    ['120', 'ppm', '120 ppm'],
    ['0.2 %', 'ppm', '0.2 % (ppm)'],
    ['traces', '%', 'traces %'],
    ['<0.03 %', null, '<0.03 %'],
  ])('prints %j with unit %j once as %j, keeping the value as typed', (value, unit, out) => {
    expect(formatConcentration(value, unit)).toBe(out);
    expect(out.startsWith(value.trim())).toBe(true);
  });

  it.each(['GB', 'NI', 'EU'] as const)(
    'never prints a unit twice for any ingredient, with or without the symbol in the value (%s)',
    (market) => {
      const base = sampleSnapshot({ market });
      const extra = [
        { ...base.ingredients[0], inci: 'TEST WITH SYMBOL', concentration: '<0.03 %', unit: '%' },
        { ...base.ingredients[0], inci: 'TEST WITHOUT SYMBOL', concentration: '<0.03', unit: '%' },
      ];
      const snap = { ...base, ingredients: [...base.ingredients, ...extra] };
      const tm = text(renderPifHtml(snap, sampleMeta()));
      expect(tm).not.toMatch(/%\s*%/);
      expect(tm).not.toMatch(/ppm\s*ppm/i);
      for (const i of snap.ingredients) {
        if (i.concentration) expect(tm).toContain(formatConcentration(i.concentration, i.unit));
      }
      expect(tm.match(/<0\.03 %/g)?.length).toBeGreaterThanOrEqual(2);
      // The snapshot (the stored values) is not changed by rendering.
      expect(snap.ingredients.at(-2)!.concentration).toBe('<0.03 %');
      expect(snap.ingredients.at(-1)!.concentration).toBe('<0.03');
    },
  );

  it('separates the PIF reference from the version identifier and explains both', () => {
    const m = sampleMeta();
    const cover = html.slice(html.indexOf('class="cover"'), html.indexOf('class="toc"'));
    expect(text(cover)).toContain(`PIF reference ${m.recordId} ${PIF_FIXED_TEXT.pifReferenceNote}`);
    expect(text(cover)).toContain(`Version identifier ${m.versionId} ${PIF_FIXED_TEXT.versionIdNote}`);
    expect(m.recordId).not.toBe(m.versionId);
  });

  it('describes generation eligibility on the cover and in section 3 without implying verification', () => {
    expect(PIF_FIXED_TEXT.finalStatus).toBe(
      'Final PIF generated — required blocking documentation supplied. This is not a compliance or safety determination.',
    );
    expect(t).toContain(PIF_FIXED_TEXT.finalStatus);
    expect(t).toContain(`Documentation status ${PIF_FIXED_TEXT.documentationStatus}`);
    expect(t).not.toContain('Final PIF version');
    // The detailed disclaimers are kept.
    expect(t).toContain(PIF_FIXED_TEXT.notVerified);
    expect(t).toContain(PIF_FIXED_TEXT.cpsrProfessional);
  });

  it('lets paths and check identifiers break only after separators, never inside words', () => {
    const cpsr = snapshotCpsr(sampleSnapshot())!;
    const wbrPath = cpsr.packagePath.split(/(?<=[/_.-])/).join('<wbr>');
    expect(html).toContain(`<code class="path">${wbrPath.replace(/&/g, '&amp;')}</code>`);
    expect(html).toContain('<code class="id">BUSINESS.<wbr>RESPONSIBLE_<wbr>PERSON</code>');
    expect(html).toMatch(/code\.path, code\.id \{ word-break: normal;/);
    expect(html).not.toMatch(/code, \.hash \{[^}]*break-all/);
    expect(html).toContain('<colgroup><col class="c-check">');
  });
});

describe('document source in the supporting document index', () => {
  it.each([
    ['safety_assessor', 'Safety assessor'],
    ['manufacturer', 'Manufacturer'],
    ['supplier', 'Supplier'],
    ['laboratory', 'Laboratory'],
    ['customer', 'Uploaded by the business'],
    ['other', 'Other'],
  ])('%s is printed in words', (sourceType, words) => {
    const documents = [{ ...sampleDocuments(1)[0], sourceType, sourceName: null }];
    const html = renderPifHtml(sampleSnapshot({ documents }), sampleMeta());
    expect(html).toContain(`<td>${words}</td>`);
    expect(html).not.toContain(`<td>${sourceType}</td>`);
  });
});

describe('claim categories (D33, provisional)', () => {
  it('parses known keys only, in the fixed order, without duplicates', () => {
    expect(parseClaimCategories('natural_organic, moisturising,bogus,moisturising')).toEqual([
      'moisturising',
      'natural_organic',
    ]);
    expect(serialiseClaimCategories(['tested', 'hair'])).toBe('hair,tested');
    expect(isValidClaimCategories('hair,tested')).toBe(true);
    expect(isValidClaimCategories('hair,miracle')).toBe(false);
    expect(isValidClaimCategories('')).toBe(true);
  });
});

describe('document order and package paths', () => {
  it('puts the CPSR first and orders by kind, then upload time', () => {
    const docs = sortDocuments([...sampleDocuments()].reverse());
    expect(docs[0].kind).toBe('cpsr');
    const ranks = docs.map((d) => DOCUMENT_KIND_ORDER.indexOf(d.kind as (typeof DOCUMENT_KIND_ORDER)[number]));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('builds unique, safe, readable package paths', () => {
    const p = packagePath({
      id: 'abcdef12-0000-4000-8000-000000000001',
      kind: 'cpsr',
      original_filename: '../../etc/passwd — CPSR.pdf',
    });
    expect(p.startsWith('originals/cpsr/abcdef12-')).toBe(true);
    // No directory traversal: exactly three segments, none of them '..'.
    expect(p.split('/')).toHaveLength(3);
    expect(p.split('/')).not.toContain('..');
    const paths = sampleDocuments(60).map((d) => d.packagePath);
    expect(new Set(paths).size).toBe(60);
  });
});

describe('export package', () => {
  const s = sampleSnapshot();
  const originals = new Map(s.documents.map((d, i) => [d.id, new TextEncoder().encode(`original ${i} ${d.filename}`)]));
  const pdf = new TextEncoder().encode('%PDF-1.7 fictional');
  const input: PackageInput = {
    snapshot: s,
    version: {
      id: 'v1',
      recordId: 'r1',
      majorNo: 2,
      minorNo: 1,
      contentHash: 'c'.repeat(64),
      materialHash: 'm'.repeat(64),
    },
    pdf: { documentId: 'd1', bytes: pdf, sha256: sha256Hex(pdf), rendition: 1, generatedAt: '2026-12-15T10:00:00Z' },
    originals,
    createdAt: '2026-12-15T10:05:00Z',
  };

  it('contains the PIF, every original byte-for-byte, the index, metadata and a verifiable manifest', () => {
    const pkg = buildPackage(input);
    const files = unzipSync(pkg.zip);
    expect(files[pdfFilename(s, 2, 1)]).toEqual(pdf);
    for (const d of s.documents) expect(files[d.packagePath]).toEqual(originals.get(d.id));
    for (const f of ['document-index.csv', 'metadata.json', 'manifest.json', 'SHA256SUMS', 'README.txt']) {
      expect(files[f], f).toBeDefined();
    }
    expect(pkg.fileCount).toBe(s.documents.length + 6);
    expect(sha256Hex(files['manifest.json'])).toBe(pkg.manifestSha256);
    expect(verifyPackage(pkg.zip).files).toBe(pkg.fileCount);
    const meta = JSON.parse(new TextDecoder().decode(files['metadata.json']));
    expect(meta).toMatchObject({ pif_version: '2.1', market: 'GB', template_version: TEMPLATE_VERSION });
    expect(meta.cpsr.path).toBe(snapshotCpsr(s)!.packagePath);
    const readme = new TextDecoder().decode(files['README.txt']);
    expect(findStatusAssertions(readme)).toEqual([]);
  });

  it('is deterministic for the same input', () => {
    expect(sha256Hex(buildPackage(input).zip)).toBe(sha256Hex(buildPackage(input).zip));
  });

  it('neutralises spreadsheet formulas in the document index', () => {
    const evil = sampleSnapshot({
      documents: s.documents.map((d, i) => (i === 1 ? { ...d, filename: '=HYPERLINK("http://x")' } : d)),
    });
    const files = unzipSync(buildPackage({ ...input, snapshot: evil }).zip);
    const csv = new TextDecoder().decode(files['document-index.csv']);
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
  });

  it('refuses a package with a missing original', () => {
    const missing = new Map(originals);
    missing.delete(s.documents[0].id);
    expect(() => buildPackage({ ...input, originals: missing })).toThrow(/missing/);
  });

  it('detects any changed file', () => {
    const files = unzipSync(buildPackage(input).zip);
    const cpsr = snapshotCpsr(s)!;
    files[cpsr.packagePath] = new TextEncoder().encode('tampered');
    expect(() => verifyPackage(zipSync(files))).toThrow(/file_mismatch/);
  });
});
