/**
 * Regulatory wording control on AI-written text, measured on the labelled corpus
 * (regulatory-risks.md §4, control 5): ≥ 99 % of disallowed assertions blocked and ≤ 5 % of
 * allowed sentences wrongly blocked.
 */
import { describe, expect, it } from 'vitest';
import { findAiAssertions } from '@/lib/ai/language';
import { RULE_EXPLANATIONS, EXPLANATION_STATUS, LEGAL_BASIS } from '@/lib/ai/explanations';
import { AI_DISCLOSURE_POINTS, AI_SCOPE_TEXT } from '@/lib/ai/disclosure';
import { AI_MESSAGES } from '@/lib/ai/messages';
import {
  ALLOW as ALLOW_BASE,
  ALLOW_EXTENDED,
  BLOCK as BLOCK_BASE,
  BLOCK_ADVERSARIAL,
  KNOWN_FALSE_POSITIVES,
} from '../fixtures/regulatory/assertion-corpus';

const BLOCK = [...BLOCK_BASE, ...BLOCK_ADVERSARIAL];
const ALLOW = [...ALLOW_BASE, ...ALLOW_EXTENDED];

const blocked = (s: string) => findAiAssertions(s).length > 0;

describe('AI regulatory wording corpus', () => {
  it('has at least 400 labelled sentences with no duplicates', () => {
    expect(BLOCK.length + ALLOW.length).toBeGreaterThanOrEqual(400);
    expect(new Set([...BLOCK, ...ALLOW]).size).toBe(BLOCK.length + ALLOW.length);
  });

  it('blocks at least 99 % of disallowed assertions', () => {
    const missed = BLOCK.filter((s) => !blocked(s));
    expect(missed, `missed: ${missed.join(' | ')}`).toEqual([]);
    expect(1 - missed.length / BLOCK.length).toBeGreaterThanOrEqual(0.99);
  });

  it('wrongly blocks at most 5 % of allowed sentences', () => {
    const wrong = ALLOW.filter(blocked);
    expect(wrong.length / ALLOW.length, `wrongly blocked: ${wrong.join(' | ')}`).toBeLessThanOrEqual(0.05);
  });

  it('every false positive is a known, documented one (a new one fails the build)', () => {
    expect(ALLOW.filter(blocked)).toEqual(KNOWN_FALSE_POSITIVES);
  });

  it('adversarial phrasings that hide a verdict behind an unrelated negation or condition are all blocked', () => {
    const missed = BLOCK_ADVERSARIAL.filter((s) => !blocked(s));
    expect(missed, `missed: ${missed.join(' | ')}`).toEqual([]);
  });
});

describe('fixed AI-related wording asserts no status', () => {
  it('explanations, disclosure text and assistant messages pass the detector', () => {
    const texts = [
      ...Object.values(RULE_EXPLANATIONS),
      EXPLANATION_STATUS,
      ...Object.values(LEGAL_BASIS),
      ...AI_DISCLOSURE_POINTS,
      ...Object.values(AI_SCOPE_TEXT).flatMap((s) => [s.title, s.body]),
      ...Object.values(AI_MESSAGES),
    ];
    for (const t of texts) expect(findAiAssertions(t), t).toEqual([]);
  });

  it('every completeness rule has an explanation', () => {
    for (const code of [
      'PRODUCT.NAME',
      'PRODUCT.CATEGORY',
      'PRODUCT.INTENDED_PURPOSE',
      'PRODUCT.DESCRIPTION',
      'BUSINESS.RESPONSIBLE_PERSON',
      'BUSINESS.MANUFACTURER',
      'BUSINESS.NOTIFICATION',
      'FORMULATION.INGREDIENTS',
      'FORMULATION.CONCENTRATIONS',
      'MANUFACTURING.METHOD',
      'MANUFACTURING.GMP_STATEMENT',
      'MANUFACTURING.GMP_EVIDENCE',
      'SAFETY.CPSR',
      'SAFETY.STABILITY',
      'SAFETY.MICRO',
      'SAFETY.PACKAGING',
      'CLAIMS.EVIDENCE',
      'CLAIMS.ANIMAL_TESTING',
    ]) {
      expect(RULE_EXPLANATIONS[code], code).toBeTruthy();
    }
  });
});
