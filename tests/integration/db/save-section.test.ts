/**
 * WP1 server part of autosave against the real database, RLS and Auth (specification §3.2 to §3.5,
 * §9.1: W4 to W7, W10a to W10c, W15, W16). The action itself runs with real SSR sessions in a
 * simulated request; lost database replies are produced by a fetch that drops the answer.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_TEXT } from '@/lib/pif/autosave';
import { addMember, createPifRecord, one, pool } from './helpers';
import { anonKey, newUser, PASSWORD, url } from './n10-support';

type Jar = Map<string, string>;
const ctx = vi.hoisted(() => ({
  als: null as null | import('node:async_hooks').AsyncLocalStorage<unknown>,
  failCompleteness: false,
  completenessCalls: 0,
}));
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
vi.mock('@/lib/pif/records', async (original) => {
  const real = await original<typeof import('@/lib/pif/records')>();
  return {
    ...real,
    recomputeCompleteness: (...a: Parameters<typeof real.recomputeCompleteness>) => {
      ctx.completenessCalls++;
      if (ctx.failCompleteness) throw new Error('confidential detail');
      return real.recomputeCompleteness(...a);
    },
  };
});

const { saveSection } = await import('@/app/(dashboard)/dashboard/_actions/pif');
const { saveSectionAs } = await import('@/lib/pif/save-section');
const { AUTH_COOKIE_OPTIONS } = await import('@/lib/database/cookie-options');
const { ORG_COOKIE } = await import('@/lib/auth/selection');
const { DOCUMENT_MESSAGES } = await import('@/lib/documents/errors');

type Person = { id: string; org: string; jar: Jar; token: string };

async function person(tag: string): Promise<Person> {
  const u = await newUser(`wp1-${tag}`);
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
  const { organisation_id: org } = await one<{ organisation_id: string }>(
    `select organisation_id from public.organisation_members where user_id = $1`,
    [u.id],
  );
  return { id: u.id, org, jar, token: data.session.access_token };
}

let ann: Person; // owner of the organisation under test
let ben: Person; // colleague: editor of the same organisation, owner of another one
let zoe: Person; // another user of another organisation
let recordId: string;

beforeAll(async () => {
  [ann, ben, zoe] = [await person('ann'), await person('ben'), await person('zoe')];
  await addMember(ann.org, ben.id, 'editor');
  await addMember(zoe.org, ann.id, 'editor'); // Ann also belongs to a second organisation
});
beforeEach(async () => {
  ctx.failCompleteness = false;
  ctx.completenessCalls = 0;
  recordId = (await createPifRecord(ann.org)).recordId;
});
afterAll(() => pool.end());

const row = () =>
  one<{ revision: number; data: Record<string, string>; updated_by: string | null; completed: boolean }>(
    `select revision, data, updated_by, completed from public.pif_sections where pif_record_id = $1 and step = 1`,
    [recordId],
  );
/** The action as the browser calls it, signed in as `who` and working for `org`. */
const act = (who: Person | null, org: string | null, input: Parameters<typeof saveSection>[0]) => {
  const jar: Jar = new Map(who?.jar ?? []);
  if (org) jar.set(ORG_COOKIE, org);
  return (ctx.als as AsyncLocalStorage<Jar>).run(jar, () => saveSection(input));
};
const attempt = async (data: Record<string, string>, extra: object = {}) => ({
  userId: ann.id,
  organisationId: ann.org,
  recordId,
  step: 1,
  baseRevision: (await row()).revision,
  data,
  repeat: false,
  ...extra,
});

type Fetch = typeof fetch;
const clientOf = (p: Person, f: Fetch = fetch): SupabaseClient =>
  createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${p.token}` }, fetch: f },
  });
const as = (p: Person, db = clientOf(p), role: 'owner' | 'editor' | 'viewer' = 'owner') => ({
  db,
  current: async () => ({ userId: p.id, organisationId: ann.org, role }),
  recomputeCompleteness: async () => undefined,
});

describe('outcomes (§3.3)', () => {
  it('stores a first attempt through the revision check and updates completeness', async () => {
    const a = await attempt({ description: 'One.' });
    const r = await act(ann, ann.org, a);
    expect(r).toMatchObject({ outcome: 'saved', revision: a.baseRevision + 1, completeness: 'updated' });
    expect(await row()).toMatchObject({ data: { description: 'One.' }, updated_by: ann.id });
  });

  it('W7, A3: a completeness failure after the save is reported as saved, and the next save has no conflict', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    ctx.failCompleteness = true;
    const a = await attempt({ description: 'Customer text.' });
    const r = await act(ann, ann.org, a);
    expect(r).toMatchObject({ outcome: 'saved', revision: a.baseRevision + 1, completeness: 'pending' });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Customer text|confidential detail/);
    log.mockRestore();
    ctx.failCompleteness = false;
    const next = await act(ann, ann.org, await attempt({ description: 'Next.' }));
    expect(next).toMatchObject({ outcome: 'saved', completeness: 'updated' });
  });

  it('refuses text a PIF cannot print at its field, also on a repeat (the text itself is the reason)', async () => {
    for (const repeat of [false, true]) {
      const r = await act(ann, ann.org, await attempt({ description: 'x 字' }, { repeat }));
      expect(r).toMatchObject({ outcome: 'refused', field: 'description' });
    }
    for (const bad of [{ step: 7 }, { data: { unknown_field: 'x' } }, { baseRevision: -1 }, { userId: 'x' }]) {
      expect(await act(ann, ann.org, await attempt({ name: 'x' }, bad))).toMatchObject({ outcome: 'refused' });
    }
  });

  it('a refusal by the database at the same revision proves that nothing was stored', async () => {
    const before = await row();
    const input = {
      ...(await attempt({ responsible_person_id: '00000000-0000-4000-8000-000000000000' })),
      step: 2,
      repeat: true,
    };
    expect(await act(ann, ann.org, input)).toEqual({ outcome: 'refused', error: DOCUMENT_MESSAGES.INVALID_REFERENCE });
    expect(await row()).toEqual(before);
  });

  it('a reply lost between application and database is unknown, never "Nothing was changed"', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dropReply: Fetch = async (...args) => {
      await fetch(...args);
      throw new TypeError('fetch failed');
    };
    const a = await attempt({ description: 'Stored, reply lost.' });
    const r = await saveSectionAs(as(ann, clientOf(ann, dropReply)), a);
    expect(r).toEqual({ outcome: 'unknown', error: AUTOSAVE_TEXT.unknown });
    expect((await row()).data).toEqual({ description: 'Stored, reply lost.' });
    // The write is refused as expected, but the comparison cannot be read: still unknown.
    let n = 0;
    const secondFails: Fetch = async (...args) => {
      if (++n > 1) throw new TypeError('fetch failed');
      return fetch(...args);
    };
    expect(await saveSectionAs(as(ann, clientOf(ann, secondFails)), { ...a, repeat: true })).toMatchObject({
      outcome: 'unknown',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Stored, reply lost.');
    log.mockRestore();
    // And with a working connection the very same attempt is recognised.
    expect(await saveSectionAs(as(ann), { ...a, repeat: true })).toMatchObject({
      outcome: 'saved',
      revision: a.baseRevision + 1,
    });
  });

  it('a failure before the write is refused for a first attempt and unknown for a repeat', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = {
      ...as(ann),
      current: async () => {
        throw new Error('sign-in service down');
      },
    };
    expect(await saveSectionAs(deps, await attempt({ name: 'x' }))).toMatchObject({ outcome: 'refused' });
    expect(await saveSectionAs(deps, await attempt({ name: 'x' }, { repeat: true }))).toEqual({
      outcome: 'unknown',
      error: AUTOSAVE_TEXT.unknown,
    });
    log.mockRestore();
  });

  it('W16: lost permission or a missing record proves nothing about an earlier attempt', async () => {
    const a = await attempt({ description: 'Stored before the role changed.' });
    expect(await saveSectionAs(as(ann), a)).toMatchObject({ outcome: 'saved' });
    const viewer = as(ann, clientOf(ann), 'viewer');
    const denied = await saveSectionAs(viewer, { ...a, repeat: true });
    expect(denied).toMatchObject({ outcome: 'unknown' });
    expect(denied).toHaveProperty('error', expect.stringContaining(DOCUMENT_MESSAGES.FORBIDDEN));
    expect(await saveSectionAs(viewer, a)).toEqual({ outcome: 'refused', error: DOCUMENT_MESSAGES.FORBIDDEN });
    const gone = { ...a, recordId: '00000000-0000-4000-8000-000000000000' };
    expect(await saveSectionAs(as(ann), { ...gone, repeat: true })).toMatchObject({ outcome: 'unknown' });
    expect(await saveSectionAs(as(ann), gone)).toEqual({ outcome: 'refused', error: DOCUMENT_MESSAGES.NOT_FOUND });
  });
});

describe('recognising the own earlier save (§3.4)', () => {
  const stored = { name: 'Cream', description: 'Mine.' };

  it('W5: accepts it when R1 to R5 hold, whatever the key order, without a second write', async () => {
    const a = await attempt(stored);
    await act(ann, ann.org, a);
    const before = await row();
    ctx.completenessCalls = 0;
    const r = await act(ann, ann.org, { ...a, data: { description: 'Mine.', name: 'Cream' }, repeat: true });
    expect(r).toMatchObject({ outcome: 'saved', revision: a.baseRevision + 1, completeness: 'updated' });
    expect(ctx.completenessCalls).toBe(1); // the first attempt may have stopped before it
    expect(await row()).toEqual(before);
  });

  it('W6: an unmarked stale save is refused even when its content is identical', async () => {
    const a = await attempt(stored);
    await act(ann, ann.org, a);
    expect(await act(ann, ann.org, a)).toEqual({ outcome: 'conflict', error: DOCUMENT_MESSAGES.CONFLICT });
  });

  it('W5: a repeat aimed at another record is a conflict', async () => {
    const a = await attempt(stored);
    await act(ann, ann.org, a);
    const other = (await createPifRecord(ann.org)).recordId;
    await pool.query(`update public.pif_sections set data = '{"name":"Other"}' where pif_record_id = $1`, [other]);
    const r = await act(ann, ann.org, { ...a, recordId: other, repeat: true });
    expect(r).toEqual({ outcome: 'conflict', error: AUTOSAVE_TEXT.conflictAfterUnknown });
  });

  it.each([
    ['organisation', { organisation_id: '00000000-0000-4000-8000-000000000000' }],
    ['record', { pif_record_id: '00000000-0000-4000-8000-000000000000' }],
    ['step', { step: 2 }],
  ])('W5 R1: a row of another %s is not accepted, even if the read ever returned one', async (_, other) => {
    const a = await attempt(stored, { repeat: true });
    const row = {
      organisation_id: ann.org,
      pif_record_id: recordId,
      step: 1,
      revision: a.baseRevision + 1,
      updated_by: ann.id,
      data: stored,
      completed: false,
      updated_at: '2026-12-24T10:00:00Z',
    };
    /** A database that refuses the write and answers the read with this row. */
    const fake = (answer: object) => {
      const q: Record<string, unknown> = {
        single: async () => ({ data: null, error: { message: 'CONFLICT' } }),
        maybeSingle: async () => ({ data: answer, error: null }),
      };
      for (const m of ['from', 'update', 'eq', 'select']) q[m] = () => q;
      return q as unknown as SupabaseClient;
    };
    expect(await saveSectionAs(as(ann, fake(row)), a)).toMatchObject({ outcome: 'saved' });
    expect(await saveSectionAs(as(ann, fake({ ...row, ...other })), a)).toMatchObject({ outcome: 'conflict' });
  });

  it('W5 R2, W4: any later revision is a conflict, even with identical content', async () => {
    const a = await attempt(stored);
    await act(ann, ann.org, a);
    await act(ann, ann.org, await attempt(stored));
    const before = await row();
    expect(before.revision).toBe(a.baseRevision + 2);
    expect(await act(ann, ann.org, { ...a, repeat: true })).toMatchObject({ outcome: 'conflict' });
    expect(await row()).toEqual(before);
  });

  it('W5 R3: identical text stored by a colleague is a conflict', async () => {
    const a = await attempt(stored);
    expect(await act(ben, ann.org, { ...a, userId: ben.id })).toMatchObject({ outcome: 'saved' });
    const before = await row();
    expect(before.updated_by).toBe(ben.id);
    expect(await act(ann, ann.org, { ...a, repeat: true })).toMatchObject({ outcome: 'conflict' });
    expect(await row()).toEqual(before);
  });

  it.each([
    ['another value', { name: 'Cream', description: 'Mine!' }],
    ['a missing field', { name: 'Cream' }],
    ['an extra field', { ...stored, brand: 'B' }],
  ])('W5 R4: %s is a conflict', async (_, data) => {
    const a = await attempt(stored);
    await act(ann, ann.org, a);
    expect(await act(ann, ann.org, { ...a, data, repeat: true })).toMatchObject({ outcome: 'conflict' });
  });

  it('W5 R5: a different "completed" value is a conflict', async () => {
    const a = await attempt(stored, { completed: true });
    await act(ann, ann.org, a);
    expect(await act(ann, ann.org, { ...a, completed: false, repeat: true })).toMatchObject({ outcome: 'conflict' });
    expect(await act(ann, ann.org, { ...a, repeat: true })).toMatchObject({ outcome: 'saved' });
  });

  it('a repeat whose first attempt never arrived is simply stored', async () => {
    const a = await attempt(stored, { repeat: true });
    expect(await act(ann, ann.org, a)).toMatchObject({ outcome: 'saved', revision: a.baseRevision + 1 });
    expect((await row()).data).toEqual(stored);
  });

  it('two simultaneous copies of one attempt write once', async () => {
    const a = await attempt(stored);
    const rs = await Promise.all([act(ann, ann.org, a), act(ann, ann.org, { ...a, repeat: true })]);
    expect((await row()).revision).toBe(a.baseRevision + 1);
    // The marked copy always learns that the text is stored; the unmarked one may lose the race.
    expect(rs[1]).toMatchObject({ outcome: 'saved', revision: a.baseRevision + 1 });
    expect(['saved', 'conflict']).toContain(rs[0].outcome);
  });
});

describe('original identity (§3.2, §3.8)', () => {
  /** Every case: the first attempt was stored or not, marked as a repeat or not; nothing may move. */
  const cases: [string, () => [Person | null, string | null], string][] = [
    ['W10a: different user, same organisation', () => [ben, ann.org], 'user_changed'],
    ['W10b: same user, different organisation', () => [ann, zoe.org], 'organisation_changed'],
    ['W10c: different user and organisation', () => [zoe, zoe.org], 'user_changed'],
    ['the same user without a chosen organisation', () => [ann, null], 'organisation_changed'],
    ['nobody signed in', () => [null, null], 'signed_out'],
  ];
  it.each(cases)('%s: nothing is written, compared or reported as saved', async (_, now, reason) => {
    const [who, org] = now();
    const a = await attempt({ description: 'Typed by Ann.' });
    const before = await row();
    for (const repeat of [false, true]) {
      expect(await act(who, org, { ...a, repeat })).toMatchObject({ outcome: 'identity', reason });
    }
    expect(await row()).toEqual(before);
    // Even when Ann's first attempt is already stored, nobody else is told so.
    await act(ann, ann.org, a);
    const after = await row();
    expect(await act(who, org, { ...a, repeat: true })).toMatchObject({ outcome: 'identity', reason });
    expect(await row()).toEqual(after);
    // The original person, back in the original organisation, settles it.
    expect(await act(ann, ann.org, { ...a, repeat: true })).toMatchObject({ outcome: 'saved' });
    expect(await row()).toEqual(after);
  });

  it('claiming the other identity gives no access: RLS and the organisation filter still decide', async () => {
    const before = await row();
    const a = await attempt({ description: 'Forged.' });
    const r = await act(zoe, zoe.org, { ...a, userId: zoe.id, organisationId: zoe.org });
    expect(r).toEqual({ outcome: 'refused', error: DOCUMENT_MESSAGES.NOT_FOUND });
    const forced = await saveSectionAs(as(zoe), { ...a, userId: zoe.id });
    expect(forced).toMatchObject({ outcome: 'refused' });
    const compared = await saveSectionAs(as(zoe), { ...a, userId: zoe.id, repeat: true });
    expect(compared).toMatchObject({ outcome: 'unknown' });
    expect(await row()).toEqual(before);
  });
});
