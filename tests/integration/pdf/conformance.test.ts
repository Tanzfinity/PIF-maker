/**
 * Stage 3 (D43, D44): every fixture is validated by veraPDF against PDF/UA-1 and PDF/A-2b,
 * each standard in its own run, and the post-processed file is checked for metadata,
 * embedded fonts, tag structure, reading-order artifacts, language, links and navigation.
 * In CI the validator must be present: the test fails rather than skips without it.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { outlineSectionPages, pdfPageTexts, renderPif, type RenderResult } from '@/lib/pdf/render';
import { pdfTitle, SECTIONS, sectionHeading } from '@/lib/pdf/template';
import { CONFORMANCE_VERSION } from '@/lib/pdf/conformance';
import { stage3Fixtures, allAcceptedVisible, type Stage3Fixture } from '@/tests/fixtures/pif/stage3';
import { inspectPdf, type PdfFacts } from '@/tests/helpers/pdf-inspect';
import { verapdf, verapdfAvailable, type VeraResult } from '@/tests/helpers/verapdf';

const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const available = verapdfAvailable();
if (!available && process.env.CI) throw new Error('veraPDF is required in CI (VERAPDF_CMD or the verapdf/cli image)');

type Rendered = Stage3Fixture & { r: RenderResult; file: string; facts: PdfFacts };
const rendered: Rendered[] = [];
const results: Record<'ua1' | '2b', Map<string, VeraResult>> = { ua1: new Map(), '2b': new Map() };

beforeAll(async () => {
  const parent = process.env.PDF_SAMPLE_DIR ?? tmpdir();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'pif-conformance-'));
  chmodSync(dir, 0o755); // the veraPDF container reads it as a non-root user
  for (const f of stage3Fixtures()) {
    const r = await renderPif(f.snapshot, f.meta, { executablePath });
    const file = join(dir, `conformance-${f.name}.pdf`);
    writeFileSync(file, r.bytes, { mode: 0o644 });
    rendered.push({ ...f, r, file, facts: await inspectPdf(r.bytes) });
  }
  if (available) {
    results.ua1 = verapdf(
      rendered.map((x) => x.file),
      'ua1',
    );
    results['2b'] = verapdf(
      rendered.map((x) => x.file),
      '2b',
    );
  }
}, 600_000);

const names = stage3Fixtures().map((f) => f.name);

describe.skipIf(!available)('veraPDF validation (D43)', () => {
  it.each(names)('%s conforms to PDF/UA-1', (name) => {
    const v = results.ua1.get(`conformance-${name}.pdf`);
    expect(v, 'veraPDF returned no report').toBeDefined();
    expect(v!.failed, JSON.stringify(v!.failed)).toEqual([]);
    expect(v!.compliant).toBe(true);
  });
  it.each(names)('%s conforms to PDF/A-2b', (name) => {
    const v = results['2b'].get(`conformance-${name}.pdf`);
    expect(v, 'veraPDF returned no report').toBeDefined();
    expect(v!.failed, JSON.stringify(v!.failed)).toEqual([]);
    expect(v!.compliant).toBe(true);
  });
});

describe('post-processed PDF structure (D43)', { timeout: 120_000 }, () => {
  const get = (name: string) => rendered.find((x) => x.name === name)!;

  it.each(names)('%s: metadata, language and identification match the document', (name) => {
    const { facts, snapshot, meta, r } = get(name);
    const title = pdfTitle(snapshot, meta);
    expect(facts.info.Title).toBe(title);
    expect(facts.xmp.title?.replace(/&amp;/g, '&').replace(/&lt;/g, '<')).toBe(title);
    expect(facts.info.Author).toBe(snapshot.organisationName);
    expect(facts.info.Creator).toBe('PIF Studio');
    expect(facts.info.Producer).toContain(CONFORMANCE_VERSION);
    expect(facts.lang).toBe('en-GB');
    expect(facts.displayDocTitle).toBe(true);
    expect(facts.marked).toBe(true);
    expect(facts.xmp).toMatchObject({ pdfaPart: '2', pdfaConformance: 'B', pdfuaPart: '1' });
    expect(facts.outputIntents).toBe(1);
    expect(facts.trailerId).toBe(true);
    expect(r.conformance.version).toBe(CONFORMANCE_VERSION);
  });

  it.each(names)('%s: only embedded Inter fonts, no Type 3 or system fonts', (name) => {
    const { facts } = get(name);
    expect(facts.fonts.length).toBeGreaterThan(0);
    for (const f of facts.fonts) {
      expect(f.subtype, f.name).not.toBe('Type3');
      expect(f.embedded, f.name).toBe(true);
      expect(f.name, f.name).toMatch(/^Inter-/);
    }
  });

  it.each(names)('%s: tagged headings, tables and lists; list items hold only Lbl/LBody', (name) => {
    const { facts } = get(name);
    expect(facts.tags.H1).toBeGreaterThanOrEqual(1);
    expect(facts.tags.H2).toBeGreaterThanOrEqual(SECTIONS.length);
    expect(facts.tags.Table).toBeGreaterThanOrEqual(1);
    expect(facts.tags.TH).toBeGreaterThan(0);
    expect(facts.tags.L).toBeGreaterThanOrEqual(1);
    expect(facts.tags.LBody).toBe(facts.tags.LI);
    expect(facts.listItemViolations).toBe(0);
    expect(facts.tags.Link).toBe(SECTIONS.length);
  });

  it.each(names)('%s: contents links and outline point at the printed section pages', async (name) => {
    const { facts, r, snapshot } = get(name);
    const outline = await outlineSectionPages(r.bytes);
    expect(outline).toEqual(r.tocPages);
    const pages = await pdfPageTexts(r.bytes);
    expect(facts.links.length).toBe(SECTIONS.length);
    for (const [i, sec] of SECTIONS.entries()) {
      const link = facts.links[i];
      expect(link.target, sec.id).toBe(r.tocPages[sec.id]);
      expect(link.contents).toBe(`Go to page ${r.tocPages[sec.id]}`);
      expect(link.structParent).toBe(true);
      const page = pages[r.tocPages[sec.id]! - 1];
      expect(page.replace(/\s/g, '')).toContain(
        sectionHeading(i + 1)
          .replace(/\s/g, '')
          .toLowerCase(),
      );
    }
    expect(facts.tabsS.every(Boolean)).toBe(true);
    expect(snapshot).toBeDefined();
  });

  it('maps every accepted character to its own Unicode value in the text layer (glyph coverage, D44)', () => {
    // poppler's pdftotext reads the ToUnicode maps as written (pdf.js normalises some characters).
    const all = execFileSync('pdftotext', ['-enc', 'UTF-8', get('glyph-coverage').file, '-'], { encoding: 'utf8' });
    const want = new Set(Array.from(allAcceptedVisible()).filter((c) => !/\p{M}/u.test(c)));
    const got = new Set(Array.from(all));
    const missing = [...want].filter((c) => !got.has(c));
    expect(missing, missing.slice(0, 40).join(' ')).toEqual([]);
    // Combining marks survive as marks after their base letter.
    for (const m of ['\u0301', '\u0308', '\u0327']) expect(all).toContain(`o${m}`);
  });

  it('keeps Greek, Cyrillic, Polish, combining marks and scientific notation intact', async () => {
    const { r } = get('multilingual');
    const all = (await pdfPageTexts(r.bytes)).join('');
    for (const s of ['Ελαιόλαδο', 'Zażółćgęśląjaźń', 'Нощенкрем', '10⁻³', 'H₂O', '±2°C', 'µg/kg', 'Козметика'])
      expect(all.normalize('NFKC'), s).toContain(s.normalize('NFKC').replace(/\s/g, '').toLowerCase());
  });

  it('customer text that repeats a heading does not move the contents page numbers (PDF-L1)', async () => {
    const echo = get('heading-echo');
    const gb = get('GB');
    for (const sec of SECTIONS) expect(echo.r.tocPages[sec.id]).toBeGreaterThan(1);
    expect(await outlineSectionPages(echo.r.bytes)).toEqual(echo.r.tocPages);
    expect(Object.keys(echo.r.tocPages)).toEqual(Object.keys(gb.r.tocPages));
  });
});
