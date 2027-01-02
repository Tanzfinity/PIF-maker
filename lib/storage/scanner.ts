/**
 * Malware scanning interface (D4). The implementations here are:
 *   - `none`: no scanner configured. Returns `unavailable`; the upload stays quarantined. An
 *     unscanned file is NEVER reported as clean.
 *   - `clamav`: a local clamd (development and CI only; refused on Vercel by lib/config.ts).
 * The hosted scanner (`vercel_sandbox`, preview only) is in ./sandbox-scanner.ts.
 */
import { connect } from 'node:net';

export type ScanVerdict =
  | { verdict: 'clean'; engine: string }
  | { verdict: 'infected'; engine: string; signature: string }
  /** `unscannable`: the scanner works but cannot read this file in full (e.g. password-protected). */
  | { verdict: 'unavailable'; engine: string; reason?: 'unscannable' };

export interface MalwareScanner {
  readonly engine: string;
  /** Throws on a transient failure (the job retries); never returns `clean` unless scanned. */
  scan(bytes: Uint8Array, signal?: AbortSignal): Promise<ScanVerdict>;
}

export const noScanner: MalwareScanner = {
  engine: 'none',
  async scan() {
    return { verdict: 'unavailable', engine: 'none' };
  },
};

/** clamd INSTREAM protocol: chunks prefixed with a 4-byte big-endian length, then a zero chunk. */
export function clamavScanner(host: string, port: number, timeoutMs = 30_000): MalwareScanner {
  const engine = 'clamav';
  return {
    engine,
    scan(bytes) {
      return new Promise((resolve, reject) => {
        const socket = connect({ host, port });
        let reply = '';
        const fail = (e: Error) => {
          socket.destroy();
          reject(e);
        };
        socket.setTimeout(timeoutMs, () => fail(new Error('SCANNER_TIMEOUT')));
        socket.on('error', () => fail(new Error('SCANNER_UNREACHABLE')));
        socket.on('data', (d) => (reply += d.toString('utf8')));
        socket.on('end', () => {
          const line = reply.replace(/\0/g, '').trim();
          // e.g. "stream: OK" or "stream: Eicar-Test-Signature FOUND"
          const found = /^stream: (.+) FOUND$/.exec(line);
          if (line === 'stream: OK') resolve({ verdict: 'clean', engine });
          else if (found) resolve({ verdict: 'infected', engine, signature: found[1].slice(0, 200) });
          else reject(new Error('SCANNER_ERROR'));
        });
        socket.on('connect', () => {
          socket.write('zINSTREAM\0');
          const chunk = 64 * 1024;
          for (let i = 0; i < bytes.length; i += chunk) {
            const part = bytes.subarray(i, i + chunk);
            const len = Buffer.alloc(4);
            len.writeUInt32BE(part.length);
            socket.write(len);
            socket.write(part);
          }
          socket.end(Buffer.alloc(4));
        });
      });
    },
  };
}
