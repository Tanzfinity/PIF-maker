/**
 * The Chromium that prints PDFs, and the turn-taking of one server instance (D36).
 *
 * On Vercel there is no installed browser: @sparticuz/chromium carries a compressed one, which is unpacked
 * into the temporary folder once per instance. Elsewhere PDF_CHROMIUM_PATH or Playwright's own is used.
 */
import 'server-only';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { untilDeadline } from '@/lib/jobs/deadline';
import { JobError } from '@/lib/jobs/errors';

/** Kept on globalThis: routes that share a process may each load their own copy of this module. */
const state: { unpacking?: Promise<string>; last: Promise<unknown> } = ((globalThis as Record<symbol, unknown>)[
  Symbol.for('pif.pdf-browser')
] ??= { last: Promise.resolve() }) as never;

/**
 * The package only asks whether the file exists, so nobody may look while it is being written (a second
 * request would start half a browser, ETXTBSY), and an unpacking that failed must leave nothing behind.
 */
async function unpack(): Promise<string> {
  try {
    const { default: chromium } = await import('@sparticuz/chromium');
    chromium.setGraphicsMode = false;
    return await chromium.executablePath();
  } catch {
    // turbopackIgnore: otherwise the build takes the whole project for files this function needs.
    for (const name of ['chromium', 'fonts', 'al2023'])
      await rm(join(/* turbopackIgnore: true */ tmpdir(), name), { recursive: true, force: true }).catch(() => {});
    throw new JobError('BROWSER_UNAVAILABLE', 'the PDF browser could not be unpacked', true);
  }
}

/** Path of the browser, or undefined for Playwright's own. A configured path always wins. */
export async function chromiumPath(configured?: string): Promise<string | undefined> {
  if (configured) return configured;
  if (!process.env.VERCEL) return undefined;
  state.unpacking ??= unpack().catch((e) => {
    state.unpacking = undefined;
    throw e;
  });
  return state.unpacking;
}

/**
 * Runs `work` when every earlier call in this instance has ended. Vercel sends several requests to one
 * instance, and several browsers together could use up its memory. A caller whose deadline passes while it
 * waits gives up its turn without running.
 */
export async function oneAtATime<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const before = state.last;
  let done = () => {};
  const mine = new Promise<void>((resolve) => (done = resolve));
  state.last = before.then(() => mine);
  try {
    await untilDeadline(before, signal);
    return await work();
  } finally {
    done();
  }
}
