/**
 * Batch 2, finding B2-L1: the member-management and profile server actions, run for real against
 * the LOCAL Supabase stack (never a hosted project: n10-support refuses any other URL).
 *
 * What is real: Supabase Auth sessions (password sign-in through @supabase/ssr, exactly as the
 * sign-in page does), the session cookies, getUser() verification by Auth, the organisation
 * selection rule, the role checks in the actions, PostgREST, RLS, column grants and the database
 * triggers (IMMUTABLE, deferred LAST_OWNER).
 *
 * What is simulated, and only because there is no Next.js request outside a server:
 *   - next/headers headers(): empty (interface language: English); cookies(): returns the signed-in user's cookie jar for the current call
 *     (AsyncLocalStorage, so concurrent calls keep separate sessions);
 *   - next/cache io() and refresh(): request-time marker and client-cache refresh, no-ops here.
 * No authorisation, session or database check is mocked. Fixtures are created with the existing
 * helpers (n10-support newUser, the auth admin API used by every N10 test; helpers addMember and
 * the database pool for setup and for reading the outcome). The actions themselves never use the
 * service role, and nothing here calls them with it.
 *
 * GoTrue limits sign-ins to 30 per 5 minutes per address in the local configuration: this file signs
 * in 9 times in total (owner, admin, editor, viewer, outsider, race1, race2, t7x, alice). Users who
 * are only acted upon are created without a session.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServerClient } from '@supabase/ssr';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addMember, one, pool } from './helpers';
import { anonKey, newUser, PASSWORD, url } from './n10-support';

class Jar {
  private readonly m = new Map<string, string>();
  getAll() {
    return [...this.m].map(([name, value]) => ({ name, value }));
  }
  get(name: string) {
    const value = this.m.get(name);
    return value === undefined ? undefined : { name, value };
  }
  has(name: string) {
    return this.m.has(name);
  }
  set(nameOrCookie: string | { name: string; value: string }, value?: string) {
    const [n, v] =
      typeof nameOrCookie === 'string' ? [nameOrCookie, value ?? ''] : [nameOrCookie.name, nameOrCookie.value];
    if (v === '') this.m.delete(n);
    else this.m.set(n, v);
    return this;
  }
  delete(name: string) {
    this.m.delete(name);
    return this;
  }
  copy() {
    const j = new Jar();
    for (const [n, v] of this.m) j.set(n, v);
    return j;
  }
}

const request = vi.hoisted(() => ({ als: null as null | import('node:async_hooks').AsyncLocalStorage<unknown> }));
request.als = new AsyncLocalStorage<Jar>();

vi.mock('next/headers', () => ({
  cookies: async () => {
    const jar = request.als?.getStore();
    if (!jar) throw new Error('test: cookies() called outside a simulated request');
    return jar;
  },
  headers: async () => new Headers(),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  io: async () => {},
  refresh: () => {},
}));

const { changeMemberRole, removeMember } = await import('@/app/(dashboard)/dashboard/_actions/members');
const { updateProfile } = await import('@/app/(dashboard)/dashboard/_actions/account');
const { userClient } = await import('@/lib/database/server');
const { AUTH_COOKIE_OPTIONS } = await import('@/lib/database/cookie-options');
const { ORG_COOKIE } = await import('@/lib/auth/selection');
const { DOCUMENT_MESSAGES } = await import('@/lib/documents/errors');

/** Runs fn inside a simulated request carrying this cookie jar. */
const inRequest = <T>(jar: Jar, fn: () => Promise<T>) => (request.als as AsyncLocalStorage<Jar>).run(jar, fn);

type Member = { id: string; ownOrg: string };
type Person = Member & { email: string; jar: Jar };

const ownOrgOf = async (userId: string) =>
  (
    await one<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [userId],
    )
  ).organisation_id;

/** A user who is only acted upon: no sign-in (GoTrue limits sign-ins per address, see below). */
async function member(tag: string): Promise<Member> {
  const u = await newUser(`b2-${tag}`);
  return { id: u.id, ownOrg: await ownOrgOf(u.id) };
}

/** A confirmed password user (own organisation as owner) with a real SSR session in a cookie jar. */
async function person(tag: string): Promise<Person> {
  const u = await newUser(`b2-${tag}`);
  const jar = new Jar();
  const c = createServerClient(url, anonKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { error } = await c.auth.signInWithPassword({ email: u.email, password: PASSWORD });
  if (error) throw error;
  // @supabase/ssr writes the session cookies from its auth-state listener (asynchronously).
  for (let i = 0; i < 100 && !jar.getAll().some((x) => x.name.startsWith('sb-')); i++)
    await new Promise((r) => setTimeout(r, 20));
  if (!jar.getAll().some((x) => x.name.startsWith('sb-'))) throw new Error('test: no session cookie written');
  return { id: u.id, email: u.email, ownOrg: await ownOrgOf(u.id), jar };
}

/** The person's session, working in organisation orgId (the explicit selection cookie). */
function working(p: Person, orgId: string) {
  return p.jar.copy().set(ORG_COOKIE, orgId);
}

const form = (fields: Record<string, string | Blob>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};

async function memberRow(orgId: string, userId: string) {
  const r = await pool.query<{ id: string; role: string }>(
    `select id, role from public.organisation_members where organisation_id = $1 and user_id = $2`,
    [orgId, userId],
  );
  return r.rows[0] ?? null;
}
const memberId = async (orgId: string, userId: string) => (await memberRow(orgId, userId))!.id;
const ownerCount = async (orgId: string) =>
  Number(
    (
      await one<{ n: string }>(
        `select count(*) as n from public.organisation_members where organisation_id = $1 and role = 'owner'`,
        [orgId],
      )
    ).n,
  );
async function profile(id: string) {
  return one<{ full_name: string | null; locale: string; marketing_opt_in: boolean; created_at: Date }>(
    `select full_name, locale, marketing_opt_in, created_at from public.profiles where id = $1`,
    [id],
  );
}

const MSG = DOCUMENT_MESSAGES;

afterAll(async () => {
  await pool.end();
});

describe('B2-L1 member management (changeMemberRole, removeMember)', () => {
  // Organisation A: owner, admin, editor, viewer. Organisation B: outsider (owner of B only).
  let owner: Person, admin: Person, editor: Person, viewer: Person, outsider: Person;
  let A: string;

  beforeAll(async () => {
    [owner, admin, editor, viewer, outsider] = await Promise.all(
      ['owner', 'admin', 'editor', 'viewer', 'outsider'].map((t) => person(t)),
    );
    A = owner.ownOrg;
    await addMember(A, admin.id, 'admin');
    await addMember(A, editor.id, 'editor');
    await addMember(A, viewer.id, 'viewer');
  });

  it('1. an admin can change a member role (viewer -> editor), through RLS, and only that row changes', async () => {
    const target = await member('t1');
    await addMember(A, target.id, 'viewer');
    const before = await memberRow(A, editor.id);
    const id = await memberId(A, target.id);
    const r = await inRequest(working(admin, A), () =>
      changeMemberRole(undefined, form({ member_id: id, role: 'editor' })),
    );
    expect(r).toEqual({ message: 'Role changed.' });
    expect((await memberRow(A, target.id))!.role).toBe('editor');
    expect(await memberRow(A, editor.id)).toEqual(before);
    // Same role again: reported, nothing written.
    const again = await inRequest(working(admin, A), () =>
      changeMemberRole(undefined, form({ member_id: id, role: 'editor' })),
    );
    expect(again).toEqual({ message: 'No change: the member already has this role.' });
  });

  it('1b. only an owner grants, changes or removes the owner role; an admin cannot', async () => {
    const target = await member('t1b');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    // Admin: promote to owner refused, demote the owner refused, remove the owner refused.
    expect(
      await inRequest(working(admin, A), () => changeMemberRole(undefined, form({ member_id: id, role: 'owner' }))),
    ).toEqual({
      error: MSG.FORBIDDEN,
    });
    // Nor make someone an administrator (migration 3975).
    expect(
      await inRequest(working(admin, A), () => changeMemberRole(undefined, form({ member_id: id, role: 'admin' }))),
    ).toEqual({ error: MSG.FORBIDDEN });
    const ownerId = await memberId(A, owner.id);
    expect(
      await inRequest(working(admin, A), () =>
        changeMemberRole(undefined, form({ member_id: ownerId, role: 'viewer' })),
      ),
    ).toEqual({ error: MSG.FORBIDDEN });
    expect(
      await inRequest(working(admin, A), () => removeMember(undefined, form({ member_id: ownerId, confirm: 'on' }))),
    ).toEqual({ error: MSG.FORBIDDEN });
    expect((await memberRow(A, target.id))!.role).toBe('viewer');
    expect((await memberRow(A, owner.id))!.role).toBe('owner');
    // Owner: may grant the owner role.
    expect(
      await inRequest(working(owner, A), () => changeMemberRole(undefined, form({ member_id: id, role: 'owner' }))),
    ).toEqual({
      message: 'Role changed.',
    });
    expect((await memberRow(A, target.id))!.role).toBe('owner');
    // Reset for the other cases: the new owner leaves via the original owner.
    expect(
      await inRequest(working(owner, A), () => removeMember(undefined, form({ member_id: id, confirm: 'on' }))),
    ).toEqual({
      message: 'Member removed from the organisation.',
    });
  });

  it('2. members below admin (editor, viewer) cannot change another member role', async () => {
    const target = await member('t2');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    for (const actor of [editor, viewer]) {
      const r = await inRequest(working(actor, A), () =>
        changeMemberRole(undefined, form({ member_id: id, role: 'admin' })),
      );
      expect(r).toEqual({ error: MSG.FORBIDDEN });
      const rm = await inRequest(working(actor, A), () =>
        removeMember(undefined, form({ member_id: id, confirm: 'on' })),
      );
      expect(rm).toEqual({ error: MSG.FORBIDDEN });
    }
    expect((await memberRow(A, target.id))!.role).toBe('viewer');
  });

  it('3. a user cannot change their own role (admin and owner)', async () => {
    for (const [actor, role] of [
      [admin, 'owner'],
      [admin, 'viewer'],
      [owner, 'admin'],
    ] as const) {
      const before = await memberRow(A, actor.id);
      const r = await inRequest(working(actor, A), () =>
        changeMemberRole(undefined, form({ member_id: before!.id, role })),
      );
      expect(r).toEqual({ error: MSG.FORBIDDEN });
      expect(await memberRow(A, actor.id)).toEqual(before);
    }
  });

  it('4. a user cannot remove themselves (admin and owner)', async () => {
    for (const actor of [admin, owner]) {
      const before = await memberRow(A, actor.id);
      const r = await inRequest(working(actor, A), () =>
        removeMember(undefined, form({ member_id: before!.id, confirm: 'on' })),
      );
      expect(r).toEqual({ error: MSG.FORBIDDEN });
      expect(await memberRow(A, actor.id)).toEqual(before);
    }
  });

  it('5. an admin can remove a member when the database permits it; confirmation is required', async () => {
    const target = await member('t5');
    await addMember(A, target.id, 'editor');
    const id = await memberId(A, target.id);
    expect(await inRequest(working(admin, A), () => removeMember(undefined, form({ member_id: id })))).toEqual({
      error: MSG.CONFIRMATION_REQUIRED,
    });
    expect(await memberRow(A, target.id)).not.toBeNull();
    expect(
      await inRequest(working(admin, A), () => removeMember(undefined, form({ member_id: id, confirm: 'on' }))),
    ).toEqual({
      message: 'Member removed from the organisation.',
    });
    expect(await memberRow(A, target.id)).toBeNull();
    // The removed user keeps their own organisation and account.
    expect((await memberRow(target.ownOrg, target.id))!.role).toBe('owner');
    // Removing again: the row no longer exists in A.
    expect(
      await inRequest(working(admin, A), () => removeMember(undefined, form({ member_id: id, confirm: 'on' }))),
    ).toEqual({
      error: MSG.NOT_FOUND,
    });
  });

  it('6. last-owner protection: the database refuses to remove or demote the final owner', async () => {
    // Through the actions the final owner can only be targeted by themselves (refused in 3 and 4)
    // or by a non-owner (refused in 1b). The deferred trigger is the authority; prove it through
    // the same RLS-scoped user client the actions use, as the sole owner of their organisation.
    const solo = outsider; // sole owner of their own organisation; nothing here succeeds
    const id = await memberId(solo.ownOrg, solo.id);
    const del = await inRequest(working(solo, solo.ownOrg), async () =>
      (await userClient()).from('organisation_members').delete().eq('id', id).select('id'),
    );
    expect(del.error?.message ?? '').toMatch(/LAST_OWNER/);
    const upd = await inRequest(working(solo, solo.ownOrg), async () =>
      (await userClient()).from('organisation_members').update({ role: 'admin' }).eq('id', id).select('id'),
    );
    expect(upd.error?.message ?? '').toMatch(/LAST_OWNER/);
    expect((await memberRow(solo.ownOrg, solo.id))!.role).toBe('owner');
    expect(await ownerCount(solo.ownOrg)).toBe(1);
  });

  it('6b. two owners removing each other at the same time through the action leave exactly one owner', async () => {
    const o1 = await person('race1');
    const o2 = await person('race2');
    const org = o1.ownOrg;
    await addMember(org, o2.id, 'owner');
    const [id1, id2] = [await memberId(org, o1.id), await memberId(org, o2.id)];
    const results = await Promise.all([
      inRequest(working(o1, org), () => removeMember(undefined, form({ member_id: id2, confirm: 'on' }))),
      inRequest(working(o2, org), () => removeMember(undefined, form({ member_id: id1, confirm: 'on' }))),
    ]);
    const ok = results.filter((r) => r?.message === 'Member removed from the organisation.');
    expect(ok).toHaveLength(1);
    // The loser sees LAST_OWNER (deferred trigger) or, if it ran after the winner committed,
    // a refusal because it is no longer a member. Never a second success.
    const loser = results.find((r) => r !== ok[0]);
    expect([MSG.LAST_OWNER, MSG.FORBIDDEN, MSG.NOT_FOUND]).toContain(loser?.error);
    expect(await ownerCount(org)).toBe(1);
  });

  it('7. a user of another organisation cannot modify members of the organisation', async () => {
    const target = await member('t7');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    // Forged selection cookie for A: the selection rule ignores it (not a member of A), so the
    // action works in the outsider's own organisation and the A member id is not found there.
    const forged = working(outsider, A);
    expect(await inRequest(forged, () => changeMemberRole(undefined, form({ member_id: id, role: 'admin' })))).toEqual({
      error: MSG.NOT_FOUND,
    });
    expect(await inRequest(forged, () => removeMember(undefined, form({ member_id: id, confirm: 'on' })))).toEqual({
      error: MSG.NOT_FOUND,
    });
    // Admin of their own organisation B, member id from A: scoped to B, not found.
    expect(
      await inRequest(working(outsider, outsider.ownOrg), () =>
        changeMemberRole(undefined, form({ member_id: id, role: 'admin' })),
      ),
    ).toEqual({ error: MSG.NOT_FOUND });
    // A user who is admin elsewhere and only a viewer in A cannot act in A.
    const crossAdmin = await person('t7x');
    await addMember(A, crossAdmin.id, 'viewer');
    expect(
      await inRequest(working(crossAdmin, A), () =>
        changeMemberRole(undefined, form({ member_id: id, role: 'admin' })),
      ),
    ).toEqual({ error: MSG.FORBIDDEN });
    expect(
      await inRequest(working(crossAdmin, crossAdmin.ownOrg), () =>
        removeMember(undefined, form({ member_id: id, confirm: 'on' })),
      ),
    ).toEqual({ error: MSG.NOT_FOUND });
    expect((await memberRow(A, target.id))!.role).toBe('viewer');
  });

  it('8. the database enforces role and organisation rules without the action (direct PostgREST)', async () => {
    const target = await member('t8');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    const ownerId = await memberId(A, owner.id);
    const direct =
      (p: Person, org: string) =>
      async <T>(fn: (db: Awaited<ReturnType<typeof userClient>>) => T) =>
        inRequest(working(p, org), async () => fn(await userClient()));

    // Editor and viewer of A: update and delete reach no row (RLS members_update/members_delete).
    for (const p of [editor, viewer]) {
      const u = await direct(
        p,
        A,
      )((db) => db.from('organisation_members').update({ role: 'admin' }).eq('id', id).select('id'));
      expect(u.error).toBeNull();
      expect(u.data).toEqual([]);
      const d = await direct(p, A)((db) => db.from('organisation_members').delete().eq('id', id).select('id'));
      expect(d.error).toBeNull();
      expect(d.data).toEqual([]);
    }
    // Outsider: cannot see, update or delete A's members.
    const seen = await direct(
      outsider,
      outsider.ownOrg,
    )((db) => db.from('organisation_members').select('id').eq('organisation_id', A));
    expect(seen.data).toEqual([]);
    const ou = await direct(
      outsider,
      outsider.ownOrg,
    )((db) => db.from('organisation_members').update({ role: 'admin' }).eq('id', id).select('id'));
    expect(ou.data ?? []).toEqual([]);
    const od = await direct(
      outsider,
      outsider.ownOrg,
    )((db) => db.from('organisation_members').delete().eq('id', id).select('id'));
    expect(od.data ?? []).toEqual([]);
    // Admin of A: cannot grant owner (WITH CHECK) and cannot touch the owner row (USING).
    const grant = await direct(
      admin,
      A,
    )((db) => db.from('organisation_members').update({ role: 'owner' }).eq('id', id).select('id'));
    expect(grant.error?.message ?? '').toMatch(/row-level security/);
    const demote = await direct(
      admin,
      A,
    )((db) => db.from('organisation_members').update({ role: 'viewer' }).eq('id', ownerId).select('id'));
    expect(demote.data ?? []).toEqual([]);
    // Nobody can insert memberships (insert revoked, migration 2100), not even the owner.
    const ins = await direct(
      owner,
      A,
    )((db) => db.from('organisation_members').insert({ organisation_id: A, user_id: outsider.id, role: 'viewer' }));
    expect(ins.error?.message ?? '').toMatch(/permission denied/);
    // Moving a membership to another organisation or user is refused (column grant: role only).
    const move = await direct(
      owner,
      A,
    )((db) => db.from('organisation_members').update({ organisation_id: outsider.ownOrg }).eq('id', id).select('id'));
    expect(move.error?.message ?? '').toMatch(/permission denied/);
    const swap = await direct(
      owner,
      A,
    )((db) => db.from('organisation_members').update({ user_id: outsider.id }).eq('id', id).select('id'));
    expect(swap.error?.message ?? '').toMatch(/permission denied/);
    // Nothing changed.
    expect((await memberRow(A, target.id))!.role).toBe('viewer');
    expect((await memberRow(A, owner.id))!.role).toBe('owner');
    expect(await memberRow(A, outsider.id)).toBeNull();
  });

  it('rejects invalid input: malformed member id, unknown role, unknown member', async () => {
    const target = await member('inv');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    const s = working(admin, A);
    expect(
      await inRequest(s, () => changeMemberRole(undefined, form({ member_id: 'not-a-uuid', role: 'editor' }))),
    ).toEqual({
      error: MSG.INVALID_INPUT,
    });
    expect(await inRequest(s, () => changeMemberRole(undefined, form({ member_id: id, role: 'superuser' })))).toEqual({
      error: MSG.INVALID_INPUT,
    });
    expect(await inRequest(s, () => changeMemberRole(undefined, form({ member_id: id })))).toEqual({
      error: MSG.INVALID_INPUT,
    });
    expect(
      await inRequest(s, () =>
        changeMemberRole(undefined, form({ member_id: '00000000-0000-4000-8000-000000000000', role: 'editor' })),
      ),
    ).toEqual({ error: MSG.NOT_FOUND });
    expect(await inRequest(s, () => removeMember(undefined, form({ member_id: 'x', confirm: 'on' })))).toEqual({
      error: MSG.INVALID_INPUT,
    });
    // Extra fields (an organisation or user id) are ignored: the action uses the selected
    // organisation only and changes the role only.
    expect(
      await inRequest(s, () =>
        changeMemberRole(
          undefined,
          form({ member_id: id, role: 'editor', organisation_id: outsider.ownOrg, user_id: outsider.id }),
        ),
      ),
    ).toEqual({ message: 'Role changed.' });
    const row = await one<{ organisation_id: string; user_id: string; role: string }>(
      `select organisation_id, user_id, role from public.organisation_members where id = $1`,
      [id],
    );
    expect(row).toEqual({ organisation_id: A, user_id: target.id, role: 'editor' });
  });

  it('refuses requests without a session or with several memberships and no selection', async () => {
    const target = await member('anon');
    await addMember(A, target.id, 'viewer');
    const id = await memberId(A, target.id);
    // No session: requireUser redirects to sign-in (the redirect is rethrown, never a success).
    const noSession = new Jar().set(ORG_COOKIE, A);
    await expect(
      inRequest(noSession, () => changeMemberRole(undefined, form({ member_id: id, role: 'admin' }))),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    await expect(
      inRequest(noSession, () => removeMember(undefined, form({ member_id: id, confirm: 'on' }))),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    // Tampered session cookie: same.
    const tampered = new Jar();
    for (const c of admin.jar.getAll()) tampered.set(c.name, c.value.slice(0, -8) + 'AAAAAAAA');
    tampered.set(ORG_COOKIE, A);
    await expect(
      inRequest(tampered, () => changeMemberRole(undefined, form({ member_id: id, role: 'admin' }))),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    // The admin belongs to two organisations: without an explicit selection, nothing is done.
    expect(
      await inRequest(admin.jar.copy(), () => changeMemberRole(undefined, form({ member_id: id, role: 'admin' }))),
    ).toEqual({
      error: MSG.ORGANISATION_SELECTION_REQUIRED,
    });
    expect((await memberRow(A, target.id))!.role).toBe('viewer');
  });
});

describe('B2-L1 profile (updateProfile)', () => {
  let alice: Person, bob: Member;

  beforeAll(async () => {
    [alice, bob] = await Promise.all([person('alice'), member('bob')]);
    // Bob shares an organisation with Alice, so RLS lets Alice SEE his profile (profiles_select).
    await addMember(alice.ownOrg, bob.id, 'viewer');
  });

  it('1. a signed-in user updates their own name; empty clears it', async () => {
    expect(
      await inRequest(alice.jar.copy(), () => updateProfile(undefined, form({ full_name: '  Alice Example  ' }))),
    ).toEqual({
      message: 'Your name was saved.',
    });
    expect((await profile(alice.id)).full_name).toBe('Alice Example');
    expect(await inRequest(alice.jar.copy(), () => updateProfile(undefined, form({ full_name: '' })))).toEqual({
      message: 'Your name was saved.',
    });
    expect((await profile(alice.id)).full_name).toBeNull();
  });

  it("2. a user cannot update another user's profile", async () => {
    await pool.query(`update public.profiles set full_name = 'Bob Original' where id = $1`, [bob.id]);
    // The action has no target field: a forged id is ignored and only the caller's row changes.
    expect(
      await inRequest(alice.jar.copy(), () => updateProfile(undefined, form({ full_name: 'Hijacked', id: bob.id }))),
    ).toEqual({ message: 'Your name was saved.' });
    expect((await profile(bob.id)).full_name).toBe('Bob Original');
    expect((await profile(alice.id)).full_name).toBe('Hijacked');
    // Direct PostgREST with Alice's session: Bob's row is visible but not updatable (profiles_update).
    const seen = await inRequest(alice.jar.copy(), async () =>
      (await userClient()).from('profiles').select('id').eq('id', bob.id),
    );
    expect(seen.data).toEqual([{ id: bob.id }]);
    const upd = await inRequest(alice.jar.copy(), async () =>
      (await userClient()).from('profiles').update({ full_name: 'Hijacked' }).eq('id', bob.id).select('id'),
    );
    expect(upd.error).toBeNull();
    expect(upd.data).toEqual([]);
    expect((await profile(bob.id)).full_name).toBe('Bob Original');
  });

  it('3. unauthenticated or tampered requests are rejected and change nothing', async () => {
    const before = await profile(alice.id);
    await expect(inRequest(new Jar(), () => updateProfile(undefined, form({ full_name: 'Anon' })))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    const tampered = new Jar();
    for (const c of alice.jar.getAll()) tampered.set(c.name, c.value.slice(0, -8) + 'AAAAAAAA');
    await expect(inRequest(tampered, () => updateProfile(undefined, form({ full_name: 'Anon' })))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    expect(await profile(alice.id)).toEqual(before);
  });

  it('4. invalid input is rejected (a file instead of text)', async () => {
    const before = await profile(alice.id);
    expect(
      await inRequest(alice.jar.copy(), () =>
        updateProfile(undefined, form({ full_name: new Blob(['x'], { type: 'text/plain' }) })),
      ),
    ).toEqual({ error: MSG.INVALID_INPUT });
    expect(await profile(alice.id)).toEqual(before);
  });

  it('5. the name is limited to 200 characters, in the action and in the database', async () => {
    const before = await profile(alice.id);
    expect(
      await inRequest(alice.jar.copy(), () => updateProfile(undefined, form({ full_name: 'n'.repeat(201) }))),
    ).toEqual({
      error: MSG.INVALID_INPUT,
    });
    expect(await profile(alice.id)).toEqual(before);
    expect(
      await inRequest(alice.jar.copy(), () => updateProfile(undefined, form({ full_name: 'n'.repeat(200) }))),
    ).toEqual({
      message: 'Your name was saved.',
    });
    expect((await profile(alice.id)).full_name).toBe('n'.repeat(200));
    // Direct PostgREST bypassing the action: the check constraint refuses 201.
    const r = await inRequest(alice.jar.copy(), async () =>
      (await userClient())
        .from('profiles')
        .update({ full_name: 'n'.repeat(201) })
        .eq('id', alice.id)
        .select('id'),
    );
    expect(r.error?.message ?? '').toMatch(/check constraint/);
    expect((await profile(alice.id)).full_name).toBe('n'.repeat(200));
  });

  it('6. other fields cannot be changed through a manipulated request', async () => {
    const before = await profile(alice.id);
    // Extra form fields are ignored by the action: only full_name is written.
    expect(
      await inRequest(alice.jar.copy(), () =>
        updateProfile(
          undefined,
          form({
            full_name: 'Alice Two',
            locale: 'de-DE',
            marketing_opt_in: 'true',
            created_at: '2000-01-01T00:00:00Z',
            deleted_at: '2000-01-01T00:00:00Z',
          }),
        ),
      ),
    ).toEqual({ message: 'Your name was saved.' });
    const after = await profile(alice.id);
    expect(after).toEqual({ ...before, full_name: 'Alice Two' });
    const deleted = await one<{ deleted_at: Date | null }>(`select deleted_at from public.profiles where id = $1`, [
      alice.id,
    ]);
    expect(deleted.deleted_at).toBeNull();
    // Direct PostgREST: columns outside the grant (id, created_at, deleted_at) are refused.
    for (const patch of [
      { id: bob.id },
      { created_at: '2000-01-01T00:00:00Z' },
      { deleted_at: '2000-01-01T00:00:00Z' },
    ]) {
      const r = await inRequest(alice.jar.copy(), async () =>
        (await userClient()).from('profiles').update(patch).eq('id', alice.id).select('id'),
      );
      expect(r.error?.message ?? '').toMatch(/permission denied/);
    }
    expect(await profile(alice.id)).toEqual(after);
  });
});
