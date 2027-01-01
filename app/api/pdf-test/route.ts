/**
 * Test of Chromium on the hosting platform (D36, owner request of 1 January 2027). Prints one PDF from the
 * invented data of tests/fixtures/pif with the ordinary renderer. Preview deployments only, signed-in users
 * only. No database read beyond the session check, no write, no credit, no customer data; it does not use the
 * job queue or the generation switch, and final generation stays off (D37). To be removed once D36 is decided.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { getUser } from '@/lib/auth/session';
import { renderPif } from '@/lib/pdf/render';
import { SAMPLE_INGREDIENTS, sampleDocuments, sampleMeta, sampleSnapshot } from '@/tests/fixtures/pif/sample';
import { stage3Fixtures } from '@/tests/fixtures/pif/stage3';

export const maxDuration = 60;

let runs = 0;

/**
 * One unpacking per instance. The package only checks whether the file exists, so a second request that
 * arrives during the unpacking would start a half-written browser (ETXTBSY, found on the preview).
 */
let unpacking: Promise<string> | undefined;
function browserPath() {
  unpacking ??= import('@sparticuz/chromium').then(({ default: chromium }) => {
    chromium.setGraphicsMode = false;
    return chromium.executablePath();
  });
  unpacking.catch(() => (unpacking = undefined));
  return unpacking;
}
const MB = 1024 * 1024;

/** Memory of this process and the browser processes it started. Shared pages count more than once. */
function residentMb() {
  let pages = 0;
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      pages += Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]);
    } catch {
      // ended meanwhile
    }
  }
  return Math.round((pages * 4096) / MB);
}

function folderMb(dir: string): number {
  let size = 0;
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    try {
      size += f.isDirectory() ? folderMb(join(dir, f.name)) : statSync(join(dir, f.name)).size / MB;
    } catch {
      // removed meanwhile, or not readable
    }
  }
  return Math.round(size);
}

function sample(name: string) {
  if (name === 'large') {
    const ingredients = Array.from({ length: 300 }, (_, i) => {
      const x = SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length];
      return { ...x, inci: `${x.inci} ${i + 1}` };
    });
    return { snapshot: sampleSnapshot({ ingredients, documents: sampleDocuments(120) }), meta: sampleMeta() };
  }
  return stage3Fixtures().find((f) => f.name === name);
}

export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return new Response(null, { status: 404 });
  if (!(await getUser())) return new Response('Sign in first.', { status: 401 });
  const params = new URL(request.url).searchParams;
  const s = sample(params.get('sample') ?? 'GB');
  if (!s) return new Response('Unknown sample.', { status: 400 });

  const run = ++runs;
  let peak = 0;
  const timer = setInterval(() => (peak = Math.max(peak, residentMb())), 100);
  const started = performance.now();
  const facts: Record<string, unknown> = {
    run_of_this_instance: run,
    instance_age_s: Math.round(process.uptime()),
    node: process.version,
    cpus: availableParallelism(),
    memory_mb: Math.round(totalmem() / MB),
  };
  try {
    const executablePath = await browserPath();
    facts.unpack_ms = Math.round(performance.now() - started);
    const r = await renderPif(s.snapshot, s.meta, { executablePath });
    Object.assign(facts, { render_ms: r.durationMs, pages: r.pages, passes: r.passes, chromium: r.chromiumVersion });
    Object.assign(facts, { bytes: r.bytes.length, total_ms: Math.round(performance.now() - started) });
    Object.assign(facts, { peak_memory_mb: Math.max(peak, residentMb()), tmp_mb: folderMb(tmpdir()) });
    return new Response(new Uint8Array(r.bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="pif-test-invented-data.pdf"',
        'Cache-Control': 'no-store',
        'X-Pdf-Test': JSON.stringify(facts),
      },
    });
  } catch (e) {
    // Invented data only, so the message can be shown.
    const error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 1500) : 'unknown';
    Object.assign(facts, { error, total_ms: Math.round(performance.now() - started), peak_memory_mb: peak });
    return Response.json(facts, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    clearInterval(timer);
  }
}
