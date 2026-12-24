/** WP2 status and credit rules and texts (specification §4.2, §4.3, §5.2, §5.3; P2, P3, P5, P9, P13). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import {
  attemptText,
  COPY_TEXT,
  creditOutcome,
  CREDIT_TEXT,
  GENERATION_ERROR_STATES,
  GENERATION_TEXT,
  isLong,
  versionState,
  type JobRow,
} from '@/lib/pif/generation-status';
import { findStatusAssertions } from '@/lib/regulatory/status';

const job = (status: string, extra: Partial<JobRow> = {}): JobRow => ({
  id: 'j',
  pif_version_id: 'v',
  kind: 'version',
  status,
  error_code: null,
  reservation_id: null,
  created_at: '2026-12-24T10:00:00Z',
  ...extra,
});
const fresh = { generated_at: null };
const done = { generated_at: '2026-12-24T10:00:05Z' };

describe('one status per version', () => {
  it.each([
    [fresh, [job('queued')], 'running', null],
    [fresh, [job('running'), job('dead')], 'running', null],
    [done, [job('succeeded')], 'completed', null],
    // The PDF exists: a later failed attempt of the version changes nothing.
    [done, [job('dead', { error_code: 'RENDER_FAILED' }), job('succeeded')], 'completed', null],
    // Read between the commit and the version row: the attempt succeeded, so the PDF exists.
    [fresh, [job('succeeded')], 'completed', null],
    [fresh, [job('cancelled', { error_code: 'CANCELLED' })], 'cancelled', null],
    [fresh, [job('dead', { error_code: 'INTEGRITY_FAILED' })], 'integrity', null],
    [fresh, [job('dead', { error_code: 'DOCUMENT_CHANGED' })], 'document_changed', null],
    [fresh, [job('failed', { error_code: 'NOT_ELIGIBLE' })], 'document_changed', null],
    [fresh, [job('dead', { error_code: 'RENDER_FAILED' })], 'technical', null],
    [fresh, [job('dead', { error_code: 'SOMETHING_NEW' })], 'technical', null],
    [fresh, [job('dead', { error_code: null })], 'technical', null],
    [fresh, [], 'unknown', null],
    [done, [job('queued', { kind: 'rerender' }), job('succeeded')], 'completed', 'running'],
    [done, [job('dead', { kind: 'rerender', error_code: 'RENDER_FAILED' }), job('succeeded')], 'completed', 'failed'],
    [done, [job('cancelled', { kind: 'rerender' }), job('succeeded')], 'completed', 'failed'],
    [
      done,
      [job('dead', { kind: 'rerender', error_code: 'INTEGRITY_FAILED' }), job('succeeded')],
      'completed',
      'failed_document',
    ],
    [done, [job('succeeded', { kind: 'rerender' }), job('dead', { kind: 'rerender' })], 'completed', null],
  ] as const)('case %#', (version, jobs, state, copy) => {
    expect(versionState(version, [...jobs])).toMatchObject({ state, copy });
  });

  it('every error code that can end a generation has a status', () => {
    const codes = new Set(['CANCELLED', 'LEASE_EXPIRED', 'RECOVERY_FAILED', 'RESERVATION_EXPIRED']); // set in SQL
    for (const f of ['pdf/generate', 'pdf/render', 'jobs/runner', 'jobs/deadline', 'jobs/handlers'])
      for (const m of readFileSync(`lib/${f}.ts`, 'utf8').matchAll(/new JobError\(\s*'([A-Z_]+)'/g)) codes.add(m[1]);
    expect(codes.size).toBeGreaterThan(15);
    for (const c of codes) expect(GENERATION_ERROR_STATES, c).toHaveProperty(c);
  });
});

describe('what happened to the credit', () => {
  const r = (status: string) => new Map([['r', status]]);
  const j = job('dead', { reservation_id: 'r' });
  it.each([
    ['free version', 'free_minor_revision', job('dead'), new Map(), new Set(), 'none'],
    ['returned', 'credit', j, r('released'), new Set(), 'returned'],
    ['lost', 'credit', j, r('released'), new Set(['r']), 'not_returned'],
    ['still held', 'credit', j, r('held'), new Set(), 'unknown'],
    ['reservation not found', 'credit', j, new Map(), new Set(), 'unknown'],
    ['charged version, no own reservation', 'credit', job('dead'), new Map(), new Set(), 'unknown'],
    ['reservations not read', 'credit', j, null, new Set(), 'unknown'],
    ['ledger not read', 'credit', j, r('released'), null, 'unknown'],
  ] as const)('%s', (_, charge, attempt, reservations, lost, want) => {
    expect(creditOutcome(charge, attempt, reservations as Map<string, string> | null, lost as Set<string> | null)).toBe(
      want,
    );
  });
});

describe('texts', () => {
  const view = (
    state: Parameters<typeof attemptText>[0]['state'],
    credit: Parameters<typeof attemptText>[0]['credit'],
  ) => attemptText({ label: '2.0', state, credit });

  it('say what happened, with the credit fact and never a guess', () => {
    expect(view('technical', 'returned')).toContain('technical problem on our side');
    expect(view('technical', 'returned')).toContain('has been returned');
    expect(view('integrity', 'returned')).toContain('no longer matches the file you uploaded');
    expect(view('integrity', 'returned')).not.toMatch(/technical/);
    expect(view('cancelled', 'none')).toMatch(/was cancelled.*No credit was used\./);
    expect(view('document_changed', 'unknown')).toContain(CREDIT_TEXT.unknown);
    for (const s of ['technical', 'cancelled', 'integrity', 'document_changed'] as const)
      expect(view(s, 'unknown')).not.toMatch(/not charged|nothing was charged|has been returned|no credit/i);
    expect(CREDIT_TEXT.not_returned).not.toMatch(/expir|refund|charged/i);
  });

  it('make no claim about alerts, safety or compliance, and show no internal detail', () => {
    const all = [
      ...(
        ['running', 'completed', 'technical', 'cancelled', 'integrity', 'document_changed', 'unknown'] as const
      ).flatMap((s) => (['none', 'returned', 'not_returned', 'unknown'] as const).map((c) => view(s, c))),
      ...(['running', 'failed', 'failed_document'] as const).map((c) => COPY_TEXT[c]('2.0')),
      ...Object.values(GENERATION_TEXT).map((t) => (typeof t === 'string' ? t : t('2.0'))),
      ...(['CHARGE_UNRESOLVED', 'CHARGE_WAIT', 'CHARGE_UNVERIFIED', 'OUTCOME_UNKNOWN'] as const).map(
        (c) => CREDIT_ERROR_MESSAGES[c],
      ),
    ];
    for (const t of all) {
      expect(findStatusAssertions(t), t).toEqual([]);
      expect(t).not.toMatch(/alert|notif|[A-Z]{3,}_[A-Z]|automatically/);
    }
  });

  it('do not suggest an edit to get past the charge restriction', () => {
    for (const c of ['CHARGE_UNRESOLVED', 'CHARGE_WAIT', 'CHARGE_UNVERIFIED'] as const)
      expect(CREDIT_ERROR_MESSAGES[c]).not.toMatch(/\bedit|chang(e|ing) (the|your)|description/i);
  });

  it('"longer than usual" starts after five minutes', () => {
    const t = Date.parse('2026-12-24T10:00:00Z');
    expect(isLong('2026-12-24T10:00:00Z', t + 299_000)).toBe(false);
    expect(isLong('2026-12-24T10:00:00Z', t + 301_000)).toBe(true);
    expect(isLong(null, t)).toBe(false);
  });
});
