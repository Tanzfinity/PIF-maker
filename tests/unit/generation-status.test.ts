/** WP2 status and credit rules and texts (specification §4.2, §4.3, §5.2, §5.3, §15; P2, P3, P5, P9, P13). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import {
  attemptKey,
  attemptText,
  copyText,
  creditOutcome,
  CREDIT_TEXT,
  GENERATION_ERROR_STATES,
  GENERATION_TEXT,
  isLong,
  nextText,
  resultTexts,
  versionState,
  type JobRow,
  type VersionView,
} from '@/lib/pif/generation-status';
import { readAll } from '@/lib/database/read-all';
import { initialRefresh, onActive, onCheckAgain, onStopped, refreshText } from '@/lib/pif/refresh-state';
import { withheldFiles } from '@/lib/pif/snapshot';
import type { DocumentRow } from '@/lib/pif/records';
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

  it('while the product plans are on, credits are named only for an attempt that may have held one (migration 4020)', () => {
    const on = (state: Parameters<typeof view>[0], credit: Parameters<typeof view>[1]) =>
      attemptText({ label: '2.0', state, credit, file: 'available', byPlan: true });
    const states = [
      'running',
      'completed',
      'cancelled',
      'integrity',
      'document_changed',
      'technical',
      'unknown',
    ] as const;
    for (const s of states)
      for (const c of ['none', 'plan'] as const) expect(on(s, c), `${s} ${c}`).not.toMatch(/credit/i);
    for (const s of ['cancelled', 'integrity', 'document_changed', 'technical'] as const) {
      expect(on(s, 'plan')).toBe(`${on(s, 'none')} This attempt does not count.`);
      expect(on(s, 'returned')).toBe(view(s, 'returned'));
      expect(on(s, 'unknown')).toBe(view(s, 'unknown'));
      // A version in the plan that is shown while the plans are switched off.
      expect(view(s, 'plan')).toBe(view(s, 'none'));
    }
    for (const copy of ['running', 'failed', 'failed_document'] as const)
      expect(copyText({ label: '2.0', copy, file: 'available', byPlan: true })).not.toMatch(/credit/i);
    expect(creditOutcome('plan', job('dead'), new Map(), new Set())).toBe('plan');
    expect(creditOutcome('plan', undefined, null, null)).toBe('plan');
  });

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

  // The approved wording (specification §5.2 to §5.4), typed out: a changed text must fail here.
  it('are exactly the approved ones', () => {
    const RETURNED = 'The credit held for this attempt has been returned.';
    expect(CREDIT_TEXT).toEqual({
      none: 'No credit was used.',
      returned: RETURNED,
      not_returned:
        'No PDF was produced. The credit held for this attempt could no longer be used when the attempt ended, so it was not returned to your balance.',
      unknown:
        'We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now.',
    });
    expect(view('running', 'unknown')).toBe('Version 2.0 is being generated.');
    expect(view('technical', 'returned')).toBe(
      `Version 2.0 was not generated because of a technical problem on our side. Your PIF and documents are unchanged. ${RETURNED}`,
    );
    expect(view('cancelled', 'returned')).toBe(
      `Generation of version 2.0 was cancelled before a PDF was produced. Your PIF and documents are unchanged. ${RETURNED}`,
    );
    expect(view('integrity', 'returned')).toBe(
      `Version 2.0 was not generated. A stored document no longer matches the file you uploaded, so we stopped and withheld that document. ${RETURNED}`,
    );
    expect(view('document_changed', 'none')).toBe(
      'Version 2.0 was not generated, because a document it refers to was not available or could not be verified. No credit was used.',
    );
    expect(view('unknown', 'unknown')).toBe(
      'We cannot show what happened to version 2.0. We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now.',
    );
    expect(copyText({ copy: 'running', label: '2.0', file: 'available' })).toBe(
      'A new copy of version 2.0 is being prepared. No credit is used.',
    );
    expect(copyText({ copy: 'failed', label: '2.0', file: 'available' })).toBe(
      'The new copy of version 2.0 could not be made. Existing copies are unchanged. No credit was used.',
    );
    const shown = Object.fromEntries(
      Object.entries(GENERATION_TEXT).map(([k, t]) => [
        k,
        typeof t !== 'function' ? t : (t as (x: string | string[]) => string)(k === 'withheld' ? ['a.pdf'] : '2.0'),
      ]),
    );
    expect(shown).toEqual({
      long: 'Version 2.0 is taking longer than usual. You can leave this page and check again later. The result will be shown here.',
      unreadable: 'We could not load the versions of this PIF. Please try again.',
      incomplete:
        'We could not load the full history of this PIF, so some versions or their status may be missing here. Please try again.',
      filesUnreadable:
        'We could not load the complete list of generated PDFs, so some copies may be missing here. Please try again.',
      exportsUnreadable:
        'We could not load the details of the export packages. PDFs that are available can still be downloaded. Please try again later for the packages.',
      unlisted: 'The status of these versions could not be loaded. Copies that are available can still be downloaded.',
      newCopy: 'You can request a new copy of this version. It does not use a credit.',
      withheld:
        'A stored document no longer matches the file you uploaded, so it is withheld and not used for a new PIF: “a.pdf”.',
      withheldNext: 'If it is still needed, upload the original file again.',
      withheldSee: 'The documents of this PIF show which files are available now:',
      integrityNext:
        'Open the documents of this PIF to check which files are available now. If the withheld document is still needed, upload the original file again.',
      integrityUnknown:
        'We could not check whether that document is still withheld. The documents of this PIF show which files are available now.',
      documentsIncomplete:
        'We could not load all documents of this PIF. Documents and warnings about withheld documents may be missing here, and the completeness shown may not be right. Please try again.',
      documentNext: 'Check the documents, then review the PIF again.',
      followed:
        'An earlier attempt for version 2.0 has ended, and another one is in progress. Its result will be shown here.',
      switchedOff:
        'New PDFs and new copies cannot be generated at the moment. PDFs that are available can be downloaded.',
      switchUnknown: 'We could not check whether new PDFs or new copies can be generated at the moment.',
      planUnreadable:
        'We could not check whether this PIF can be generated. This check does not start a generation or use a credit.',
      creditsUnreadable: 'We could not load your credit balance. Please try again later.',
      archived: 'This PIF is archived, so a new version is not offered here.',
      reviewStep: 'Open the review step to see whether you can try again.',
      retryCredit:
        'Version 2.0 has not been generated yet. Trying again uses 1 PIF credit, and only if the PDF is generated successfully.',
      retryFree: 'Version 2.0 has not been generated yet. Trying again does not use a credit.',
      source: {
        subscription: 'This will use 1 of your included monthly credits.',
        signup: 'This will use 1 of your free signup credits.',
        purchased: 'This will use 1 of your purchased credits.',
      },
      correctionOnly:
        'If every change listed above only corrects an entry error, mark each one as a correction: a correction does not use a credit.',
      wait: 'Another version of this PIF is being generated. Please wait until it has finished, then review this PIF again.',
      sameContent: 'The PIF as it is now has the same content as that version, so there is nothing new to generate.',
      notDownloadable: 'Its PDF cannot be downloaded at the moment.',
      alreadyGenerated: 'This content was already generated as version 2.0. No credit is used.',
    });
    expect(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN).toBe(
      'We could not confirm whether generation started. Open Versions and downloads and check there before you try again.',
    );
    expect(CREDIT_ERROR_MESSAGES.CHARGE_UNVERIFIED).toBe(
      'We could not check whether generating this content should use a credit, so it was not started. No credit has been reserved for this request. Please try again later.',
    );
  });

  it('what happened is said without instructions; what to do is separate, for those who can do it', () => {
    for (const s of ['integrity', 'document_changed', 'technical', 'cancelled'] as const)
      expect(view(s, 'none')).not.toMatch(/upload the|open the|check the|you can|again/i);
    for (const copy of ['failed', 'failed_document'] as const)
      expect(copyText({ copy, label: '2.0', file: 'available' })).not.toMatch(/you can|again|request/i);
    const withheld = { ids: ['d1'], complete: true };
    expect(nextText({ state: 'integrity', documentIds: ['d1'] }, withheld)).toMatch(
      /upload the original file again\.$/,
    );
    expect(nextText({ state: 'document_changed', documentIds: null }, null)).toMatch(/^Check the documents/);
    for (const state of ['technical', 'cancelled', 'running', 'completed', 'unknown'] as const)
      expect(nextText({ state, documentIds: ['d1'] }, withheld)).toBeNull();
  });

  it('an upload is asked for only while a document of that version is still withheld', () => {
    const next = (documentIds: string[] | null, withheld: Parameters<typeof nextText>[1]) =>
      nextText({ state: 'integrity', documentIds }, withheld);
    const { integrityNext, integrityUnknown } = GENERATION_TEXT;
    // Nothing is withheld any more, or only a document that this version did not use.
    expect(next(['d1'], { ids: [], complete: true })).toBeNull();
    expect(next(null, { ids: [], complete: true })).toBeNull();
    expect(next(['d1'], { ids: ['d2'], complete: true })).toBeNull();
    // Part of the list is enough to say that it is withheld, never that it is not.
    expect(next(['d1'], { ids: ['d1'], complete: false })).toBe(integrityNext);
    for (const w of [null, { ids: [], complete: false }, { ids: ['d2'], complete: false }])
      expect(next(['d1'], w)).toBe(integrityUnknown);
    expect(next(null, { ids: ['d1'], complete: true })).toBe(integrityUnknown);
    expect(integrityUnknown).not.toMatch(/upload/i);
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
      ...Object.values(GENERATION_TEXT).flatMap((t) =>
        typeof t === 'function'
          ? (t as (x: string | string[]) => string)(t === GENERATION_TEXT.withheld ? ['a.pdf', 'b.pdf'] : '2.0')
          : typeof t === 'string'
            ? t
            : Object.values(t),
      ),
      ...(
        [
          'CHARGE_UNRESOLVED',
          'CHARGE_WAIT',
          'CHARGE_UNVERIFIED',
          'OUTCOME_UNKNOWN',
          'REQUEST_KEY_REUSED',
          'ORGANISATION_DELETED',
          'RECORD_ARCHIVED',
          'GENERATION_IN_PROGRESS',
          'RULES_VERSION_CHANGED',
          'CREDIT_SETTLING',
          'CREDIT_SOURCE_CHANGED',
        ] as const
      ).map((c) => CREDIT_ERROR_MESSAGES[c]),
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
    activeId: null,
    attemptId: `${id}1`,
    copyId: null,
    activeSince: null,
    attemptedAt: '2026-12-24T10:00:00Z',
    documentIds: null,
    ...extra,
  });
  const UPDATES = 'This page updates by itself.';
  const STOPPED = 'This page has stopped updating by itself.';

  it('name the version that ended, not the latest one', () => {
    // A new copy of 1.0 fails while 2.0 is the latest version.
    const results = resultTexts([version('b', '2.0'), version('a', '1.0', { copy: 'failed', copyId: 'c1' })]);
    const s = onActive(initialRefresh(['a/c1']), []);
    expect(refreshText(s, results)).toMatch(/^The new copy of version 1\.0 could not be made/);
    expect(refreshText(s, results)).not.toContain('2.0');
    // A finished copy is announced as a copy, and only as downloadable if it is.
    expect(resultTexts([version('a', '1.0', { copyId: 'c1' })])['a/c1']).toBe(
      'The new copy of version 1.0 is ready. You can download it below.',
    );
    expect(resultTexts([version('a', '1.0', { copyId: 'c1', file: 'unavailable' })])['a/c1']).not.toMatch(
      /ready|download it below/,
    );
  });

  it('announce one result while another attempt is still active', () => {
    const results = resultTexts([version('b', '2.0', { state: 'running', activeId: 'b1' }), version('a', '1.0')]);
    expect(refreshText(onActive(initialRefresh(['b/b1', 'a/a1']), ['b/b1']), results)).toBe(
      `Version 1.0 has been generated. You can download it below. ${UPDATES}`,
    );
  });

  it('a second attempt for the same version is a new one, even if the first ended between two reads', () => {
    const running = (n: number, extra: Partial<VersionView> = {}) =>
      version('a', '1.0', { copy: 'running', copyId: `c${n}`, activeId: `c${n}`, ...extra });
    const first = onStopped(initialRefresh([attemptKey(running(1))]));
    // The next read already holds the second copy.
    const second = onActive(first, [attemptKey(running(2))]);
    expect(second).toMatchObject({ stopped: false, round: first.round + 1, active: ['a/c2'] });
    expect(refreshText(second, resultTexts([running(2)]))).toBe(
      `An earlier attempt for version 1.0 has ended, and another one is in progress. Its result will be shown here. ${UPDATES}`,
    );
    // Its own period is limited too, and its result is announced once.
    expect(refreshText(onStopped(second), {})).toBe(STOPPED);
    const failed = version('a', '1.0', { copy: 'failed', copyId: 'c2' });
    const over = 'The new copy of version 1.0 could not be made. Existing copies are unchanged. No credit was used.';
    expect(refreshText(onActive(second, []), resultTexts([failed]))).toBe(over);
    // A second one that also ended before the next read: the latest result is announced.
    expect(refreshText(onActive(first, []), resultTexts([failed]))).toBe(over);
    // The same for a version tried again.
    const again = version('a', '1.0', { state: 'running', activeId: 'a2', attemptId: 'a2' });
    expect(onActive(initialRefresh(['a/a1']), [attemptKey(again)]).round).toBe(1);
  });

  it('"Check again" keeps its button until the attempt has ended', () => {
    const s = onCheckAgain(onStopped(initialRefresh(['a/1'])));
    expect(s.asked).toBe(true);
    expect(onActive(s, ['a/2']).asked).toBe(true);
    expect(onActive(s, []).asked).toBe(false);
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

describe('which withheld documents still need attention (P24)', () => {
  let n = 0;
  const doc = (status: string, day: number, extra: Partial<DocumentRow> = {}) =>
    ({
      id: `d${++n}`,
      kind: 'cpsr',
      status,
      storage_bucket: ['available', 'integrity_failed'].includes(status) ? 'documents' : 'quarantine',
      original_filename: `${status}-${day}.pdf`,
      sha256: `sha-${n}`,
      uploaded_at: `2026-12-0${day}T10:00:00+00:00`,
      supersedes_id: null,
      deletion_requested_at: null,
      ...extra,
    }) as DocumentRow;
  const names = (...docs: DocumentRow[]) => withheldFiles(docs).map((f) => f.filename);

  it('a CPSR: until the current one was uploaded after it', () => {
    const bad = doc('integrity_failed', 2);
    expect(names(bad)).toEqual(['integrity_failed-2.pdf']);
    expect(names(bad, doc('available', 3))).toEqual([]);
    // Not by an upload that is still being checked, was refused, or is itself withheld or being deleted.
    for (const status of ['quarantined', 'rejected']) expect(names(bad, doc(status, 3))).toHaveLength(1);
    expect(names(bad, doc('integrity_failed', 3))).toHaveLength(2);
    expect(names(bad, doc('available', 3, { deletion_requested_at: '2026-12-04T10:00:00Z' }))).toHaveLength(1);
    // An earlier CPSR does not resolve it; replacing that one does.
    const earlier = doc('available', 1);
    expect(names(earlier, bad)).toHaveLength(1);
    expect(names(earlier, bad, doc('available', 3, { supersedes_id: earlier.id }))).toEqual([]);
    // Several CPSRs that do not replace each other: the newest counts.
    expect(names(earlier, bad, doc('available', 3))).toEqual([]);
  });

  it('another document: until it was replaced or the same file is available again', () => {
    const bad = doc('integrity_failed', 2, { kind: 'supplier_spec', sha256: 'same' });
    expect(withheldFiles([bad])).toEqual([{ filename: 'integrity_failed-2.pdf', step: 3 }]);
    expect(names(bad, doc('available', 3, { kind: 'supplier_spec', sha256: 'same' }))).toEqual([]);
    expect(names(bad, doc('available', 3, { kind: 'supplier_spec', supersedes_id: bad.id }))).toEqual([]);
    // Replaced by a file that was withheld in turn: resolved by the one that replaced that.
    const next = doc('integrity_failed', 3, { kind: 'supplier_spec', supersedes_id: bad.id });
    expect(names(bad, next)).toHaveLength(2);
    expect(names(bad, next, doc('available', 4, { kind: 'supplier_spec', supersedes_id: next.id }))).toEqual([]);
    // The same file uploaded again, and that one replaced later: still resolved.
    const again = doc('available', 3, { kind: 'supplier_spec', sha256: 'same' });
    expect(names(bad, again, doc('available', 4, { kind: 'supplier_spec', supersedes_id: again.id }))).toEqual([]);
    // The same file, but replaced by another one since: it is not in use.
    const old = doc('available', 1, { kind: 'supplier_spec', sha256: 'same' });
    expect(names(old, doc('available', 1, { kind: 'supplier_spec', supersedes_id: old.id }), bad)).toHaveLength(1);
    // A different file of the same kind, the same file as another kind, or no fingerprint: not known.
    expect(names(bad, doc('available', 3, { kind: 'supplier_spec' }))).toHaveLength(1);
    expect(names(bad, doc('available', 3, { kind: 'other', sha256: 'same' }))).toHaveLength(1);
    const none = { kind: 'supplier_spec', sha256: null };
    expect(names(doc('integrity_failed', 2, none), doc('available', 3, none))).toHaveLength(1);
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
