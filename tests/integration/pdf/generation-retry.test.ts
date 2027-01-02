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
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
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
import {
  buildSampleRecord,
  SAMPLE_FORMULA,
  SAMPLE_SECTIONS,
  SAMPLE_UPLOADS,
  uploadFixture,
} from '@/tests/support/pif-record';

type Jar = Map<string, string>;
const ctx = vi.hoisted(() => ({ als: null as null | import('node:async_hooks').AsyncLocalStorage<unknown> }));
ctx.als = new AsyncLocalStorage<Jar>();
vi.mock('next/headers', () => ({
  // No language asked for: the pages are in English.
  headers: async () => new Headers(),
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

// WP3 proves the database without the application check of WP2: a double that exists only here.
const wp2 = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/pif/charge-guard', async (original) => {
  const real = await original<typeof import('@/lib/pif/charge-guard')>();
  return {
    ...real,
    chargeBlock: (...a: Parameters<typeof real.chargeBlock>) => (wp2.on ? real.chargeBlock(...a) : null),
  };
});

const { planGeneration } = await import('@/lib/pif/generation');
const { generatePif, rerenderPif } = await import('@/app/(dashboard)/dashboard/_actions/generation');
const { declareCpsr } = await import('@/app/(dashboard)/dashboard/_actions/documents');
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
type PressOptions = { plan?: Plan; confirm?: boolean; formKey?: string; declare?: string; only?: number };
async function press(p: Person, recordId: string, opts: PressOptions = {}) {
  const plan = opts.plan ?? (await as(p, () => planGeneration(p.orgId, recordId)));
  const f = new FormData();
  f.set('record_id', recordId);
  f.set('form_key', opts.formKey ?? randomUUID());
  f.set('token', plan.token);
  f.set('items_key', [...plan.items.map((i) => i.key)].sort().join(','));
  f.set('credit_required', String(plan.creditRequired && plan.noCharge !== 'RULES_VERSION_CHANGED')); // as the page
  if (opts.confirm ?? true) f.set('confirm_charge', 'on');
  // The fields of the page: only a material change has them, numbered by its place in the whole list.
  plan.items.forEach((i, n) => {
    if (i.classification !== 'material_change') return;
    f.set(`decl_${n}_key`, i.key);
    f.set(`decl_${n}_reason`, opts.declare ?? '');
    if (!opts.declare || (opts.only !== undefined && opts.only !== n)) return;
    f.set(`decl_${n}_on`, 'on');
    f.set(`decl_${n}_confirmed`, 'on');
  });
  try {
    // Encoded and read again, as from a browser: this changes line breaks.
    const received = await new Response(f).formData();
    const r = await as(p, () => generatePif(undefined, received));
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
/** The page as HTML. Its async server components need the prerender API; React's own comments are left out. */
async function renderPage(node: ReactNode) {
  const html = await new Response((await prerender(node)).prelude).text();
  return html.replace(/<!--.*?-->/g, '');
}
/** The whole step as this person sees it; the "Generate PIF" card is still loading in it. */
const stepPage = (p: Person, recordId: string, org = p.orgId, step = '7') =>
  as(
    p,
    async () =>
      renderPage(await StepPage({ params: Promise.resolve({ recordId, step }), searchParams: Promise.resolve({}) })),
    org,
  );
const WITHHELD = 'A stored document no longer matches the file you uploaded, so it is withheld';
/** Instructions that only an editor of this PIF can follow. */
const INSTRUCTIONS = /upload the original|use Replace|check the documents|you can request|open the review step/i;
const step7 = (p: Person, recordId: string) =>
  as(p, async () => renderPage(await GenerateCard({ orgId: p.orgId, recordId, canEdit: true })));
const versionsPage = (p: Person, recordId: string, started = false, org = p.orgId) =>
  as(
    p,
    async () =>
      renderPage(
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
  wp2.on = true;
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
      expect(plan).toMatchObject({ outcome: 'credit', creditRequired: true, chargeBlock: null });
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
    expect(again).toMatchObject({ outcome: 'free_minor_revision', creditRequired: false, chargeBlock: null });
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
    expect((await as(ann, () => planGeneration(ann.orgId, recordId))).active).toMatchObject({
      joins: true,
      version: { state: 'running' },
    });
    await runGeneration((await lastJob(recordId)).id);
    // The stale tab is answered with the PDF; nothing new is started.
    expect((await press(ann, recordId, { plan })).to).toBe(`/dashboard/pifs/${recordId}/versions`);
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
    // Only the description differs from the paid version 2.0: free since migration 3930, and nothing to block.
    expect(plan).toMatchObject({
      outcome: 'free_minor_revision',
      creditRequired: false,
      chargeBlock: null,
      existing: null,
      items: [],
    });
    expect((await press(ann, recordId, { plan, confirm: false })).to).toContain('started=1');
    await runGeneration((await lastJob(recordId)).id);
    expect(await versions(recordId)).toEqual([
      { v: '1.0', generated: false },
      { v: '2.0', generated: true },
      { v: '2.1', generated: true },
    ]);
    const after = await counts(ann.orgId);
    expect([after.reservations, after.used]).toEqual([before.reservations, before.used]);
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

  it('details that were never paid for cost one credit after another version, which is never completed later', async () => {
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
    const before = await counts(ann.orgId);
    // Until migration 3930 the database offered the failed 1.0 again here, and WP2 refused it. Now the change since
    // 2.0 is listed and confirmed, and the PDF is a new version.
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'credit', creditRequired: true, chargeBlock: null, existing: null });
    expect(plan.items).toMatchObject([{ classification: 'material_change' }]);
    expect((await press(ann, recordId, { plan })).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id);
    expect(await versions(recordId)).toEqual([
      { v: '1.0', generated: false },
      { v: '2.0', generated: true },
      { v: '3.0', generated: true },
    ]);
    expect((await counts(ann.orgId)).used - before.used).toBe(1);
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

/** The request key cannot be looked up again after the request was sent. */
function replaceReply(path: string, reply: () => Response) {
  const real = fetch;
  vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
    const res = await real(...a);
    return String(a[0] instanceof Request ? a[0].url : a[0]).endsWith(path) ? reply() : res;
  });
}

function breakSecondLookup() {
  let n = 0;
  return breakRequests((u) => u.endsWith('/rpc/generation_request_result') && n++ > 0, 'refuse');
}

describe('P17: an unknown result is never called a failure or "nothing charged"', { timeout: 120_000 }, () => {
  it('a lost reply to an accepted request', async () => {
    const recordId = await sample(ann);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    const formKey = randomUUID();
    // The reply is lost, and so is the second look at the request key.
    breakRequests((u) => u.endsWith('/rpc/request_generation'), 'after');
    breakSecondLookup();
    const r = await press(ann, recordId, { plan, formKey });
    vi.unstubAllGlobals();
    expect((await lastJob(recordId)).status).toBe('queued'); // it was accepted
    expect(r.error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    expect(r.error).not.toMatch(/charged|failed/i);
    // The same press again, and a new review, both lead to the accepted attempt.
    const accepted = await counts(ann.orgId);
    expect((await press(ann, recordId, { plan, formKey })).to).toContain('started=1');
    expect((await press(ann, recordId)).to).toContain('started=1');
    expect(await counts(ann.orgId)).toEqual(accepted);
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

  it('an error before the request is sent still says that the request did not use a credit', async () => {
    const recordId = await sample(ann);
    const plan = await as(ann, () => planGeneration(ann.orgId, recordId));
    breakRequests((u) => u.endsWith('/rpc/preview_generation'), 'before');
    expect((await press(ann, recordId, { plan })).error).toMatch(/This request did not use a credit/);
    vi.unstubAllGlobals();
    expect(await versions(recordId)).toEqual([]);
  });
});

describe('P17: empty and unrecognised replies', { timeout: 120_000 }, () => {
  /** The server receives and handles the request; the customer's side gets this instead of its answer. */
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
      const formKey = randomUUID();
      replaceReply('/rpc/request_generation', reply);
      breakSecondLookup();
      const r = await press(ann, recordId, { plan, formKey });
      vi.unstubAllGlobals();
      expect(r.error, name).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
      expect((await lastJob(recordId)).status, name).toBe('queued'); // it was accepted, and a credit is held
      const accepted = await counts(ann.orgId);
      expect((await press(ann, recordId, { plan, formKey })).to, name).toContain('started=1');
      expect(await counts(ann.orgId), name).toEqual(accepted);
      await runGeneration((await lastJob(recordId)).id, 'fatal');
    }
    // Five attempts in 24 hours is the limit for one version (migration 3980); a day later it works.
    expect((await press(ann, recordId)).error).toBe(CREDIT_ERROR_MESSAGES.ATTEMPT_LIMIT);
    await pool.query(
      `update public.generation_jobs set created_at = created_at - interval '25 hours' where pif_record_id = $1`,
      [recordId],
    );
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
      f.set('form_key', randomUUID());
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

describe('the product plans are switched on (migration 4020)', { timeout: 120_000 }, () => {
  const limits = (on: boolean) => sql(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);
  const fill = (org: string, kind: 'free' | 'maker') =>
    kind === 'free'
      ? sql(
          `with p as (insert into public.products (organisation_id, name) select $1, 'P' || g from generate_series(1, 5) g returning id),
                r as (insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
                      select $1, p.id, 'GB', (select id from public.regulatory_profiles where market = 'GB' limit 1) from p returning *)
           insert into public.pif_versions (organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash, material_hash,
             materiality_rules_version, charge_type, regulatory_profile_id, documentation_status, cpsr_status, generated_at)
           select $1, r.id, 1, 0, '{}', repeat('a', 64), repeat('a', 64), 'materiality-v1', 'plan', r.regulatory_profile_id,
                  r.documentation_status, r.cpsr_status, now() from r returning id`,
          [org],
        )
      : sql(
          `with p as (insert into public.products (organisation_id, name) select $1, 'P' || g from generate_series(1, 30) g returning id)
           insert into app.label_finishes (label_id, organisation_id, product_id) select gen_random_uuid(), $1, id from p returning label_id`,
          [org],
        );
  beforeAll(() => limits(true));
  afterAll(() => limits(false));

  it('no credit is asked for, held or mentioned; the place is explained from the first review to the last version', async () => {
    const pia = await person('plans');
    const recordId = await sample(pia);
    const quiet = async (...pages: Promise<string>[]) => {
      for (const html of await Promise.all(pages)) expect(text(html)).not.toMatch(/credit/i);
    };
    const panel = () => as(pia, async () => renderPage(await GenerateCredits({ orgId: pia.orgId })));
    const both = async () => {
      await quiet(step7(pia, recordId), versionsPage(pia, recordId), panel());
      return text(await step7(pia, recordId));
    };
    const first = await both();
    expect(first).toContain('New major version: included in your plan, with nothing extra to pay.');
    expect(first).toContain(
      'It counts as 1 of your 5 free PIFs. If the PDF cannot be generated, it does not count. Later changes do not count again.',
    );
    expect(has(await step7(pia, recordId), 'confirm-charge')).toBe(false);
    const plan = await as(pia, () => planGeneration(pia.orgId, recordId));
    expect(plan).toMatchObject({ outcome: 'plan', creditRequired: false, chargeBlock: null, noCharge: null });
    expect((await press(pia, recordId, { confirm: false })).to).toContain('/versions?started=1');
    await both();
    await failWith(recordId, 'RENDER_FAILED');
    const failed = await both();
    expect(failed).toContain('Your PIF and documents are unchanged. This attempt does not count.');
    expect(failed).toContain('Version 1.0 has not been generated yet.');
    expect(has(await step7(pia, recordId), 'retry-form')).toBe(true);
    await press(pia, recordId, { confirm: false });
    await runGeneration((await lastJob(recordId)).id);
    expect(await both()).toContain('This content was already generated as version 1.0.');
    expect(text(await versionsPage(pia, recordId))).toContain('New major version (in your plan)');

    await describeAs(recordId, 'A description edited after version 1.0.');
    const minor = await both();
    expect(minor).toContain('Minor revision: only document or descriptive details changed.');
    expect(minor).toContain('This PIF is already one of your 5 free PIFs, so it does not count again.');
    expect((await press(pia, recordId, { confirm: false })).to).toBeTruthy();
    await runGeneration((await lastJob(recordId)).id);
    expect(await counts(pia.orgId)).toMatchObject({ reservations: 0, used: 0 });

    // The switch is turned between the review and the button: nothing is started.
    const next = await sample(pia);
    const reviewed = await as(pia, () => planGeneration(pia.orgId, next));
    const before = await counts(pia.orgId);
    await limits(false);
    expect((await press(pia, next, { plan: reviewed })).error).toBe(CREDIT_ERROR_MESSAGES.CLASSIFICATION_CHANGED);
    expect(text(await step7(pia, recordId))).toContain('This content was already generated as version 1.1. No credit');
    await limits(true);
    expect(await counts(pia.orgId)).toEqual(before);
  });

  it('without a free place nothing is offered and the button is refused, with the way to the plans', async () => {
    for (const kind of ['free', 'maker'] as const) {
      const who = await person(`full-${kind}`);
      const recordId = await sample(who);
      if (kind === 'maker')
        await sql(`insert into app.organisation_plans (organisation_id, plan) values ($1, 'maker')`, [who.orgId]);
      const plan = await as(who, () => planGeneration(who.orgId, recordId));
      expect(plan.place, kind).toMatchObject({ plan: kind, counts: true, problem: null });
      await fill(who.orgId, kind);
      const html = await step7(who, recordId);
      const want = CREDIT_ERROR_MESSAGES[kind === 'free' ? 'FREE_PIFS_USED' : 'PLACES_FULL'];
      expect(text(html), kind).toContain(want);
      expect(html).toContain('href="/dashboard/credits"');
      expect(has(html, 'generate-form')).toBe(false);
      expect(text(html)).not.toMatch(/credit/i);
      // A page that was open before.
      expect((await press(who, recordId, { plan, confirm: false })).error, kind).toBe(want);
      expect(await versions(recordId)).toEqual([]);
    }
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
      expect(plan, code).toMatchObject({
        eligible: true,
        outcome: 'credit',
        chargeBlock: null,
        sameContentBlocked: code !== 'RENDER_FAILED',
      });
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
  it('step 7 shows the failure; nothing can be generated; the existing copy stays', async () => {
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

    // The earlier CPSR does not count again (migration 3980): nothing can be generated until one is uploaded.
    expect(await as(ann, () => planGeneration(ann.orgId, recordId))).toMatchObject({
      eligible: false,
      withheld: [{ filename: 'newer-cpsr.pdf', step: 5 }],
    });
    const html = await step7(ann, recordId);
    const shown = text(html);
    expect(text(await stepPage(ann, recordId))).toContain(`${WITHHELD} and not used for a new PIF: “newer-cpsr.pdf”.`);
    expect(shown).toContain('Version 1.1 was not generated. A stored document no longer matches');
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
    const credits = await as(ann, async () => renderPage(await GenerateCredits({ orgId: ann.orgId })));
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
      renderPage(await GenerateCard({ orgId: ann.orgId, recordId, canEdit: false, archived: true })),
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
    const documents = text(await stepPage(vic, recordId, ann.orgId, '5'));
    expect(documents).toContain('newer-cpsr.pdf');
    expect(documents).not.toContain('The earlier CPSR');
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
      expect((await press(ann, recordId, { plan })).error).toContain('This request did not use a credit');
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
        `insert into public.generation_jobs (organisation_id, pif_version_id, pif_record_id, kind, status, error_code, idempotency_key, created_at)
         select $1, $2, $4, 'rerender', 'dead', 'RENDER_FAILED', $3 || n, now() + n * interval '1 ms' from generate_series(1, 1001) n`,
        [ann.orgId, v1.id, `p20-${randomUUID()}-`, recordId],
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
        `insert into public.generation_jobs (organisation_id, pif_version_id, pif_record_id, kind, status, idempotency_key, created_at)
         values ($1, $2, $4, 'version', 'queued', $3, now() + interval '1 hour')`,
        [zoe.orgId, r.version_id, tag, recordId],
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

describe('WP3: permanent charging safeguards, through the page', { timeout: 180_000 }, () => {
  const REASON = 'The name was typed wrongly at first';
  const planOf = (recordId: string, p = ann) => as(p, () => planGeneration(p.orgId, recordId));
  const end = async (recordId: string, outcome: 'success' | 'fatal' = 'success') =>
    runGeneration((await lastJob(recordId)).id, outcome);
  const setName = (recordId: string, v: string) =>
    one(
      `update public.pif_sections set data = data || jsonb_build_object('name', $2::text)
        where pif_record_id = $1 and step = 1 returning id`,
      [recordId, v],
    );
  /** Version 1.0 with a PDF; one credit. */
  const generatedOnce = async (p = ann) => {
    const recordId = await sample(p);
    expect((await press(p, recordId)).to).toBeTruthy();
    await end(recordId);
    return recordId;
  };
  const charges = (recordId: string) =>
    sql<{ v: string }>(
      `select major_no || '.' || minor_no || ' ' || charge_type || case when generated_at is null then ' -' else '' end as v
         from public.pif_versions where pif_record_id = $1 order by created_at`,
      [recordId],
    ).then((r) => r.map((x) => x.v));
  const STARTED = /versions\?started=1$/;
  const url0 = (a: Parameters<typeof fetch>) => String(a[0] instanceof Request ? a[0].url : a[0]);
  function deferred() {
    let done!: () => void;
    const promise = new Promise<void>((r) => (done = r));
    return { promise, done };
  }
  beforeAll(() => buyPack(ann.orgId, 'credits_25', 3225));

  for (const on of [false, true]) {
    describe(
      on ? 'with the WP2 check, as in the application' : 'with the WP2 check switched off by a test double',
      () => {
        const WAIT = CREDIT_ERROR_MESSAGES[on ? 'CHARGE_WAIT' : 'GENERATION_IN_PROGRESS'];

        it('T-50 two tabs with an edit between them, both past the application checks: one is accepted', async () => {
          wp2.on = on;
          const recordId = await sample(ann);
          const start = await counts(ann.orgId);
          const [both, first] = [deferred(), deferred()];
          let arrived = 0;
          const real = fetch;
          vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
            if (url0(a).endsWith('/rpc/request_generation')) {
              if (++arrived === 1) first.done();
              else both.done();
              await both.promise;
            }
            return real(...a);
          });
          const one1 = press(ann, recordId);
          await first.promise;
          await describeAs(recordId, 'Edited in a second tab before the first request arrived.');
          const out = await Promise.all([one1, press(ann, recordId)]);
          vi.unstubAllGlobals();
          expect(out.filter((r) => r.to)).toHaveLength(1);
          expect(out.find((r) => !r.to)?.error).toBe(CREDIT_ERROR_MESSAGES.GENERATION_IN_PROGRESS);
          await end(recordId);
          const after = await counts(ann.orgId);
          expect([after.jobs - start.jobs, after.reservations - start.reservations, after.used - start.used]).toEqual([
            1, 1, 1,
          ]);
        });

        it('T-51 a declared correction after a failed paid version is free', async () => {
          wp2.on = on;
          const recordId = await generatedOnce();
          const start = await counts(ann.orgId);
          await setName(recordId, 'Meadow Balm Extraordinary');
          await press(ann, recordId);
          await end(recordId, 'fatal');
          const plan = await planOf(recordId);
          expect(plan).toMatchObject({
            outcome: 'credit',
            existing: { label: '2.0', state: 'technical' },
            chargeBlock: null,
          });
          const html = await step7(ann, recordId);
          expect(has(html, 'retry-form')).toBe(true);
          expect(text(html)).toContain('This was a spelling or data-entry error, not a change to the product.');
          expect((await press(ann, recordId, { plan, declare: REASON, confirm: false })).to).toMatch(STARTED);
          await end(recordId);
          expect(await charges(recordId)).toEqual(['1.0 credit', '2.0 credit -', '1.1 free_correction']);
          expect((await counts(ann.orgId)).used).toBe(start.used);
        });

        it('T-52 (C1) a failed text is free after another text with the same details was generated', async () => {
          wp2.on = on;
          const recordId = await sample(ann);
          const start = await counts(ann.orgId);
          await describeAs(recordId, 'First description.');
          await press(ann, recordId);
          await end(recordId, 'fatal');
          await describeAs(recordId, 'Second description.');
          await press(ann, recordId);
          await end(recordId);
          await describeAs(recordId, 'First description.');
          expect((await press(ann, recordId, { confirm: false })).to).toMatch(STARTED);
          await end(recordId);
          expect(await charges(recordId)).toEqual(['1.0 credit -', '2.0 credit', '2.1 free_minor_revision']);
          expect((await counts(ann.orgId)).used - start.used).toBe(1);
        });

        it.each([
          ['an edit', () => ['description', 'Edited while version 1.0 is being generated.'], 'free_minor_revision'],
          [
            'a spelling correction',
            () => ['name', String(SAMPLE_SECTIONS[1].name).replace('Calendula', 'Calendulla')],
            'free_correction',
          ],
        ] as const)(
          'T-52 (C2) %s waits for the running paid version, and is free afterwards',
          async (_, edit, outcome) => {
            wp2.on = on;
            const recordId = await sample(ann);
            const start = await counts(ann.orgId);
            await press(ann, recordId);
            const running = await counts(ann.orgId);
            const [field, value] = edit();
            await (field === 'name' ? setName : describeAs)(recordId, value);
            const plan = await planOf(recordId);
            expect(plan.active).toMatchObject({ joins: false, version: { label: '1.0', state: 'running' } });
            expect((await press(ann, recordId, { plan })).error).toBe(WAIT);
            expect(await counts(ann.orgId)).toEqual(running);
            const card = await step7(ann, recordId);
            expect(card).not.toContain('<form');
            expect(text(card)).toContain('Version 1.0 is being generated.');
            expect(text(card)).toContain(GENERATION_TEXT.wait);
            await end(recordId);
            expect(await planOf(recordId)).toMatchObject({ outcome, creditRequired: false, chargeBlock: null });
            expect((await press(ann, recordId, { confirm: false })).to).toMatch(STARTED);
            await end(recordId);
            expect((await counts(ann.orgId)).used - start.used).toBe(1);
          },
        );

        for (const declare of [undefined, REASON])
          it(`T-67 two parallel presses ${declare ? 'with' : 'without'} a declaration: both show the first attempt`, async () => {
            wp2.on = on;
            const recordId = await generatedOnce();
            await setName(recordId, 'Meadow Balm Extraordinary');
            const plan = await planOf(recordId);
            const start = await counts(ann.orgId);
            const [lookedUp, sent, saved] = [deferred(), deferred(), deferred()];
            let lookups = 0;
            const real = fetch;
            vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
              const u = url0(a);
              // The first press waits before its request until the second has looked up the key in vain.
              if (u.endsWith('/rpc/request_generation') && lookups < 2) {
                sent.done();
                await lookedUp.promise;
                const res = await real(...a);
                saved.done();
                return res;
              }
              const res = await real(...a);
              if (u.endsWith('/rpc/generation_request_result') && ++lookups === 2) {
                lookedUp.done();
                await saved.promise;
              }
              return res;
            });
            const formKey = randomUUID();
            const same = { plan, formKey, declare };
            const first = press(ann, recordId, same);
            await sent.promise;
            await describeAs(recordId, 'Edited between the two presses.');
            await planOf(recordId); // the page is read again: the check of the whole PIF is up to date
            const out = await Promise.all([first, press(ann, recordId, same)]);
            vi.unstubAllGlobals();
            expect(lookups).toBe(3); // the third is the second look of the second press
            for (const r of out) expect(r.to).toMatch(STARTED);
            const after = await counts(ann.orgId);
            expect(after.jobs - start.jobs).toBe(1);
            expect(after.reservations - start.reservations).toBe(declare ? 0 : 1);
            await end(recordId);
          });
      },
    );
  }

  it('T-60 to T-62 the same press again: the first attempt, also after an edit and after it failed', async () => {
    const recordId = await sample(ann);
    const plan = await planOf(recordId);
    const again = { plan, formKey: randomUUID() };
    breakRequests((u) => u.endsWith('/rpc/request_generation'), 'after');
    // The reply is lost; the second look at the request key finds the accepted request.
    expect((await press(ann, recordId, again)).to).toMatch(STARTED);
    vi.unstubAllGlobals();
    const accepted = await counts(ann.orgId);
    await describeAs(recordId, 'Edited after the request was accepted.');
    expect((await press(ann, recordId, again)).to).toMatch(STARTED);
    // Another choice in the same form is another request, and it is refused.
    expect((await press(ann, recordId, { ...again, confirm: false })).error).toBeTruthy();
    expect(await counts(ann.orgId)).toEqual(accepted);

    await end(recordId, 'fatal');
    const failed = await counts(ann.orgId);
    expect((await press(ann, recordId, again)).to).toMatch(STARTED);
    expect(await counts(ann.orgId)).toEqual(failed);
    expect(text(await versionsPage(ann, recordId, true))).toContain('Version 1.0 was not generated');
    expect(await balance(ann.orgId)).toMatchObject({ purchased_held: 0 });
  });

  it('a request key that cannot be looked up is not answered with a new request', async () => {
    const recordId = await sample(ann);
    const before = await counts(ann.orgId);
    const plan = await planOf(recordId);
    breakRequests((u) => u.endsWith('/rpc/generation_request_result'), 'refuse');
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    expect(await counts(ann.orgId)).toEqual(before);
  });

  it('T-65 a refused press can be corrected and sent again from the same form', async () => {
    const recordId = await sample(ann);
    const same = { plan: await planOf(recordId), formKey: randomUUID() };
    expect((await press(ann, recordId, { ...same, confirm: false })).error).toBe(
      CREDIT_ERROR_MESSAGES.CONFIRMATION_REQUIRED,
    );
    expect((await press(ann, recordId, same)).to).toMatch(STARTED);
    await end(recordId, 'fatal');
  });

  it('T-66, T-12 a formulation correction: lost reply, then a failure, and the same reason again', async () => {
    const { recordId, formulationId, cpsrId } = await buildSampleRecord(service, browser, ann, { market: 'GB' });
    await press(ann, recordId);
    await end(recordId);
    const { revision } = await one<{ revision: number }>(
      `select revision from public.product_formulations where id = $1`,
      [formulationId],
    );
    const corrected = SAMPLE_FORMULA.map((i, n) =>
      n === 1 ? { ...i, concentration_value: 21, concentration_original: '21' } : i,
    );
    await svc('save_formulation_ingredients', [
      ann.orgId,
      ann.userId,
      formulationId,
      revision,
      JSON.stringify(corrected),
    ]);
    // The declaration was made for the earlier formula (migration 3980); the customer confirms it again.
    const status = () =>
      one<{ s: string }>(`select cpsr_status::text as s from public.pif_records where id = $1`, [recordId]);
    expect((await status()).s).toBe('uploaded_pending_declaration');
    expect((await planOf(recordId)).eligible).toBe(false);
    await svc('declare_cpsr', [ann.orgId, ann.userId, cpsrId, 'Dr Imogen Vale (fictional)', true]);
    const start = await counts(ann.orgId);
    const plan = await planOf(recordId);
    expect(plan.items).toMatchObject([{ area: 'formulation', classification: 'material_change' }]);
    const same = { plan, formKey: randomUUID(), declare: REASON, confirm: false };
    breakRequests((u) => u.endsWith('/rpc/request_generation'), 'after');
    breakSecondLookup();
    expect((await press(ann, recordId, same)).error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    // The declaration was made for the corrected formula, so the accepted correction does not clear it again.
    expect((await status()).s).toBe('uploaded_declared_signed');
    const accepted = await counts(ann.orgId);
    expect((await press(ann, recordId, same)).to).toMatch(STARTED);
    expect(await counts(ann.orgId)).toEqual(accepted);

    await end(recordId, 'fatal');
    expect((await press(ann, recordId, { declare: REASON, confirm: false })).to).toMatch(STARTED);
    expect((await status()).s).toBe('uploaded_declared_signed');
    await end(recordId);
    // The same content, so the same version is tried again. It is free.
    expect(await charges(recordId)).toEqual(['1.0 credit', '1.1 free_correction']);
    expect((await counts(ann.orgId)).used).toBe(start.used);
  });

  it('a CPSR is declared for the formula the page showed, not for one a colleague saved meanwhile', async () => {
    const { recordId, formulationId, cpsrId } = await buildSampleRecord(service, browser, ann, { market: 'GB' });
    const save = async (value: number) => {
      const { revision } = await one<{ revision: number }>(
        `select revision from public.product_formulations where id = $1`,
        [formulationId],
      );
      const items = SAMPLE_FORMULA.map((i, n) =>
        n === 1 ? { ...i, concentration_value: value, concentration_original: String(value) } : i,
      );
      await svc('save_formulation_ingredients', [
        ann.orgId,
        ann.userId,
        formulationId,
        revision,
        JSON.stringify(items),
      ]);
    };
    const shown = async () => {
      const html = await stepPage(ann, recordId, ann.orgId, '5');
      expect(has(html, 'cpsr-confirm-again')).toBe(true);
      const f = new FormData();
      f.set('document_id', cpsrId);
      f.set('record_id', recordId);
      f.set('formula', /name="formula" value="([^"]+)"/.exec(html)![1]);
      f.set('assessor_name', 'Dr Imogen Vale (fictional)');
      f.set('confirm', 'on');
      return f;
    };
    await save(21);
    const old = await shown();
    await save(22);
    expect((await as(ann, () => declareCpsr(undefined, old)))?.error).toContain('changed in another window');
    expect(await as(ann, async () => declareCpsr(undefined, await shown()))).toEqual({
      message: 'Declaration recorded.',
    });
  });

  it('T-14 after a document problem in the last attempt nothing is offered, whatever the content would cost', async () => {
    const recordId = await generatedOnce();
    await setName(recordId, 'Meadow Balm Extraordinary');
    await press(ann, recordId);
    await end(recordId, 'fatal'); // 2.0, technical
    expect(has(await step7(ann, recordId), 'retry-form')).toBe(true);
    await press(ann, recordId, { declare: REASON });
    await failWith(recordId, 'DOCUMENT_CHANGED'); // 1.1 with the same content
    const plan = await planOf(recordId);
    // 2.0 alone could be tried again; the last attempt for this content says why it would fail again.
    expect(plan).toMatchObject({
      outcome: 'credit',
      existing: { label: '2.0', state: 'technical' },
      failed: { label: '1.1', state: 'document_changed' },
      sameContentBlocked: true,
    });
    const html = await step7(ann, recordId);
    expect(html).not.toContain('<form');
    expect(text(html)).toContain('Version 1.1 was not generated, because a document');
  });

  it('a failed version that was followed by another decision is history on the versions page', async () => {
    const recordId = await generatedOnce();
    await setName(recordId, 'Meadow Balm Extraordinary');
    await press(ann, recordId);
    await end(recordId, 'fatal');
    expect(text(await versionsPage(ann, recordId))).toContain(GENERATION_TEXT.reviewStep);
    await press(ann, recordId, { declare: REASON, confirm: false });
    await end(recordId);
    const page = text(await versionsPage(ann, recordId));
    expect(page).toContain('Version 2.0 was not generated because of a technical problem on our side.');
    expect(page).not.toContain(GENERATION_TEXT.reviewStep);
  });

  it('a declaration is read although a spelling change comes before it in the list', async () => {
    const recordId = await generatedOnce();
    await setName(recordId, String(SAMPLE_SECTIONS[1].name).replace('Calendula', 'Calendulla'));
    await one(
      `update public.pif_sections set data = data || '{"category": "Another category entirely"}'
        where pif_record_id = $1 and step = 1 returning id`,
      [recordId],
    );
    const plan = await planOf(recordId);
    expect(plan.items.map((i) => i.classification)).toEqual(['auto_spelling_correction', 'material_change']);
    expect((await press(ann, recordId, { plan, declare: REASON, confirm: false })).to).toMatch(STARTED);
    expect(await charges(recordId)).toEqual(['1.0 credit', '1.1 free_correction -']);
    await end(recordId);
  });

  describe('the kind of credit', () => {
    it('is named on the page; a change after the review is refused until it is reviewed again (T-70, T-75)', async () => {
      const p = await person('source');
      await buyPack(p.orgId, 'credits_5', 645);
      const recordId = await generatedOnce(p);
      await setName(recordId, 'Meadow Balm Extraordinary');
      await one(
        `update public.pif_sections set data = data || '{"category": "Another category entirely"}'
          where pif_record_id = $1 and step = 1 returning id`,
        [recordId],
      );
      const plan = await planOf(recordId, p);
      expect(plan).toMatchObject({ creditSource: 'purchased', noCharge: null });
      expect(plan.items).toHaveLength(2);
      expect(text(await step7(p, recordId))).toContain('This will use 1 of your purchased credits.');
      await subscribe(p.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
      const before = await counts(p.orgId);
      // The same review; with a declaration for one of two changes the charge stays.
      for (const opts of [{}, { declare: REASON, only: 0 }]) {
        expect((await press(p, recordId, { plan, ...opts })).error).toBe(CREDIT_ERROR_MESSAGES.CREDIT_SOURCE_CHANGED);
      }
      expect(await counts(p.orgId)).toEqual(before);
      expect(await balance(p.orgId)).toMatchObject({ purchased_held: 0 });
      // Reviewed again: the monthly credit is named and used.
      expect(text(await step7(p, recordId))).toContain('This will use 1 of your included monthly credits.');
      expect((await press(p, recordId, { declare: REASON, only: 0 })).to).toMatch(STARTED);
      expect(
        await one(
          `select source::text from public.credit_reservations where organisation_id = $1 order by created_at desc limit 1`,
          [p.orgId],
        ),
      ).toEqual({ source: 'subscription' });
      await end(recordId);
    });

    it('without a credit no charge is offered, but a correction still is (T-74)', async () => {
      const p = await person('none');
      const empty = await sample(p);
      const bare = await step7(p, empty);
      expect(bare).not.toContain('<form');
      expect(text(bare)).toContain(CREDIT_ERROR_MESSAGES.INSUFFICIENT_CREDITS);
      expect(bare).toContain('href="/dashboard/credits"');
      expect((await press(p, empty)).error).toBe(CREDIT_ERROR_MESSAGES.INSUFFICIENT_CREDITS);
      expect(await charges(empty)).toEqual([]);

      await buyPack(p.orgId, 'credits_1', 129);
      const recordId = await generatedOnce(p);
      await setName(recordId, 'Meadow Balm Extraordinary');
      const html = await step7(p, recordId);
      expect(text(html)).toContain(CREDIT_ERROR_MESSAGES.INSUFFICIENT_CREDITS);
      expect(text(html)).toContain(GENERATION_TEXT.correctionOnly);
      expect(has(html, 'confirm-charge')).toBe(false);
      expect(text(html)).not.toContain('(1 credit)');
      expect((await press(p, recordId)).error).toBe(CREDIT_ERROR_MESSAGES.INSUFFICIENT_CREDITS);
      expect((await press(p, recordId, { declare: REASON, confirm: false })).to).toMatch(STARTED);
      await end(recordId);
      expect(await charges(recordId)).toEqual(['1.0 credit', '1.1 free_correction']);
    });

    it('details paid for under other materiality rules: no charge is offered or accepted (T-15)', async () => {
      const recordId = await generatedOnce();
      await asReplica((q) =>
        q(`update public.pif_versions set materiality_rules_version = 'materiality-v0' where pif_record_id = $1`, [
          recordId,
        ]).then(() => undefined),
      );
      await setName(recordId, 'Meadow Balm Extraordinary');
      const plan = await planOf(recordId);
      expect(plan.noCharge).toBe('RULES_VERSION_CHANGED');
      const html = await step7(ann, recordId);
      expect(text(html)).toContain(CREDIT_ERROR_MESSAGES.RULES_VERSION_CHANGED);
      expect(has(html, 'confirm-charge')).toBe(false);
      const before = await counts(ann.orgId);
      // The page has nothing to tick.
      expect(html).toMatch(/name="credit_required" value="false"/);
      for (const confirm of [false, true])
        expect((await press(ann, recordId, { plan, confirm })).error).toBe(CREDIT_ERROR_MESSAGES.RULES_VERSION_CHANGED);
      expect(await counts(ann.orgId)).toEqual(before);
    });
  });

  it('T-80 archived: refused on the server, no new copy offered, the existing PDF stays', async () => {
    const recordId = await generatedOnce();
    await describeAs(recordId, 'A description edited after version 1.0.');
    const plan = await planOf(recordId);
    await one(`update public.pif_records set lifecycle_status = 'archived' where id = $1 returning id`, [recordId]);
    const before = await counts(ann.orgId);
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.RECORD_ARCHIVED);
    const { id } = await one<{ id: string }>(`select id from public.pif_versions where pif_record_id = $1`, [recordId]);
    const f = new FormData();
    f.set('version_id', id);
    expect((await as(ann, () => rerenderPif(undefined, f)))?.error).toBe(CREDIT_ERROR_MESSAGES.RECORD_ARCHIVED);
    expect(await counts(ann.orgId)).toEqual(before);
    const page = await versionsPage(ann, recordId);
    expect(page).toContain(`download-pdf-${(await pdfOf(recordId)).id}`);
    expect(page).not.toContain('rerender-');
  });

  it('two changes: a declaration of both is free; an edit of other text after the review is not generated unseen', async () => {
    const recordId = await generatedOnce();
    await setName(recordId, 'Meadow Balm Extraordinary');
    await one(
      `update public.pif_sections set data = data || '{"category": "Another category entirely"}'
        where pif_record_id = $1 and step = 1 returning id`,
      [recordId],
    );
    const plan = await planOf(recordId);
    expect(plan.items).toHaveLength(2);
    await describeAs(recordId, 'Edited in another tab after the review.');
    const before = await counts(ann.orgId);
    for (const opts of [{ declare: REASON }, { declare: REASON, only: 0 }])
      expect((await press(ann, recordId, { plan, ...opts })).error).toBe(CREDIT_ERROR_MESSAGES.CLASSIFICATION_CHANGED);
    expect(await counts(ann.orgId)).toEqual(before);
    expect((await press(ann, recordId, { declare: REASON, confirm: false })).to).toMatch(STARTED);
    expect(await charges(recordId)).toEqual(['1.0 credit', '1.1 free_correction -']);
    await end(recordId);
  });

  it('nothing is said about a charge while it cannot be checked whether the press was accepted', async () => {
    const recordId = await sample(ann);
    const plan = await planOf(recordId);
    const formKey = randomUUID();
    // The reply is lost, and then the membership cannot be read either.
    let sent = false;
    const real = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const u = url0(a);
      if (u.includes('/organisation_members') && sent) return Response.json({ message: 'down' }, { status: 503 });
      const res = await real(...a);
      if (!u.endsWith('/rpc/request_generation')) return res;
      sent = true;
      throw new TypeError('fetch failed');
    });
    // Also when the same form is sent again during the outage.
    for (let i = 0; i < 2; i++)
      expect((await press(ann, recordId, { plan, formKey })).error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    expect((await lastJob(recordId)).status).toBe('queued'); // it was accepted
    expect((await press(ann, recordId, { plan, formKey })).to).toMatch(STARTED);
    await end(recordId);
  });

  it('an unexpected error after the look-up is not called "nothing charged": an earlier press may have been accepted', async () => {
    const recordId = await sample(ann);
    const plan = await planOf(recordId);
    breakRequests((u) => u.endsWith('/rpc/request_generation'), 'after');
    const again = { plan, formKey: randomUUID() };
    breakSecondLookup();
    expect((await press(ann, recordId, again)).error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    expect((await lastJob(recordId)).status).toBe('queued'); // it was accepted
    // The same review with another request key, as after a changed choice; now the PIF itself cannot be read.
    breakRequests((u) => u.includes('/rest/v1/pif_records'), 'before');
    const { error } = await press(ann, recordId, { plan });
    vi.unstubAllGlobals();
    expect(error).toMatch(/^Something went wrong. This request did not use a credit. Open Versions and downloads/);
    await end(recordId);
  });

  it('a database before migration 3930, which names no credit: nothing is offered or requested', async () => {
    const recordId = await sample(ann);
    const plan = await planOf(recordId);
    const before = await counts(ann.orgId);
    const real = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const res = await real(...a);
      if (!url0(a).endsWith('/rpc/preview_generation')) return res;
      const old = await res.json();
      delete old.credit_source;
      return Response.json(old);
    });
    expect(has(await step7(ann, recordId), 'generation-unavailable')).toBe(true);
    // A form from before: the look-up of its key does not exist there either.
    replaceReply('/rpc/generation_request_result', () =>
      Response.json({ code: 'PGRST202', message: 'Could not find the function' }, { status: 404 }),
    );
    expect((await press(ann, recordId, { plan })).error).toBe(CREDIT_ERROR_MESSAGES.OUTCOME_UNKNOWN);
    vi.unstubAllGlobals();
    expect(await counts(ann.orgId)).toEqual(before);
  });
});
