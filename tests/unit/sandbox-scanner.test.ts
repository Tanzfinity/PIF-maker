import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { sandboxScanner, readReport, CANARY_PATH, UPLOAD_PATH, IMAGE_PREFIX, SCAN_PREFIX } =
  await import('@/lib/storage/sandbox-scanner');
const { serverEnvSchema } = await import('@/lib/config');

const HOUR = 3_600_000;
const NOW = Date.UTC(2027, 0, 2, 12);
const canary = `${CANARY_PATH}: Eicar-Test-Signature FOUND`;
const upload = (r: string) => `${UPLOAD_PATH}: ${r}`;
const ok = [canary, upload('OK')].join('\n');

type Row = { name: string; createdAt: number; status: string; currentSnapshotId?: string };
type Cfg = {
  scan?: { exitCode: number; out: string } | Error;
  /** Exit code of the installation; undefined while it is still running. */
  build?: number | 'running';
  images?: Row[];
  snapshotFails?: boolean;
  snapshotHangs?: boolean;
};

/** An in-memory stand-in for Vercel Sandbox that records every call. */
function fake(cfg: Cfg = {}) {
  const calls: string[] = [];
  const created: Record<string, unknown>[] = [];
  const files: { path: string; content: Uint8Array | string }[] = [];
  const deleted: { name: string; opts: unknown }[] = [];
  const rows = [...(cfg.images ?? [])];
  const handle = (name: string) => ({
    name,
    async runCommand(p: { cmd: string; args: string[]; detached?: boolean }) {
      const building = name.startsWith(IMAGE_PREFIX);
      if (building && p.cmd === 'bash') {
        calls.push('build');
        expect(p.detached).toBe(true);
        return {};
      }
      if (building) {
        const done = cfg.build !== 'running';
        return { exitCode: done ? 0 : 1, output: async () => (done ? `${cfg.build ?? 0}\n` : '') };
      }
      calls.push('scan');
      const r = cfg.scan ?? { exitCode: 1, out: ok };
      if (r instanceof Error) throw r;
      expect(p.cmd).toBe('clamscan');
      // It must look exactly where the files were written.
      expect(p.args.filter((a) => a.startsWith('/')).sort()).toEqual(files.map((f) => f.path).sort());
      return { exitCode: r.exitCode, output: async () => r.out };
    },
    async writeFiles(f: typeof files) {
      files.push(...f);
    },
    async snapshot() {
      calls.push('snapshot');
      if (cfg.snapshotFails) throw new Error('quota');
      if (cfg.snapshotHangs) return new Promise<never>(() => undefined);
      rows.push({ name, createdAt: NOW, status: 'stopped', currentSnapshotId: 'snap_new' });
      return { snapshotId: 'snap_new' };
    },
    async delete(opts: unknown) {
      deleted.push({ name, opts });
    },
  });
  const api = {
    async list(p: { namePrefix: string }) {
      return { sandboxes: rows.filter((r) => r.name.startsWith(p.namePrefix)) };
    },
    async create(p: Record<string, unknown>) {
      created.push(p);
      return handle(String(p.name));
    },
    async get(p: { name: string }) {
      return handle(p.name);
    },
  };
  return { api, calls, created, files, deleted };
}
const image = (ageHours: number, over: Partial<Row> = {}): Row => ({
  name: `${IMAGE_PREFIX}${NOW - ageHours * HOUR}`,
  createdAt: NOW - ageHours * HOUR,
  status: 'stopped',
  currentSnapshotId: `snap_${ageHours}`,
  ...over,
});
/** Passes the waiting time at once. */
const wait = async (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
};
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());
const run = (f: ReturnType<typeof fake>, bytes = new Uint8Array([1, 2, 3])) =>
  sandboxScanner({ api: f.api as never, now: () => NOW, wait }).scan(bytes);

describe('reading the scanner report', () => {
  it('is clean only when the test virus was found and the file was checked', () => {
    expect(readReport(1, ok)).toEqual({ verdict: 'clean', engine: 'clamav-sandbox' });
  });
  it.each([
    ['nothing at all', 0, ''],
    ['the file checked but the test virus missed', 0, upload('OK')],
    [
      'the test virus reported as fine',
      0,
      [canary.replace('Eicar-Test-Signature FOUND', 'OK'), upload('OK')].join('\n'),
    ],
    ['the test virus found but no line for the file', 1, canary],
    ['an error exit', 2, ok],
    ['a killed scan', 137, ok],
    ['an unreadable file', 1, [canary, upload("Can't read file ERROR")].join('\n')],
  ])('throws for %s, so the file stays on hold', (_n, code, out) => {
    expect(() => readReport(code, out)).toThrow(/^SCANNER_/);
  });
  it('reports a virus with its name', () => {
    expect(readReport(1, [canary, upload('Win.Test.EICAR_HDB-1 FOUND')].join('\n'))).toMatchObject({
      verdict: 'infected',
      signature: 'Win.Test.EICAR_HDB-1',
    });
  });
  it.each(['Heuristics.Encrypted.PDF', 'Heuristics.Limits.Exceeded.MaxScanSize'])(
    'holds a file it could not read in full (%s)',
    (s) => {
      expect(readReport(1, [canary, upload(`${s} FOUND`)].join('\n'))).toMatchObject({
        verdict: 'unavailable',
        reason: 'unscannable',
      });
    },
  );
});

describe('one scan in an isolated machine', () => {
  it('uses the ready image, in Frankfurt, with no internet and nothing kept', async () => {
    const f = fake({ images: [image(2)] });
    expect((await run(f)).verdict).toBe('clean');
    expect(f.calls).toEqual(['scan']);
    expect(f.created[0]).toMatchObject({
      region: 'fra1',
      persistent: false,
      networkPolicy: 'deny-all',
      source: { type: 'snapshot', snapshotId: 'snap_2' },
    });
    expect(f.files.map((x) => x.path).sort()).toEqual([CANARY_PATH, UPLOAD_PATH].sort());
    expect(f.deleted).toEqual([
      { name: f.created[0].name, opts: expect.not.objectContaining({ deleteOrphanSnapshots: true }) },
    ]);
  });
  it('deletes the machine when the scan fails, and never says clean', async () => {
    const f = fake({ images: [image(2)], scan: new Error('boom') });
    await expect(run(f)).rejects.toThrow('SCANNER_UNREACHABLE');
    expect(f.deleted.map((d) => d.name)).toContain(f.created[0].name);
  });
  it.each([
    ['a broken database', { exitCode: 2, out: 'ERROR: bad database' }],
    ['no scanner installed', { exitCode: 127, out: '' }],
    ['a scanner that cannot start', new Error('boom')],
  ])('drops an image with %s, so the next try builds a new one', async (_n, scan) => {
    const f = fake({ images: [image(2)], scan });
    await expect(run(f)).rejects.toThrow(/^SCANNER_/);
    expect(f.deleted.map((d) => d.name)).toContain(image(2).name);
  });
});

describe('the scanner image', () => {
  const unsaved = (over: Partial<Row> = {}) => image(0, { currentSnapshotId: undefined, status: 'running', ...over });

  it('is built in the background when there is none, without the file; the retry then scans', async () => {
    const f = fake();
    await expect(run(f)).rejects.toThrow('SCANNER_IMAGE_BUILT');
    expect(f.files).toEqual([]);
    expect((await run(f)).verdict).toBe('clean');
    expect(f.calls).toEqual(['build', 'snapshot', 'scan']);
    expect(f.created[0]).toMatchObject({
      region: 'fra1',
      networkPolicy: { allow: ['archive.ubuntu.com', 'security.ubuntu.com', 'database.clamav.net'] },
      // It saves itself if no scan comes back for it.
      persistent: true,
      timeout: 300_000,
    });
    expect(f.created[1]).toMatchObject({ persistent: false, source: { snapshotId: 'snap_new' } });
  });
  it('is left running when installing outlasts the job; the retry continues it', async () => {
    const slow = fake({ build: 'running' });
    await expect(run(slow)).rejects.toThrow('SCANNER_IMAGE_BUILDING');
    expect(slow.deleted).toEqual([]);

    const later = fake({ images: [unsaved()] });
    await expect(run(later)).rejects.toThrow('SCANNER_IMAGE_BUILT');
    expect(later.calls).toEqual(['snapshot']);
  });
  it('is left to finish when saving outlasts the job', async () => {
    const f = fake({ snapshotHangs: true });
    const job = new AbortController();
    const first = sandboxScanner({ api: f.api as never, now: () => NOW, wait }).scan(new Uint8Array([1]), job.signal);
    await vi.waitFor(() => expect(f.calls).toContain('snapshot'));
    job.abort();
    await expect(first).rejects.toThrow('SCANNER_IMAGE_BUILDING');
    expect(f.deleted).toEqual([]);
  });
  it('is thrown away when installing failed', async () => {
    const f = fake({ build: 100 });
    await expect(run(f)).rejects.toThrow('SCANNER_IMAGE_BUILD ');
    expect(f.deleted.map((d) => d.name)).toEqual([f.created[0].name]);
    expect(f.calls).not.toContain('snapshot');
  });
  it('is renewed after a day while the file is scanned with the old one, and older ones are removed', async () => {
    const f = fake({ images: [image(25), image(49)] });
    expect((await run(f)).verdict).toBe('clean');
    expect(f.calls).toEqual(['build', 'scan', 'snapshot']);
    expect(f.created[1]).toMatchObject({ source: { snapshotId: 'snap_25' } });
    expect(f.deleted).toContainEqual({
      name: image(49).name,
      opts: expect.objectContaining({ deleteOrphanSnapshots: true }),
    });
    expect(f.deleted.map((d) => d.name)).not.toContain(image(25).name);
    f.files.length = 0;
    await run(f);
    expect(f.created[2]).toMatchObject({ source: { snapshotId: 'snap_new' } });
  });
  it('is not built twice at the same time', async () => {
    const f = fake({ images: [unsaved(), image(30)], build: 'running' });
    expect((await run(f)).verdict).toBe('clean');
    expect(f.calls).toEqual(['scan']);
  });
  it('may be up to 7 days old when renewing fails, never older', async () => {
    const recent = fake({ images: [image(50)], build: 100 });
    expect((await run(recent)).verdict).toBe('clean');
    const old = fake({ images: [image(24 * 7 + 1)], build: 100 });
    await expect(run(old)).rejects.toThrow('SCANNER_IMAGE_BUILD');
    expect(old.calls).not.toContain('scan');
  });
  it('ignores a build that never finished', async () => {
    const f = fake({ images: [image(1, { currentSnapshotId: undefined })] });
    await expect(run(f)).rejects.toThrow('SCANNER_IMAGE_BUILT');
    expect(f.calls[0]).toBe('build');
  });
  it('clears stopped scan machines left behind by an interrupted run', async () => {
    const f = fake({ images: [image(2), { name: `${SCAN_PREFIX}old`, createdAt: NOW - HOUR, status: 'stopped' }] });
    await run(f);
    expect(f.deleted.map((d) => d.name)).toContain(`${SCAN_PREFIX}old`);
  });
});

describe('configuration', () => {
  const valid = {
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(40),
    SUPABASE_SERVICE_ROLE_KEY: 's'.repeat(40),
    JOBS_SIGNING_SECRET: 'j'.repeat(64),
    CRON_SECRET: 'c'.repeat(64),
  };
  const accepts = (scanner: string, vercel: string | undefined, env: string | undefined) => {
    vi.stubEnv('VERCEL', vercel);
    vi.stubEnv('VERCEL_ENV', env);
    return serverEnvSchema.safeParse({ ...valid, MALWARE_SCANNER: scanner }).success;
  };
  afterEach(() => vi.unstubAllEnvs());

  it('allows the sandbox scanner on the preview only', () => {
    expect(accepts('vercel_sandbox', '1', 'preview')).toBe(true);
    expect(accepts('vercel_sandbox', '1', 'production')).toBe(false);
    expect(accepts('vercel_sandbox', undefined, undefined)).toBe(false);
  });
  it('still refuses the local scanner on Vercel, and defaults to none', () => {
    expect(accepts('clamav', '1', 'preview')).toBe(false);
    expect(accepts('clamav', undefined, undefined)).toBe(true);
    expect(serverEnvSchema.parse(valid).MALWARE_SCANNER).toBe('none');
  });
});
