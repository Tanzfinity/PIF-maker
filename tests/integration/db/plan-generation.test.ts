/**
 * Migration 20270102004020: while the product plans are switched on, a final PIF needs a place in the plan and no
 * credit. While they are switched off, everything is as in migration 3930 (the generation-charging tests).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  adminImpl,
  attachDeclaredCpsr,
  balance,
  claimJob,
  createPifRecord,
  createUser,
  errorOf,
  makePlatformAdmin,
  one,
  pool,
  preview as rawPreview,
  runGeneration,
  setClock,
  setGenerationEnabled,
  sql,
  subscribe,
  svc,
  type ChangeItem,
  type TestUser,
} from './helpers';
import { setPayload } from '@/tests/support/recovery';
import {
  ask,
  attemptStatus,
  changed,
  created,
  insertReservation,
  insertVersion,
  jobOf,
  make,
  owner,
  reconciled,
  refusal,
  scene,
  spelling,
  usedCredits,
  versionsOf,
  type Preview,
  type Scene,
} from '@/tests/support/charging';

const DOWN = readFileSync('supabase/rollback/20270102004020_plan_generation.down.sql', 'utf8');
const UP = readFileSync('supabase/migrations/20270102004020_plan_generation.sql', 'utf8');
type Place = { plan: string; limit: number; counts: boolean; problem: string | null };
const limits = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);
const choose = (org: string, name: 'maker' | 'studio') =>
  pool.query(
    `insert into app.organisation_plans (organisation_id, plan) values ($1, $2)
     on conflict (organisation_id) do update set plan = excluded.plan`,
    [org, name],
  );
/** Uses `n` places without making each PIF. */
const fill = (org: string, n: number) =>
  pool.query(
    `with p as (insert into public.products (organisation_id, name) select $1, 'Filler ' || g from generate_series(1, $2::int) g returning id)
     insert into app.label_finishes (label_id, organisation_id, product_id) select gen_random_uuid(), $1, id from p`,
    [org, n],
  );
const usage = (u: TestUser) => svc<{ products: number; pifs: number }>('product_allowance', [u.orgId, u.userId, null]);
const preview = async (s: Scene, c: string, m: string, changes: ChangeItem[] = []) =>
  (await rawPreview(s.u, s.rec, c, m, changes)) as unknown as Preview & { place?: Place };
/** Another PIF, of another product, of the same organisation. */
const another = async (u: TestUser): Promise<Scene> => ({
  u,
  rec: (await createPifRecord(u.orgId, 'GB', { eligible: true })).recordId,
});
/** Everything about credits: nothing of it may change for a version in the plan. */
const money = async (org: string) => ({
  ledger: await one(`select count(*)::int as n from public.credit_transactions where organisation_id = $1`, [org]),
  held: await one(`select count(*)::int as n from public.credit_reservations where organisation_id = $1`, [org]),
  grants: await one(`select count(*)::int as n from public.subscription_allowances where organisation_id = $1`, [org]),
  balance: await one(
    `select to_jsonb(b) - 'updated_at' as row from public.credit_balances b where organisation_id = $1`,
    [org],
  ),
});
async function refused(s: Scene, code: string, call: () => Promise<unknown>) {
  const before = [await created(s.u.orgId), await money(s.u.orgId)];
  expect(await errorOf(call())).toMatch(new RegExp(`^${code}`));
  expect([await created(s.u.orgId), await money(s.u.orgId)]).toEqual(before);
}

let admin: TestUser;
beforeAll(async () => {
  await setGenerationEnabled(true);
  admin = await createUser();
  await makePlatformAdmin(admin.userId);
  await limits(true);
});
afterEach(async () => {
  await setClock(null);
  await limits(true);
});
afterAll(async () => {
  try {
    await limits(false);
    await setGenerationEnabled(false);
  } finally {
    await pool.end();
  }
});

describe('a place instead of a credit', () => {
  it('a free account makes 5 PIFs without any credit, then no sixth; its own PIFs stay free to change', async () => {
    const first = await scene(0);
    const { u } = first;
    const before = await money(u.orgId);
    expect(await preview(first, 'c', 'm')).toMatchObject({
      outcome: 'plan',
      credit_required: false,
      credit_source: null,
      place: { plan: 'free', limit: 5, counts: true, problem: null },
    });
    for (let i = 0; i < 5; i++) {
      const s = i ? await another(u) : first;
      const r = await make(s, 'c', 'm');
      expect(r).toMatchObject({ outcome: 'plan', charged: false, credit_source: null });
      expect(await versionsOf(s.rec)).toEqual(['1.0 plan']);
    }
    const sixth = await another(u);
    expect((await preview(sixth, 'c', 'm')).place).toEqual({
      plan: 'free',
      limit: 5,
      counts: true,
      problem: 'FREE_PIFS_USED',
    });
    await refused(sixth, 'FREE_PIFS_USED', () => ask(sixth, 'c', 'm'));

    // A new version of a PIF that counts already, minor and major.
    expect((await preview(first, 'c2', 'm')).place).toMatchObject({ counts: false, problem: null });
    expect(await make(first, 'c2', 'm')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await make(first, 'c3', 'm3', 'success', { changes: changed })).toMatchObject({ outcome: 'plan' });
    expect(await versionsOf(first.rec)).toEqual(['1.0 plan', '1.1 free_minor_revision', '2.0 plan']);
    expect(await usage(u)).toMatchObject({ pifs: 5 });
    expect(await money(u.orgId)).toEqual(before);
    await reconciled(u.orgId);
  });

  it('a paid plan: a free place is used, and without one nothing is created', async () => {
    const a = await scene(5);
    await choose(a.u.orgId, 'maker');
    await fill(a.u.orgId, 29);
    const before = await money(a.u.orgId);
    await make(a, 'c', 'm');
    const b = await another(a.u);
    expect((await preview(b, 'c', 'm')).place).toEqual({
      plan: 'maker',
      limit: 30,
      counts: true,
      problem: 'PLACES_FULL',
    });
    await refused(b, 'PLACES_FULL', () => ask(b, 'c', 'm')); // purchased credits do not open a place
    // The same product again, and the same product for another market.
    await make(a, 'c2', 'm2', 'success', { changes: changed });
    const { id } = await one<{ id: string }>(
      `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
       select organisation_id, product_id, 'EU', (select id from public.regulatory_profiles where market = 'EU' order by version desc limit 1)
         from public.pif_records where id = $1 returning id`,
      [a.rec],
    );
    await attachDeclaredCpsr(a.u.orgId, id);
    expect((await preview({ u: a.u, rec: id }, 'c', 'm')).place).toMatchObject({ counts: false, problem: null });
    expect(await make({ u: a.u, rec: id }, 'c', 'm')).toMatchObject({ outcome: 'plan' });
    expect(await usage(a.u)).toMatchObject({ products: 30 });
    expect(await money(a.u.orgId)).toEqual(before);
    await choose(a.u.orgId, 'studio');
    await make(await another(a.u), 'c', 'm');
    expect(await usage(a.u)).toMatchObject({ products: 31 });
  });

  it('a failed or cancelled attempt gives the place back, and the same version is tried again', async () => {
    const s = await scene(0);
    await choose(s.u.orgId, 'maker');
    await fill(s.u.orgId, 29);
    const a = await ask(s, 'c', 'm');
    expect(await usage(s.u)).toMatchObject({ products: 30 });
    await runGeneration(a.generation_job_id, 'fatal');
    expect(await usage(s.u)).toMatchObject({ products: 29, pifs: 0 });
    const b = await ask(s, 'c', 'm');
    expect(b).toMatchObject({ outcome: 'plan', version_id: a.version_id });
    await adminImpl('cancel_job', [await jobOf(b.generation_job_id), admin.userId, 'test cancel']);
    expect(await attemptStatus(b.generation_job_id)).toBe('cancelled');
    expect(await usage(s.u)).toMatchObject({ products: 29 });
    await make(s, 'c', 'm');
    expect(await versionsOf(s.rec)).toEqual(['1.0 plan']);
    expect(await usage(s.u)).toMatchObject({ products: 30, pifs: 1 });
    await reconciled(s.u.orgId);
  });

  it('requests at the same time: one version for one PIF, and the last place once', async () => {
    const s = await scene(0);
    const { token } = await preview(s, 'c', 'm');
    const same = await Promise.all(Array.from({ length: 8 }, () => ask(s, 'c', 'm', { token })));
    expect(same.map((r) => r.outcome).sort()).toEqual([...Array(7).fill('in_progress'), 'plan']);
    expect(await versionsOf(s.rec)).toEqual(['1.0 plan -']);

    await choose(s.u.orgId, 'maker');
    await fill(s.u.orgId, 28); // 28 and the running one: one place is left
    const others = await Promise.all([1, 2, 3, 4].map(() => another(s.u)));
    const tokens = await Promise.all(others.map((o) => preview(o, 'c', 'm')));
    const r = await Promise.allSettled(others.map((o, i) => ask(o, 'c', 'm', { token: tokens[i].token })));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    for (const x of r) if (x.status === 'rejected') expect(String(x.reason)).toMatch(/PLACES_FULL/);
    expect(await usage(s.u)).toMatchObject({ products: 30 });
  });

  it('the allowance of an old subscription and bought credits are not touched', async () => {
    const s = await scene(5);
    await subscribe(s.u.orgId, 'plan_monthly', new Date().toISOString());
    await balance(s.u.orgId);
    const before = await money(s.u.orgId);
    await make(s, 'c', 'm');
    expect(await money(s.u.orgId)).toEqual(before);
    expect(await usedCredits(s.u.orgId)).toBe(0);
  });

  it('the daily limit of a PIF applies, and viewers and other organisations are refused', async () => {
    const s = await scene(0);
    for (let i = 1; i <= 10; i++) await make(s, `c${i}`, `m${i}`, 'success', { changes: changed });
    await refused(s, 'RATE_LIMITED', () => ask(s, 'c11', 'm11', { changes: changed }));
    const [viewer, other] = [await createUser(), await createUser()];
    await addMember(s.u.orgId, viewer.userId, 'viewer');
    for (const who of [viewer, other])
      expect(await errorOf(rawPreview({ ...s.u, userId: who.userId }, s.rec, 'x', 'x'))).toMatch(/^FORBIDDEN/);
    expect(await errorOf(svc('generation_place', [s.u.orgId, s.rec]))).toMatch(/does not exist/);
  });
});

describe('turning the switch', () => {
  it('OFF: a credit is needed as before, and the answers name no place', async () => {
    await limits(false);
    const s = await scene(1);
    const p = await preview(s, 'c', 'm');
    expect(p).toMatchObject({ outcome: 'credit', credit_required: true, credit_source: 'purchased' });
    expect(Object.keys(p).sort()).toEqual(
      [
        'active_attempt',
        'balances',
        'base_version_id',
        'change_items',
        'credit_required',
        'credit_source',
        'existing_generated',
        'existing_version_id',
        'failed_version_id',
        'generation_available',
        'latest_label',
        'latest_version_id',
        'outcome',
        'paid_rules_versions',
        'token',
      ].sort(),
    );
    await refused(s, 'CONFIRMATION_REQUIRED', () => ask(s, 'c', 'm', { confirm: false }));
    expect(await make(s, 'c', 'm')).toMatchObject({ outcome: 'credit', charged: true, credit_source: 'purchased' });
    expect(await usedCredits(s.u.orgId)).toBe(1);
    const t = await another(s.u);
    await refused(t, 'INSUFFICIENT_CREDITS', () => ask(t, 'c', 'm'));
    await reconciled(s.u.orgId);
  });

  it('ON, OFF and ON again: what was settled once stays settled, and nothing is charged twice', async () => {
    await limits(false);
    const s = await scene(5);
    await make(s, 'c1', 'm1'); // with a credit
    await limits(true);
    expect(await make(s, 'c2', 'm1')).toMatchObject({ outcome: 'free_minor_revision' });
    expect(await make(s, 'c3', 'm1b', 'success', { changes: spelling })).toMatchObject({ outcome: 'free_correction' });
    expect(await make(s, 'c4', 'm2', 'success', { changes: changed })).toMatchObject({ outcome: 'plan' });
    await limits(false);
    // The version in the plan settled its details: no credit for them, for a correction of them or for the same PIF.
    expect(await make(s, 'c5', 'm2')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await make(s, 'c6', 'm2b', 'success', { changes: spelling })).toMatchObject({ outcome: 'free_correction' });
    expect(await ask(s, 'c4', 'm2')).toMatchObject({ outcome: 'identical', charged: false });
    expect(await usedCredits(s.u.orgId)).toBe(1);
    // Other details are a new version again, which needs a credit now.
    expect(await make(s, 'c7', 'm3', 'success', { changes: changed })).toMatchObject({ outcome: 'credit' });
    await limits(true);
    expect(await make(s, 'c8', 'm3')).toMatchObject({ outcome: 'free_minor_revision' });
    expect(await versionsOf(s.rec)).toEqual([
      '1.0 credit',
      '1.1 free_minor_revision',
      '1.2 free_correction',
      '2.0 plan',
      '2.1 free_minor_revision',
      '2.2 free_correction',
      '3.0 credit',
      '3.1 free_minor_revision',
    ]);
    expect(await usedCredits(s.u.orgId)).toBe(2);
    expect(await usage(s.u)).toMatchObject({ pifs: 1 });
    await reconciled(s.u.orgId);
  });

  it('turned between the review and the request: refused, whichever way', async () => {
    const s = await scene(5);
    for (const on of [true, false]) {
      await limits(on);
      const { token } = await preview(s, 'c', 'm');
      await limits(!on);
      await refused(s, 'CLASSIFICATION_CHANGED', () => ask(s, 'c', 'm', { token }));
    }
  });

  it('turned while an attempt runs: it ends as it was accepted, and the other kind is a new version', async () => {
    const s = await scene(5);
    const a = await ask(s, 'c', 'm');
    await limits(false);
    await runGeneration(a.generation_job_id, 'fatal');
    // The failed version in the plan is not used for a credit: a version is what it was recorded as.
    const b = await ask(s, 'c', 'm');
    expect(b).toMatchObject({ outcome: 'credit', charged: true });
    expect(b.version_id).not.toBe(a.version_id);
    await limits(true);
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 1 });
    await runGeneration(b.generation_job_id);
    expect(await versionsOf(s.rec)).toEqual(['1.0 plan -', '2.0 credit']);
    expect(await usedCredits(s.u.orgId)).toBe(1);

    const t = await another(s.u);
    const c = await ask(t, 'c', 'm');
    await limits(false);
    await runGeneration(c.generation_job_id);
    expect(await versionsOf(t.rec)).toEqual(['1.0 plan']);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  it('an attempt with a credit that fails while the plans are on returns its credit', async () => {
    await limits(false);
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    await limits(true);
    await runGeneration(a.generation_job_id, 'fatal');
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    expect(await make(s, 'c', 'm')).toMatchObject({ outcome: 'plan', charged: false });
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await reconciled(s.u.orgId);
  });
});

describe('the rest of a generation works without a credit', () => {
  it('retries of the worker, requeue by staff and a new copy', async () => {
    const s = await scene(0);
    await choose(s.u.orgId, 'maker');
    await fill(s.u.orgId, 29);
    const a = await ask(s, 'c', 'm');
    await runGeneration(a.generation_job_id, 'fatal');
    const requeue = async () =>
      adminImpl('requeue_job', [await jobOf(a.generation_job_id), admin.userId, 'test again']);
    // The place was given back. Once another product has it, the attempt cannot be queued again.
    const b = await another(s.u);
    const other = await ask(b, 'c', 'm');
    expect(await errorOf(requeue())).toMatch(/PLACES_FULL/);
    await runGeneration(other.generation_job_id, 'fatal');
    expect(await requeue()).toBe(true);
    await runGeneration(a.generation_job_id);
    expect(await versionsOf(s.rec)).toEqual(['1.0 plan']);

    const copy = await svc<{ generation_job_id: string; outcome: string }>('request_rerender', [
      s.u.orgId,
      s.u.userId,
      a.version_id,
      `rr_${randomUUID()}`,
    ]);
    expect(copy.outcome).toBe('rerender');
    await runGeneration(copy.generation_job_id);
    expect(await usage(s.u)).toMatchObject({ products: 30, pifs: 1 });
    await reconciled(s.u.orgId);
  });

  it('C-4: an attempt whose job ended without it is closed by the next request', async () => {
    const s = await scene(0);
    const a = await ask(s, 'c', 'm');
    const job = await jobOf(a.generation_job_id);
    await setPayload(job, { generation_job_id: 'damaged' });
    await claimJob(job).catch(() => {});
    expect(await attemptStatus(a.generation_job_id)).toBe('queued');
    expect(await preview(s, 'c', 'm')).toMatchObject({ active_attempt: null, existing_version_id: a.version_id });
    expect(await make(s, 'c', 'm')).toMatchObject({ outcome: 'plan', version_id: a.version_id });
    expect(await attemptStatus(a.generation_job_id)).toBe('dead');
    await reconciled(s.u.orgId);
  });

  it('INV-3, INV-7, INV-8: no credit can ever be attached, and details are settled once', async () => {
    const s = await scene(5);
    const a = await make(s, 'c', 'm');
    const message = async (fn: Parameters<typeof owner>[0]) => (await refusal(owner(fn))).message;
    expect(await message((c) => insertReservation(c, s, a.version_id, 'held'))).toMatch(/credit|FREE|INV/i);
    const r = await refusal(
      owner((c) => insertVersion(c, s, { material: 'm', charge: 'plan', major: 2, generated: true })),
    );
    expect(r.constraint ?? r.message).toMatch(/pif_versions_details_paid_once/);
    expect(await refusal(owner((c) => insertVersion(c, s, { charge: 'plan', major: 3, minor: 1 })))).toMatchObject({
      constraint: 'pif_versions_check1',
    });
    expect(
      await refusal(owner((c) => insertVersion(c, s, { charge: 'free_correction', major: 3, minor: 1 }))),
    ).toMatchObject({ constraint: 'pif_versions_check' });
  });
});

it('the rollback refuses while a version is in the plan, restores 3930, and the migration applies again', async () => {
  await make(await scene(0), 'c', 'm');
  const c = await pool.connect();
  const state = async () =>
    (
      await c.query(
        `select (select string_agg(proname || md5(prosrc), ',' order by proname) from pg_proc
                  where pronamespace = 'app'::regnamespace and proname ~ '^(classify|preview|request)_generation') as fn,
                (select string_agg(pg_get_constraintdef(oid), ',' order by conname) from pg_constraint
                  where conrelid = 'public.pif_versions'::regclass) as checks,
                (select pg_get_indexdef('public.pif_versions_details_paid_once'::regclass)) as idx,
                (select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum
                  where enumtypid = 'public.charge_type'::regtype) as types`,
      )
    ).rows[0];
  try {
    await c.query('begin');
    expect(await errorOf(c.query(DOWN))).toMatch(/M4020_ROLLBACK: versions/);
    await c.query('rollback; begin');
    const now = await state();
    await c.query(`set local session_replication_role = replica`);
    for (const t of ['generation_jobs', 'pif_versions'])
      await c.query(
        t === 'pif_versions'
          ? `delete from public.pif_versions where charge_type = 'plan'`
          : `delete from public.generation_jobs where pif_version_id in (select id from public.pif_versions where charge_type = 'plan')`,
      );
    await c.query(DOWN);
    const old = await state();
    expect(old.types).toBe('credit,free_minor_revision,free_correction');
    expect(await errorOf(c.query(`savepoint x; ${DOWN}`))).toMatch(/M4020_ROLLBACK: .*not applied/);
    await c.query('rollback to savepoint x');
    await c.query(UP);
    expect(await state()).toEqual(now);
    await c.query(DOWN);
    expect(await state()).toEqual(old);
  } finally {
    await c.query('rollback');
    c.release();
  }
});
