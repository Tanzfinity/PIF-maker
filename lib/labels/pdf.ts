/**
 * The print-ready label: one page of exactly the label's size. Same browser, same turn-taking and same rules as the
 * PIF renderer (no network, no scripts of the page), but no job, no credit and nothing stored.
 */
import 'server-only';
import { PDFDocument } from '@cantoo/pdf-lib';
import { chromiumPath, oneAtATime } from '@/lib/pdf/browser';
import { closeBrowser, launch, pdfPageTexts } from '@/lib/pdf/render';
import { fontFace } from '@/lib/pdf/template';
import { untilDeadline } from '@/lib/jobs/deadline';
import { esc } from '@/lib/pdf/html';
import { FIT, fitLabel } from './fit';
import type { LabelInput } from './label';
import { renderLabel, type LabelSize } from './template';

export class LabelTooSmall extends Error {}

let fonts: string | undefined;

export function labelPdf(
  l: LabelInput,
  size: LabelSize,
  opts: { finished: boolean; signal: AbortSignal; browserPath?: string },
) {
  return oneAtATime(async () => {
    const launching = launch(await chromiumPath(opts.browserPath), 30_000);
    // A browser that finishes starting after the request was given up is closed, never left running.
    launching.then((b) => (opts.signal.aborted ? closeBrowser(b) : undefined)).catch(() => {});
    const browser = await untilDeadline(launching, opts.signal);
    const stop = () => void closeBrowser(browser);
    opts.signal.addEventListener('abort', stop, { once: true });
    try {
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await page.route('**/*', (r) => r.abort());
      fonts ??= fontFace([
        ['Inter-Regular.woff2', 400],
        ['Inter-SemiBold.woff2', 600],
        ['Inter-Bold.woff2', 700],
      ]);
      await page.setContent(
        `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">` +
          `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">` +
          `<title>${esc(l.productName)}</title><style>${fonts}@page{margin:0}html,body{margin:0;padding:0}</style></head>` +
          `<body>${renderLabel(l, size, opts.finished)}</body></html>`,
        { waitUntil: 'load' },
      );
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const text = `(${fitLabel.toString()})(document.querySelector('.lb'), ${FIT.max}, ${FIT.min})`;
      const pt = (await page.evaluate(text)) as number | null;
      if (pt === null) throw new LabelTooSmall();
      const printed = new Uint8Array(
        await untilDeadline(
          page.pdf({
            // One millimetre larger, then cut: the browser rounds the page size by up to 0.4 mm.
            width: `${size.width + 1}mm`,
            height: `${size.height + 1}mm`,
            printBackground: true,
            tagged: true,
            pageRanges: '1',
          }),
          opts.signal,
        ),
      );
      const doc = await PDFDocument.load(printed);
      const sheet = doc.getPage(0);
      const [w, h] = [size.width, size.height].map((mm) => (mm / 25.4) * 72);
      const box = [0, sheet.getHeight() - h, w, h] as const;
      sheet.setMediaBox(...box);
      sheet.setCropBox(...box);
      sheet.setTrimBox(...box);
      const bytes = await doc.save();
      if ((await pdfPageTexts(bytes)).length !== 1) throw new Error('the label is not one page');
      return { bytes, pt };
    } finally {
      opts.signal.removeEventListener('abort', stop);
      await closeBrowser(browser);
    }
  }, opts.signal);
}
