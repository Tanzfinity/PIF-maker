/**
 * Minimal, safe HTML building for the PDF template. Every interpolated value is escaped unless it
 * is explicitly marked as trusted markup with `raw()` (only used for markup this module builds).
 * Customer text never reaches the page unescaped, so a product called `<script>` prints as text.
 */
import { printableName } from '@/lib/validation/writing-systems';

export class Raw {
  constructor(readonly html: string) {}
  toString() {
    return this.html;
  }
}

export const raw = (html: string) => new Raw(html);

/**
 * Escapes for HTML. Characters the embedded font cannot draw (D44) are printed visibly as their code
 * point, [U+5B57], so the PDF never falls back to a host font and never drops a character.
 */
export function esc(v: unknown): string {
  return printableName(String(v ?? ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Part = Raw | string | number | null | undefined | false | Part[];

function render(v: Part): string {
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(render).join('');
  if (v instanceof Raw) return v.html;
  return esc(v);
}

/** Tagged template: `h\`<p>${text}</p>\`` escapes `text`; nested `h` results stay markup. */
export function h(strings: TemplateStringsArray, ...values: Part[]): Raw {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += render(values[i]);
  });
  return new Raw(out);
}

/** Escapes text and keeps the customer's line breaks. */
export function multiline(v: string | null | undefined): Raw {
  return raw(esc(v ?? '').replace(/\r?\n/g, '<br>'));
}
