/**
 * Stage 3.2 / 3.3: golden PDF tests and visual regression tests.
 *
 * Golden: for each fixed fictional snapshot, the page count, contents page numbers, outline,
 * links, fonts, metadata, tag summary and the text of every page are compared with the reviewed
 * expectation in tests/golden/pdf/<fixture>.json.
 * Visual: selected pages (cover, contents, formula table, document index, last page) are rasterised
 * with poppler (pdftoppm, 50 dpi, greyscale) and compared with reviewed PNG baselines in
 * tests/golden/pdf/visual/, with a small tolerance for anti-aliasing.
 *
 * Rendering is not byte-identical between runs (Chromium), so bytes are never compared.
 * To accept an intended change, run `npm run test:pdf:update-golden` and review the diff of the
 * JSON and PNG files before committing. Without that variable a missing golden file fails.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getDocumentProxy } from 'unpdf';
import { renderPif } from '@/lib/pdf/render';
import { SECTIONS } from '@/lib/pdf/template';
import { stage3Fixtures } from '@/tests/fixtures/pif/stage3';
import { inspectPdf } from '@/tests/helpers/pdf-inspect';
import { diffImage, diffRatio, readPgm, readPng, writePng } from '@/tests/helpers/png';

const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const GOLDEN = join(process.cwd(), 'tests', 'golden', 'pdf');
const VISUAL = join(GOLDEN, 'visual');
const VISUAL_DPI = 50;
/** Largest share of pixels allowed to differ (grey-level difference above 48 of 255). */
const VISUAL_TOLERANCE = 0.0025;

const FULL_TEXT = new Set(['GB', 'NI', 'EU', 'multilingual', 'heading-echo', 'sparse']);
const VISUAL_FIXTURES = new Set(['GB', 'multilingual', 'sparse']);
const fixtures = stage3Fixtures().filter((f) => f.name !== 'glyph-coverage');

async function outlineTitles(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    return (((await pdf.getOutline()) ?? []) as { title: string }[]).map((x) => x.title);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function pageTexts(file: string): string[] {
  const out = execFileSync('pdftotext', ['-enc', 'UTF-8', file, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out
    .split('\f')
    .slice(0, -1)
    .map((p) => p.replace(/\s+/g, ' ').trim());
}

function rasterise(file: string, page: number) {
  const pgm = execFileSync(
    'pdftoppm',
    ['-r', String(VISUAL_DPI), '-gray', '-f', String(page), '-l', String(page), file],
    {
      maxBuffer: 64 << 20,
    },
  );
  return readPgm(pgm);
}

function golden(name: string, actual: unknown) {
  const file = join(GOLDEN, `${name}.json`);
  if (UPDATE) writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
  expect(existsSync(file), `missing ${file}: run npm run test:pdf:update-golden and review it`).toBe(true);
  expect(actual).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

describe('golden PDFs and visual regression (Stage 3.2, 3.3)', { timeout: 300_000 }, () => {
  const tmp = join(process.env.PDF_SAMPLE_DIR ?? join(process.cwd(), 'test-results'), 'golden');
  mkdirSync(tmp, { recursive: true });

  it.each(fixtures.map((f) => [f.name, f] as const))('%s matches its golden expectation', async (name, f) => {
    const r = await renderPif(f.snapshot, f.meta, { executablePath });
    const file = join(tmp, `golden-${name}.pdf`);
    writeFileSync(file, r.bytes);
    const facts = await inspectPdf(r.bytes);
    const texts = pageTexts(file);
    const summary = {
      pages: r.pages,
      tocPages: r.tocPages,
      outline: await outlineTitles(r.bytes),
      links: facts.links.map((l) => ({ page: l.page, target: l.target, contents: l.contents })),
      fonts: [...new Set(facts.fonts.map((x) => `${x.name} ${x.subtype}${x.embedded ? ' embedded' : ''}`))].sort(),
      info: {
        Title: facts.info.Title,
        Author: facts.info.Author,
        Subject: facts.info.Subject,
        Creator: facts.info.Creator,
      },
      lang: facts.lang,
      xmp: facts.xmp,
      tags: Object.fromEntries(Object.entries(facts.tags).sort(([a], [b]) => a.localeCompare(b))),
      text: FULL_TEXT.has(name) ? texts : texts.map((t) => t.slice(0, 160)),
    };
    expect(texts.length).toBe(r.pages);
    golden(name, summary);

    if (!VISUAL_FIXTURES.has(name)) return;
    const shots: [string, number][] = [
      ['cover', 1],
      ['contents', 2],
      ['formula', r.tocPages[SECTIONS[3].id]!],
      ['document-index', r.tocPages[SECTIONS[8].id]!],
      ['last', r.pages],
    ];
    const failures: string[] = [];
    for (const [role, page] of shots) {
      const actual = rasterise(file, page);
      const base = join(VISUAL, `${name}-${role}.png`);
      if (UPDATE) writeFileSync(base, writePng(actual));
      expect(existsSync(base), `missing ${base}: run npm run test:pdf:update-golden and review it`).toBe(true);
      const expected = readPng(readFileSync(base));
      const ratio = diffRatio(actual, expected);
      if (ratio > VISUAL_TOLERANCE) {
        writeFileSync(join(tmp, `${name}-${role}.actual.png`), writePng(actual));
        if (expected.width === actual.width && expected.height === actual.height)
          writeFileSync(join(tmp, `${name}-${role}.diff.png`), writePng(diffImage(actual, expected)));
        failures.push(`${role} (page ${page}): ${(ratio * 100).toFixed(2)} % of pixels differ`);
      }
    }
    expect(failures, `visual differences; see ${tmp}`).toEqual([]);
  });
});
