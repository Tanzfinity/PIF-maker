/**
 * Pure checks on uploaded bytes (no I/O). Uploaded files are untrusted: the declared type is
 * verified against the file's own magic bytes, and PDFs are inspected for digital signatures
 * WITHOUT being parsed, rewritten or re-saved.
 */
import { createHash } from 'node:crypto';

export const ALLOWED_TYPES = {
  'application/pdf': 'PDF',
  'image/png': 'PNG image',
  'image/jpeg': 'JPEG image',
  'text/csv': 'CSV',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document (.docx)',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel workbook (.xlsx)',
} as const;
export type AllowedMime = keyof typeof ALLOWED_TYPES;

export function isAllowedMime(m: string): m is AllowedMime {
  return Object.hasOwn(ALLOWED_TYPES, m);
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const latin1 = (b: Uint8Array, max = b.length) =>
  Buffer.from(b.buffer, b.byteOffset, Math.min(max, b.length)).toString('latin1');

/** Detects the real type from the content. Returns null for anything not on the allow-list. */
export function detectType(bytes: Uint8Array): AllowedMime | null {
  if (bytes.length === 0) return null;
  // PDF: header within the first 1024 bytes (ISO 32000 allows leading bytes).
  if (latin1(bytes, 1024).includes('%PDF-')) return 'application/pdf';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const s = latin1(bytes);
    if (!s.includes('[Content_Types].xml')) return null;
    if (s.includes('word/')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (s.includes('xl/')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return null;
  }
  if (isPlainText(bytes)) return 'text/csv';
  return null;
}

function isPlainText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Refuse markup that a browser could render (served as attachment anyway; defence in depth).
    return !/<\s*(html|script|svg|iframe)\b/i.test(text.slice(0, 4096));
  } catch {
    return false;
  }
}

export type SignatureInfo = {
  count: number;
  sub_filters: string[];
  /** True when the last signature's byte range ends at the end of the file (no bytes appended). */
  last_covers_whole_file: boolean;
  /** PDF contains JavaScript or launch actions (recorded; the file is only ever served as a download). */
  active_content: boolean;
};

/**
 * Detects PDF digital signatures from /ByteRange entries. This is detection only: the signature is
 * NOT cryptographically validated, so the result never claims the signature is valid.
 */
export function inspectPdfSignatures(bytes: Uint8Array): { present: boolean; info: SignatureInfo } {
  const s = latin1(bytes);
  const ranges = [...s.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)].map((m) =>
    m.slice(1, 5).map(Number),
  );
  const subFilters = [...new Set([...s.matchAll(/\/SubFilter\s*\/([A-Za-z0-9.#_-]+)/g)].map((m) => m[1]))];
  const last = ranges.at(-1);
  return {
    present: ranges.length > 0,
    info: {
      count: ranges.length,
      sub_filters: subFilters.slice(0, 10),
      last_covers_whole_file: last ? last[2] + last[3] === bytes.length : false,
      active_content: /\/(JavaScript|JS|Launch)\b/.test(s),
    },
  };
}

/** Storage keys are derived from server-generated ids only, never from the filename. */
export const storageKeys = {
  quarantine: (org: string, documentId: string) => `${org}/${documentId}/original`,
  document: (org: string, documentId: string, sha256: string) => `${org}/${documentId}/${sha256}`,
  export: (org: string, requestId: string) => `${org}/${requestId}.zip`,
};

/** A filename that is safe in a Content-Disposition header and inside a ZIP. */
export function safeFilename(name: string): string {
  const cleaned = name
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 150);
  return cleaned || 'document';
}
