/** The label PDF with real Chromium: one page of the exact size, embedded fonts, everything on it. No database. */
import { PDFDocument } from '@cantoo/pdf-lib';
import { writeFileSync } from 'node:fs';
import { getDocumentProxy } from 'unpdf';
import { describe, expect, it } from 'vitest';
import { LabelTooSmall, labelPdf } from '@/lib/labels/pdf';
import { pdfPageTexts } from '@/lib/pdf/render';
import { FIT } from '@/lib/labels/fit';
import { completeLabel } from '../../fixtures/labels';

const print = async (l = completeLabel, size: Parameters<typeof labelPdf>[1]) => {
  const r = await labelPdf(l, size, {
    finished: true,
    signal: AbortSignal.timeout(30_000),
    browserPath: process.env.PDF_CHROMIUM_PATH,
  });
  if (process.env.LABEL_OUT)
    writeFileSync(`${process.env.LABEL_OUT}/${size.shape}-${size.width}x${size.height}.pdf`, r.bytes);
  return r;
};
const mm = (pt: number) => (pt / 72) * 25.4;

describe('label PDF', { timeout: 60_000 }, () => {
  it.each([
    { shape: 'rectangle', width: 70, height: 50 },
    { shape: 'rectangle', width: 150, height: 40 },
    { shape: 'rectangle', width: 50, height: 90 },
    { shape: 'round', width: 75, height: 75 },
  ] as const)('$shape $width × $height mm: exact size, one page, all text', async (size) => {
    const { bytes, pt } = await print(completeLabel, size);
    expect(pt).toBeGreaterThanOrEqual(FIT.min);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    const page = doc.getPage(0).getSize();
    expect(Math.abs(mm(page.width) - size.width)).toBeLessThan(0.01);
    expect(Math.abs(mm(page.height) - size.height)).toBeLessThan(0.01);
    const [text] = await pdfPageTexts(bytes);
    for (const s of [
      'hedgerow&thyme',
      'calendula',
      'facemoisturiser',
      'directions:smooth',
      'warnings:forexternal',
      'ingredients:aqua,butyrospermumparkiibutter,prunusamygdalusdulcisoil,cetearylalcohol,glycerin,',
      'parfum',
      'linalool,limonene',
      'unit4,examplepark,exampletonex12ab',
      '50ml',
      '12m',
      'batch:',
    ])
      // prettier-ignore
      expect(text).toContain(s);
    expect(text).not.toContain('draft');
  });

  it('keeps all text of a round label inside the circle', async () => {
    const size = { shape: 'round', width: 60, height: 60 } as const;
    const pdf = await getDocumentProxy((await print(completeLabel, size)).bytes);
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const r = (30 / 25.4) * 72;
    for (const i of items as { str: string; transform: number[]; width: number }[]) {
      if (!i.str.trim()) continue;
      const [x, y] = [i.transform[4], i.transform[5]];
      for (const at of [x, x + i.width]) expect(Math.hypot(at - r, y - r), i.str).toBeLessThan(r);
    }
    await pdf.loadingTask.destroy();
  });

  it.each([
    [1250, 80, 44],
    [1500, 70, 35],
    [250, 50, 25],
  ])('%i ml on %i × %i mm: the amount never runs into the text beside it', async (content_value, width, height) => {
    const label = {
      ...completeLabel,
      formula: completeLabel.formula!.slice(0, 2),
      details: { ...completeLabel.details, content_value, allergens: '', warnings: '' },
    };
    const made = await print(label, { shape: 'rectangle', width, height }).catch((e) => e);
    if (made instanceof LabelTooSmall) return;
    const pdf = await getDocumentProxy(made.bytes);
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items as { str: string; transform: number[]; width: number }[];
    const net = text.find((i) => i.str.startsWith(String(content_value)))!;
    const right = text.find((i) => i.str.startsWith('Directions'))!;
    expect(net.transform[4] + net.width).toBeLessThan(right.transform[4]);
    await pdf.loadingTask.destroy();
  });

  it('refuses a label whose text does not fit, instead of cutting it off', async () => {
    await expect(print(completeLabel, { shape: 'rectangle', width: 25, height: 15 })).rejects.toBeInstanceOf(
      LabelTooSmall,
    );
  });

  it('prints Greek and Cyrillic, and DRAFT on an incomplete label', async () => {
    const l = { ...completeLabel, brand: 'Ελιά Жасмин', details: { ...completeLabel.details, safety_checked: false } };
    const [text] = await pdfPageTexts((await print(l, { shape: 'rectangle', width: 71, height: 50 })).bytes);
    expect(text).toContain('ελιά'.normalize('NFKC'));
    expect(text).toContain('жасмин');
    expect(text).toContain('draft');
  });
});
