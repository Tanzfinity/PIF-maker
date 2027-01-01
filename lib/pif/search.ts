/** Search text from a list page's address: trimmed, and cut to a sensible length. */
export function searchText(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : (value ?? '')).trim().slice(0, 100);
}

/**
 * A PostgREST `or` filter: any of the columns contains the text. The text is customer input, so it is
 * escaped twice: for LIKE (% _ \) and for the quoted value of the filter (" \). PostgREST reads * as %
 * and has no escape for it, so it matches any one character instead.
 */
export function containsFilter(columns: string[], text: string): string {
  const like = text.replace(/[\\%_]/g, '\\$&').replaceAll('*', '_');
  const quoted = `"%${like.replace(/[\\"]/g, '\\$&')}%"`;
  return columns.map((c) => `${c}.ilike.${quoted}`).join(',');
}
