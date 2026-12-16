/**
 * Structured job log lines (Stage 4.3). Only identifiers, kinds, codes and numbers: never
 * customer content, document text, file names or error details from a provider.
 */
type Field = string | number | boolean | null | undefined;

export function jobLog(event: string, fields: Record<string, Field> = {}): void {
  const safe: Record<string, Field> = {};
  for (const [k, v] of Object.entries(fields)) {
    // Strings are codes or identifiers: keep them short and single-line.
    safe[k] = typeof v === 'string' ? v.replace(/[\r\n]/g, ' ').slice(0, 80) : v;
  }
  console.warn(JSON.stringify({ source: 'jobs', event, ...safe }));
}
