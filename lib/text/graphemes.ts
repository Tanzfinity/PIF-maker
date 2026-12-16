/**
 * Grapheme-safe text helpers (Milestone 6 Stage 3, PDF-L3). A user-perceived character can be
 * several code points (a letter with combining accents, a flag, an emoji sequence) and a code point
 * can be two UTF-16 units; `String.prototype.slice` can cut through either. These never do.
 */
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export const graphemes = (text: string): string[] => [...segmenter.segment(text)].map((x) => x.segment);

/** At most `max` graphemes; when shortened, the last one is replaced by `ellipsis` (if given). */
export function truncateGraphemes(text: string, max: number, ellipsis = '…'): string {
  const parts = graphemes(text);
  if (parts.length <= max) return text;
  const keep = ellipsis ? Math.max(0, max - 1) : max;
  return `${parts.slice(0, keep).join('').trimEnd()}${ellipsis}`;
}
