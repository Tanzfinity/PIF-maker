/** WP2 status and credit rules and texts (specification §4.2, §4.3, §5.2, §5.3, §15; P2, P3, P5, P9, P13). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import {
  attemptText,
  copyText,
  creditOutcome,
  CREDIT_TEXT,
  GENERATION_ERROR_STATES,
  GENERATION_TEXT,
  isLong,
  resultTexts,
  versionState,
  type JobRow,
  type VersionView,
} from '@/lib/pif/generation-status';
import { readAll } from '@/lib/database/read-all';
import { initialRefresh, onActive, onCheckAgain, onStopped, refreshText } from '@/lib/pif/refresh-state';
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
    file: Parameters<typeof attemptText>[0]['file'] = 'available',
  ) => attemptText({ label: '2.0', state, credit, file });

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

  it('a generated version is called downloadable only when its PDF is available', () => {
    expect(view('completed', 'none')).toContain('You can download it below');
    for (const file of ['unavailable', 'unknown'] as const) {
      expect(view('completed', 'none', file)).toMatch(/has been generated/);
      expect(view('completed', 'none', file)).not.toMatch(/You can download|below/);
      for (const copy of ['failed', 'failed_document'] as const)
        expect(copyText({ copy, label: '2.0', file })).not.toMatch(
          /Existing copies are unchanged|can be downloaded below/,
        );
    }
  });

  it('a document problem is not described as something the customer did', () => {
    for (const state of ['integrity', 'document_changed'] as const)
      expect(view(state, 'returned')).not.toMatch(/was changed|replaced|withdrawn|you (changed|removed|deleted)/i);
    expect(view('document_changed', 'returned')).toContain('was not available or could not be verified');
  });

  it('make no claim about alerts, safety or compliance, and show no internal detail', () => {
    const all = [
      ...(
        ['running', 'completed', 'technical', 'cancelled', 'integrity', 'document_changed', 'unknown'] as const
      ).flatMap((s) => (['none', 'returned', 'not_returned', 'unknown'] as const).map((c) => view(s, c))),
      ...(['available', 'unavailable', 'unknown'] as const).flatMap((file) => [
        view('completed', 'none', file),
        ...(['running', 'failed', 'failed_document'] as const).map((copy) => copyText({ copy, label: '2.0', file })),
      ]),
      ...Object.values(GENERATION_TEXT).map((t) =>
        typeof t === 'string'
          ? t
          : (t as (x: string | string[]) => string)(t === GENERATION_TEXT.withheld ? ['a.pdf', 'b.pdf'] : '2.0'),
      ),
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

describe('refresh announcements (P19)', () => {
  const version = (id: string, label: string, extra: Partial<VersionView> = {}): VersionView => ({
    id,
    label,
    major_no: Number(label[0]),
    minor_no: 0,
    charge_type: 'credit',
    generated_at: '2026-12-24T10:00:00Z',
    created_at: '2026-12-24T10:00:00Z',
    state: 'completed',
    copy: null,
    credit: 'none',
    file: 'available',
    activeSince: null,
    attemptedAt: '2026-12-24T10:00:00Z',
    ...extra,
  });
  const UPDATES = 'This page updates by itself.';
  const STOPPED = 'This page has stopped updating by itself.';

  it('name the version that ended, not the latest one', () => {
    // A new copy of 1.0 fails while 2.0 is the latest version.
    const results = resultTexts([version('b', '2.0'), version('a', '1.0', { copy: 'failed' })]);
    const s = onActive(initialRefresh(['a:copy']), []);
    expect(refreshText(s, results)).toMatch(/^The new copy of version 1\.0 could not be made/);
    expect(refreshText(s, results)).not.toContain('2.0');
    // A finished copy is announced as a copy, and only as downloadable if it is.
    expect(resultTexts([version('a', '1.0')])['a:copy']).toBe(
      'The new copy of version 1.0 is ready. You can download it below.',
    );
    expect(resultTexts([version('a', '1.0', { file: 'unavailable' })])['a:copy']).not.toMatch(
      /ready|download it below/,
    );
  });

  it('announce one result while another attempt is still active', () => {
    const results = resultTexts([version('b', '2.0', { state: 'running' }), version('a', '1.0')]);
    expect(refreshText(onActive(initialRefresh(['b', 'a']), ['b']), results)).toBe(
      `Version 1.0 has been generated. You can download it below. ${UPDATES}`,
    );
  });

  it('a stopped message disappears when updating resumes, and never outlives the attempt', () => {
    const stopped = onStopped(initialRefresh(['a']));
    expect(refreshText(stopped, {})).toBe(STOPPED);
    // By the customer, by a new attempt, and because the attempt ended.
    for (const s of [onCheckAgain(stopped), onActive(stopped, ['a', 'b']), onActive(stopped, ['b'])]) {
      expect(refreshText(s, {})).toBe(UPDATES);
      expect(s.round).toBe(stopped.round + 1); // starts a new, limited period
    }
    const ended = onActive(stopped, []);
    expect(refreshText(ended, { a: 'Result.' })).toBe('Result.');
    expect(refreshText(onActive(ended, ['a']), { a: 'Result.' })).toBe(UPDATES);
  });

  it('reading the same state again starts no new period; an unreadable state ends nothing', () => {
    const s = onStopped(initialRefresh(['a', 'b']));
    expect(onActive(s, ['b', 'a'])).toBe(s);
    expect(onActive(s, null)).toBe(s);
    expect(onActive(s, ['a'])).toMatchObject({ stopped: true, round: s.round });
  });
});

describe('reading a whole list (P20)', () => {
  const rows = Array.from({ length: 1201 }, (_, n) => ({ id: String(n) }));
  /** An API that returns at most `max` rows, and fails or shortens as told. */
  const api =
    (max: number, breakAt = Infinity) =>
    async (from: number, to: number) =>
      from >= breakAt
        ? { data: null, error: { message: 'x' }, count: null }
        : { data: rows.slice(from, Math.min(to + 1, from + max)), error: null, count: rows.length };

  it('continues past the row limit of the API, whatever that limit is', async () => {
    for (const max of [1000, 500, 100]) {
      const l = await readAll(api(max));
      expect(l?.complete, String(max)).toBe(true);
      expect(l?.rows.length).toBe(1201);
    }
  });

  it('never presents a part as the whole', async () => {
    expect(await readAll(api(1000, 0))).toBeNull();
    expect(await readAll(api(1000, 500))).toMatchObject({ complete: false, rows: { length: 500 } });
    // More than it is willing to read, and an API that stops early.
    expect((await readAll(api(10)))?.complete).toBe(false);
    expect(
      (await readAll(async (from) => ({ data: from ? [] : [{ id: 'a' }], error: null, count: 2 })))?.complete,
    ).toBe(false);
    // A row that moved between two pages is not counted twice.
    expect((await readAll(async () => ({ data: [{ id: 'a' }], error: null, count: 2 })))?.complete).toBe(false);
  });
});
