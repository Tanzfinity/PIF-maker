/**
 * Renderer tests with real Chromium (Milestone 5): pagination, long tables, special characters,
 * long names, many documents, missing optional information, all three market profiles, contents
 * page numbers, PDF outline and the time a render takes. Synthetic, fictional data only.
 * Set PDF_SAMPLE_DIR to keep the rendered PDFs for inspection.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getDocumentProxy } from 'unpdf';
import { pdfPageTexts, renderPif } from '@/lib/pdf/render';
import { SECTIONS, sectionHeading } from '@/lib/pdf/template';
import { findStatusAssertions } from '@/lib/regulatory/status';
import { SAMPLE_INGREDIENTS, sampleDocuments, sampleMeta, sampleSnapshot } from '@/tests/fixtures/pif/sample';

const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const squash = (s: string) => s.normalize('NFKC').replace(/­/g, '').replace(/\s+/g, '').toLowerCase();

function keep(name: string, bytes: Uint8Array) {
  const dir = process.env.PDF_SAMPLE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
}

async function outline(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    type Node = { title: string; items?: Node[] };
    const flat = (n: Node[]): string[] => n.flatMap((x) => [x.title, ...flat(x.items ?? [])]);
    return flat(((await pdf.getOutline()) ?? []) as Node[]);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** The PDF text layer as printed lines: text items grouped by page and baseline, left to right. */
async function pdfLines(bytes: Uint8Array): Promise<string[][]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const out: string[][] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const content = await (await pdf.getPage(p)).getTextContent();
      const rows = new Map<number, { x: number; s: string }[]>();
      for (const it of content.items as { str: string; transform: number[] }[]) {
        if (!it.str) continue;
        const y = Math.round(it.transform[5]);
        const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 1) ?? y;
        rows.set(key, [...(rows.get(key) ?? []), { x: it.transform[4], s: it.str }]);
      }
      out.push(
        [...rows.entries()]
          .sort((a, b) => b[0] - a[0])
          .map(([, items]) =>
            items
              .sort((a, b) => a.x - b.x)
              .map((i) => i.s)
              .join(''),
          ),
      );
    }
    return out;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

describe('final PIF PDF rendering', { timeout: 60_000 }, () => {
  it('renders the complete fictional sample with cover, contents page numbers, every section and an outline', async () => {
    const s = sampleSnapshot();
    const r = await renderPif(s, sampleMeta(), { executablePath });
    keep('sample-GB.pdf', r.bytes);
    expect(new TextDecoder().decode(r.bytes.slice(0, 5))).toBe('%PDF-');
    const pages = await pdfPageTexts(r.bytes);
    expect(pages.length).toBe(r.pages);
    expect(r.pages).toBeGreaterThanOrEqual(6);

    // Cover: product, market, version, generation date, Responsible Person, CPSR location.
    expect(pages[0]).toContain(squash('Calendula & Oat Restoring Night Balm'));
    expect(pages[0]).toContain(squash('Great Britain'));
    expect(pages[0]).toContain(squash('2.1 (Minor revision), rendition 1'));
    expect(pages[0]).toContain(squash('15 December 2026'));
    expect(pages[0]).toContain(squash(s.documents[0].packagePath));
    // Contents: each section with the page on which it starts.
    for (const [i, sec] of SECTIONS.entries()) {
      expect(r.tocPages[sec.id], sec.id).toBeGreaterThan(2);
      expect(pages[1]).toContain(squash(`${i + 1}. ${sec.title}${r.tocPages[sec.id]}`));
      expect(pages[r.tocPages[sec.id]! - 1]).toContain(squash(sectionHeading(i + 1)));
    }
    // Footer page numbering on every page.
    pages.forEach((p, i) => expect(p).toContain(squash(`Page ${i + 1} of ${pages.length}`)));
    // The CPSR is referenced (location and fingerprint), never reproduced.
    const all = pages.join('');
    expect(all).toContain(squash(s.documents[0].sha256));
    expect(all).toContain(squash('Original CPSR — supplied as a separate file'));
    // Every ingredient row, with its value exactly as entered.
    for (const ing of SAMPLE_INGREDIENTS) expect(all).toContain(squash(ing.inci));
    expect(all).toContain(squash('4,5 % w/w'));
    expect(all).toContain(squash('<0.001 % w/w'));
    expect(all).toContain(squash('120 ppm'));
    expect(all).toContain(squash('Calendula CO₂ extract'));
    expect(all).toContain(squash('α-Bisabolol'));
    // Tagged PDF with an outline (bookmarks) for navigation.
    const o = await outline(r.bytes);
    expect(o.join('|')).toContain('Product identification and description');
    // D21: one render fits comfortably inside a worker run.
    expect(r.durationMs).toBeLessThan(30_000);
  });

  it('prints customer text literally: markup, quotes, ampersands and percentages are not interpreted', async () => {
    const s = sampleSnapshot({
      product: {
        ...sampleSnapshot().product,
        name: `<script>alert("x")</script> Rosé & "Oat" Balm 100% <b>bold</b>`,
        description: `<img src=x onerror=alert(1)> 'quoted' & “curly” — ≤5 % ≥ 0,1 % ±2 °C µg/kg ™ ® €`,
      },
    });
    const r = await renderPif(s, sampleMeta(), { executablePath });
    const all = (await pdfPageTexts(r.bytes)).join('');
    expect(all).toContain(squash(`<script>alert("x")</script> Rosé & "Oat" Balm 100% <b>bold</b>`));
    // Inter draws ” (U+201D) and ˮ (U+02EE) with one glyph, so the text layer may report either.
    expect(all.replace(/\u02ee/g, '”')).toContain(squash(`'quoted' & “curly” — ≤5 % ≥ 0,1 % ±2 °C µg/kg ™ ® €`));
  });

  it('wraps very long product names and paginates long ingredient lists with repeated table headers', async () => {
    const long = `${'Extraordinarily Long Botanical Restoring Overnight Treatment Balm With Calendula And Oat '.repeat(3)}Supercalifragilisticexpialidociousbalmwithoutanyspacesatalltobreakthelineanywhere`;
    const ingredients = Array.from({ length: 160 }, (_, i) => ({
      ...SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length],
      inci: `${SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length].inci} ${i + 1}`,
    }));
    const s = sampleSnapshot({ product: { ...sampleSnapshot().product, name: long }, ingredients });
    const r = await renderPif(s, sampleMeta(), { executablePath });
    keep('long-ingredients.pdf', r.bytes);
    const pages = await pdfPageTexts(r.bytes);
    expect(pages[0]).toContain(squash(long));
    // Contents page numbers are right even when the cover runs onto a second page.
    const contentsPage = pages.findIndex((p) => p.startsWith(squash('Contents'))) + 1;
    expect(contentsPage).toBeGreaterThan(1);
    for (const [i, sec] of SECTIONS.entries()) {
      const at = r.tocPages[sec.id]!;
      expect(at, sec.id).toBeGreaterThan(contentsPage);
      expect(pages[at - 1].startsWith(squash('Contents'))).toBe(false);
      expect(pages[at - 1], sec.id).toContain(squash(sectionHeading(i + 1)));
      expect(pages[contentsPage - 1]).toContain(squash(`${i + 1}. ${sec.title}${at}`));
    }
    const formulaPages = pages.filter((p) => p.includes(squash('INCI name')) && p.includes(squash('Trade name')));
    expect(formulaPages.length).toBeGreaterThanOrEqual(3); // header row repeated on every page of the table
    for (let i = 1; i <= 160; i++) expect(pages.join('')).toContain(squash(` ${i}`));
  });

  it('lists many supporting documents in the index with their package paths and fingerprints', async () => {
    const docs = sampleDocuments(60);
    const s = sampleSnapshot({ documents: docs });
    const r = await renderPif(s, sampleMeta(), { executablePath });
    const all = (await pdfPageTexts(r.bytes)).join('');
    for (const d of docs) {
      expect(all).toContain(squash(d.packagePath));
      expect(all).toContain(d.sha256);
    }
  });

  it('marks missing optional information as not provided and lists optional documents not supplied', async () => {
    const base = sampleSnapshot();
    const s = sampleSnapshot({
      product: { ...base.product, brand: null, description: null },
      notificationReference: null,
      notification: { ...base.notification!, status: 'none', reference: null, system: null },
      manufacturer: { ...base.manufacturer, gmpStandard: null },
      claims: [],
      claimsText: null,
      documents: base.documents.filter((d) => ['cpsr', 'formula_sheet'].includes(d.kind)),
      completeness: {
        ...base.completeness,
        results: base.completeness.results.map((x) =>
          x.code === 'SAFETY.STABILITY'
            ? { ...x, outcome: 'fail', message: 'Upload stability data if it is held separately from the CPSR.' }
            : x,
        ),
      },
    });
    const r = await renderPif(s, sampleMeta(), { executablePath });
    const all = (await pdfPageTexts(r.bytes)).join('');
    expect(all).toContain(squash('Not provided'));
    expect(all).toContain(squash('Optional information not supplied'));
    expect(all).toContain(squash('Upload stability data if it is held separately from the CPSR.'));
    expect(all).toContain(squash('No document of this type was supplied.'));
  });

  it.each(['GB', 'NI', 'EU'] as const)('renders the %s profile with its own market and legal basis', async (market) => {
    const base = sampleSnapshot({ market });
    // Regression (concentration unit printed twice): the value as typed already ends with "%".
    const typedWithUnit = {
      ...base.ingredients[0],
      inci: 'LINALOOL',
      tradeName: 'Linalool',
      cas: '78-70-6',
      concentration: '<0.03 %',
      unit: '%',
    };
    const s = { ...base, ingredients: [...base.ingredients, typedWithUnit] };
    const r = await renderPif(s, sampleMeta(), { executablePath });
    keep(`sample-${market}.pdf`, r.bytes);
    const pages = await pdfPageTexts(r.bytes);
    const name = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' }[market];
    expect(pages[0]).toContain(squash(name));
    expect(pages.join('')).toContain(squash(s.profile.legalBasis[0]));
    expect(pages.join('')).toContain(squash('Documentation completeness is not professional verification'));
    for (const other of ['Great Britain', 'Northern Ireland', 'European Union'].filter((x) => x !== name)) {
      expect(pages[0]).not.toContain(squash(other));
    }
    // Every concentration shows its unit once; the value as typed is kept.
    const all = pages.join('');
    expect(all).not.toContain('%%');
    expect(all).not.toContain('ppmppm');
    expect(all).toContain(squash('<0.03 %'));
    expect(s.ingredients.at(-1)!.concentration).toBe('<0.03 %');
    // Market-specific notification terminology, whole words in the unsquashed text layer.
    const sys = market === 'GB' ? 'SCPN' : 'CPNP';
    const pdf = await getDocumentProxy(new Uint8Array(r.bytes));
    const { extractText } = await import('unpdf');
    const plain = (await extractText(pdf, { mergePages: true })).text;
    await pdf.loadingTask.destroy();
    expect(plain).toMatch(new RegExp(`${sys} notification reference\\s+${s.notificationReference}`));
    expect(plain).not.toMatch(new RegExp(`\\b${sys === 'SCPN' ? 'CPNP' : 'SCPN'}\\b`, 'i'));
    // Statuses describe eligibility only.
    expect(pages[0]).toContain(squash('Final PIF generated — required blocking documentation supplied.'));
    expect(pages[0]).not.toContain(squash('Final PIF version'));
  });

  it('keeps check identifiers, identifiers and package paths whole on one line where they fit', async () => {
    const s = sampleSnapshot();
    const m = sampleMeta();
    const r = await renderPif(s, m, { executablePath });
    const lines = (await pdfLines(r.bytes)).flat();
    for (const res of s.completeness.results) {
      expect(
        lines.some((l) => l.includes(res.code)),
        res.code,
      ).toBe(true);
    }
    for (const d of s.documents) {
      expect(
        lines.some((l) => l.includes(d.packagePath)),
        d.packagePath,
      ).toBe(true);
    }
    // Section names in the completeness table are not cut either ("manufacturin g").
    for (const sec of new Set(s.completeness.results.map((x) => x.section))) {
      expect(
        lines.some((l) => l.includes(sec)),
        sec,
      ).toBe(true);
    }
    expect(lines.some((l) => l.includes(m.recordId))).toBe(true);
    expect(lines.some((l) => l.includes(m.versionId))).toBe(true);
  });

  it('wraps a path too long for one line only after a separator, and keeps it searchable', async () => {
    const base = sampleSnapshot();
    const longName = 'Stability-and-compatibility_study_for_the_restoring_night_balm_final_report_signed_copy.pdf';
    const doc = {
      ...base.documents[1],
      filename: longName,
      packagePath: `originals/stability/fedcba98-${longName}`,
    };
    const s = sampleSnapshot({ documents: [base.documents[0], doc, ...base.documents.slice(2)] });
    const r = await renderPif(s, sampleMeta(), { executablePath });
    const pages = await pdfPageTexts(r.bytes);
    expect(pages.join('')).toContain(squash(doc.packagePath));
    const lines = (await pdfLines(r.bytes)).flat();
    // Where the path is wrapped, each line ends at a separator, so no word is cut in half.
    const first = lines.find((x) => x.includes('originals/stability/fedcba98-'))!;
    const head = first.slice(first.indexOf('originals/stability/fedcba98-'));
    expect(doc.packagePath.startsWith(head)).toBe(true);
    if (head !== doc.packagePath) expect(head).toMatch(/[/_.-]$/);
  });

  it('contains no sentence asserting that the product or PIF is safe, compliant, approved or certified', async () => {
    const r = await renderPif(sampleSnapshot(), sampleMeta(), { executablePath });
    const pdf = await getDocumentProxy(new Uint8Array(r.bytes));
    const { extractText } = await import('unpdf');
    const text = (await extractText(pdf, { mergePages: true })).text;
    await pdf.loadingTask.destroy();
    expect(findStatusAssertions(text)).toEqual([]);
  });
});
