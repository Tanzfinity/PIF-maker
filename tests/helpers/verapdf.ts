/**
 * veraPDF (D43): validates PDFs against PDF/UA-1 and PDF/A-2b, each profile in its own run.
 * VERAPDF_CMD may name a local veraPDF CLI; otherwise the official Docker image is used
 * (verapdf/cli, pinned by VERAPDF_IMAGE). In CI an unavailable validator fails the tests.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

export type Flavour = 'ua1' | '2b';
export type VeraResult = {
  compliant: boolean;
  failed: { clause: string; test: string; checks: number; description: string }[];
};

export const VERAPDF_IMAGE = process.env.VERAPDF_IMAGE ?? 'verapdf/cli:v1.30.4';

export function verapdfAvailable(): boolean {
  if (process.env.VERAPDF_CMD) return spawnSync(process.env.VERAPDF_CMD, ['--version']).status === 0;
  return spawnSync('docker', ['image', 'inspect', VERAPDF_IMAGE], { stdio: 'ignore' }).status === 0;
}

/** Validates every file (all in one directory) against one profile; results by file name. */
export function verapdf(files: string[], flavour: Flavour): Map<string, VeraResult> {
  const dir = dirname(files[0]);
  if (files.some((f) => dirname(f) !== dir)) throw new Error('verapdf: files must share one directory');
  const args = ['-f', flavour, '--format', 'xml', '--maxfailuresdisplayed', '3'];
  const xml = process.env.VERAPDF_CMD
    ? run(process.env.VERAPDF_CMD, [...args, ...files])
    : run('docker', [
        'run',
        '--rm',
        '-v',
        `${dir}:/data:ro`,
        VERAPDF_IMAGE,
        ...args,
        ...files.map((f) => `/data/${basename(f)}`),
      ]);
  const out = new Map<string, VeraResult>();
  for (const job of xml.split('<job>').slice(1)) {
    const name = basename(job.match(/<item[^>]*>\s*<name>([^<]+)<\/name>/)?.[1] ?? '');
    const compliant = job.match(/isCompliant="(\w+)"/)?.[1] === 'true';
    const failed = [...job.matchAll(/<rule [^>]*?status="failed"[^>]*>[\s\S]*?<\/rule>/g)].map((m) => ({
      clause: m[0].match(/clause="([^"]+)"/)?.[1] ?? '',
      test: m[0].match(/testNumber="(\d+)"/)?.[1] ?? '',
      checks: Number(m[0].match(/failedChecks="(\d+)"/)?.[1] ?? 0),
      description: m[0].match(/<description>([^<]*)/)?.[1] ?? '',
    }));
    out.set(name, { compliant, failed });
  }
  return out;
}

function run(cmd: string, args: string[]): string {
  // veraPDF exits non-zero when a file is not compliant; the XML report is still complete.
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const out = (e as { stdout?: string }).stdout;
    if (out && out.includes('<job>')) return out;
    throw e;
  }
}
