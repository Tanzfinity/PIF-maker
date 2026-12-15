/**
 * PDF rendering with headless Chromium (playwright-core). The browser runs with every network
 * request blocked: the page is self-contained (inline CSS, embedded fonts), and a Content Security
 * Policy forbids scripts, so customer text cannot load or run anything.
 *
 * Two passes: the first finds the page on which each section starts, the second prints those page
 * numbers on the contents page. The output is then read back (pdf.js via unpdf) and checked before
 * it is stored: page count, cover, every section heading in order, and the PDF header.
 */
import 'server-only';
import { chromium, type Browser } from 'playwright-core';
import { extractText, getDocumentProxy } from 'unpdf';
import type { FinalSnapshot } from '@/lib/pif/snapshot';
import { JobError } from '@/lib/jobs/errors';
import { footerTemplate, renderPifHtml, SECTIONS, sectionHeading, type RenderMeta, type SectionId } from './template';

export const PDF_MARGIN = { top: '20mm', bottom: '22mm', left: '18mm', right: '18mm' } as const;
export const RENDERER = 'chromium';

export type RenderResult = {
  bytes: Uint8Array;
  pages: number;
  durationMs: number;
  passes: number;
  tocPages: Partial<Record<SectionId, number>>;
  chromiumVersion: string;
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

/** Page (1-based) on which each section starts, searching in order after the contents page. */
export function findSectionPages(pages: string[]): Partial<Record<SectionId, number>> {
  const out: Partial<Record<SectionId, number>> = {};
  // Search after the contents page, which lists every heading. It is page 2 unless a very long
  // product name pushes the cover onto a second page.
  const contents = pages.findIndex((t, i) => i > 0 && t.startsWith(squash('Contents')));
  let from = contents > 0 ? contents + 1 : 2;
  SECTIONS.forEach((sec, i) => {
    const needle = squash(sectionHeading(i + 1));
    for (let p = from; p < pages.length; p++) {
      if (pages[p].includes(needle)) {
        out[sec.id] = p + 1;
        from = p;
        return;
      }
    }
  });
  return out;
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
  const found = findSectionPages(pages);
  const missing = SECTIONS.filter((x) => !found[x.id]);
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
    let tocPages = findSectionPages(await pdfPageTexts(first));
    let bytes = await printOnce(browser, renderPifHtml(s, m, { tocPages }), footer, timeoutMs);
    let passes = 2;
    // The contents page uses fixed-width numbers, so pagination does not move; if it ever does,
    // one more pass settles it.
    let check = await verifyPdf(bytes, s);
    if (SECTIONS.some((x) => check.sectionPages[x.id] !== tocPages[x.id])) {
      tocPages = check.sectionPages;
      bytes = await printOnce(browser, renderPifHtml(s, m, { tocPages }), footer, timeoutMs);
      check = await verifyPdf(bytes, s);
      passes = 3;
    }
    return {
      bytes,
      pages: check.pages,
      durationMs: Math.round(performance.now() - started),
      passes,
      tocPages,
      chromiumVersion: browser.version(),
    };
  } finally {
    await browser.close();
  }
}
