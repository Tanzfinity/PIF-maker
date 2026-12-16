/**
 * Server-side D44 check for every action that stores text which can appear in a generated PIF.
 * Throws UnsupportedTextError (a field-level message) before anything is written.
 */
import { UnsupportedTextError } from '@/lib/documents/errors';
import { fieldLabel, findUnsupportedField } from './writing-systems';

export function assertPifText(fields: Record<string, unknown>, labels: Record<string, string> = {}) {
  const bad = findUnsupportedField(fields, (k) => labels[k] ?? fieldLabel(k));
  if (bad) throw new UnsupportedTextError(bad.field, bad.message);
}
