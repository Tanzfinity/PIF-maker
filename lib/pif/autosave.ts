/**
 * WP1 reliable autosave (docs/specifications/reliable-autosave-and-generation-retry-specification.md
 * §3): the save contract shared with the server, the fixed customer texts, and the save engine of
 * one wizard step. No React and no browser API, so the rules are unit-tested directly.
 *
 * Text lives in memory only: never in local or session storage, a URL or a log.
 */

/** Who typed the text. Fixed for the whole life of an engine and of every attempt. */
export type SaveIdentity = { userId: string; organisationId: string };
export type SectionTarget = SaveIdentity & { recordId: string; step: number };

export type SectionData = Readonly<Record<string, string>>;

/** Exactly what was, or is about to be, sent. Never changed after it was created. */
export type SaveAttempt = SectionTarget & { baseRevision: number; data: SectionData };

export type IdentityProblem = 'signed_out' | 'user_changed' | 'organisation_changed';

/**
 * The result of one save request (§3.3).
 *   saved     stored, or proved to be stored already
 *   refused   this attempt was definitely not stored
 *   conflict  someone else's change, or one that cannot be proved to be this attempt
 *   identity  refused before anything was read or written: not the person or organisation that typed it
 *   unknown   the write may have been committed
 */
export type SaveSectionResult =
  | { outcome: 'saved'; revision: number; savedAt: string; completeness: 'updated' | 'pending' }
  | { outcome: 'refused'; error: string; field?: string }
  | { outcome: 'conflict'; error: string }
  | { outcome: 'identity'; reason: IdentityProblem; error: string }
  | { outcome: 'unknown'; error: string };

const UNCONFIRMED = 'We could not confirm that your last change was saved.';

export const AUTOSAVE_TEXT = /* i18n */ {
  queued: 'Unsaved changes…',
  saving: 'Saving…',
  slow: 'Saving is taking longer than usual. Keep this page open. Your text is still here.',
  completenessPending: 'The list of missing items could not be updated. It is checked again on the review step.',
  unknown: `${UNCONFIRMED} Your text is still here.`,
  signed_out:
    'You are not signed in, so saving is paused. Keep this page open, sign in with the same account in a new tab, then choose Try again. Your text is still here.',
  user_changed:
    'A different account is now signed in, so these changes cannot be saved from here. They belong to the account that typed them. Sign in with that account in a new tab, then choose Try again.',
  organisation_changed:
    'You are not working for the organisation of this PIF at the moment, so these changes cannot be saved. Choose that organisation in a new tab, then choose Try again. Your text is still here.',
  conflictAfterUnknown:
    'This was changed in another window or by a colleague. We could not confirm whether your last change was stored before that. Reload to see the latest version.',
  closed: 'This form is closed. Reload the page to continue editing.',
  removed:
    'Unsaved changes made under a different account or organisation were removed from this tab. They were not saved under the current one.',
  leaveFinishing: 'Finishing your last save…',
  leaveUnsaved: 'You have changes that are not saved. If you continue, they will be lost.',
  leaveUnconfirmed:
    'A save was sent, but we have not received confirmation. It cannot be recalled and may still be stored. If you continue, any changes typed after it will be lost.',
} as const;

/** The unknown result with the reason the server could give, without claiming what happened. */
export const unknownBecause = (reason: string) => `${UNCONFIRMED} ${reason} Your text is still here.`;

export type AutosaveStatus =
  | { kind: 'idle' }
  /** Typed, not handed over yet. */
  | { kind: 'queued' }
  /** Handed over; no answer yet. Nothing in the application can recall it. */
  | { kind: 'saving'; slow: boolean }
  | { kind: 'saved'; at: string; completeness: 'updated' | 'pending' }
  | { kind: 'refused'; text: string; field?: string }
  | { kind: 'conflict'; text: string }
  | { kind: 'identity'; reason: IdentityProblem; text: string }
  | { kind: 'unknown'; text: string }
  | { kind: 'closed' };

export type AutosaveSnapshot = {
  data: SectionData;
  /** Fields edited since this text was loaded. */
  edited: ReadonlySet<string>;
  status: AutosaveStatus;
  /** 'none': everything confirmed. 'unsaved': not stored. 'unconfirmed': something sent may be stored. */
  pending: 'none' | 'unsaved' | 'unconfirmed';
};

export const AUTOSAVE_MS = 1200;
export const SLOW_MS = 20_000;

type Send = (attempt: SaveAttempt, repeat: boolean) => Promise<SaveSectionResult>;

export class SectionAutosave {
  private data: SectionData;
  private edited: ReadonlySet<string> = new Set();
  private status: AutosaveStatus = { kind: 'idle' };
  /** Text typed since the last attempt was created. */
  private dirty = false;
  /** The attempt whose result is not known: open, or its answer was lost (S2, S3). */
  private unconfirmed: SaveAttempt | null = null;
  /** The conflict settled a repeat: nobody can say whether the first request was stored. */
  private uncertain = false;
  private stopped: 'conflict' | 'closed' | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The newest text a page refresh offered while a save was open. */
  private offered: { revision: number; data: SectionData } | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: AutosaveSnapshot;

  constructor(
    readonly target: Readonly<SectionTarget>,
    data: SectionData,
    private revision: number,
    private readonly send: Send,
  ) {
    this.data = data;
    this.snapshot = this.build();
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSnapshot = () => this.snapshot;

  edit(name: string, value: string) {
    if (this.stopped === 'closed') return;
    this.data = { ...this.data, [name]: value };
    if (!this.edited.has(name)) this.edited = new Set(this.edited).add(name);
    this.dirty = true;
    // An open save keeps its own status: saying "unsaved" would hide that something was sent.
    if (!this.stopped && !this.running) this.status = { kind: 'queued' };
    this.emit();
    this.clearTimer();
    this.timer = setTimeout(() => void this.flush(), AUTOSAVE_MS);
  }

  /** Sends what is waiting, one request at a time. Also "Try again". Never rejects. */
  flush(): Promise<void> {
    this.clearTimer();
    if (this.running) return this.running;
    if (this.stopped || (!this.dirty && !this.unconfirmed)) return Promise.resolve();
    this.running = this.run().finally(() => {
      this.running = null;
      this.applyOffer();
    });
    return this.running;
  }

  /** What a page refresh delivered (§3.6). Never replaces text that is not confirmed as saved. */
  adopt(revision: number, data: SectionData) {
    if (this.stopped || revision <= this.revision) return;
    if (this.running) {
      if (!this.offered || revision > this.offered.revision) this.offered = { revision, data };
      return;
    }
    if (this.dirty || this.unconfirmed) return;
    this.revision = revision;
    this.data = data;
    this.edited = new Set();
    this.status = { kind: 'idle' };
    this.emit();
  }

  /**
   * Ends this engine for good and drops its text. A save already sent is not recalled; its result
   * is ignored and nothing is ever sent again.
   */
  close() {
    this.clearTimer();
    this.stopped = 'closed';
    this.dirty = false;
    this.unconfirmed = null;
    this.uncertain = false;
    this.offered = null;
    this.data = {};
    this.edited = new Set();
    this.status = { kind: 'closed' };
    this.emit();
  }

  private async run() {
    let saved: Extract<SaveSectionResult, { outcome: 'saved' }> | null = null;
    while (!this.stopped && (this.unconfirmed || this.dirty)) {
      const repeat = this.unconfirmed !== null;
      if (!this.unconfirmed) {
        this.unconfirmed = Object.freeze({
          ...this.target,
          baseRevision: this.revision,
          data: Object.freeze(Object.fromEntries(Object.entries(this.data).filter(([, v]) => v !== ''))),
        });
        this.dirty = false;
      }
      const res = await this.request(this.unconfirmed, repeat);
      if (this.isClosed()) return;
      switch (res.outcome) {
        case 'saved':
          this.unconfirmed = null;
          this.revision = res.revision;
          saved = res;
          break;
        case 'refused':
          this.unconfirmed = null;
          if (this.dirty) break; // settled, and newer typing is waiting: send that instead
          this.dirty = true;
          return this.set({ kind: 'refused', text: res.error, field: res.field });
        case 'conflict':
          this.unconfirmed = null;
          this.dirty = true;
          this.stopped = 'conflict';
          this.uncertain = repeat;
          return this.set({ kind: 'conflict', text: res.error });
        case 'identity':
          // Refused before any write: a first attempt was not stored; a repeat proves nothing.
          if (!repeat) {
            this.unconfirmed = null;
            this.dirty = true;
          }
          return this.set({ kind: 'identity', reason: res.reason, text: res.error });
        case 'unknown':
          return this.set({ kind: 'unknown', text: res.error });
      }
    }
    if (saved) this.set({ kind: 'saved', at: saved.savedAt, completeness: saved.completeness });
  }

  private async request(attempt: SaveAttempt, repeat: boolean): Promise<SaveSectionResult> {
    this.set({ kind: 'saving', slow: false });
    const slow = setTimeout(() => {
      if (!this.stopped) this.set({ kind: 'saving', slow: true });
    }, SLOW_MS);
    const lost: SaveSectionResult = { outcome: 'unknown', error: AUTOSAVE_TEXT.unknown };
    try {
      const res = (await this.send(attempt, repeat)) as SaveSectionResult | undefined;
      return res && OUTCOMES.has(res.outcome) ? res : lost;
    } catch {
      return lost;
    } finally {
      clearTimeout(slow);
    }
  }

  private applyOffer() {
    const offer = this.offered;
    this.offered = null;
    if (offer) this.adopt(offer.revision, offer.data);
  }

  private isClosed() {
    return this.stopped === 'closed';
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(status: AutosaveStatus) {
    this.status = status;
    this.emit();
  }

  private build(): AutosaveSnapshot {
    const pending = this.unconfirmed || this.uncertain ? 'unconfirmed' : this.dirty ? 'unsaved' : 'none';
    return { data: this.data, edited: this.edited, status: this.status, pending };
  }

  private emit() {
    this.snapshot = this.build();
    this.listeners.forEach((l) => l());
  }
}

const OUTCOMES: ReadonlySet<string> = new Set<SaveSectionResult['outcome']>([
  'saved',
  'refused',
  'conflict',
  'identity',
  'unknown',
]);
