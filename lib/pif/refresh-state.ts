/**
 * What the versions page waits for and announces (WP2 §4.6). A key is `<version>/<attempt>`, so that a
 * result is announced for the attempt that ended, and a following attempt for the same version is a new
 * one with its own period of refreshing.
 */
export type RefreshState = {
  active: string[];
  /** Ended while this page was open, since the last attempt started. */
  ended: string[];
  /** The page has stopped refreshing by itself while something is still active. */
  stopped: boolean;
  /** The customer pressed "Check again": the button stays, so that keyboard focus is not lost. */
  asked: boolean;
  /** A new number starts a new two-minute period of refreshing. */
  round: number;
};

export const initialRefresh = (active: string[] | null): RefreshState => ({
  active: active ?? [],
  ended: [],
  stopped: false,
  asked: false,
  round: 0,
});

/** `active` as just read; null when it could not be read, which ends nothing. */
export function onActive(s: RefreshState, active: string[] | null): RefreshState {
  if (!active) return s;
  const ended = s.active.filter((k) => !active.includes(k));
  const started = active.some((k) => !s.active.includes(k));
  if (!ended.length && !started) return s;
  return {
    active,
    ended: started ? ended : [...s.ended, ...ended],
    stopped: s.stopped && active.length > 0 && !started,
    asked: s.asked && active.length > 0,
    round: started ? s.round + 1 : s.round,
  };
}

export const onStopped = (s: RefreshState): RefreshState => ({ ...s, stopped: true });
export const onCheckAgain = (s: RefreshState): RefreshState => ({
  ...s,
  stopped: false,
  asked: true,
  round: s.round + 1,
});

export function refreshText(s: RefreshState, results: Record<string, string>): string {
  const waiting = s.stopped ? 'This page has stopped updating by itself.' : 'This page updates by itself.';
  // Two attempts in a row for one version can have the same text to announce: said once.
  const ended = new Set(s.ended.map((k) => results[k] ?? results[k.split('/')[0]]));
  return [...ended, s.active.length ? waiting : ''].filter(Boolean).join(' ');
}
