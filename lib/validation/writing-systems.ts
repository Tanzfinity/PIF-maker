/**
 * D44 (approved 2026-12-16): version 1 of the PIF supports text in the Latin, Greek and Cyrillic
 * writing systems, with their accents and combining marks, punctuation, symbols and scientific
 * notation, limited to what the embedded Inter font can draw (lib/validation/writing-systems-data.ts,
 * generated from the font files). Text that contains any other character is refused with a message
 * naming the field and the character. Nothing is ever stripped or replaced.
 *
 * Applies to user-entered text that can appear in a generated PIF. It does not apply to uploaded
 * files: an original document is never refused or changed because of its content or file name.
 * Runs in the browser (early feedback for typed, pasted and imported text) and on the server
 * (authoritative).
 */
import { ACCEPTED_RANGES } from './writing-systems-data';

export const SUPPORTED_SCRIPTS_TEXT = 'Latin, Greek and Cyrillic';

export function isAcceptedCodePoint(cp: number): boolean {
  let lo = 0;
  let hi = ACCEPTED_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = ACCEPTED_RANGES[mid];
    if (cp < a) hi = mid - 1;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}

export type Unsupported = { char: string; codePoint: string };

const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/** Every distinct character in `text` that a PIF cannot contain, in order of appearance. */
export function unsupportedCharacters(text: string | null | undefined): Unsupported[] {
  if (!text) return [];
  const out = new Map<number, Unsupported>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (!isAcceptedCodePoint(cp) && !out.has(cp)) out.set(cp, { char: ch, codePoint: hex(cp) });
  }
  return [...out.values()];
}

/** “字” (U+5B57). Invisible and control characters are named by code point only. */
export function describeCharacters(list: Unsupported[], max = 3): string {
  const shown = list
    .slice(0, max)
    .map((u) =>
      /^[\p{L}\p{N}\p{P}\p{S}\p{M}]$/u.test(u.char)
        ? `“${u.char}” (${u.codePoint})`
        : `an invisible character (${u.codePoint})`,
    );
  const more = list.length > max ? ` and ${list.length - max} more` : '';
  return `${shown.join(', ')}${more}`;
}

export function unsupportedMessage(field: string, list: Unsupported[]): string {
  return `${field}: contains ${list.length === 1 ? 'a character' : 'characters'} that cannot be printed in a PIF: ${describeCharacters(list)}. Version 1 supports ${SUPPORTED_SCRIPTS_TEXT} text. Nothing was saved; please change the text.`;
}

/** Field labels for messages, by form field name (shared by every PIF form). */
export const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  brand: 'Brand',
  category: 'Category',
  product_type: 'Product type',
  intended_purpose: 'Intended purpose',
  description: 'Description',
  manufacturer_name: 'Manufacturer name',
  manufacturer_address: 'Manufacturer address',
  manufacturer_country: 'Manufacturer country',
  notification_reference: 'Notification reference',
  formula_notes: 'Formula notes',
  method: 'Method of manufacture',
  manufacturing_site: 'Manufacturing site',
  gmp_statement: 'GMP statement',
  gmp_standard: 'GMP standard',
  safety_notes: 'Safety notes',
  claims: 'Claims',
  animal_testing_statement: 'Animal testing statement',
  declarations_notes: 'Declarations and notes',
  version_label: 'Version label',
  notes: 'Notes',
  trade_name: 'Trade name',
  inci_name: 'INCI name',
  cas_no: 'CAS number',
  concentration_original: 'Concentration as written',
  function: 'Function',
  supplier_name: 'Supplier',
  address: 'Address',
  country: 'Country',
  email: 'E-mail',
  phone: 'Telephone',
  legal_name: 'Legal name',
  trading_name: 'Trading name',
  registered_address: 'Registered address',
  sourceName: 'Source',
  sourceReference: 'Source reference',
  assessor_name: 'Safety assessor name',
};

export const fieldLabel = (key: string) => FIELD_LABELS[key] ?? key.replace(/_/g, ' ');

/** The first field (in the given order) whose value contains unsupported characters. */
export function findUnsupportedField(
  fields: Record<string, unknown>,
  label: (key: string) => string = fieldLabel,
): { field: string; label: string; characters: Unsupported[]; message: string } | null {
  for (const [key, v] of Object.entries(fields)) {
    if (typeof v !== 'string') continue;
    const characters = unsupportedCharacters(v);
    if (characters.length) {
      const l = label(key);
      return { field: key, label: l, characters, message: unsupportedMessage(l, characters) };
    }
  }
  return null;
}

/**
 * For display in the PDF of text that did not pass through the D44 input check: uploaded file names
 * (never refused, D44) and values saved before the check existed. A character a PIF cannot print is
 * shown as its code point, [U+5B57], visibly and never dropped. Stored values and files are unchanged.
 */
export function printableName(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    out += isAcceptedCodePoint(cp) ? ch : `[${hex(cp)}]`;
  }
  return out;
}
