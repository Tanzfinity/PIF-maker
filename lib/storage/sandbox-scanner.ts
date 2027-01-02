/**
 * Hosted malware scanner (D4): ClamAV in Vercel Sandbox, a temporary isolated machine per file.
 * Approved by the owner for the preview with invented files only; lib/config.ts refuses it elsewhere.
 *
 *  - Image: a machine that can reach only the Ubuntu package servers and the ClamAV database installs
 *    ClamAV and the current signatures, and is saved as a snapshot. No customer file is ever in it.
 *    Installing and saving can outlast a job run, so it happens in the background: each scan checks on
 *    it, and the machine saves itself at its own time limit if none does. A new one is started when the
 *    image is older than a day; the old one is used meanwhile, but never past 7 days. With no image, the
 *    job fails as retryable until one is ready.
 *  - Scan: a new machine from that snapshot with no network. It is never saved and is deleted after
 *    the scan (or stops by itself within a minute if this function dies first).
 *  - Proof: the EICAR test virus is scanned together with every file. Unless ClamAV finds it, the
 *    result does not count. Anything unexpected throws (the job retries); nothing is clean by default.
 */
import 'server-only';
import type { Sandbox } from '@vercel/sandbox';
import type { MalwareScanner, ScanVerdict } from './scanner';

const ENGINE = 'clamav-sandbox';
const HOUR = 3_600_000;
const REFRESH_AFTER_MS = 24 * HOUR;
const MAX_IMAGE_AGE_MS = 7 * 24 * HOUR;
const BUILD_TIMEOUT_MS = 5 * 60_000;
/** Saving takes about 15 s. */
const SAVE_RESERVE_MS = 16_000;
/** Ends before the job's own deadline (40 s), so that the step that was too slow can be reported. */
const BUDGET_MS = 36_000;

export const IMAGE_PREFIX = 'pif-scan-image-';
export const SCAN_PREFIX = 'pif-scan-file-';
// Full paths: the machine's own default folder is not the one the SDK documents.
export const UPLOAD_PATH = '/tmp/pif-scan/upload.bin';
export const CANARY_PATH = '/tmp/pif-scan/canary.txt';
// Split so that this source file is not itself reported as the test virus.
const CANARY = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

const MACHINE = { region: 'fra1', persistent: false, resources: { vcpus: 2 } } as const;
const BUILD_HOSTS = ['archive.ubuntu.com', 'security.ubuntu.com', 'database.clamav.net'];
const BUILD_SCRIPT = `set -e
trap 'echo $? > /var/tmp/pif-build-exit' EXIT
grep -rlI 'http://.*ubuntu.com' /etc/apt/ | xargs -r sed -i 's#http://#https://#g'
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends clamav clamav-freshclam
printf 'DatabaseOwner clamav\\nDatabaseMirror database.clamav.net\\nConnectTimeout 10\\nReceiveTimeout 30\\nTestDatabases no\\n' > /etc/clamav/pif-freshclam.conf
freshclam --config-file=/etc/clamav/pif-freshclam.conf --quiet
test -s /var/lib/clamav/main.cvd && test -s /var/lib/clamav/daily.cvd`;
// Above the 25 MiB upload limit; content past a limit is reported, never passed as OK.
const SCAN_ARGS = [
  '--no-summary',
  '--stdout',
  '--max-filesize=64M',
  '--max-scansize=256M',
  '--alert-exceeds-max=yes',
  '--alert-encrypted=yes',
];

type Api = Pick<typeof Sandbox, 'create' | 'list' | 'get'>;
type Image = { name: string; snapshotId: string; createdAt: number };
type Deps = { api?: Api; now?: () => number; wait?: (ms: number) => Promise<void> };
/** The step the scan is at, for the error detail (never anything about the file). */
type Progress = { step: string };

/** Turns the ClamAV report into a verdict. Throws unless the test virus was found. */
export function readReport(exitCode: number, output: string): ScanVerdict {
  const result = (path: string) =>
    output
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith(`${path}: `))
      ?.slice(path.length + 2);
  // The test virus makes 1 ("virus found") the only exit code of a complete scan.
  if (exitCode > 2) throw new Error('SCANNER_STOPPED');
  if (exitCode !== 1 || !/^\S*eicar\S* FOUND$/i.test(result(CANARY_PATH) ?? '')) throw new Error('SCANNER_ERROR');
  const file = result(UPLOAD_PATH);
  if (file === 'OK') return { verdict: 'clean', engine: ENGINE };
  const found = /^(.+) FOUND$/.exec(file ?? '')?.[1];
  if (!found) throw new Error('SCANNER_NO_RESULT');
  if (/^Heuristics\.(Encrypted|Limits\.Exceeded)\b/.test(found))
    return { verdict: 'unavailable', engine: ENGINE, reason: 'unscannable' };
  return { verdict: 'infected', engine: ENGINE, signature: found.slice(0, 200) };
}

export function sandboxScanner(deps: Deps = {}): MalwareScanner {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  // Loaded on use, so that nothing else depends on the package.
  const load = async (): Promise<Api> => deps.api ?? (await import('@vercel/sandbox')).Sandbox;

  /** Best effort, and independent of the scan's own deadline. */
  const remove = async (api: Api, name: string, withSnapshots: boolean) => {
    try {
      const signal = AbortSignal.timeout(5_000);
      const old = await api.get({ name, resume: false, signal });
      await old.delete({ deleteOrphanSnapshots: withSnapshots, signal });
    } catch {
      // It expires by itself: machines within minutes, snapshots within 7 days.
    }
  };

  const images = async (api: Api, signal?: AbortSignal): Promise<{ newest?: Image; builder?: string }> => {
    const { sandboxes } = await api.list({
      namePrefix: IMAGE_PREFIX,
      sortBy: 'name',
      sortOrder: 'desc',
      limit: 20,
      signal,
    });
    const [newest] = sandboxes
      .flatMap((s) => (s.currentSnapshotId ? [{ ...s, snapshotId: s.currentSnapshotId }] : []))
      .filter((s) => now() - s.createdAt <= MAX_IMAGE_AGE_MS)
      .sort((a, b) => b.createdAt - a.createdAt);
    const builder = sandboxes.find((s) => !s.currentSnapshotId && now() - s.createdAt < BUILD_TIMEOUT_MS);
    return { newest, builder: builder?.name };
  };

  /** Starts the installation and does not wait for it. */
  const startBuild = async (api: Api, signal: AbortSignal) => {
    const name = `${IMAGE_PREFIX}${now()}`;
    try {
      const machine = await api.create({
        ...MACHINE,
        name,
        image: 'vercel/sandbox/ubuntu',
        // Saves itself when it stops. An incomplete one cannot pass the test virus check.
        persistent: true,
        snapshotExpiration: MAX_IMAGE_AGE_MS,
        networkPolicy: { allow: BUILD_HOSTS },
        timeout: BUILD_TIMEOUT_MS,
        signal,
      });
      await machine.runCommand({ cmd: 'bash', args: ['-c', BUILD_SCRIPT], sudo: true, detached: true, signal });
      return name;
    } catch {
      await remove(api, name, true);
      throw new Error('SCANNER_IMAGE_BUILD');
    }
  };

  /** Waits for the installation while there is time to save it. Returns false if it is not ready yet. */
  const finishBuild = async (api: Api, name: string, until: number, signal: AbortSignal): Promise<boolean> => {
    let exit: string;
    let machine: Awaited<ReturnType<Api['get']>>;
    try {
      machine = await api.get({ name, resume: false, signal });
      for (;;) {
        const r = await machine.runCommand({ cmd: 'cat', args: ['/var/tmp/pif-build-exit'], signal });
        exit = r.exitCode === 0 ? (await r.output('stdout', { signal })).trim() : '';
        if (exit) break;
        if (Date.now() + 2_000 > until) return false;
        await wait(2_000);
      }
    } catch {
      return false; // Already being saved, or out of time.
    }
    if (exit !== '0') {
      await remove(api, name, true);
      throw new Error('SCANNER_IMAGE_BUILD');
    }
    // Vercel finishes a save that has started, even when nobody waits for it.
    const saved = machine.snapshot({ expiration: MAX_IMAGE_AGE_MS }).then(
      () => true,
      () => false,
    );
    const stop = new Promise<boolean>((done) => signal.addEventListener('abort', () => done(false), { once: true }));
    return Promise.race([saved, stop]);
  };

  /** Removes images older than the newest known one, and scan machines an interrupted run left. */
  const tidy = async (api: Api) => {
    try {
      const signal = AbortSignal.timeout(5_000);
      const query = { sortBy: 'name', sortOrder: 'desc', limit: 20, signal } as const;
      const [built, scans] = await Promise.all([
        api.list({ ...query, namePrefix: IMAGE_PREFIX }),
        api.list({ ...query, namePrefix: SCAN_PREFIX }),
      ]);
      // The image just built and the one before it stay: another scan may be starting from it.
      const before = (age: number) => (s: { createdAt: number }) => now() - s.createdAt > age;
      const oldImages = built.sandboxes.filter(before(2 * REFRESH_AFTER_MS));
      const oldScans = scans.sandboxes.filter((s) => s.status !== 'running' && before(5 * 60_000)(s));
      await Promise.all([
        ...oldImages.map((s) => remove(api, s.name, true)),
        ...oldScans.map((s) => remove(api, s.name, false)),
      ]);
    } catch {
      // Tried again after the next scan.
    }
  };

  return {
    engine: ENGINE,
    async scan(bytes, jobSignal) {
      const started = Date.now();
      const at: Progress = { step: 'image-find' };
      const failed = (code: string) => new Error(`${code} ${at.step} ${Math.round((Date.now() - started) / 1000)}s`);
      const signal = AbortSignal.any([AbortSignal.timeout(BUDGET_MS), ...(jobSignal ? [jobSignal] : [])]);
      const saveBy = started + BUDGET_MS - SAVE_RESERVE_MS;
      const api = await load();
      const state = await images(api, signal).catch(() => {
        throw failed('SCANNER_UNREACHABLE');
      });
      const image = state.newest;
      let builder = state.builder;
      if (!image) {
        at.step = 'image-build';
        const ready = await (async () =>
          finishBuild(api, (builder ??= await startBuild(api, signal)), saveBy, signal))().catch(() => {
          throw failed('SCANNER_IMAGE_BUILD');
        });
        throw failed(ready ? 'SCANNER_IMAGE_BUILT' : 'SCANNER_IMAGE_BUILDING');
      }
      // Too old: a new one is prepared while this file is scanned with the old one.
      if (!builder && now() - image.createdAt >= REFRESH_AFTER_MS)
        builder = await startBuild(api, signal).catch(() => undefined);
      const name = `${SCAN_PREFIX}${crypto.randomUUID()}`;
      // The scanner itself does not work: the image goes, and the next attempt builds a new one.
      const dropImage = () => remove(api, image.name, true);
      let report: { exitCode: number; output: string };
      try {
        at.step = 'scan-start';
        const machine = await api.create({
          ...MACHINE,
          name,
          source: { type: 'snapshot', snapshotId: image.snapshotId },
          networkPolicy: 'deny-all',
          timeout: 60_000,
          signal,
        });
        at.step = 'scan-copy';
        await machine.writeFiles(
          [
            { path: CANARY_PATH, content: CANARY },
            { path: UPLOAD_PATH, content: bytes },
          ],
          { signal },
        );
        at.step = 'scan-run';
        const r = await machine.runCommand({
          cmd: 'clamscan',
          args: [...SCAN_ARGS, CANARY_PATH, UPLOAD_PATH],
          signal,
        });
        report = { exitCode: r.exitCode, output: await r.output('stdout', { signal }) };
      } catch {
        if (at.step === 'scan-run' && !signal.aborted) await dropImage();
        throw failed('SCANNER_UNREACHABLE');
      } finally {
        // Never with its snapshots: the snapshot is the shared image.
        await Promise.all([remove(api, name, false), tidy(api)]);
      }
      if (builder) await finishBuild(api, builder, saveBy, signal).catch(() => false);
      try {
        return readReport(report.exitCode, report.output);
      } catch (e) {
        const missing = report.exitCode === 126 || report.exitCode === 127;
        if (missing || (e instanceof Error && e.message === 'SCANNER_ERROR')) await dropImage();
        throw e;
      }
    },
  };
}
