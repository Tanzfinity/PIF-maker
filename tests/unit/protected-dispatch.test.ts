/**
 * Background requests on a protected preview deployment. `gateway` stands in for Vercel's protection:
 * without the right bypass header a request is sent to a sign-in page and never reaches the routes.
 * The routes behind it are the real ones. No hosted service is used; the real Vercel is NOT tested here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ drain: vi.fn(), tick: vi.fn(), after: [] as (() => unknown)[] }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (f: () => unknown) => void work.after.push(f),
}));
vi.mock('@/lib/database/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/jobs/runner', () => ({
  drainJobs: work.drain,
  reapExpiredLeases: vi.fn(),
  sweepExpiredReservations: vi.fn(),
}));
vi.mock('@/lib/jobs/tick', () => ({ runTick: work.tick }));
vi.mock('@/lib/documents/jobs', () => ({ enqueueDailyIntegritySweep: vi.fn(), requeueAwaitingScan: vi.fn() }));
vi.mock('@/lib/payments/jobs', () => ({ enqueueDailyBilling: vi.fn(), enqueueHourlyPlanChangeSweep: vi.fn() }));

const HOST = 'pif-staging-git-main-example.vercel.app';
const DEPLOYMENT = 'pif-staging-abc123-example.vercel.app';
const BYPASS = 'bypass0marker0bypass0marker0abcd';
const SIGNING = 's'.repeat(40);
const CRON = 'c'.repeat(40);
const PREVIEW = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_URL: DEPLOYMENT,
  VERCEL_BRANCH_URL: HOST,
  VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS,
};
const BASE = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(30),
  SUPABASE_SERVICE_ROLE_KEY: 'b'.repeat(30),
  JOBS_SIGNING_SECRET: SIGNING,
  CRON_SECRET: CRON,
  APP_URL: `https://${HOST}`,
};

let sent: Request[];
let sentInit: RequestInit[];
let logged: string[];
const calls = () => work.drain.mock.calls.length + work.tick.mock.calls.length;

async function gateway(request: Request): Promise<Response> {
  if (request.headers.get('x-vercel-protection-bypass') !== BYPASS)
    return new Response(null, { status: 302, headers: { location: 'https://vercel.com/sso-api' } });
  const path = new URL(request.url).pathname;
  if (path === '/api/jobs/run') return (await import('@/app/api/jobs/run/route')).POST(request);
  if (path === '/api/cron/tick') return (await import('@/app/api/cron/tick/route')).GET(request);
  return new Response(null, { status: 404 });
}
/** Settings are read once per server, so each case starts a new one. */
async function server(env: Record<string, string | undefined> = PREVIEW) {
  vi.resetModules();
  for (const k of Object.keys(PREVIEW)) vi.stubEnv(k, undefined);
  for (const [k, v] of Object.entries({ ...BASE, ...env })) vi.stubEnv(k, v);
  return (await import('@/lib/jobs/dispatch')).dispatchWorker;
}
async function signed(path = '/api/jobs/run', over: Record<string, string> = {}, body = '{"reason":"enqueue"}') {
  const { sign } = await import('@/lib/jobs/signing');
  const ts = Math.floor(Date.now() / 1000);
  return new Request(`https://${HOST}${path}`, {
    method: 'POST',
    headers: { 'x-pif-timestamp': String(ts), 'x-pif-signature': sign(SIGNING, ts, body), ...over },
    body,
  });
}
const bypass = { 'x-vercel-protection-bypass': BYPASS };

beforeEach(() => {
  sent = [];
  sentInit = [];
  logged = [];
  work.after.length = 0;
  work.drain.mockReset();
  work.tick.mockReset().mockResolvedValue({ ok: true });
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    sent.push(request);
    sentInit.push(init);
    return gateway(request);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the application starts its own background work', () => {
  it('on a protected preview: passes the protection and the signature check, and the queue is worked off', async () => {
    const dispatch = await server();
    expect(await dispatch()).toBe(true);
    expect(sent.map((r) => r.url)).toEqual([`https://${HOST}/api/jobs/run`]);
    expect(sent[0]!.headers.get('x-pif-signature')).toMatch(/^[0-9a-f]{64}$/);
    await work.after[0]!();
    expect(work.drain).toHaveBeenCalledOnce();
  });

  it('without the bypass secret it is blocked, as today, and says so', async () => {
    const dispatch = await server({ ...PREVIEW, VERCEL_AUTOMATION_BYPASS_SECRET: undefined });
    expect(await dispatch()).toBe(false);
    expect(work.after).toEqual([]);
  });

  it('with a revoked secret it is blocked and the redirect is not followed', async () => {
    const dispatch = await server({ ...PREVIEW, VERCEL_AUTOMATION_BYPASS_SECRET: 'old0'.repeat(8) });
    expect(await dispatch()).toBe(false);
    expect(sentInit[0]!.redirect).toBe('manual');
    expect(sent).toHaveLength(1);
  });

  it('a caller cannot choose the address', async () => {
    const dispatch = (await server()) as (...a: unknown[]) => Promise<boolean>;
    await dispatch('https://attacker.example', { url: 'https://attacker.example' });
    expect(sent.map((r) => r.url)).toEqual([`https://${HOST}/api/jobs/run`]);
  });
});

describe('when the bypass secret is sent', () => {
  it.each([
    ['production', { VERCEL_ENV: 'production' }],
    ['local development', { VERCEL_ENV: undefined, VERCEL: undefined }],
    ['`vercel dev`', { VERCEL_ENV: 'development' }],
    ['another host', { APP_URL: 'https://attacker.example' }],
    ['a host that only begins the same', { APP_URL: `https://${HOST}.attacker.example` }],
    ['a host that only ends the same', { APP_URL: `https://x-${HOST}` }],
    ['no encryption', { APP_URL: `http://${HOST}` }],
    ['another port', { APP_URL: `https://${HOST}:8443` }],
    ['own addresses unknown', { VERCEL_URL: undefined, VERCEL_BRANCH_URL: undefined }],
    ['own addresses empty', { VERCEL_URL: '', VERCEL_BRANCH_URL: '' }],
    ['a secret with a line break', { VERCEL_AUTOMATION_BYPASS_SECRET: `${BYPASS}\r\nx-other: 1` }],
    ['an empty secret', { VERCEL_AUTOMATION_BYPASS_SECRET: '' }],
  ])('never: %s', async (_name, over) => {
    const dispatch = await server({ ...PREVIEW, ...over });
    expect(await dispatch()).toBe(false);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify([...sent[0]!.headers])).not.toContain(BYPASS);
    expect(sentInit[0]!.redirect).toBeUndefined(); // everything else is as before
  });

  it('never: the own host as a user name in front of another one', async () => {
    const dispatch = await server({ ...PREVIEW, APP_URL: `https://${HOST}@attacker.example` });
    expect(await dispatch()).toBe(false);
    expect(sent).toEqual([]); // such an address is refused before anything is sent
    const { protectionBypassHeaders } = await import('@/lib/jobs/protection-bypass');
    expect(protectionBypassHeaders(new URL(`https://${HOST}@attacker.example/`), PREVIEW)).toEqual({});
  });

  it.each([HOST, DEPLOYMENT])('to its own address %s', async (host) => {
    const dispatch = await server({ ...PREVIEW, APP_URL: `https://${host}` });
    expect(await dispatch()).toBe(true);
    expect(sent[0]!.headers.get('x-vercel-protection-bypass')).toBe(BYPASS);
    expect(sent[0]!.url).not.toContain(BYPASS);
  });

  it('is never logged, also when sending fails', async () => {
    const dispatch = await server();
    await dispatch();
    vi.stubGlobal('fetch', async (_u: URL, init: RequestInit) => {
      throw new Error(JSON.stringify(init));
    });
    expect(await dispatch()).toBe(false);
    expect(logged.join('\n')).not.toContain(BYPASS);
  });
});

describe('requests from outside', () => {
  beforeEach(async () => void (await server()));

  it.each(['/', '/dashboard', '/api/jobs/run', '/api/cron/tick', '/api/stripe/webhook'])(
    'an ordinary request to %s stays blocked by the protection',
    async (path) => {
      expect((await gateway(new Request(`https://${HOST}${path}`))).status).toBe(302);
      expect(calls()).toBe(0);
    },
  );

  it('a valid signature alone does not pass the protection', async () => {
    expect((await gateway(await signed())).status).toBe(302);
    expect(work.after).toEqual([]);
  });

  it.each([
    ['no signature', { 'x-pif-signature': '' }],
    ['a wrong signature', { 'x-pif-signature': 'ab'.repeat(32) }],
    ['a signature for another time', { 'x-pif-timestamp': '1' }],
  ])('the bypass header alone does not start work: %s', async (_name, over) => {
    expect((await gateway(await signed('/api/jobs/run', { ...bypass, ...over }))).status).toBe(401);
    expect(work.after).toEqual([]);
  });

  it('both together do', async () => {
    expect((await gateway(await signed('/api/jobs/run', bypass))).status).toBe(202);
    expect(work.after).toHaveLength(1);
  });

  it.each([
    [undefined, 401],
    ['Bearer wrong', 401],
    [`Bearer ${BYPASS}`, 401],
    [`Bearer ${CRON}`, 200],
  ])('the scheduled route still needs its own secret: %s', async (authorization, status) => {
    const headers: Record<string, string> = { ...bypass, ...(authorization ? { authorization } : {}) };
    expect((await gateway(new Request(`https://${HOST}/api/cron/tick`, { headers }))).status).toBe(status);
    expect(work.tick).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });
});

describe('what stays as it was', () => {
  it('a preview deployment refuses the local scanner, so uploads stay in quarantine', async () => {
    await server({ ...PREVIEW, MALWARE_SCANNER: 'clamav' });
    const { serverEnv } = await import('@/lib/config');
    expect(() => serverEnv()).toThrow(/MALWARE_SCANNER/);
    await server({ ...PREVIEW, MALWARE_SCANNER: undefined });
    expect((await import('@/lib/config')).serverEnv().MALWARE_SCANNER).toBe('none');
  });

  it('every address, internal routes included, is still sent with noindex', async () => {
    const { default: config } = await import('../../next.config');
    const rules = await config.headers!();
    const robots = rules.filter((r) => r.headers.some((h) => h.key === 'X-Robots-Tag'));
    expect(robots).toEqual([{ source: '/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }]);
  });

  it('the secret is named in one server-only file and never under a public name', () => {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.(m?[jt]sx?|json|ya?ml|sh|example)$/.test(f) && existsSync(f));
    const text = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
    const having = (re: RegExp) => [...text].filter(([, t]) => re.test(t)).map(([f]) => f);
    expect(having(/VERCEL_AUTOMATION_BYPASS_SECRET/).sort()).toEqual([
      '.env.example',
      'lib/jobs/protection-bypass.ts',
      'tests/unit/protected-dispatch.test.ts',
    ]);
    expect(having(/NEXT_PUBLIC_\w*BYPASS/)).toEqual([]);
    expect(text.get('lib/jobs/protection-bypass.ts')).toContain("import 'server-only'");
    expect(having(/from '(\.|@\/lib\/jobs)\/protection-bypass'/)).toEqual(['lib/jobs/dispatch.ts']);
  });
});
