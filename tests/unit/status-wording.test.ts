/**
 * Acceptance criterion 4: status wording never asserts safety or compliance. The detector is the
 * deterministic stage of the language controls (docs/compliance/regulatory-risks.md §4, control 3a).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CPSR_DETAIL,
  findStatusAssertions,
  PLATFORM_DISCLAIMER,
  PREVIEW_WATERMARK,
  recordStatuses,
  STATUS_TEXT,
  SUPPLIED_EXPLANATION,
} from '@/lib/regulatory/status';
import { DOCUMENT_MESSAGES } from '@/lib/documents/errors';
import { AUTOSAVE_TEXT } from '@/lib/pif/autosave';

describe('assertion detector', () => {
  it.each([
    'Your product is safe.',
    'This PIF is compliant with EU law.',
    'The formula has been approved.',
    'Your documentation is certified.',
    'Everything checks out.',
    'It is ready for market.',
    'Your product meets all requirements.',
  ])('flags platform assertions: %s', (s) => expect(findStatusAssertions(s)).toEqual([s]));

  it.each([
    'The Regulation requires a cosmetic product to be safe for human health.',
    'This does not mean the product is safe or compliant.',
    'PIF Studio never decides whether your product is safe.',
    'Check whether your product is compliant with the advice of a professional.',
    'All required documentation supplied — not a compliance or safety determination',
    'The CPSR must be signed by a qualified safety assessor.',
    'Upload the evidence for your claims.',
  ])('allows explanations, negations and conditionals: %s', (s) => expect(findStatusAssertions(s)).toEqual([]));
});

describe('platform wording', () => {
  it('fixed status, CPSR, disclaimer, watermark and error texts contain no assertion', () => {
    const texts = [
      ...Object.values(STATUS_TEXT).map((s) => s.label),
      ...Object.values(CPSR_DETAIL),
      SUPPLIED_EXPLANATION,
      PLATFORM_DISCLAIMER,
      PREVIEW_WATERMARK,
      ...Object.values(DOCUMENT_MESSAGES),
      ...Object.values(AUTOSAVE_TEXT),
    ];
    for (const t of texts) expect(findStatusAssertions(t), t).toEqual([]);
  });

  it('the draft rule guidance seeded in the database contains no assertion', () => {
    const sql = readFileSync('supabase/migrations/20261215001000_records_concurrency_audit.sql', 'utf8');
    const guidance = [...sql.matchAll(/'(?:\{[^']*\})',\s*'((?:[^']|'')+)'\)/g)].map((m) => m[1].replace(/''/g, "'"));
    expect(guidance.length).toBe(18);
    for (const g of guidance) expect(findStatusAssertions(g), g).toEqual([]);
  });

  // Human-written page text is governed by editorial review; the detector only REPORTS candidates
  // here, as a warning, so legitimate explanations are never blocked
  // (docs/compliance/regulatory-risks.md §4, control 4).
  it('reports (without failing) any page or component text the detector flags', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f)) files.push(p);
      }
    };
    ['app', 'components'].forEach(walk);
    const flagged: string[] = [];
    for (const f of files) {
      // Text nodes and string literals, roughly: strip tags and code punctuation.
      const text = readFileSync(f, 'utf8')
        .replace(/<[^>]+>/g, '\n')
        .replace(/[{}`]/g, '\n');
      for (const hit of findStatusAssertions(text)) flagged.push(`${f}: ${hit}`);
    }
    if (flagged.length) console.warn(`Wording review candidates:\n${flagged.join('\n')}`);
    expect(files.length).toBeGreaterThan(10);
  });

  it('a missing or undeclared CPSR always shows the CPSR banner, and supplied is never shown alone as a verdict', () => {
    const labels = (
      cpsr: 'missing' | 'uploaded_pending_declaration' | 'uploaded_declared_signed',
      doc: 'incomplete' | 'documentation_supplied',
    ) =>
      recordStatuses({ lifecycle_status: 'draft', documentation_status: doc, cpsr_status: cpsr }).map((s) => s.label);
    expect(labels('missing', 'incomplete')).toEqual([
      'Draft — not generated',
      'Incomplete PIF — required documentation missing',
      'Professional CPSR assessment missing',
    ]);
    expect(labels('uploaded_pending_declaration', 'incomplete')).toContain('Professional CPSR assessment missing');
    expect(labels('uploaded_declared_signed', 'documentation_supplied')).toEqual([
      'Draft — not generated',
      'All required documentation supplied — not a compliance or safety determination',
    ]);
  });
});
