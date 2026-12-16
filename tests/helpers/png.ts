/**
 * Minimal greyscale image helpers for the PDF visual regression tests: reads pdftoppm's PGM
 * output and writes/reads 8-bit greyscale PNG baselines (filter type 0 only), so baselines can
 * be viewed on GitHub without an image library.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export type Grey = { width: number; height: number; data: Uint8Array };

export function readPgm(buf: Buffer): Grey {
  const header = buf.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
  if (!header || header[3] !== '255') throw new Error('not an 8-bit PGM');
  const [, w, h] = header;
  return { width: Number(w), height: Number(h), data: new Uint8Array(buf.subarray(header[0].length)) };
}

const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

export function writePng(img: Grey): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.alloc((img.width + 1) * img.height);
  for (let y = 0; y < img.height; y++)
    Buffer.from(img.data.buffer, img.data.byteOffset + y * img.width, img.width).copy(raw, y * (img.width + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function readPng(buf: Buffer): Grey {
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 0) throw new Error('baseline must be 8-bit greyscale');
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    if (raw[y * (width + 1)] !== 0) throw new Error('baseline uses an unsupported PNG filter');
    out.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, data: out };
}

/** Share of pixels whose grey level differs by more than `threshold` (0–255). */
export function diffRatio(a: Grey, b: Grey, threshold = 48): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.data.length; i++) if (Math.abs(a.data[i] - b.data[i]) > threshold) n++;
  return n / a.data.length;
}

/** Greyscale picture of where two images differ (black = different), for review. */
export function diffImage(a: Grey, b: Grey, threshold = 48): Grey {
  const data = new Uint8Array(a.data.length).fill(255);
  for (let i = 0; i < a.data.length; i++) if (Math.abs(a.data[i] - (b.data[i] ?? 255)) > threshold) data[i] = 0;
  return { width: a.width, height: a.height, data };
}
