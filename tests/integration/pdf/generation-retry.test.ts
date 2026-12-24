/**
 * WP2 generation retry and honest status (docs/specifications/reliable-autosave-and-generation-retry-
 * specification.md §4, §9.2: P1, P4, P6 to P8, P10 to P12, P14 to P18). Real records, plan and
 * server action with a signed-in session in a simulated request; jobs are ended through the real
 * job functions, never by a worker. Local stack only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import { attemptText, CREDIT_TEXT, loadAttempts } from '@/lib/pif/generation-status';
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
// No worker runs in these tests: each attempt is ended by the test itself.
vi.mock('@/lib/jobs/dispatch', () => ({ dispatchWorker: async () => false }));

const { planGeneration } = await import('@/lib/pif/generation');
const { generatePif, rerenderPif } = await import('@/app/(dashboard)/dashboard/_actions/generation');
const { AUTH_COOKIE_OPTIONS } = await import('@/lib/database/cookie-options');
const { ORG_COOKIE } = await import('@/lib/auth/selection');

type Person = TestUser & { jar: Jar; token: string };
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

let ann: Person;
let zoe: Person;
const sample = async (p: Person) => (await buildSampleRecord(service, browser, p, { market: 'GB' })).recordId;

beforeAll(async () => {
  [ann, zoe] = [await person('ann'), await person('zoe')];
  await buyPack(ann.orgId, 'credits_25', 3225);
}, 60_000);
afterEach(async () => {
  vi.unstubAllGlobals();
  await setClock(null);
  await setGenerationEnabled(true);
});
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

/** Drops the answer of matching requests after (`after`) or before the server received them. */
function breakRequests(match: (u: string) => boolean, when: 'before' | 'after') {
  const real = fetch;
  let hits = 0;
  vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
    const u = String(a[0] instanceof Request ? a[0].url : a[0]);
    if (!match(u)) return real(...a);
    hits++;
    if (when === 'after') await real(...a);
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
      expect(await loadAttempts(clientOf(zoe), org, recordId)).toEqual({ versions: [], latest: undefined });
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
