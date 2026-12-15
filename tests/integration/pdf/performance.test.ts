/**
 * D21 execution-time evidence (Milestone 5). Each render, including Chromium start-up and both
 * passes, must fit easily inside the 45-second job lease and the 50-second worker budget. The
 * limit asserted here (20 s) leaves more than half of the lease free on a slower machine.
 * Set PDF_SAMPLE_DIR to write performance.json next to the sample outputs.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPackage } from '@/lib/pdf/package';
import { renderPif } from '@/lib/pdf/render';
import { sha256Hex } from '@/lib/storage/inspect';
import { SAMPLE_INGREDIENTS, sampleDocuments, sampleMeta, sampleSnapshot } from '@/tests/fixtures/pif/sample';

const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const LIMIT_MS = 20_000;
const results: Record<string, unknown>[] = [];

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    ...SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length],
    inci: `${SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length].inci} ${i + 1}`,
  }));

const CASES = [
  ['typical (18 ingredients, 10 documents)', () => sampleSnapshot()],
  ['long formula (160 ingredients)', () => sampleSnapshot({ ingredients: many(160) })],
  ['many documents (60)', () => sampleSnapshot({ documents: sampleDocuments(60) })],
  [
    'large (300 ingredients, 120 documents)',
    () => sampleSnapshot({ ingredients: many(300), documents: sampleDocuments(120) }),
  ],
] as const;

describe('render and package time (D21)', { timeout: 120_000 }, () => {
  it.each(CASES)('%s renders well inside the job lease', async (name, make) => {
    const s = make();
    const started = performance.now();
    const r = await renderPif(s, sampleMeta(), { executablePath });
    const wall = Math.round(performance.now() - started);
    results.push({
      case: name,
      pages: r.pages,
      passes: r.passes,
      render_ms: r.durationMs,
      wall_ms: wall,
      bytes: r.bytes.length,
    });
    expect(wall).toBeLessThan(LIMIT_MS);
  });

  it('a 40 MB package of originals builds and hashes in well under the lease', async () => {
    const s = sampleSnapshot({ documents: sampleDocuments(40) });
    const originals = new Map(s.documents.map((d) => [d.id, new Uint8Array(1024 * 1024).fill(d.id.charCodeAt(30))]));
    const pdf = new Uint8Array(500_000);
    const started = performance.now();
    const pkg = buildPackage({
      snapshot: s,
      version: {
        id: 'v',
        recordId: 'r',
        majorNo: 1,
        minorNo: 0,
        contentHash: 'c'.repeat(64),
        materialHash: 'm'.repeat(64),
      },
      pdf: { documentId: 'd', bytes: pdf, sha256: sha256Hex(pdf), rendition: 1, generatedAt: null },
      originals,
      createdAt: '2026-12-15T00:00:00Z',
    });
    const wall = Math.round(performance.now() - started);
    results.push({ case: 'package 40 × 1 MiB originals', files: pkg.fileCount, wall_ms: wall, bytes: pkg.zip.length });
    expect(wall).toBeLessThan(LIMIT_MS);
  });

  it('writes the results', () => {
    const dir = process.env.PDF_SAMPLE_DIR;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'performance.json'),
        JSON.stringify({ cpus: cpus().length, node: process.version, limit_ms: LIMIT_MS, results }, null, 2),
      );
    }
    expect(results.length).toBe(CASES.length + 1);
  });
});
