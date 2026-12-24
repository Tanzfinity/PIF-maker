/**
 * Reads a whole list although the API returns at most `max_rows` (1,000) rows per request (WP2).
 * A list that cannot be read to its end is reported as incomplete, never as if it were whole.
 */
export type Listing<T> = { rows: T[]; complete: boolean };

type Page = { data: unknown[] | null; error: unknown; count: number | null };
const PAGE = 500;
const MAX_PAGES = 20;

/**
 * `page` must request an exact count and a fixed order. Null: nothing could be read. A row that is
 * inserted while the pages are read can move others, so rows are counted once and the total compared.
 */
export async function readAll<T extends { id: string }>(
  page: (from: number, to: number) => PromiseLike<Page>,
): Promise<Listing<T> | null> {
  const rows = new Map<string, T>();
  let from = 0;
  for (let n = 0; n < MAX_PAGES; n++) {
    const { data, error, count } = await page(from, from + PAGE - 1);
    if (error || !data || count === null) return n === 0 ? null : { rows: [...rows.values()], complete: false };
    for (const r of data as T[]) rows.set(r.id, r);
    from += data.length;
    if (from >= count) return { rows: [...rows.values()], complete: rows.size >= count };
    if (!data.length) break;
  }
  return { rows: [...rows.values()], complete: false };
}
