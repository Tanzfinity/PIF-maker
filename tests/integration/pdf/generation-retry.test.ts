/**
 * WP2 generation retry and honest status (docs/specifications/reliable-autosave-and-generation-retry-
 * specification.md §4, §9.2, §15: P1, P4 to P12, P14 to P18, P20 to P27). Real records, plan and
 * server action with a signed-in session in a simulated request; jobs are ended through the real
 * job functions, never by a worker. Local stack only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import { loadGeneratedFiles } from '@/lib/pif/generated-files';
import { recomputeCompleteness } from '@/lib/pif/records';
import { attemptKey, attemptText, CREDIT_TEXT, GENERATION_TEXT, loadAttempts } from '@/lib/pif/generation-status';
import {
  addMember,
  balance,
  buyPack,
  claimJob,
  makePlatformAdmin,
  adminImpl,
  one,
  pool,
  preview,
  requestGen,
  createPifRecord,
  runGeneration,
  setClock,
  setGenerationEnabled,
  sql,
  subscribe,
  svc,
  type TestUser,
} from '../db/helpers';
import { anonKey, newUser, PASSWORD, service, url } from '../db/n10-support';
import { buildSampleRecord, SAMPLE_SECTIONS, SAMPLE_UPLOADS, uploadFixture } from '@/tests/support/pif-record';

type Jar = Map<string, string>;
const ctx = vi.hoisted(() => ({ als: null as null | import('node:async_hooks').AsyncLocalStorage<unknown> }));
ctx.als = new AsyncLocalStorage<Jar>();
vi.mock('next/headers', () => ({
  cookies: async () => {
    const jar = ctx.als?.getStore() as Jar | undefined;
    if (!jar) throw new Error('test: cookies() called outside a simulated request');
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
      set: (name: string, value: string) => void (value === '' ? jar.delete(name) : jar.set(name, value)),
    };
  },
}));
vi.mock('next/cache', async (original) => ({
  ...(await original<typeof import('next/cache')>()),
  io: async () => {},
  refresh: () => {},
}));
// The pages are rendered outside a browser.
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
// No worker runs in these tests: each attempt is ended by the test itself.
const wake = vi.hoisted(() => ({ call: async (): Promise<boolean> => false }));
vi.mock('@/lib/jobs/dispatch', () => ({ dispatchWorker: () => wake.call() }));

const { planGeneration } = await import('@/lib/pif/generation');
const { generatePif, rerenderPif } = await import('@/app/(dashboard)/dashboard/_actions/generation');
const { GenerateCard, GenerateCredits } = await import('@/components/pif/generate-card');
const { default: StepPage } = await import('@/app/(dashboard)/dashboard/pifs/[recordId]/[step]/page');
const { default: VersionsPage } = await import('@/app/(dashboard)/dashboard/pifs/[recordId]/versions/page');
const { AUTH_COOKIE_OPTIONS } = await import('@/lib/database/cookie-options');
const { ORG_COOKIE } = await import('@/lib/auth/selection');

type Person = TestUser & { jar: Jar; token: string };
/** Every organisation this file creates: each is new and used by no other test. */
const ownOrgs = new Set<string>();
async function person(tag: string): Promise<Person> {
  const u = await newUser(`wp2-${tag}`);
  const jar: Jar = new Map();
  const c = createServerClient(url, anonKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { data, error } = await c.auth.signInWithPassword({ email: u.email, password: PASSWORD });
  if (error) throw error;
  await vi.waitFor(() => {
    if (![...jar.keys()].some((k) => k.startsWith('sb-'))) throw new Error('no session cookie yet');
  });
  const { organisation_id: orgId } = await one<{ organisation_id: string }>(
    `select organisation_id from public.organisation_members where user_id = $1`,
    [u.id],
  );
  ownOrgs.add(orgId);
  jar.set(ORG_COOKIE, orgId);
  return { userId: u.id, orgId, email: u.email, jar, token: data.session.access_token };
}
const as = <T>(p: Person, fn: () => Promise<T>, org = p.orgId) => {
  const jar: Jar = new Map(p.jar);
  jar.set(ORG_COOKIE, org);
  return (ctx.als as AsyncLocalStorage<Jar>).run(jar, fn);
};
const clientOf = (p: Person) =>
  createClient(url, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${p.token}` } },
  });
const browser = createClient(url, anonKey, { auth: { persistSession: false } });

/** Presses the button of the plan on the page; returns the redirect target or the message shown. */
async function press(p: Person, recordId: string, opts: { plan?: Plan; confirm?: boolean } = {}) {
  const plan = opts.plan ?? (await as(p, () => planGeneration(p.orgId, recordId)));
  const f = new FormData();
  f.set('record_id', recordId);
  f.set('token', plan.token);
  f.set('items_key', [...plan.items.map((i) => i.key)].sort().join('\n'));
  f.set('credit_required', String(plan.creditRequired));
  if (opts.confirm ?? true) f.set('confirm_charge', 'on');
  try {
    const r = await as(p, () => generatePif(undefined, f));
    return { error: r?.error };
  } catch (e) {
    const digest = (e as { digest?: string }).digest ?? '';
    if (!digest.startsWith('NEXT_REDIRECT')) throw e;
    return { to: digest.split(';')[2] };
  }
}
type Plan = Awaited<ReturnType<typeof planGeneration>>;

const describeAs = (recordId: string, text: string) =>
  one(
    `update public.pif_sections set data = data || jsonb_build_object('description', $2::text)
      where pif_record_id = $1 and step = 1 returning id`,
    [recordId, text],
  );
const versions = (recordId: string) =>
  sql<{ v: string; generated: boolean }>(
    `select major_no || '.' || minor_no as v, generated_at is not null as generated
       from public.pif_versions where pif_record_id = $1 order by created_at`,
    [recordId],
  );
const lastJob = (recordId: string) =>
  one<{ id: string; status: string }>(
    `select g.id, g.status::text from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
      where v.pif_record_id = $1 order by g.created_at desc limit 1`,
    [recordId],
  );
const counts = (orgId: string) =>
  one<{ jobs: number; reservations: number; used: number }>(
    `select (select count(*)::int from public.generation_jobs where organisation_id = $1) as jobs,
            (select count(*)::int from public.credit_reservations where organisation_id = $1) as reservations,
            (select count(*)::int from public.credit_transactions
              where organisation_id = $1 and type = 'pif_generation') as used`,
    [orgId],
  );

/** What a customer reads, from the real page or step with real data. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');
const has = (html: string, testId: string) => html.includes(`data-testid="${testId}"`);
/** The whole step as this person sees it; the "Generate PIF" card is still loading in it. */
const stepPage = (p: Person, recordId: string, org = p.orgId, step = '7') =>
  as(
    p,
    async () =>
      renderToStaticMarkup(
        await StepPage({ params: Promise.resolve({ recordId, step }), searchParams: Promise.resolve({}) }),
      ),
    org,
  );
const WITHHELD = 'A stored document no longer matches the file you uploaded, so it is withheld';
/** Instructions that only an editor of this PIF can follow. */
const INSTRUCTIONS = /upload the original|use Replace|check the documents|you can request|open the review step/i;
const step7 = (p: Person, recordId: string) =>
  as(p, async () => renderToStaticMarkup(await GenerateCard({ orgId: p.orgId, recordId, canEdit: true })));
const versionsPage = (p: Person, recordId: string, started = false, org = p.orgId) =>
  as(
    p,
    async () =>
      renderToStaticMarkup(
        await VersionsPage({
          params: Promise.resolve({ recordId }),
          searchParams: Promise.resolve(started ? { started: '1' } : {}),
        }),
      ),
    org,
  );
const failWith = async (recordId: string, code: string) => {
  const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
    (await lastJob(recordId)).id,
  ]);
  const job = await claimJob(job_id);
  await svc('fail_job', [job.id, job.lease_token, code, 'test', false]);
};
const pdfOf = (recordId: string) =>
  one<{ id: string }>(
    `select id from public.pif_documents where pif_record_id = $1 and kind = 'generated_pif' order by created_at limit 1`,
    [recordId],
  );
/** Local test data that the database's own guards would refuse (other organisations, large histories). */
async function asReplica(fn: (q: (text: string, params?: unknown[]) => Promise<unknown>) => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query(`begin; set local session_replication_role = replica`);
    await fn((t, params) => c.query(t, params));
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Each upload queues a scan job, but these tests scan the file themselves and no worker runs. Left behind,
 * the jobs would delay the uploads of the browser tests that use the same database next. Only the scan jobs
 * of the given organisations are removed, never the queue.
 */
const scanJobs = (orgs: string[]) =>
  sql<{ id: string }>(`select id from public.jobs where kind = 'document_scan' and organisation_id = any ($1)`, [orgs]);
const removeScanJobs = (orgs: string[]) =>
  sql(`delete from public.jobs where kind = 'document_scan' and organisation_id = any ($1)`, [orgs]);

let ann: Person;
let zoe: Person;
const sample = async (p: Person) => (await buildSampleRecord(service, browser, p, { market: 'GB' })).recordId;

beforeAll(async () => {
  [ann, zoe] = [await person('ann'), await person('zoe')];
  await buyPack(ann.orgId, 'credits_25', 3225);
}, 60_000);
afterEach(async () => {
  vi.unstubAllGlobals();
  wake.call = async () => false;
  await setClock(null);
  await setGenerationEnabled(true);
});
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  // Runs after a failed test or setup too; no step is skipped because an earlier one failed.
  try {
    await setGenerationEnabled(false);
  } finally {
    try {
      await removeScanJobs([...ownOrgs]);
      expect(await scanJobs([...ownOrgs]), 'scan jobs left by this file').toEqual([]);
    } finally {
      await pool.end();
    }
  }
});

it('the clean-up removes the scan jobs of its own organisations and no other job', async () => {
  const [mine, other] = [await person('clean'), await person('clean-other')];
  for (const p of [mine, other]) {
    const { recordId } = await createPifRecord(p.orgId);
    await uploadFixture(service, browser, p, recordId, SAMPLE_UPLOADS[0]);
  }
  // Another kind of job of the same organisation is not a scan job, so it is kept as well.
  const { id: kept } = await one<{ id: string }>(
    `insert into public.jobs (kind, organisation_id, idempotency_key) values ('noop', $1, $2) returning id`,
    [mine.orgId, randomUUID()],
  );
  const own = await scanJobs([mine.orgId]);
  expect(own).toHaveLength(1);
  const all = async () => (await sql<{ id: string }>(`select id from public.jobs order by id`)).map((j) => j.id);
  const before = await all();
  await removeScanJobs([mine.orgId]);
  expect(await all()).toEqual(before.filter((id) => id !== own[0].id));
  expect(await scanJobs([mine.orgId])).toEqual([]);
  expect(await scanJobs([other.orgId])).toHaveLength(1);
  await one(`delete from public.jobs where id = $1 returning id`, [kept]);
}, 60_000);

/**
 * Drops the answer of matching requests after (`after`) or before the server received them, or answers
 * them with a database error (`refuse`), which the client does not repeat.
 */
function breakRequests(match: (u: string) => boolean, when: 'before' | 'after' | 'refuse') {
  const real = fetch;
  let hits = 0;
  vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
    const u = String(a[0] instanceof Request ? a[0].url : a[0]);
    if (!match(u)) return real(...a);
    hits++;
    if (when === 'after') await real(...a);
    if (when === 'refuse') return Response.json({ code: '57014', message: 'canceling statement' }, { status: 500 });
    throw new TypeError('fetch failed');
  });
  return () => hits;
}

describe('retrying a failed version from the review step', { timeout: 120_000 }, () => {
  it('P1: two failures and one success use one credit and keep one version number', async () => {
    const recordId = await sample(ann);
    const start = await counts(ann.orgId);
    expect((await press(ann, recordId)).to).toContain('/versions?started=1');
    await runGeneration((await lastJob(recordId)).id, 'fatal');

    for (const outcome of ['fatal', 'success'] as const) {
      const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
      expect(plan).toMatchObject({ outcome: 'identical', creditRequired: true, chargeBlock: null });
      expect(plan.existing).toMatchObject({ label: '1.0', state: 'technical', credit: 'returned' });
      expect((await press(ann, recordId, { plan, confirm: false })).error).toBe(
        CREDIT_ERROR_MESSAGES.CONFIRMATION_REQUIRED,
      );
      expect((await press(ann, recordId, { plan })).to).toContain('/versions?started=1');
      await runGeneration((await lastJob(recordId)).id, outcome);
    }
    expect(await versions(recordId)).toEqual([{ v: '1.0', generated: true }]);
    expect((await counts(ann.orgId)).used - start.used).toBe(1);

    // P8: a free revision that failed is retried without a credit.
    await describeAs(recordId, 'A description edited after version 1.0.');
    const free = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(free).toMatchObject({ outcome: 'free_minor_revision', creditRequired: false, chargeBlock: null });
    expect((await press(ann, recordId, { confirm: false })).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    const again = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(again).toMatchObject({ outcome: 'identical', creditRequired: false, chargeBlock: null });
    expect(again.existing).toMatchObject({ label: '1.1', state: 'technical', credit: 'none' });
    // P15: a comparison that cannot be read never blocks a free generation.
    const hits = breakRequests((u) => u.includes('pif_versions') && u.includes('material_hash'), 'before');
    expect((await press(ann, recordId, { confirm: false })).to).toBeTruthy();
    expect(hits()).toBe(0);
    await runGeneration((await lastJob(recordId)).id);
    expect((await counts(ann.orgId)).used - start.used).toBe(1);
  });

  it('P6: ten parallel presses and a stale tab start one attempt and use one credit', async () => {
    const recordId = await sample(ann);
    const start = await counts(ann.orgId);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    const out = await Promise.all(Array.from({ length: 10 }, () => press(ann, recordId, { plan })));
    expect(out.some((r) => r.to)).toBe(true);
    const { n } = await one<{ n: number }>(
      `select count(*)::int as n from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
        where v.pif_record_id = $1 and g.status in ('queued', 'running')`,
      [recordId],
    );
    expect(n).toBe(1);
    expect((await as(ann, () => planGeneration(ann.orgId, recordId))).existing).toMatchObject({ state: 'running' });
    await runGeneration((await lastJob(recordId)).id);
    // The stale tab is refused; nothing new is started.
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.CLASSIFICATION_CHANGED);
    expect((await lastJob(recordId)).status).toBe('succeeded');
    expect((await counts(ann.orgId)).used - start.used).toBe(1);
  });

  it('P9, P11: an attempt cancelled by staff can be retried; not while generation is switched off', async () => {
    const recordId = await sample(ann);
    const admin = await person('staff');
    await makePlatformAdmin(admin.userId);
    await press(ann, recordId);
    const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      (await lastJob(recordId)).id,
    ]);
    await adminImpl('cancel_job', [job_id, admin.userId, 'test cancellation']);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan.existing).toMatchObject({ state: 'cancelled', credit: 'returned' });
    const before = await counts(ann.orgId);
    await setGenerationEnabled(false);
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.GENERATION_UNAVAILABLE);
    expect(await counts(ann.orgId)).toEqual(before);
    await setGenerationEnabled(true);
    expect((await press(ann, recordId, { plan })).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id, 'fatal');
  });
});

describe('P14, P15: the temporary safeguard against an incorrect second credit', { timeout: 120_000 }, () => {
  it('C1: content that failed is not charged after a version with the same details was generated', async () => {
    const recordId = await sample(ann);
    await describeAs(recordId, 'First description.');
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    await describeAs(recordId, 'Second description.');
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    expect(await versions(recordId)).toEqual([
      { v: '1.0', generated: false },
      { v: '2.0', generated: true },
    ]);
    await describeAs(recordId, 'First description.');

    const before = await counts(ann.orgId);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    // The defect, in the database: only the description differs from the paid version 2.0.
    expect(plan).toMatchObject({ outcome: 'identical', creditRequired: true, items: [] });
    // The safeguard: blocked on the page and, for a request sent anyway, on the server.
    expect(plan.chargeBlock).toBe('CHARGE_UNRESOLVED');
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.CHARGE_UNRESOLVED);
    expect(await counts(ann.orgId)).toEqual(before);
    expect(await balance(ann.orgId)).toMatchObject({ purchased_held: 0 });
  });

  it('C2: a second credit is not taken while the same details are still being generated', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    const first = (await lastJob(recordId)).id;
    await describeAs(recordId, 'Edited while version 1.0 is being generated.');
    const before = await counts(ann.orgId);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'credit', creditRequired: true });
    expect(plan.chargeBlock).toBe('CHARGE_WAIT');
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.CHARGE_WAIT);
    expect(await counts(ann.orgId)).toEqual(before);
    // Once the first attempt has finished, the same edit is the free revision it should be.
    await runGeneration(first);
    expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
      outcome: 'free_minor_revision',
      creditRequired: false,
      chargeBlock: null,
    });
  });

  it('C2: a spelling correction waits for the running version, and is then free', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    const first = (await lastJob(recordId)).id;
    await one(
      `update public.pif_sections set data = data || jsonb_build_object('name', replace(data ->> 'name', 'Calendula', 'Calendulla'))
        where pif_record_id = $1 and step = 1 returning id`,
      [recordId],
    );
    const before = await counts(ann.orgId);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'credit', creditRequired: true, chargeBlock: 'CHARGE_WAIT' });
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.CHARGE_WAIT);
    expect(await counts(ann.orgId)).toEqual(before);
    await runGeneration(first);
    expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
      outcome: 'free_correction',
      creditRequired: false,
    });
  });

  it('an older failed content is also blocked when the intervening version changed the product', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    const name = (v: string) =>
      one(
        `update public.pif_sections set data = data || jsonb_build_object('name', $2::text)
          where pif_record_id = $1 and step = 1 returning id`,
        [recordId, v],
      );
    const original = SAMPLE_SECTIONS[1].name;
    await name('A Completely Different Product Name');
    expect((await press(ann, recordId)).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id);
    await name(original);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'identical', creditRequired: true, chargeBlock: 'CHARGE_UNRESOLVED' });
  });

  it('fails closed when the comparison cannot be read, before anything is created', async () => {
    const recordId = await sample(ann);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'credit', chargeBlock: null });
    const before = await counts(ann.orgId);
    for (const table of ['pif_versions', 'generation_jobs']) {
      const hits = breakRequests((u) => u.includes(`/rest/v1/${table}`) && !u.includes('snapshot'), 'before');
      expect((await press(ann, recordId, { plan })).error, table).toBe(CREDIT_ERROR_MESSAGES.CHARGE_UNVERIFIED);
      expect(hits(), table).toBeGreaterThan(0);
      // The page then shows no earlier attempts and offers no paid generation.
      expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
        chargeBlock: 'CHARGE_UNVERIFIED',
        // Without versions there are no attempts to read.
        attempts: table === 'pif_versions' ? null : { versions: [] },
      });
      vi.unstubAllGlobals();
    }
    expect(await counts(ann.orgId)).toEqual(before);
  });
});

describe('P17: an unknown result is never called a failure or "nothing charged"', { timeout: 120_000 }, () => {
  it('a lost reply to an accepted request', async () => {
    const recordId = await sample(ann);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    breakRequests((u) => u.endsWith('/rpc/request_generation'), 'after');
    const r = await press(ann, recordId, { plan });
    vi.unstubAllGlobals();
    expect((await lastJob(recordId)).status).toBe('queued'); // it was accepted
    expect(r.error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    expect(r.error).not.toMatch(/charged|failed/i);
    // Pressing again joins the accepted attempt.
    expect((await press(ann, recordId)).to).toContain('started=1');
    await runGeneration((await lastJob(recordId)).id);

    const { id } = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [recordId]);
    const f = new FormData();
    f.set('version_id', id);
    breakRequests((u) => u.endsWith('/rpc/request_rerender'), 'after');
    expect((await as(ann, () => rerenderPif(undefined, f)))?.error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    // A new copy being made does not hold back a paid change.
    const copy = (await lastJob(recordId)).id;
    await one(
      `update public.pif_sections set data = data || '{"name": "Rosehip Cleansing Bar"}' where pif_record_id = $1 and step = 1 returning id`,
      [recordId],
    );
    expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
      outcome: 'credit',
      chargeBlock: null,
    });
    await runGeneration(copy, 'fatal');
    const a = await loadAttempts(clientOf(ann), ann.orgId, recordId);
    expect(a?.versions[0]).toMatchObject({ state: 'completed', copy: 'failed' });
  });

  it('an error before the request is sent still says that nothing was charged', async () => {
    const recordId = await sample(ann);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    breakRequests((u) => u.endsWith('/rpc/preview_generation'), 'before');
    expect((await press(ann, recordId, { plan })).error).toMatch(/Nothing was charged/);
    vi.unstubAllGlobals();
    expect(await versions(recordId)).toEqual([]);
  });
});

describe('P17: empty and unrecognised replies', { timeout: 120_000 }, () => {
  /** The server receives and handles the request; the customer's side gets this instead of its answer. */
  function replaceReply(path: string, reply: () => Response) {
    const real = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const res = await real(...a);
      return String(a[0] instanceof Request ? a[0].url : a[0]).endsWith(path) ? reply() : res;
    });
  }
  const json = (body: string, status = 200) =>
    new Response(body, { status, headers: { 'content-type': 'application/json' } });
  const REPLIES: [string, () => Response][] = [
    ['empty', () => new Response('', { status: 200 })],
    ['no content', () => new Response(null, { status: 204 })],
    ['null', () => json('null')],
    ['an object without a job', () => json('{"outcome":"credit"}')],
    ['a gateway page', () => new Response('<html>Bad gateway</html>', { status: 502 })],
  ];

  it('after a generation or a new copy was accepted, "nothing was charged" is never said', async () => {
    const recordId = await sample(ann);
    for (const [name, reply] of REPLIES) {
      const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
      replaceReply('/rpc/request_generation', reply);
      const r = await press(ann, recordId, { plan });
      vi.unstubAllGlobals();
      expect(r.error, name).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
      expect((await lastJob(recordId)).status, name).toBe('queued'); // it was accepted, and a credit is held
      await runGeneration((await lastJob(recordId)).id, 'fatal');
    }
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    const { id } = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [recordId]);
    const f = new FormData();
    f.set('version_id', id);
    for (const [name, reply] of REPLIES) {
      replaceReply('/rpc/request_rerender', reply);
      const r = await as(ann, () => rerenderPif(undefined, f));
      vi.unstubAllGlobals();
      expect(r, name).toEqual({ error: CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN });
      await runGeneration((await lastJob(recordId)).id, 'fatal');
    }
  });

  it('a failing wake-up call after acceptance is not reported as a failure', async () => {
    const recordId = await sample(ann);
    wake.call = async () => {
      throw new Error('worker configuration');
    };
    expect((await press(ann, recordId)).to).toContain('started=1');
    await runGeneration((await lastJob(recordId)).id, 'fatal');
  });
});

describe('credit texts from stored facts', { timeout: 60_000 }, () => {
  it('P4, P16: an expired and a voided credit are both "not returned", without naming a cause', async () => {
    for (const how of ['expired', 'voided'] as const) {
      const p = await person(how);
      await setClock('2027-04-05T00:00:00Z');
      await subscribe(p.orgId, 'plan_monthly', '2027-04-01T00:00:00Z');
      const { recordId } = await createPifRecord(p.orgId);
      const r = await requestGen(p, recordId, 'c', 'm');
      if (how === 'expired') await setClock('2027-05-01T00:10:00Z');
      else {
        const pay = await one<{ id: string }>(
          `select id from public.payments where organisation_id = $1 and kind = 'subscription_invoice'`,
          [p.orgId],
        );
        await svc('void_allowance_for_refund', [pay.id, 'test refund', `void:${p.orgId}`]);
      }
      await runGeneration(r.generation_job_id as string, 'fatal');
      const a = await loadAttempts(clientOf(p), p.orgId, recordId);
      expect(a?.latest, how).toMatchObject({ state: 'technical', credit: 'not_returned' });
      const text = attemptText(a!.latest!);
      expect(text).toContain(CREDIT_TEXT.not_returned);
      expect(text).not.toMatch(/has been returned|expir|refund/i);
      await setClock(null);
    }
  });

  it('P10: an isolated job with a held credit is running until the sweep closes it', async () => {
    const { recordId } = await createPifRecord(ann.orgId);
    const r = await requestGen(ann, recordId, 'iso', 'iso');
    const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    // An expired lease with a payload that recovery cannot read (R-1).
    await pool.query(
      `update public.jobs set status = 'running', attempts = 3, lease_token = gen_random_uuid(), locked_by = 'gone',
              locked_until = now() - interval '1 minute', payload = '{"generation_job_id": "unreadable"}' where id = $1`,
      [job_id],
    );
    await svc('reap_expired_leases', []);
    expect((await one<{ s: string }>(`select status::text s from public.jobs where id = $1`, [job_id])).s).toBe('dead');
    const load = async () => (await loadAttempts(clientOf(ann), ann.orgId, recordId))!.latest!;
    expect(await load()).toMatchObject({ state: 'running' });
    // Shown as running, without a way to start another one.
    const html = await versionsPage(ann, recordId);
    expect(text(html)).toContain('Version 1.0 is being generated.');
    expect(text(html)).not.toMatch(/try again|new copy/i);
    await pool.query(
      `update public.credit_reservations set expires_at = app.now() - interval '1 minute' where pif_version_id = $1`,
      [r.version_id],
    );
    await svc('sweep_expired_reservations', []);
    expect(await load()).toMatchObject({ state: 'technical', credit: 'returned' });
  });
});

describe('P7, P12: roles and organisations', { timeout: 120_000 }, () => {
  it('a viewer sees the status and cannot retry; another organisation sees nothing', async () => {
    const vic = await person('vic');
    await addMember(ann.orgId, vic.userId, 'viewer');
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    const before = await counts(ann.orgId);
    expect((await loadAttempts(clientOf(vic), ann.orgId, recordId))?.latest).toMatchObject({ state: 'technical' });
    for (const [p, org] of [
      [vic, ann.orgId],
      [zoe, zoe.orgId],
    ] as const) {
      const f = new FormData();
      f.set('record_id', recordId);
      f.set('token', plan.token);
      f.set('confirm_charge', 'on');
      f.set('credit_required', 'true');
      expect((await as(p, () => generatePif(undefined, f), org))?.error).toBeTruthy();
    }
    expect(await counts(ann.orgId)).toEqual(before);
    // Not with the owner's organisation id, and not with their own.
    for (const org of [ann.orgId, zoe.orgId])
      expect(await loadAttempts(clientOf(zoe), org, recordId)).toEqual({
        versions: [],
        latest: undefined,
        complete: true,
      });
    // Even a member of both organisations gets nothing under the wrong organisation.
    await addMember(zoe.orgId, ann.userId, 'editor');
    expect((await loadAttempts(clientOf(ann), zoe.orgId, recordId))?.versions).toEqual([]);
    expect(await preview(ann, recordId, 'x', 'y')).toBeTruthy();
  });
});

describe('P18: a withheld CPSR', { timeout: 120_000 }, () => {
  it('is kept, and a new upload is accepted and must be declared again', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    const cpsr = await one<{ id: string; size: string }>(
      `select id, size_bytes as size from public.pif_documents where pif_record_id = $1 and kind = 'cpsr'`,
      [recordId],
    );
    await svc('record_integrity_check', [cpsr.id, false, 'generation']);
    const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      (await lastJob(recordId)).id,
    ]);
    const job = await claimJob(job_id);
    await svc('fail_job', [job.id, job.lease_token, 'INTEGRITY_FAILED', 'test', false]);

    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan.eligible).toBe(false);
    expect(plan.attempts?.latest).toMatchObject({ state: 'integrity', credit: 'returned' });

    // The screen offers a normal upload (not a replacement); the database scans it as usual.
    const again = await uploadFixture(service, browser, ann, recordId, SAMPLE_UPLOADS[0]);
    expect((await as(ann, () => planGeneration(ann.orgId, recordId))).eligible).toBe(false);
    await svc('declare_cpsr', [ann.orgId, ann.userId, again.documentId, 'Dr Imogen Vale (fictional)', true]);
    expect((await as(ann, () => planGeneration(ann.orgId, recordId))).eligible).toBe(true);
    expect(
      await one(`select status::text, storage_path is not null as kept from public.pif_documents where id = $1`, [
        cpsr.id,
      ]),
    ).toEqual({ status: 'integrity_failed', kept: true });
  });
});

describe('P5: a document problem offers no retry of the same content', { timeout: 120_000 }, () => {
  it('although the PIF itself can still be generated', async () => {
    const recordId = await sample(ann);
    for (const [code, shown] of [
      ['RENDER_FAILED', 'technical problem on our side'],
      ['DOCUMENT_CHANGED', 'was not available or could not be verified'],
      ['INTEGRITY_FAILED', 'no longer matches the file you uploaded'],
    ]) {
      expect((await press(ann, recordId)).to, code).toBeTruthy();
      await failWith(recordId, code);
      const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
      // Everything else would allow a retry: only the document problem prevents it.
      expect(plan, code).toMatchObject({ eligible: true, outcome: 'identical', chargeBlock: null });
      const html = await step7(ann, recordId);
      expect(text(html), code).toContain(shown);
      expect(has(html, 'retry-form'), code).toBe(code === 'RENDER_FAILED');
      expect(has(html, 'generate-form'), code).toBe(false);
      expect(text(await versionsPage(ann, recordId)).includes(GENERATION_TEXT.reviewStep), code).toBe(
        code === 'RENDER_FAILED',
      );
    }
  });
});

describe('P21: an integrity failure is never hidden by an existing copy', { timeout: 120_000 }, () => {
  it('step 7 shows the failure, the existing copy and that there is nothing new to generate', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    expect(has(await stepPage(ann, recordId), 'generation-withheld')).toBe(false);

    // The CPSR is replaced, and the free version with the new one fails its integrity check.
    const old = await one<{ id: string }>(
      `select id from public.pif_documents where pif_record_id = $1 and kind = 'cpsr'`,
      [recordId],
    );
    const newer = await one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, uploaded_at, supersedes_id)
       select organisation_id, pif_record_id, kind, storage_bucket, storage_path || '-newer', 'newer-cpsr.pdf', mime_type,
         size_bytes, sha256, 'available', now(), id from public.pif_documents where id = $1 returning id`,
      [old.id],
    );
    await svc('declare_cpsr', [ann.orgId, ann.userId, newer.id, 'Dr Imogen Vale (fictional)', true]);
    expect((await press(ann, recordId, { confirm: false })).to).toBeTruthy();
    await svc('record_integrity_check', [newer.id, false, 'generation']);
    await failWith(recordId, 'INTEGRITY_FAILED');

    // The earlier CPSR is used again (existing rule), so the content is that of version 1.0.
    expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
      eligible: true,
      outcome: 'identical',
      existingGenerated: true,
      withheld: [{ filename: 'newer-cpsr.pdf', step: 5 }],
    });
    const html = await step7(ann, recordId);
    const shown = text(html);
    expect(text(await stepPage(ann, recordId))).toContain(`${WITHHELD} and not used for a new PIF: “newer-cpsr.pdf”.`);
    expect(shown).toContain('Version 1.1 was not generated. A stored document no longer matches');
    expect(shown).toMatch(/already generated as version 1\.0\. No credit is used\. +Download it/);
    expect(shown).toContain(GENERATION_TEXT.sameContent);
    expect(has(html, 'retry-form') || has(html, 'generate-form')).toBe(false);

    // Nor by generation being switched off.
    await setGenerationEnabled(false);
    expect(text(await stepPage(ann, recordId))).toContain('newer-cpsr.pdf');
    // The existing copy stays downloadable.
    expect(await versionsPage(ann, recordId)).toContain(`download-pdf-${(await pdfOf(recordId)).id}`);
  });
});

describe('P24, P25: a withheld document on the review step', { timeout: 120_000 }, () => {
  const withhold = (id: string) => svc('record_integrity_check', [id, false, 'generation']);
  const documentOf = (recordId: string, kind: string) =>
    one<{ id: string }>(
      `select id from public.pif_documents where pif_record_id = $1 and kind = $2 and status = 'available'`,
      [recordId, kind],
    );

  it('P25: every role, an archived PIF, the switch off and a plan that cannot be loaded', async () => {
    const vic = await person('p25');
    await addMember(ann.orgId, vic.userId, 'viewer');
    const recordId = await sample(ann);
    await withhold((await documentOf(recordId, 'supplier_spec')).id);

    for (const on of [true, false]) {
      await setGenerationEnabled(on);
      const editor = text(await stepPage(ann, recordId));
      expect(editor).toContain(WITHHELD);
      expect(editor).toContain('If it is still needed, upload the original file again.');
      const viewer = text(await stepPage(vic, recordId, ann.orgId));
      expect(viewer).toContain(WITHHELD);
      expect(viewer).toContain('The documents of this PIF show which files are available now: Formulation');
      expect(viewer).not.toMatch(INSTRUCTIONS);
    }
    await setGenerationEnabled(true);

    // The charge preview really fails: the card says so, and the notice does not depend on it.
    const hits = breakRequests((u) => u.endsWith('/rpc/preview_generation'), 'before');
    const card = await step7(ann, recordId);
    expect(hits()).toBeGreaterThan(0);
    expect(text(card)).toContain(
      'We could not check whether this PIF can be generated. This check does not start a generation or use a credit.',
    );
    expect(card).not.toContain('<form');
    expect(text(await stepPage(ann, recordId))).toContain(WITHHELD);
    vi.unstubAllGlobals();
    // The balance beside it really fails too: said there, and the page does not fail.
    breakRequests((u) => u.endsWith('/rpc/get_credit_summary'), 'before');
    const credits = await as(ann, async () => renderToStaticMarkup(await GenerateCredits()));
    expect(text(credits)).toContain('We could not load your credit balance. Please try again later.');
    vi.unstubAllGlobals();

    // Archived: read-only for everyone, and still said.
    await one(`update public.pif_records set lifecycle_status = 'archived' where id = $1 returning id`, [recordId]);
    for (const [p, org] of [
      [ann, ann.orgId],
      [vic, ann.orgId],
    ] as const) {
      const archived = text(await stepPage(p, recordId, org));
      expect(archived).toContain(WITHHELD);
      expect(archived).not.toMatch(INSTRUCTIONS);
    }
    const closed = await as(ann, async () =>
      renderToStaticMarkup(await GenerateCard({ orgId: ann.orgId, recordId, canEdit: false, archived: true })),
    );
    expect(text(closed)).toContain('This PIF is archived, so a new version is not offered here.');
    expect(text(closed)).not.toContain('Only owners');
  });

  it('P24: a withheld CPSR is replaced and generated; the notice ends and the withheld file stays', async () => {
    const recordId = await sample(ann);
    const bad = await documentOf(recordId, 'cpsr');
    await withhold(bad.id);
    expect(text(await stepPage(ann, recordId))).toContain(WITHHELD);
    const again = await uploadFixture(service, browser, ann, recordId, SAMPLE_UPLOADS[0]);
    expect(has(await stepPage(ann, recordId), 'generation-withheld')).toBe(false);
    // Only the notice ends: the new file still needs its own declaration.
    expect((await as(ann, () => planGeneration(ann.orgId, recordId))).eligible).toBe(false);
    await svc('declare_cpsr', [ann.orgId, ann.userId, again.documentId, 'Dr Imogen Vale (fictional)', true]);
    expect((await press(ann, recordId)).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id);
    for (let load = 0; load < 2; load++) {
      expect(has(await stepPage(ann, recordId), 'generation-withheld')).toBe(false);
      expect(text(await step7(ann, recordId))).toMatch(/already generated as version 1\.0.*Download it/);
    }
    // The row, its file and its status are as they were, and are still shown with the documents.
    expect(
      await one(`select status::text, storage_path is not null as kept from public.pif_documents where id = $1`, [
        bad.id,
      ]),
    ).toEqual({ status: 'integrity_failed', kept: true });
    expect(text(await stepPage(ann, recordId, ann.orgId, '5'))).toContain('Withheld: failed an integrity check');
  });

  it('P24: another document: the same file ends the notice, a different one does not', async () => {
    const recordId = await sample(ann);
    const { id } = await documentOf(recordId, 'gmp');
    await withhold(id);
    const gmp = SAMPLE_UPLOADS.find((u) => u.kind === 'gmp')!;
    await uploadFixture(service, browser, ann, recordId, { ...gmp, file: SAMPLE_UPLOADS[0].file });
    expect(text(await stepPage(ann, recordId))).toContain(WITHHELD);
    await uploadFixture(service, browser, ann, recordId, gmp);
    expect(has(await stepPage(ann, recordId), 'generation-withheld')).toBe(false);
  });

  it('a viewer reads what happened on the versions page and the documents step, without instructions', async () => {
    const vic = await person('p25b');
    await addMember(ann.orgId, vic.userId, 'viewer');
    const recordId = await sample(ann);
    const old = await documentOf(recordId, 'cpsr');
    const newer = await one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, uploaded_at, supersedes_id)
       select organisation_id, pif_record_id, kind, storage_bucket, storage_path || '-newer', 'newer-cpsr.pdf', mime_type,
         size_bytes, sha256, 'available', now(), id from public.pif_documents where id = $1 returning id`,
      [old.id],
    );
    await svc('declare_cpsr', [ann.orgId, ann.userId, newer.id, 'Dr Imogen Vale (fictional)', true]);
    expect((await press(ann, recordId)).to).toBeTruthy();
    await withhold(newer.id);
    await failWith(recordId, 'INTEGRITY_FAILED');
    expect(text(await versionsPage(ann, recordId))).toContain('upload the original file again');
    const page = text(await versionsPage(vic, recordId, false, ann.orgId));
    expect(page).toContain('Version 1.0 was not generated. A stored document no longer matches');
    expect(page).not.toMatch(INSTRUCTIONS);
    expect(text(await stepPage(ann, recordId, ann.orgId, '5'))).toContain('use Replace to upload');
    const documents = text(await stepPage(vic, recordId, ann.orgId, '5'));
    expect(documents).toContain('The earlier CPSR is used for this PIF again.');
    expect(documents).not.toMatch(INSTRUCTIONS);
  });
});

describe(
  'P28 to P30: documents that cannot all be read, and instructions that are out of date',
  { timeout: 120_000 },
  () => {
    const documentOf = (recordId: string, kind: string) =>
      one<{ id: string }>(
        `select id from public.pif_documents where pif_record_id = $1 and kind = $2 and status = 'available'`,
        [recordId, kind],
      );
    const withhold = (id: string) => svc('record_integrity_check', [id, false, 'generation']);
    const INCOMPLETE = 'We could not load all documents of this PIF.';
    const laterPages = (u: string) => u.includes('/rest/v1/pif_documents') && /offset=[1-9]/.test(u);
    const stored = (recordId: string) =>
      one(
        `select documentation_status::text, cpsr_status::text,
         (select string_agg(outcome::text || created_at::text, ',' order by id) from public.validation_results
           where pif_record_id = r.id) as results
         from public.pif_records r where id = $1`,
        [recordId],
      );

    it('P28: a withheld document is named however many newer documents there are; a part is never the whole', async () => {
      const recordId = await sample(ann);
      const old = await documentOf(recordId, 'gmp');
      await withhold(old.id);
      await asReplica(async (q) => {
        await q(
          `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, sha256, status, uploaded_at)
         select organisation_id, pif_record_id, 'other', storage_bucket, storage_path || '-' || n, 'newer-' || n || '.pdf',
           mime_type, size_bytes, encode(sha256(convert_to('p28' || n, 'UTF8')), 'hex'), 'available', now()
           from public.pif_documents, generate_series(1, 1201) n where id = $1`,
          [old.id],
        );
      });
      const { name } = await one<{ name: string }>(
        `select original_filename as name from public.pif_documents where id = $1`,
        [old.id],
      );
      const whole = await stepPage(ann, recordId);
      expect(text(whole)).toContain(`${WITHHELD} and not used for a new PIF: “${name}”.`);
      expect(has(whole, 'documents-incomplete')).toBe(false);
      const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
      expect(plan.documentCount).toBeGreaterThan(1200);

      // The rest cannot be read, or the API reports more than it returns: said on every step, for every role.
      const vic = await person('p28');
      await addMember(ann.orgId, vic.userId, 'viewer');
      const before = await stored(recordId);
      const requests = await counts(ann.orgId);
      const hits = breakRequests(laterPages, 'refuse');
      for (const [p, step] of [
        [ann, '7'],
        [ann, '4'],
        [vic, '7'],
      ] as const) {
        const part = await stepPage(p, recordId, ann.orgId, step);
        expect(text(part)).toContain(INCOMPLETE);
        expect(has(part, 'generation-withheld')).toBe(false);
      }
      expect(hits()).toBeGreaterThan(0);
      // Nothing is planned, requested or stored from a part of the documents.
      const card = await step7(ann, recordId);
      expect(has(card, 'generation-plan-unreadable')).toBe(true);
      expect(card).not.toContain('<form');
      expect((await press(ann, recordId, { plan })).error).toContain('Nothing was charged');
      await expect(recomputeCompleteness(service, ann.orgId, recordId)).rejects.toMatchObject({
        code: 'DOCUMENTS_INCOMPLETE',
      });
      vi.unstubAllGlobals();
      expect(await stored(recordId)).toEqual(before);
      expect(await counts(ann.orgId)).toEqual(requests);
    });

    it('P29: a failed read is not a missing PIF; a missing or foreign one is still not found', async () => {
      const recordId = await sample(ann);
      await press(ann, recordId);
      await runGeneration((await lastJob(recordId)).id);
      const pdf = await pdfOf(recordId);
      const NOT_FOUND = /NEXT_HTTP_ERROR_FALLBACK;404/;
      const outcome = async (p: Person, id: string, org = p.orgId) => {
        try {
          return await stepPage(p, id, org);
        } catch (e) {
          return (e as { digest?: string }).digest ?? String(e);
        }
      };
      for (const table of ['pif_documents', 'pif_records', 'products', 'pif_sections']) {
        const hits = breakRequests((u) => u.includes(`/rest/v1/${table}?`), table === 'products' ? 'before' : 'refuse');
        const html = await outcome(ann, recordId);
        vi.unstubAllGlobals();
        expect(hits(), table).toBeGreaterThan(0);
        expect(has(html, 'step-unreadable'), table).toBe(true);
        expect(text(html)).toContain('We could not load this PIF. This does not mean that it is missing.');
        expect(html).toContain(`href="/dashboard/pifs/${recordId}/7"`);
        expect(text(html)).not.toMatch(/not found|another organisation|withheld|100%/i);
      }
      // The generated PDF is still offered on the page that the message links to.
      expect(await versionsPage(ann, recordId)).toContain(`download-pdf-${pdf.id}`);

      expect(await outcome(ann, randomUUID())).toMatch(NOT_FOUND);
      expect(await outcome(ann, '-'.repeat(36))).toMatch(NOT_FOUND);
      // Another organisation: the same answer as for a PIF that does not exist, also when documents fail.
      expect(await outcome(zoe, recordId)).toMatch(NOT_FOUND);
      breakRequests((u) => u.includes('/rest/v1/pif_documents'), 'refuse');
      expect(await outcome(zoe, recordId)).toMatch(NOT_FOUND);
      // A member of both organisations, working for the wrong one.
      const other = await person('p29');
      await addMember(other.orgId, ann.userId, 'editor');
      expect(await outcome(ann, recordId, other.orgId)).toMatch(NOT_FOUND);
    });

    it('P30: an old failure asks for an upload only while its own document is withheld', async () => {
      const recordId = await sample(ann);
      await press(ann, recordId);
      const bad = await documentOf(recordId, 'gmp');
      await withhold(bad.id);
      await failWith(recordId, 'INTEGRITY_FAILED');
      const FACT = 'Version 1.0 was not generated. A stored document no longer matches the file you uploaded';
      const UPLOAD = /upload the original file again/;
      const read = async () => ({
        versions: text(await versionsPage(ann, recordId)),
        review: text(await step7(ann, recordId)),
      });
      const open = await read();
      for (const t of [open.versions, open.review]) {
        expect(t).toContain(FACT);
        expect(t).toMatch(UPLOAD);
      }

      // It cannot be checked, wholly or in part: neither asked for nor called resolved.
      breakRequests((u) => u.includes('/rest/v1/pif_documents') && u.includes('supersedes_id'), 'refuse');
      const unknown = text(await versionsPage(ann, recordId));
      vi.unstubAllGlobals();
      expect(unknown).toContain(FACT);
      expect(unknown).toContain(GENERATION_TEXT.integrityUnknown);
      expect(unknown).not.toMatch(UPLOAD);

      const gmp = SAMPLE_UPLOADS.find((u) => u.kind === 'gmp')!;
      await uploadFixture(service, browser, ann, recordId, gmp);
      const resolved = await read();
      expect(resolved.versions).toContain(FACT);
      for (const t of [resolved.versions, resolved.review]) {
        expect(t).not.toMatch(UPLOAD);
        expect(t).not.toContain(GENERATION_TEXT.integrityUnknown);
      }
      // Another document that this version did not use is withheld later: not an instruction about version 1.0.
      const later = await uploadFixture(service, browser, ann, recordId, { ...gmp, file: SAMPLE_UPLOADS[0].file });
      await withhold(later.documentId);
      expect(text(await stepPage(ann, recordId))).toContain(WITHHELD);
      const unrelated = text(await versionsPage(ann, recordId));
      expect(unrelated).toContain(FACT);
      expect(unrelated).not.toMatch(UPLOAD);
    });
  },
);

describe('P26: nothing is offered while generation is switched off', { timeout: 120_000 }, () => {
  it('an existing version stays downloadable, no new copy or retry is offered, and the server refuses', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    const pdf = await pdfOf(recordId);
    const { id } = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [recordId]);
    const f = new FormData();
    f.set('version_id', id);
    await as(ann, () => rerenderPif(undefined, f));
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    await describeAs(recordId, 'A description edited after version 1.0.');
    await press(ann, recordId, { confirm: false });
    await runGeneration((await lastJob(recordId)).id, 'fatal'); // 1.1 failed

    const OFFER = /You can request a new copy|Make a new copy|Open the review step/;
    expect(text(await versionsPage(ann, recordId))).toMatch(OFFER);
    await setGenerationEnabled(false);
    const off = await versionsPage(ann, recordId);
    expect(text(off)).not.toMatch(OFFER);
    expect(text(off)).toContain('New PDFs and new copies cannot be generated at the moment.');
    expect(text(off)).toContain('The new copy of version 1.0 could not be made. Existing copies are unchanged.');
    expect(off).toContain(`download-pdf-${pdf.id}`);
    expect(off).toContain(`request-package-${pdf.id}`);
    // A viewer is never told that somebody could try again: whether anyone can is not known to them.
    const vic = await person('p26');
    await addMember(ann.orgId, vic.userId, 'viewer');
    const viewed = async () => {
      const page = await versionsPage(vic, recordId, false, ann.orgId);
      expect(text(page)).toContain('Version 1.1 was not generated because of a technical problem on our side.');
      expect(text(page)).not.toMatch(OFFER);
      expect(text(page)).not.toMatch(/tried again|try again|trying again|administrator|editor/i);
      expect(page).toContain(`download-pdf-${pdf.id}`);
    };
    for (const on of [false, true]) {
      await setGenerationEnabled(on);
      await viewed();
    }
    await setGenerationEnabled(false);
    const life = (s: string) =>
      one(`update public.pif_records set lifecycle_status = $2 where id = $1 returning id`, [recordId, s]);
    await life('archived');
    await viewed();
    await life('generated');
    const before = await counts(ann.orgId);
    expect((await as(ann, () => rerenderPif(undefined, f)))?.error).toBe(CREDIT_ERROR_MESSAGES.GENERATION_UNAVAILABLE);
    expect(await counts(ann.orgId)).toEqual(before);

    // Whether it is switched on cannot be read: not offered, and not called switched off.
    await setGenerationEnabled(true);
    breakRequests((u) => u.endsWith('/rpc/preview_generation'), 'before');
    const unknown = await versionsPage(ann, recordId);
    await viewed();
    vi.unstubAllGlobals();
    expect(text(unknown)).not.toMatch(OFFER);
    expect(text(unknown)).toContain('We could not check whether new PDFs or new copies can be generated');
    expect(unknown).toContain(`download-pdf-${pdf.id}`);
  });
});

describe('P27: incomplete history offers no retry in any state', { timeout: 120_000 }, () => {
  /** The API reports more versions than it returns, to the page only: the charge check still works. */
  function hideVersions() {
    const real = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const res = await real(...a);
      const u = String(a[0] instanceof Request ? a[0].url : a[0]);
      if (!u.includes('/rest/v1/pif_versions') || !u.includes('attempt')) return res;
      const headers = new Headers(res.headers);
      headers.set('content-range', (res.headers.get('content-range') ?? '*/0').replace(/\/.*/, '/9999'));
      return new Response(await res.text(), { status: res.status, headers });
    });
  }
  const NOTICE = 'We could not load the full history of this PIF';
  /** The step with the whole history, then with a part of it. */
  async function both(recordId: string) {
    const whole = await step7(ann, recordId);
    expect(text(whole)).not.toContain(NOTICE);
    hideVersions();
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan.attempts).toMatchObject({ complete: false, latest: undefined });
    const part = await step7(ann, recordId);
    // Also while generation is switched off; and the versions page offers no retry on it either.
    await setGenerationEnabled(false);
    expect(text(await step7(ann, recordId))).toContain(NOTICE);
    await setGenerationEnabled(true);
    expect(text(await versionsPage(ann, recordId))).not.toContain('Open the review step');
    vi.unstubAllGlobals();
    expect(text(part)).toContain(NOTICE);
    expect(part).not.toContain('<form');
    return { whole, part: text(part), plan };
  }

  it('a paid retry, a running attempt, already generated, and a free retry', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    const running = await both(recordId);
    expect(running.part).toContain('Version 1.0 is being generated.');
    await runGeneration((await lastJob(recordId)).id, 'fatal');

    const paid = await both(recordId);
    expect(has(paid.whole, 'retry-form')).toBe(true);
    // The charge check alone would allow it: the incomplete history is what stops it.
    expect(paid.plan).toMatchObject({ creditRequired: true, chargeBlock: null, existing: { state: 'technical' } });
    expect(paid.part).toContain('technical problem on our side');

    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    expect((await both(recordId)).part).toContain('already generated as version 1.0');

    await describeAs(recordId, 'A description edited after version 1.0.');
    await press(ann, recordId, { confirm: false });
    await runGeneration((await lastJob(recordId)).id, 'fatal');
    const free = await both(recordId);
    expect(has(free.whole, 'retry-form')).toBe(true);
    expect(free.plan).toMatchObject({ creditRequired: false, existing: { label: '1.1', state: 'technical' } });
  });

  it('P19: two attempts in a row for one version have different keys, from stored data', async () => {
    const recordId = await sample(ann);
    const keys: string[] = [];
    for (let n = 0; n < 2; n++) {
      await press(ann, recordId);
      const a = await loadAttempts(clientOf(ann), ann.orgId, recordId);
      keys.push(attemptKey(a!.versions[0]));
      await runGeneration((await lastJob(recordId)).id, n ? 'success' : 'fatal');
    }
    const f = new FormData();
    f.set('version_id', keys[0].split('/')[0]);
    for (let n = 0; n < 2; n++) {
      await as(ann, () => rerenderPif(undefined, f));
      keys.push(attemptKey((await loadAttempts(clientOf(ann), ann.orgId, recordId))!.versions[0]));
      await runGeneration((await lastJob(recordId)).id, 'fatal');
    }
    expect(new Set(keys).size).toBe(4);
    expect(new Set(keys.map((k) => k.split('/')[0])).size).toBe(1);
    expect(keys.join()).not.toContain('null');
  });
});

describe('P22, P23: what can be downloaded', { timeout: 120_000 }, () => {
  it('P22: a PDF stays available when other information cannot be read', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    const pdf = await pdfOf(recordId);
    const usual = await versionsPage(ann, recordId);
    expect(usual).toContain(`download-pdf-${pdf.id}`);
    expect(usual).toContain(`request-package-${pdf.id}`);
    expect(has(usual, 'versions-unreadable')).toBe(false);

    const broken = async (table: string) => {
      const hits = breakRequests((u) => u.includes(`/rest/v1/${table}`), 'before');
      const html = await versionsPage(ann, recordId);
      vi.unstubAllGlobals();
      expect(hits(), table).toBeGreaterThan(0);
      return html;
    };
    const noExports = await broken('pif_exports');
    expect(noExports).toContain(`download-pdf-${pdf.id}`);
    expect(text(noExports)).toContain(GENERATION_TEXT.exportsUnreadable);
    expect(noExports).not.toContain(`request-package-${pdf.id}`);

    const noHistory = await broken('pif_versions');
    expect(noHistory).toContain(`download-pdf-${pdf.id}`);
    expect(text(noHistory)).toContain('PIF v1.0 — copy 1');
    expect(text(noHistory)).toContain(GENERATION_TEXT.unreadable);
    expect(text(noHistory)).not.toContain('No versions have been generated yet');

    // P9: the list of PDFs itself cannot be read. The version is shown; no download is promised.
    const noPdfs = await broken('pif_documents');
    expect(text(noPdfs)).toContain(GENERATION_TEXT.filesUnreadable);
    expect(text(noPdfs)).toContain('We could not check whether its PDF can be downloaded.');
    expect(text(noPdfs)).not.toMatch(/You can download it below|cannot be downloaded at the moment/);
  });

  it('P23: a generated version whose PDF is withheld is not called downloadable', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id);
    const pdf = await pdfOf(recordId);
    expect(text(await versionsPage(ann, recordId, true))).toContain('You can download it below.');
    await svc('record_integrity_check', [pdf.id, false, 'download']);

    expect((await loadAttempts(clientOf(ann), ann.orgId, recordId))?.latest).toMatchObject({
      state: 'completed',
      file: 'unavailable',
    });
    const page = await versionsPage(ann, recordId, true);
    expect(text(page)).toContain('Version 1.0 has been generated, but its PDF cannot be downloaded at the moment.');
    expect(text(page)).not.toMatch(/You can download it below/);
    expect(page).not.toContain(`download-pdf-${pdf.id}`);
    const card = text(await step7(ann, recordId));
    expect(card).toContain('already generated as version 1.0');
    expect(card).toContain(GENERATION_TEXT.notDownloadable);
    expect(card).not.toContain('Download it');

    // A failed new copy does not promise the withheld one either; a successful one is available again.
    const { id } = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [recordId]);
    const f = new FormData();
    f.set('version_id', id);
    for (const outcome of ['fatal', 'success'] as const) {
      await as(ann, () => rerenderPif(undefined, f));
      await runGeneration((await lastJob(recordId)).id, outcome);
      const after = text(await versionsPage(ann, recordId));
      expect(after.includes('No copy can be downloaded at the moment.')).toBe(outcome === 'fatal');
      expect(after).not.toContain('Existing copies are unchanged');
      expect(after.includes('Download PDF')).toBe(outcome === 'success');
    }
  });
});

describe('P20: a history longer than one page of the API', { timeout: 120_000 }, () => {
  it('no number of attempts or versions hides an older version, its state or its PDF', async () => {
    const recordId = await sample(ann);
    await press(ann, recordId);
    await runGeneration((await lastJob(recordId)).id); // 1.0, generated
    await describeAs(recordId, 'A description edited after version 1.0.');
    await press(ann, recordId, { confirm: false });
    await runGeneration((await lastJob(recordId)).id, 'fatal'); // 1.1, failed
    const pdf = await pdfOf(recordId);
    const v1 = await one<{ id: string }>(
      `select id from public.pif_versions where pif_record_id = $1 and minor_no = 0`,
      [recordId],
    );
    await asReplica(async (q) => {
      // 1,001 newer failed copies of version 1.0, and 1,001 further versions without an attempt.
      await q(
        `insert into public.generation_jobs (organisation_id, pif_version_id, kind, status, error_code, idempotency_key, created_at)
         select $1, $2, 'rerender', 'dead', 'RENDER_FAILED', $3 || n, now() + n * interval '1 ms' from generate_series(1, 1001) n`,
        [ann.orgId, v1.id, `p20-${randomUUID()}-`],
      );
      await q(
        `insert into public.pif_versions (organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash,
           material_hash, materiality_rules_version, charge_type, regulatory_profile_id, documentation_status, cpsr_status, created_at)
         select organisation_id, pif_record_id, 1 + n, 0, '{}', encode(sha256(convert_to('c' || n, 'UTF8')), 'hex'),
           encode(sha256(convert_to('m' || n, 'UTF8')), 'hex'), materiality_rules_version, 'credit', regulatory_profile_id,
           documentation_status, cpsr_status, created_at - interval '1 day'
           from public.pif_versions, generate_series(1, 1001) n where id = $1`,
        [v1.id],
      );
    });
    const a = await loadAttempts(clientOf(ann), ann.orgId, recordId);
    expect(a?.complete).toBe(true);
    expect(a?.versions.length).toBe(1003);
    expect(a?.versions.find((v) => v.label === '1.1')).toMatchObject({ state: 'technical', credit: 'none' });
    expect(a?.versions.find((v) => v.label === '1.0')).toMatchObject({
      state: 'completed',
      copy: 'failed',
      file: 'available',
    });
    expect(a?.latest?.label).toBe('1.1');
    // The failed version can still be tried again, and the charge check reads every version.
    expect(has(await step7(ann, recordId), 'retry-form')).toBe(true);
    await one(
      `update public.pif_sections set data = data || '{"name": "Rosehip Cleansing Bar"}' where pif_record_id = $1 and step = 1 returning id`,
      [recordId],
    );
    const paid = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(paid).toMatchObject({ creditRequired: true, chargeBlock: null });

    // The rest of the list cannot be read: said so, nothing concluded, the PDF still offered.
    breakRequests((u) => u.includes('/rest/v1/pif_versions') && /offset=[1-9]/.test(u), 'before');
    const part = await loadAttempts(clientOf(ann), ann.orgId, recordId);
    expect(part).toMatchObject({ complete: false, latest: undefined });
    const page = await versionsPage(ann, recordId);
    expect(text(page)).toContain(GENERATION_TEXT.incomplete);
    expect(page).toContain(`download-pdf-${pdf.id}`);
    const card = await step7(ann, recordId);
    expect(text(card)).toContain(GENERATION_TEXT.incomplete);
    expect(has(card, 'generate-form')).toBe(false);
    const before = await counts(ann.orgId);
    expect((await press(ann, recordId, { plan: paid })).error).toBe(CREDIT_ERROR_MESSAGES.CHARGE_UNVERIFIED);
    expect(await counts(ann.orgId)).toEqual(before);
  });
});

describe('P12: the organisation filter, beyond row-level security', { timeout: 60_000 }, () => {
  it('attempts, credits and PDFs stored under another organisation of the same person are ignored', async () => {
    // This person belongs to both organisations, so RLS alone would show her every row below.
    const both = await person('both');
    await buyPack(both.orgId, 'credits_5', 645);
    await addMember(zoe.orgId, both.userId, 'editor');
    const { recordId } = await createPifRecord(both.orgId);
    const r = await requestGen(both, recordId, 'p12', 'p12');
    await runGeneration(r.generation_job_id as string, 'fatal');
    const load = async () => (await loadAttempts(clientOf(both), both.orgId, recordId))!.latest!;
    expect(await load()).toMatchObject({ state: 'technical', credit: 'returned', file: 'unavailable' });

    const { reservation_id } = await one<{ reservation_id: string }>(
      `select reservation_id from public.generation_jobs where id = $1`,
      [r.generation_job_id],
    );
    const tag = randomUUID();
    await asReplica(async (q) => {
      await q(
        `insert into public.generation_jobs (organisation_id, pif_version_id, kind, status, idempotency_key, created_at)
         values ($1, $2, 'version', 'queued', $3, now() + interval '1 hour')`,
        [zoe.orgId, r.version_id, tag],
      );
      await q(
        `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, sha256, status, pif_version_id, rendition_no)
         values ($1, $2, 'generated_pif', 'generated', $3, 'x.pdf', 'application/pdf', 1, repeat('a', 64), 'available', $4, 1)`,
        [zoe.orgId, recordId, tag, r.version_id],
      );
      await q(
        `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, sha256, status)
         values ($1, $2, 'gmp', 'documents', $3 || '-gmp', 'foreign.pdf', 'application/pdf', 1, repeat('b', 64), 'integrity_failed')`,
        [zoe.orgId, recordId, tag],
      );
      await q(
        `insert into public.pif_exports (organisation_id, pif_record_id, pif_version_id, document_id)
         select organisation_id, pif_record_id, pif_version_id, id from public.pif_documents where storage_path = $1`,
        [tag],
      );
      await q(
        `insert into public.credit_transactions
         select (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'organisation_id', $1::uuid,
           'type', 'subscription_expiry', 'idempotency_key', $3::text))).*
           from public.credit_transactions t where t.reservation_id = $2 limit 1`,
        [zoe.orgId, reservation_id, tag],
      );
    });
    try {
      // The rows are visible to this person: only the filter keeps them out.
      const c = clientOf(both);
      for (const [table, column, value] of [
        ['generation_jobs', 'idempotency_key', tag],
        ['pif_documents', 'storage_path', tag],
        ['pif_documents', 'storage_path', `${tag}-gmp`],
        ['credit_transactions', 'idempotency_key', tag],
      ])
        expect((await c.from(table).select('id').eq(column, value)).data?.length, table).toBe(1);
      expect((await c.from('pif_exports').select('id').eq('pif_record_id', recordId)).data?.length).toBe(1);
      expect(await load()).toMatchObject({ state: 'technical', credit: 'returned', file: 'unavailable' });
      expect(await loadGeneratedFiles(c, both.orgId, recordId)).toEqual({
        pdfs: { rows: [], complete: true },
        exports: { rows: [], complete: true },
      });
      // The withheld-document notice reads this organisation's documents only.
      const step = await stepPage(both, recordId);
      expect(has(step, 'completeness-product')).toBe(true);
      expect(step).not.toContain('foreign.pdf');
      expect(has(step, 'generation-withheld')).toBe(false);
      // The versions themselves: asked for under the other organisation, there are none.
      expect(await loadAttempts(c, zoe.orgId, recordId)).toMatchObject({ versions: [], latest: undefined });
      await asReplica((q) =>
        q(`update public.credit_reservations set organisation_id = $1 where id = $2`, [zoe.orgId, reservation_id]).then(
          () => undefined,
        ),
      );
      expect(await load()).toMatchObject({ credit: 'unknown' });
    } finally {
      await asReplica(async (q) => {
        await q(`update public.credit_reservations set organisation_id = $1 where id = $2`, [
          both.orgId,
          reservation_id,
        ]);
        await q(`delete from public.generation_jobs where idempotency_key = $1`, [tag]);
        await q(`delete from public.pif_exports where organisation_id = $1 and pif_record_id = $2`, [
          zoe.orgId,
          recordId,
        ]);
        await q(`delete from public.pif_documents where storage_path in ($1, $1 || '-gmp')`, [tag]);
        await q(`delete from public.credit_transactions where idempotency_key = $1`, [tag]);
      });
    }
  });
});
