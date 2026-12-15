/**
 * Text extraction for the assistant (P8): PDFs with a text layer and CSV files only. Images, Word
 * and Excel files are not readable by the assistant (no OCR or vision in Milestone 3).
 * The original bytes are only read, never modified or re-saved (ADR 0003).
 */
import { extractText, getDocumentProxy } from 'unpdf';

export const AI_READABLE_TYPES = ['application/pdf', 'text/csv'] as const;

export function isAiReadable(mime: string): boolean {
  return (AI_READABLE_TYPES as readonly string[]).includes(mime);
}

/** Pages of text, or null when the document has no usable text. */
export async function extractDocumentText(bytes: Uint8Array, mime: string): Promise<string[] | null> {
  let pages: string[];
  if (mime === 'text/csv') {
    try {
      pages = [new TextDecoder('utf-8', { fatal: true }).decode(bytes)];
    } catch {
      return null;
    }
  } else if (mime === 'application/pdf') {
    try {
      // A copy: pdf.js may transfer the buffer it is given. Only text is read; nothing is rendered.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { enableXfa: false });
      try {
        pages = (await extractText(pdf, { mergePages: false })).text;
      } finally {
        await pdf.loadingTask.destroy();
      }
    } catch {
      return null;
    }
  } else {
    return null;
  }
  return pages.join('').replace(/\s/g, '').length < 10 ? null : pages;
}
