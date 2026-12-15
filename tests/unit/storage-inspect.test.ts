import { describe, expect, it } from 'vitest';
import { detectType, inspectPdfSignatures, safeFilename, storageKeys } from '@/lib/storage/inspect';

const enc = (s: string) => new TextEncoder().encode(s);

describe('detectType (content, not the declared type)', () => {
  it('recognises allowed types by magic bytes', () => {
    expect(detectType(enc('%PDF-1.7\n...'))).toBe('application/pdf');
    expect(detectType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(detectType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectType(enc('INCI,Concentration\nAQUA,70\n'))).toBe('text/csv');
    const docx = enc('PK\u0003\u0004....[Content_Types].xml....word/document.xml');
    expect(detectType(docx)).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const xlsx = enc('PK\u0003\u0004....[Content_Types].xml....xl/workbook.xml');
    expect(detectType(xlsx)).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  it('rejects everything else, including markup and binaries', () => {
    expect(detectType(new Uint8Array())).toBeNull();
    expect(detectType(enc('<html><body>hi</body></html>'))).toBeNull();
    expect(detectType(enc('<svg onload="x()"></svg>'))).toBeNull();
    expect(detectType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // Windows executable
    expect(detectType(enc('PK\u0003\u0004 plain zip'))).toBeNull();
    expect(detectType(new Uint8Array([0xc3, 0x28]))).toBeNull(); // invalid UTF-8
  });
});

describe('inspectPdfSignatures (detection only)', () => {
  it('reports no signature for a plain PDF', () => {
    expect(inspectPdfSignatures(enc('%PDF-1.4\n%%EOF'))).toEqual({
      present: false,
      info: { count: 0, sub_filters: [], last_covers_whole_file: false, active_content: false },
    });
  });

  it('detects signatures, sub-filters, coverage and active content', () => {
    const body = '%PDF-1.7 /SubFilter /ETSI.CAdES.detached /ByteRange [0 10 20 5] /JavaScript (x)';
    const r = inspectPdfSignatures(enc(body));
    expect(r.present).toBe(true);
    expect(r.info.sub_filters).toEqual(['ETSI.CAdES.detached']);
    expect(r.info.active_content).toBe(true);
    expect(r.info.last_covers_whole_file).toBe(20 + 5 === body.length);
  });
});

describe('storage keys and filenames', () => {
  it('derive keys from ids only', () => {
    expect(storageKeys.quarantine('o', 'd')).toBe('o/d/original');
    expect(storageKeys.document('o', 'd', 'abc')).toBe('o/d/abc');
  });
  it('make filenames safe for headers and archives', () => {
    expect(safeFilename('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeFilename('a"b\r\n.pdf')).toBe('a_b_.pdf');
    expect(safeFilename('...')).toBe('document');
    expect(safeFilename('CPSR – Rose Cream.pdf')).toBe('CPSR – Rose Cream.pdf');
  });
});
