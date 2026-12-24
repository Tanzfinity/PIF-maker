/**
 * The save engines of this browser tab (WP1 §3.2, §3.7, §3.8). They stay in the tab's memory, so
 * unsaved text survives page refreshes, moves between pages and signing in again. An engine is
 * found only by user, organisation, record and step together: another user or organisation can
 * never reach it. On the server nothing is registered, because that memory is shared by requests.
 */
import {
  SectionAutosave,
  type AutosaveSnapshot,
  type SaveAttempt,
  type SaveIdentity,
  type SaveSectionResult,
  type SectionData,
  type SectionTarget,
} from './autosave';

type Entry = {
  key: string;
  engine: SectionAutosave;
  views: number;
  /** "Try again" in the notice is running: the step stays listed until the result is known. */
  retrying: boolean;
  unsubscribe: () => void;
};
/** A step with text that is not confirmed as saved and that no page is showing. */
export type UnsavedStep = { key: string; recordId: string; step: number; snapshot: AutosaveSnapshot };
export type RegistrySnapshot = { steps: readonly UnsavedStep[]; removed: boolean };

const EMPTY: RegistrySnapshot = { steps: [], removed: false };

export class AutosaveRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private removed = false;
  private snapshot = EMPTY;

  /** The engine of one step, created with the text the page loaded when there is none yet. */
  open(
    target: SectionTarget,
    data: SectionData,
    revision: number,
    send: (attempt: SaveAttempt, repeat: boolean) => Promise<SaveSectionResult>,
  ): SectionAutosave {
    const key = [target.userId, target.organisationId, target.recordId, target.step].join(':');
    const existing = this.entries.get(key);
    if (existing) return existing.engine;
    const engine = new SectionAutosave(Object.freeze({ ...target }), data, revision, send);
    this.entries.set(key, { key, engine, views: 0, retrying: false, unsubscribe: engine.subscribe(() => this.emit()) });
    return engine;
  }

  /** A page shows this engine. The returned function ends that and sends what is waiting. */
  show(engine: SectionAutosave) {
    const entry = [...this.entries.values()].find((e) => e.engine === engine);
    if (entry) entry.views++;
    this.emit();
    return () => {
      if (entry) entry.views--;
      void engine.flush();
      this.emit();
    };
  }

  /**
   * A page was rendered for this identity. Text of any other identity is dropped; the customer is
   * told if some of it was not confirmed as saved. Without a selected organisation only the user
   * is compared (the server refuses the save in any case).
   */
  keepOnly(identity: { userId: string; organisationId: string | null }) {
    for (const [key, { engine, unsubscribe }] of this.entries) {
      const t: SaveIdentity = engine.target;
      if (
        t.userId === identity.userId &&
        (identity.organisationId === null || t.organisationId === identity.organisationId)
      )
        continue;
      if (engine.getSnapshot().pending !== 'none') this.removed = true;
      unsubscribe();
      this.entries.delete(key);
      engine.close();
    }
    this.emit();
  }

  /** What is not confirmed as saved, over all steps. */
  pending(): AutosaveSnapshot['pending'] {
    const all = [...this.entries.values()].map((e) => e.engine.getSnapshot().pending);
    return all.includes('unconfirmed') ? 'unconfirmed' : all.includes('unsaved') ? 'unsaved' : 'none';
  }

  retry(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) return Promise.resolve();
    entry.retrying = true;
    return entry.engine.flush().finally(() => {
      entry.retrying = false;
      this.emit();
    });
  }

  flushAll(): Promise<unknown> {
    return Promise.all([...this.entries.values()].map((e) => e.engine.flush()));
  }

  /** Signing out or changing organisation: nothing typed before can be sent afterwards. */
  closeAll() {
    for (const { engine, unsubscribe } of this.entries.values()) {
      unsubscribe();
      engine.close();
    }
    this.entries.clear();
    this.emit();
  }

  dismissRemoved() {
    this.removed = false;
    this.emit();
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSnapshot = () => this.snapshot;
  readonly getServerSnapshot = () => EMPTY;

  private emit() {
    const steps = [...this.entries.values()]
      .filter((e) => e.views === 0 && (e.retrying || needsAttention(e.engine.getSnapshot())))
      .map((e) => ({
        key: e.key,
        recordId: e.engine.target.recordId,
        step: e.engine.target.step,
        snapshot: e.engine.getSnapshot(),
      }));
    if (!steps.length && !this.snapshot.steps.length && this.removed === this.snapshot.removed) return;
    this.snapshot = { steps, removed: this.removed };
    this.listeners.forEach((l) => l());
  }
}

/** Not an ordinary save in progress: the customer has to know, or do something. */
function needsAttention({ status }: AutosaveSnapshot) {
  return (
    status.kind === 'refused' ||
    status.kind === 'conflict' ||
    status.kind === 'identity' ||
    status.kind === 'unknown' ||
    (status.kind === 'saving' && status.slow)
  );
}

let tab: AutosaveRegistry | null = null;

/** The registry of this tab. In the browser only. */
export function tabRegistry(): AutosaveRegistry {
  if (typeof window === 'undefined') throw new Error('the autosave registry exists only in the browser');
  if (!tab) {
    const registry = (tab = new AutosaveRegistry());
    window.addEventListener('online', () => void registry.flushAll());
    window.addEventListener('beforeunload', (e) => {
      if (registry.pending() !== 'none') e.preventDefault();
    });
  }
  return tab;
}
