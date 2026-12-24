/**
 * WP1 save engine and registry (docs/specifications/reliable-autosave-and-generation-retry-specification.md
 * §3.2, §3.3, §3.6 to §3.8). Pure logic with a fake server and fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTOSAVE_MS,
  AUTOSAVE_TEXT,
  SectionAutosave,
  SLOW_MS,
  type SaveAttempt,
  type SaveSectionResult,
} from '@/lib/pif/autosave';
import { AutosaveRegistry } from '@/lib/pif/autosave-registry';

const A = { userId: 'user-a', organisationId: 'org-1', recordId: 'rec', step: 1 };
const saved = (revision: number, completeness: 'updated' | 'pending' = 'updated'): SaveSectionResult => ({
  outcome: 'saved',
  revision,
  savedAt: '2026-12-24T10:00:00Z',
  completeness,
});
const unknown: SaveSectionResult = { outcome: 'unknown', error: AUTOSAVE_TEXT.unknown };
const identity = (reason: 'signed_out' | 'user_changed' | 'organisation_changed'): SaveSectionResult => ({
  outcome: 'identity',
  reason,
  error: AUTOSAVE_TEXT[reason],
});

/** A server whose answers the test gives one by one. */
function fakeServer() {
  const calls: { attempt: SaveAttempt; repeat: boolean }[] = [];
  const open: { resolve: (r: SaveSectionResult) => void; reject: (e: unknown) => void }[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const send = (attempt: SaveAttempt, repeat: boolean) => {
    calls.push({ attempt, repeat });
    maxConcurrent = Math.max(maxConcurrent, ++concurrent);
    return new Promise<SaveSectionResult>((resolve, reject) => open.push({ resolve, reject })).finally(
      () => concurrent--,
    );
  };
  const settle = async (how: SaveSectionResult | Error) => {
    const next = open.shift();
    if (!next) throw new Error('test: no open request');
    if (how instanceof Error) next.reject(how);
    else next.resolve(how);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { calls, send, settle, max: () => maxConcurrent };
}

const create = (server: ReturnType<typeof fakeServer>, target = A) =>
  new SectionAutosave(target, { text: 'loaded' }, 5, server.send);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('save engine: sequence and recovery', () => {
  it('saves after a pause, with the loaded revision, and reports queued, saving and saved', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'queued' }, pending: 'unsaved' });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'saving', slow: false }, pending: 'unconfirmed' });
    expect(s.calls).toEqual([{ attempt: { ...A, baseRevision: 5, data: { text: 'one' } }, repeat: false }]);
    await s.settle(saved(6));
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'saved', completeness: 'updated' }, pending: 'none' });
  });

  it('A1: a rejected request does not stop autosave', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new TypeError('Failed to fetch'));
    expect(e.getSnapshot().status).toEqual({ kind: 'unknown', text: AUTOSAVE_TEXT.unknown });
    expect(e.getSnapshot().data).toEqual({ text: 'one' });
    void e.flush();
    await s.settle(saved(6));
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'saved' }, pending: 'none' });
  });

  it.each([undefined, { outcome: 'something else' }])('an unreadable answer (%j) is an unknown result', async (r) => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(r as unknown as SaveSectionResult);
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'unknown' }, pending: 'unconfirmed' });
  });

  it('A2: after an unknown result only the exact attempt is sent, then the newer typing', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new Error('lost'));
    e.edit('text', 'one two');
    void e.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls[1]).toEqual({ attempt: { ...A, baseRevision: 5, data: { text: 'one' } }, repeat: true });
    expect(s.calls[1].attempt).toBe(s.calls[0].attempt);
    await s.settle(unknown); // still not known: nothing else may be sent
    expect(s.calls).toHaveLength(2);
    void e.flush();
    await s.settle(saved(6));
    expect(s.calls[3]).toEqual({ attempt: { ...A, baseRevision: 6, data: { text: 'one two' } }, repeat: false });
    await s.settle(saved(7));
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'saved' }, pending: 'none', data: { text: 'one two' } });
  });

  it('an attempt cannot be changed after it was created', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    expect(Object.isFrozen(s.calls[0].attempt)).toBe(true);
    expect(Object.isFrozen(s.calls[0].attempt.data)).toBe(true);
    await s.settle(saved(6));
  });

  it('S1, S6: one request at a time; "saved" appears only when nothing newer is waiting', async () => {
    const s = fakeServer();
    const e = create(s);
    const seen: string[] = [];
    e.subscribe(() => seen.push(e.getSnapshot().status.kind));
    e.edit('text', 'one');
    void e.flush();
    e.edit('text', 'two');
    void e.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3);
    expect(s.calls).toHaveLength(1);
    await s.settle(saved(6));
    expect(seen).not.toContain('saved');
    expect(s.calls[1].attempt).toMatchObject({ baseRevision: 6, data: { text: 'two' } });
    await s.settle(saved(7));
    expect(seen.at(-1)).toBe('saved');
    expect(s.max()).toBe(1);
  });

  it('W14: a slow save says so and never overlaps with a second one', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    e.edit('text', 'two');
    await vi.advanceTimersByTimeAsync(SLOW_MS + AUTOSAVE_MS);
    void e.flush();
    expect(e.getSnapshot().status).toEqual({ kind: 'saving', slow: true });
    expect(s.calls).toHaveLength(1);
    await s.settle(saved(6));
    await s.settle(saved(7));
    expect(s.max()).toBe(1);
  });

  it('S4: there is no automatic retry loop', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new Error('offline'));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.calls).toHaveLength(1);
  });
});

describe('save engine: outcomes', () => {
  it('A3: saved with the completeness check pending is still saved', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(saved(6, 'pending'));
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'saved', completeness: 'pending' }, pending: 'none' });
    e.edit('text', 'two');
    void e.flush();
    expect(s.calls[1].attempt.baseRevision).toBe(6);
    await s.settle(saved(7));
  });

  it('refused: the text stays, the field is named, and the next attempt is a new one', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'bad');
    void e.flush();
    await s.settle({ outcome: 'refused', error: 'text: no', field: 'text' });
    expect(e.getSnapshot()).toMatchObject({
      status: { kind: 'refused', text: 'text: no', field: 'text' },
      pending: 'unsaved',
      data: { text: 'bad' },
    });
    e.edit('text', 'good');
    void e.flush();
    expect(s.calls[1]).toMatchObject({ repeat: false, attempt: { baseRevision: 5, data: { text: 'good' } } });
    await s.settle(saved(6));
  });

  it('refused while a correction was already typed: the correction is sent, and the old error does not stay', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'bad');
    void e.flush();
    e.edit('text', 'good');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await s.settle({ outcome: 'refused', error: 'text: no', field: 'text' });
    expect(s.calls[1]).toMatchObject({ repeat: false, attempt: { baseRevision: 5, data: { text: 'good' } } });
    await s.settle({ outcome: 'refused', error: 'text: still no', field: 'text' });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.calls).toHaveLength(2); // no loop without new typing
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'refused' }, pending: 'unsaved' });
  });

  it('a conflict that settles an unknown attempt never becomes a plain "not saved"', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new Error('lost'));
    void e.flush();
    await s.settle({ outcome: 'conflict', error: AUTOSAVE_TEXT.conflictAfterUnknown });
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'conflict' }, pending: 'unconfirmed' });
    await e.flush();
    expect(s.calls).toHaveLength(2);
  });

  it('conflict: saving stops, the text stays, and nothing is sent again', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'mine');
    void e.flush();
    await s.settle({ outcome: 'conflict', error: 'changed' });
    e.edit('text', 'mine too');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    await e.flush();
    e.adopt(9, { text: 'theirs' });
    expect(s.calls).toHaveLength(1);
    expect(e.getSnapshot()).toMatchObject({
      status: { kind: 'conflict' },
      pending: 'unsaved',
      data: { text: 'mine too' },
    });
  });

  it.each(['signed_out', 'user_changed', 'organisation_changed'] as const)(
    'W10d: an unconfirmed attempt survives "%s" unchanged and is settled when the original identity is back',
    async (reason) => {
      const s = fakeServer();
      const e = create(s);
      e.edit('text', 'one');
      void e.flush();
      await s.settle(new Error('lost'));
      e.edit('text', 'one two');
      void e.flush();
      await s.settle(identity(reason));
      expect(e.getSnapshot()).toMatchObject({ status: { kind: 'identity', reason }, pending: 'unconfirmed' });
      void e.flush();
      expect(s.calls[2].attempt).toBe(s.calls[0].attempt);
      expect(s.calls[2].repeat).toBe(true);
      await s.settle(saved(6));
      expect(s.calls[3].attempt).toMatchObject({ ...A, baseRevision: 6, data: { text: 'one two' } });
      await s.settle(saved(7));
      expect(e.getSnapshot().pending).toBe('none');
    },
  );

  it('an identity refusal of a first attempt settles it: the newest text is sent later', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(identity('signed_out'));
    expect(e.getSnapshot().pending).toBe('unsaved');
    e.edit('text', 'two');
    void e.flush();
    expect(s.calls[1]).toMatchObject({ repeat: false, attempt: { baseRevision: 5, data: { text: 'two' } } });
    await s.settle(saved(6));
  });

  it('W17: a closed engine drops its text, never sends again and ignores a late result', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'secret');
    void e.flush();
    e.edit('text', 'secret two');
    e.close();
    await s.settle(saved(6));
    e.edit('text', 'after');
    void e.flush();
    await vi.advanceTimersByTimeAsync(SLOW_MS * 2);
    expect(s.calls).toHaveLength(1);
    expect(e.getSnapshot()).toMatchObject({ status: { kind: 'closed' }, pending: 'none', data: {} });
  });
});

describe('save engine: page refreshes (A4)', () => {
  it('takes newer text only when nothing is waiting, and ignores older or equal text', async () => {
    const s = fakeServer();
    const e = create(s);
    e.adopt(4, { text: 'older' });
    e.adopt(5, { text: 'equal' });
    expect(e.getSnapshot().data).toEqual({ text: 'loaded' });
    e.adopt(6, { text: 'newer' });
    expect(e.getSnapshot().data).toEqual({ text: 'newer' });
    e.edit('text', 'typing');
    e.adopt(7, { text: 'someone else' });
    expect(e.getSnapshot().data).toEqual({ text: 'typing' });
    void e.flush();
    expect(s.calls[0].attempt.baseRevision).toBe(6); // the server will report the conflict
    await s.settle({ outcome: 'conflict', error: 'changed' });
  });

  it('never replaces text while a result is unknown', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new Error('lost'));
    e.adopt(6, { text: 'one' });
    e.adopt(9, { text: 'other' });
    expect(e.getSnapshot()).toMatchObject({ data: { text: 'one' }, pending: 'unconfirmed' });
  });

  it('a refresh during a save waits: own older text is ignored, newer text is taken afterwards', async () => {
    const s = fakeServer();
    const e = create(s);
    e.edit('text', 'one');
    void e.flush();
    e.adopt(6, { text: 'one' });
    await s.settle(saved(6));
    expect(e.getSnapshot()).toMatchObject({ data: { text: 'one' }, status: { kind: 'saved' } });
    e.edit('text', 'two');
    void e.flush();
    e.adopt(8, { text: 'colleague after me' });
    expect(e.getSnapshot().data).toEqual({ text: 'two' });
    await s.settle(saved(7));
    expect(e.getSnapshot().data).toEqual({ text: 'colleague after me' });
  });
});

describe('engines of one tab', () => {
  const open = (r: AutosaveRegistry, s: ReturnType<typeof fakeServer>, target = A) =>
    r.open(target, { text: 'loaded' }, 5, s.send);

  it('finds an engine only by user, organisation, record and step together', () => {
    const r = new AutosaveRegistry();
    const s = fakeServer();
    const e = open(r, s);
    expect(open(r, s)).toBe(e);
    for (const other of [{ userId: 'user-b' }, { organisationId: 'org-2' }, { recordId: 'rec-2' }, { step: 2 }]) {
      expect(open(r, s, { ...A, ...other })).not.toBe(e);
    }
  });

  it.each([
    ['different user, same organisation', { userId: 'user-b', organisationId: 'org-1' }],
    ['same user, different organisation', { userId: 'user-a', organisationId: 'org-2' }],
    ['different user and organisation', { userId: 'user-b', organisationId: 'org-2' }],
    ['different user without a selected organisation', { userId: 'user-b', organisationId: null }],
  ])('%s: the old text is dropped, never sent, and the customer is told', async (_, next) => {
    const r = new AutosaveRegistry();
    const s = fakeServer();
    const e = open(r, s);
    e.edit('text', 'old secret');
    void e.flush();
    await s.settle(new Error('lost'));
    e.edit('text', 'old secret two');
    r.keepOnly(next);
    expect(r.getSnapshot()).toMatchObject({ removed: true, steps: [] });
    expect(e.getSnapshot()).toMatchObject({ data: {}, status: { kind: 'closed' } });
    await e.flush();
    await r.flushAll();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect(s.calls).toHaveLength(1);
    expect(JSON.stringify(r.getSnapshot())).not.toContain('secret');
    r.dismissRemoved();
    expect(r.getSnapshot().removed).toBe(false);
  });

  it('the original identity keeps its text, also while no organisation is selected', () => {
    const r = new AutosaveRegistry();
    const e = open(r, fakeServer());
    e.edit('text', 'mine');
    r.keepOnly({ userId: 'user-a', organisationId: 'org-1' });
    r.keepOnly({ userId: 'user-a', organisationId: null });
    expect(e.getSnapshot().data).toEqual({ text: 'mine' });
    expect(r.getSnapshot().removed).toBe(false);
  });

  it('A6: leaving a step sends what is waiting; a failure is listed until it is settled', async () => {
    const r = new AutosaveRegistry();
    const s = fakeServer();
    const e = open(r, s);
    const leave = r.show(e);
    e.edit('text', 'last words');
    leave();
    expect(s.calls).toHaveLength(1);
    expect(r.getSnapshot().steps).toEqual([]); // an ordinary save in progress is no news
    await s.settle(new Error('offline'));
    expect(r.getSnapshot().steps).toMatchObject([{ recordId: 'rec', step: 1 }]);
    const back = r.show(open(r, s));
    expect(r.getSnapshot().steps).toEqual([]);
    expect(open(r, s).getSnapshot().data).toEqual({ text: 'last words' });
    back();
    await s.settle(saved(6));
    expect(r.getSnapshot().steps).toEqual([]);
    expect(r.pending()).toBe('none');
  });

  it('"Try again" outside the form keeps the step listed until the result is known', async () => {
    const r = new AutosaveRegistry();
    const s = fakeServer();
    const e = open(r, s);
    e.edit('text', 'one');
    void e.flush();
    await s.settle(new Error('offline'));
    const retried = r.retry(r.getSnapshot().steps[0].key);
    expect(r.getSnapshot().steps).toMatchObject([{ step: 1, snapshot: { status: { kind: 'saving' } } }]);
    await s.settle(saved(6));
    await retried;
    expect(r.getSnapshot().steps).toEqual([]);
  });

  it('reports the most uncertain state, and closing everything ends all sending', async () => {
    const r = new AutosaveRegistry();
    const s = fakeServer();
    const one = open(r, s);
    const two = open(r, s, { ...A, step: 2 });
    expect(r.pending()).toBe('none');
    two.edit('text', 'x');
    expect(r.pending()).toBe('unsaved');
    one.edit('text', 'y');
    void one.flush();
    expect(r.pending()).toBe('unconfirmed');
    r.closeAll();
    expect(r.pending()).toBe('none');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect(s.calls).toHaveLength(1); // only the one that had already been sent
    expect(open(r, s)).not.toBe(one);
  });
});

describe('fixed texts', () => {
  it('an unknown result never claims that nothing was changed or saved', () => {
    for (const t of [AUTOSAVE_TEXT.unknown, AUTOSAVE_TEXT.conflictAfterUnknown, AUTOSAVE_TEXT.leaveUnconfirmed]) {
      expect(t).not.toMatch(/nothing was|not saved|were not|cancelled/i);
    }
  });
});
