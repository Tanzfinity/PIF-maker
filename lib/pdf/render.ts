/**
 * PDF rendering with headless Chromium (playwright-core). The browser runs with every network
 * request blocked: the page is self-contained (inline CSS, embedded fonts), and a Content Security
 * Policy forbids scripts, so customer text cannot load or run anything.
 *
 * Two passes: the first finds the page on which each section starts (from the PDF outline), the
 * second prints those page numbers on the contents page. The output is then read back (pdf.js via unpdf) and checked before
 * it is stored: page count, cover, every section heading in order, and the PDF header.
 */
import 'server-only';
import { chromium, type Browser } from 'playwright-core';
import { extractText, getDocumentProxy } from 'unpdf';
import type { FinalSnapshot } from '@/lib/pif/snapshot';
import { JobError } from '@/lib/jobs/errors';
import { applyConformance, type ConformanceReport } from './conformance';
import {
  footerTemplate,
  MARKET_NAME,
  pdfTitle,
  renderPifHtml,
  SECTIONS,
  sectionHeading,
  type RenderMeta,
  type SectionId,
} from './template';

export const PDF_MARGIN = { top: '20mm', bottom: '22mm', left: '18mm', right: '18mm' } as const;
export const RENDERER = 'chromium';

export type RenderResult = {
  bytes: Uint8Array;
  pages: number;
  durationMs: number;
  passes: number;
  tocPages: Partial<Record<SectionId, number>>;
  chromiumVersion: string;
  conformance: ConformanceReport;
};

const squash = (s: string) => s.normalize('NFKC').replace(/­/g, '').replace(/\s+/g, '').toLowerCase();

/** Text of each page, whitespace removed (for robust matching across line breaks). */
export async function pdfPageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { enableXfa: false });
  try {
    return (await extractText(pdf, { mergePages: false })).text.map(squash);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/**
 * Page (1-based) on which each section starts, read from the PDF outline (bookmarks) that Chromium
 * builds from the section headings (PDF-L1). Customer text never becomes an outline entry, so text
 * that repeats a heading cannot move a page number.
 */
export async function outlineSectionPages(bytes: Uint8Array): Promise<Partial<Record<SectionId, number>>> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { enableXfa: false });
  try {
    type Item = { title: string; dest: string | unknown[] | null; items?: Item[] };
    const flat = (n: Item[]): Item[] => n.flatMap((x) => [x, ...flat(x.items ?? [])]);
    const items = flat(((await pdf.getOutline()) ?? []) as Item[]);
    const out: Partial<Record<SectionId, number>> = {};
    for (const [i, sec] of SECTIONS.entries()) {
      const needle = squash(sectionHeading(i + 1));
      const item = items.find((x) => squash(x.title) === needle);
      if (!item?.dest) continue;
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      const ref = dest?.[0];
      if (ref && typeof ref === 'object') out[sec.id] = (await pdf.getPageIndex(ref as never)) + 1;
    }
    return out;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function launch(executablePath?: string): Promise<Browser> {
  return chromium.launch({
    executablePath: executablePath || undefined,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
}

async function printOnce(browser: Browser, html: string, footer: string, timeoutMs: number): Promise<Uint8Array> {
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    // Nothing may be fetched: the document is self-contained.
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: footer,
      margin: PDF_MARGIN,
      outline: true,
      tagged: true,
    });
    return new Uint8Array(pdf);
  } finally {
    await context.close();
  }
}

/** Checks the rendered PDF before it is stored. Throws a non-retryable JobError on failure. */
export async function verifyPdf(bytes: Uint8Array, s: FinalSnapshot) {
  const header = new TextDecoder().decode(bytes.slice(0, 5));
  if (header !== '%PDF-') throw new JobError('PDF_INVALID', 'rendered output is not a PDF', false);
  const pages = await pdfPageTexts(bytes);
  if (pages.length < 3) throw new JobError('PDF_INVALID', 'rendered PDF is too short', false);
  if (!pages[0].includes(squash('Product Information File')) || !pages[0].includes(squash(s.product.name ?? ''))) {
    throw new JobError('PDF_INVALID', 'cover page is incomplete', false);
  }
  const found = await outlineSectionPages(bytes);
  // Every section has an outline entry, its heading text is on that page, and pages run in order.
  const missing = SECTIONS.filter(
    (x, i) =>
      !found[x.id] ||
      !pages[found[x.id]! - 1]?.includes(squash(sectionHeading(i + 1))) ||
      (i > 0 && found[x.id]! < (found[SECTIONS[i - 1].id] ?? Infinity)),
  );
  if (missing.length)
    throw new JobError('PDF_INVALID', `sections not found: ${missing.map((x) => x.id).join(',')}`, false);
  return { pages: pages.length, sectionPages: found };
}

export async function renderPif(
  s: FinalSnapshot,
  m: RenderMeta,
  opts: { executablePath?: string; timeoutSeconds?: number } = {},
): Promise<RenderResult> {
  const started = performance.now();
  const timeoutMs = (opts.timeoutSeconds ?? 30) * 1000;
  const footer = footerTemplate(s, m);
  const browser = await launch(opts.executablePath);
  try {
    const first = await printOnce(browser, renderPifHtml(s, m), footer, timeoutMs);
    let tocPages = await outlineSectionPages(first);
    let bytes = await printOnce(browser, renderPifHtml(s, m, { tocPages }), footer, timeoutMs);
    let passes = 2;
    // The contents page uses fixed-width numbers, so pagination does not move; if it ever does,
    // one more pass settles it.
    let pages = await outlineSectionPages(bytes);
    if (SECTIONS.some((x) => pages[x.id] !== tocPages[x.id])) {
      tocPages = pages;
      bytes = await printOnce(browser, renderPifHtml(s, m, { tocPages }), footer, timeoutMs);
      pages = await outlineSectionPages(bytes);
      passes = 3;
    }
    // PDF/A-2b and PDF/UA-1 post-processing, before verification and before any hash is taken.
    const conformed = await applyConformance(bytes, {
      title: pdfTitle(s, m),
      author: s.organisationName,
      subject: `Product Information File, ${MARKET_NAME[s.market]}`,
      createdAt: m.generatedAt,
      lang: 'en-GB',
    });
    bytes = conformed.bytes;
    const check = await verifyPdf(bytes, s);
    if (SECTIONS.some((x) => check.sectionPages[x.id] !== tocPages[x.id]))
      throw new JobError('PDF_INVALID', 'contents page numbers do not match the sections', false);
    return {
      bytes,
      pages: check.pages,
      durationMs: Math.round(performance.now() - started),
      passes,
      tocPages,
      chromiumVersion: browser.version(),
      conformance: conformed.report,
    };
  } finally {
    await browser.close();
  }
}
