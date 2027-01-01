import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pack = vi.hoisted(() => ({ executablePath: vi.fn<() => Promise<string>>() }));
vi.mock('@sparticuz/chromium', () => ({ default: pack }));

const load = async () => {
  vi.resetModules();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('pif.pdf-browser')];
  return import('@/lib/pdf/browser');
};
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('the PDF browser', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pif-browser-'));
    vi.stubEnv('TMPDIR', dir);
    pack.executablePath.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses the configured path first, and the package on Vercel only', async () => {
    const { chromiumPath } = await load();
    vi.stubEnv('VERCEL', '');
    expect(await chromiumPath('')).toBeUndefined();
    expect(await chromiumPath('/a/chrome')).toBe('/a/chrome');
    vi.stubEnv('VERCEL', '1');
    expect(await chromiumPath('/a/chrome')).toBe('/a/chrome');
    expect(pack.executablePath).not.toHaveBeenCalled();
    pack.executablePath.mockResolvedValue('/tmp/chromium');
    expect(await chromiumPath('')).toBe('/tmp/chromium');
  });

  it('unpacks once for requests that arrive together', async () => {
    const { chromiumPath } = await load();
    vi.stubEnv('VERCEL', '1');
    pack.executablePath.mockImplementation(async () => (await tick(), '/tmp/chromium'));
    expect(await Promise.all([chromiumPath(), chromiumPath(), chromiumPath()])).toEqual(Array(3).fill('/tmp/chromium'));
    expect(pack.executablePath).toHaveBeenCalledTimes(1);
  });

  it('a failed unpacking can be retried and leaves no half-written browser behind', async () => {
    const { chromiumPath } = await load();
    vi.stubEnv('VERCEL', '1');
    const file = join(dir, 'chromium');
    pack.executablePath.mockImplementationOnce(async () => {
      writeFileSync(file, 'half');
      throw new Error('disk full');
    });
    await expect(chromiumPath()).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE', retryable: true });
    expect(existsSync(file)).toBe(false);
    pack.executablePath.mockResolvedValue(file);
    expect(await chromiumPath()).toBe(file);
  });
});

describe('one PDF at a time', () => {
  it('runs in order, one by one, also after a failure', async () => {
    const { oneAtATime } = await load();
    let running = 0;
    const order: number[] = [];
    const results = await Promise.allSettled(
      [0, 1, 2, 3].map((n) =>
        oneAtATime(async () => {
          expect(++running).toBe(1);
          await tick();
          running--;
          order.push(n);
          if (n === 1) throw new Error('render failed');
          return n;
        }),
      ),
    );
    expect(order).toEqual([0, 1, 2, 3]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  });

  it('holds for two copies of the module in one process', async () => {
    const a = await load();
    vi.resetModules();
    const b = await import('@/lib/pdf/browser');
    expect(b.oneAtATime).not.toBe(a.oneAtATime);
    const order: string[] = [];
    await Promise.all([
      a.oneAtATime(async () => (await tick(), order.push('a'))),
      b.oneAtATime(async () => order.push('b')),
    ]);
    expect(order).toEqual(['a', 'b']);
  });

  it('a caller whose deadline passes while waiting never runs, and the next one still waits its turn', async () => {
    const { oneAtATime } = await load();
    const events: string[] = [];
    let finish = () => {};
    const first = oneAtATime(async () => {
      await new Promise<void>((r) => (finish = r));
      events.push('first');
    });
    const late = new AbortController();
    const second = oneAtATime(async () => events.push('second'), late.signal);
    const third = oneAtATime(async () => events.push('third'));
    late.abort();
    await expect(second).rejects.toMatchObject({ code: 'DEADLINE_EXCEEDED', retryable: true });
    await tick();
    expect(events).toEqual([]);
    finish();
    await Promise.all([first, third]);
    expect(events).toEqual(['first', 'third']);
  });
});
