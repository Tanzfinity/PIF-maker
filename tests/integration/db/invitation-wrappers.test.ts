/**
 * Migration 20270101003970 (D79, N8): team invitations from the signed-in session. Every call is made
 * as PostgREST makes it (role authenticated and the JWT claims), so the person acting is auth.uid().
 * The migration and its rollback are exercised in transactions that are rolled back.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, asAnon, asService, asUser, createUser, errorOf, one, pool, sql, type TestUser } from './helpers';

const NAME = '20270101003970_invitation_session_wrappers';
const MIGRATION = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
const ROLLBACK = readFileSync(`supabase/rollback/${NAME}.down.sql`, 'utf8');

const SIGNATURES = [
  'public.invite_member(uuid, text, public.member_role, text, integer)',
  'public.withdraw_invitation(uuid, uuid)',
  'public.join_organisation(text)',
  'public.invitation_state(text)',
];

const newToken = () => randomBytes(32).toString('base64url');
const hashOf = (t: string) => createHash('sha256').update(t).digest('hex');
const address = () => `invited-${randomUUID()}@example.test`;
const confirm = (u: TestUser) =>
  pool.query(`update auth.users set email_confirmed_at = now() where id = $1`, [u.userId]);

async function confirmedUser(name?: string) {
  const u = await createUser(name);
  await confirm(u);
  return u;
}
async function invite(actor: TestUser, orgId: string, email: string, role: string | null, seconds = 3600) {
  const token = newToken();
  const id = await asUser(actor.userId, async (c) => {
    const r = await c.query(`select public.invite_member($1, $2, $3, $4, $5) as id`, [
      orgId,
      email,
      role,
      hashOf(token),
      seconds,
    ]);
    return r.rows[0].id as string;
  });
  return { id, token };
}
const withdraw = (actor: TestUser, orgId: string, id: string) =>
  asUser(actor.userId, (c) => c.query(`select public.withdraw_invitation($1, $2)`, [orgId, id]));
const join = (actor: TestUser, token: string) =>
  asUser(
    actor.userId,
    async (c) => (await c.query(`select * from public.join_organisation($1)`, [hashOf(token)])).rows[0],
  );
const state = (actor: TestUser, token: string) =>
  asUser(
    actor.userId,
    async (c) => (await c.query(`select * from public.invitation_state($1)`, [hashOf(token)])).rows[0],
  );
const closed = (s: string) => ({ state: s, organisation_name: null, role: null });
const roleIn = async (orgId: string, u: TestUser) =>
  (
    await sql<{ role: string }>(
      `select role from public.organisation_members where organisation_id = $1 and user_id = $2`,
      [orgId, u.userId],
    )
  )[0]?.role;

let org: string;
let owner: TestUser;
let admin: TestUser;
let editor: TestUser;
let viewer: TestUser;
let outsider: TestUser;

beforeAll(async () => {
  owner = await confirmedUser('Wrapper business');
  org = owner.orgId;
  [admin, editor, viewer, outsider] = await Promise.all([
    confirmedUser(),
    confirmedUser(),
    confirmedUser(),
    confirmedUser('Other business'),
  ]);
  await addMember(org, admin.userId, 'admin');
  await addMember(org, editor.userId, 'editor');
  await addMember(org, viewer.userId, 'viewer');
});

afterAll(async () => {
  await pool.end();
});

describe('who may invite', () => {
  it('owners invite viewers, editors and administrators; nobody invites an owner', async () => {
    for (const role of ['viewer', 'editor', 'admin']) {
      const { id } = await invite(owner, org, address(), role);
      const row = await one<{ role: string; invited_by: string; organisation_id: string }>(
        `select role, invited_by, organisation_id from public.organisation_invitations where id = $1`,
        [id],
      );
      expect(row).toEqual({ role, invited_by: owner.userId, organisation_id: org });
    }
    expect(await errorOf(invite(owner, org, address(), 'owner'))).toMatch(/FORBIDDEN/);
  });

  it('administrators invite viewers and editors, never administrators or owners', async () => {
    for (const role of ['viewer', 'editor']) await invite(admin, org, address(), role);
    for (const role of ['admin', 'owner'])
      expect(await errorOf(invite(admin, org, address(), role)), role).toMatch(/FORBIDDEN/);
  });

  it('editors, viewers and people outside the organisation invite nobody', async () => {
    const email = address();
    for (const actor of [editor, viewer, outsider])
      for (const role of ['viewer', 'editor', 'admin'])
        expect(await errorOf(invite(actor, org, email, role))).toMatch(/FORBIDDEN/);
    expect(await sql(`select 1 from public.organisation_invitations where email = $1`, [email])).toEqual([]);
  });

  it('input is still checked: role, address, token hash and expiry', async () => {
    expect(await errorOf(invite(owner, org, address(), null))).toMatch(/INVALID_INPUT: role/);
    expect(await errorOf(invite(owner, org, 'not-an-address', 'viewer'))).toMatch(/INVALID_INPUT: email/);
    for (const seconds of [60, 2592001])
      expect(await errorOf(invite(owner, org, address(), 'viewer', seconds))).toMatch(/INVALID_INPUT: expiry/);
    expect(
      await errorOf(
        asUser(owner.userId, (c) =>
          c.query(`select public.invite_member($1, $2, 'viewer', 'plain-token')`, [org, address()]),
        ),
      ),
    ).toMatch(/INVALID_INPUT: token hash/);
    expect(await errorOf(invite(owner, org, viewer.email, 'editor'))).toMatch(/ALREADY_MEMBER/);
  });
});

describe('the person acting comes only from the session', () => {
  it('no function takes an actor, and the 2100 functions stay closed to customers', async () => {
    const args = await sql<{ names: string[] }>(
      `select p.proargnames as names from unnest($1::text[]) s join pg_proc p on p.oid = s::regprocedure`,
      [SIGNATURES],
    );
    expect(args).toHaveLength(SIGNATURES.length);
    for (const a of args) expect(a.names.filter((n) => /actor|user/.test(n))).toEqual([]);

    for (const q of [
      `select public.create_invitation('${org}', '${owner.userId}', 'x@example.test', 'editor', '${hashOf('x')}', 3600)`,
      `select * from public.accept_invitation('${owner.userId}', '${hashOf('x')}')`,
      `select public.revoke_invitation('${org}', '${owner.userId}', '${randomUUID()}')`,
      `select app.session_user_id()`,
    ])
      expect(await errorOf(asUser(viewer.userId, (c) => c.query(q)))).toMatch(/permission denied/);
  });

  it('the audit trail names the session user', async () => {
    const { id } = await invite(admin, org, address(), 'viewer');
    await withdraw(owner, org, id);
    const rows = await sql<{ action: string; actor_user_id: string }>(
      `select action, actor_user_id from public.audit_logs where target_id = $1 order by created_at, action`,
      [id],
    );
    expect(rows).toEqual([
      { action: 'invitation.created', actor_user_id: admin.userId },
      { action: 'invitation.revoked', actor_user_id: owner.userId },
    ]);
  });

  it('anon and service_role cannot execute the functions; a session without a user is refused', async () => {
    const calls = [
      `select public.invite_member('${org}', 'x@example.test', 'viewer', '${hashOf('x')}')`,
      `select public.withdraw_invitation('${org}', '${randomUUID()}')`,
      `select * from public.join_organisation('${hashOf('x')}')`,
      `select * from public.invitation_state('${hashOf('x')}')`,
    ];
    for (const q of calls) {
      expect(await errorOf(asAnon((c) => c.query(q)))).toMatch(/permission denied/);
      expect(await errorOf(asService((c) => c.query(q)))).toMatch(/permission denied/);
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('role', 'authenticated', true),
                              set_config('request.jwt.claims', '{"role":"authenticated"}', true)`);
        expect(await errorOf(c.query(q))).toMatch(/FORBIDDEN: a signed-in user is required/);
      } finally {
        await c.query('rollback');
        c.release();
      }
    }
  });
});

describe('withdrawing', () => {
  it('owners and administrators may; editors, viewers and outsiders may not', async () => {
    const first = await invite(owner, org, address(), 'viewer');
    for (const actor of [editor, viewer, outsider])
      expect(await errorOf(withdraw(actor, org, first.id))).toMatch(/FORBIDDEN/);
    await withdraw(admin, org, first.id);
    expect(await errorOf(withdraw(owner, org, first.id))).toMatch(/NOT_FOUND/);
    const second = await invite(owner, org, address(), 'viewer');
    await withdraw(owner, org, second.id);
  });

  it('an invitation of another organisation cannot be reached through your own', async () => {
    const { id } = await invite(owner, org, address(), 'viewer');
    expect(await errorOf(withdraw(outsider, outsider.orgId, id))).toMatch(/NOT_FOUND/);
    const row = await one(`select revoked_at from public.organisation_invitations where id = $1`, [id]);
    expect(row.revoked_at).toBeNull();
  });
});

describe('accepting', () => {
  it.each(['viewer', 'editor', 'admin'])('the invited person joins as %s, once', async (role) => {
    const invitee = await confirmedUser();
    const { token } = await invite(owner, org, invitee.email.toUpperCase(), role);
    expect(await state(invitee, token)).toEqual({ state: 'open', organisation_name: 'Wrapper business', role });
    expect(await roleIn(org, invitee)).toBeUndefined(); // Looking at the link changes nothing.
    expect(await join(invitee, token)).toEqual({ organisation_id: org, role });
    expect(await roleIn(org, invitee)).toBe(role);
    expect(await state(invitee, token)).toEqual(closed('used'));
    expect(await errorOf(join(invitee, token))).toMatch(/INVITATION_USED/);
  });

  it('a different account is refused and is told neither the organisation nor the role', async () => {
    const invitee = await confirmedUser();
    const { token } = await invite(owner, org, invitee.email, 'editor');
    expect(await state(outsider, token)).toEqual(closed('wrong_account'));
    expect(await errorOf(join(outsider, token))).toMatch(/INVITATION_EMAIL_MISMATCH/);
    expect(await roleIn(org, outsider)).toBeUndefined();
    expect((await join(invitee, token)).role).toBe('editor'); // Still usable by the right person.
  });

  it('the address must be confirmed', async () => {
    const invitee = await createUser();
    const { token } = await invite(owner, org, invitee.email, 'viewer');
    expect(await state(invitee, token)).toEqual(closed('email_not_confirmed'));
    expect(await errorOf(join(invitee, token))).toMatch(/EMAIL_NOT_CONFIRMED/);
  });

  it('expired, withdrawn, replaced, unknown and malformed links are refused', async () => {
    const invitee = await confirmedUser();
    const expired = await invite(owner, org, invitee.email, 'viewer', 900);
    await pool.query(
      `update public.organisation_invitations set expires_at = now() - interval '1 second' where id = $1`,
      [expired.id],
    );
    expect(await state(invitee, expired.token)).toEqual(closed('expired'));
    expect(await errorOf(join(invitee, expired.token))).toMatch(/INVITATION_EXPIRED/);

    const replaced = await invite(owner, org, invitee.email, 'viewer');
    const withdrawn = await invite(owner, org, invitee.email, 'editor');
    await withdraw(owner, org, withdrawn.id);
    for (const t of [replaced.token, withdrawn.token]) {
      expect(await state(invitee, t)).toEqual(closed('withdrawn'));
      expect(await errorOf(join(invitee, t))).toMatch(/INVITATION_REVOKED/);
    }

    expect(await state(invitee, newToken())).toEqual(closed('invalid'));
    expect(await errorOf(join(invitee, newToken()))).toMatch(/INVITATION_INVALID/);
    for (const bad of ['not-a-hash', null])
      expect(
        await errorOf(asUser(invitee.userId, (c) => c.query(`select * from public.join_organisation($1)`, [bad]))),
      ).toMatch(/INVITATION_INVALID/);
    expect(await roleIn(org, invitee)).toBeUndefined();
  });

  it('someone who joined in the meantime is told so', async () => {
    const invitee = await confirmedUser();
    const { token } = await invite(owner, org, invitee.email, 'viewer');
    await addMember(org, invitee.userId, 'editor');
    expect(await state(invitee, token)).toEqual(closed('already_member'));
    expect(await errorOf(join(invitee, token))).toMatch(/ALREADY_MEMBER/);
    expect(await roleIn(org, invitee)).toBe('editor');
  });
});

describe('simultaneous and repeated calls', () => {
  it('N8: invitations created at the same moment for one address leave exactly one open', async () => {
    const team = await confirmedUser('Race business');
    const email = address();
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        invite(team, team.orgId, i % 2 ? email : ` ${email.toUpperCase()} `, 'viewer'),
      ),
    );
    const rows = await sql<{ open: boolean }>(
      `select revoked_at is null as open from public.organisation_invitations where organisation_id = $1 and email = $2`,
      [team.orgId, email],
    );
    expect(rows).toHaveLength(8);
    expect(rows.filter((r) => r.open)).toHaveLength(1);
  });

  it('two acceptances at the same moment: one succeeds', async () => {
    const invitee = await confirmedUser();
    const { token } = await invite(owner, org, invitee.email, 'viewer');
    const results = await Promise.allSettled([join(invitee, token), join(invitee, token)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('20 new invitations an hour for each organisation; other organisations are not affected', async () => {
    const team = await confirmedUser('Busy business');
    // Use up this window and the next, so the test cannot straddle the change of hour.
    await pool.query(
      `insert into public.rate_limit_buckets (key, window_start, count)
       select $1, to_timestamp(floor(extract(epoch from app.now()) / 3600) * 3600) + h * interval '1 hour', 19
         from generate_series(0, 1) h`,
      [`invitation:${team.orgId}`],
    );
    await invite(team, team.orgId, address(), 'viewer');
    expect(await errorOf(invite(team, team.orgId, address(), 'viewer'))).toMatch(/RATE_LIMITED/);
    await invite(outsider, outsider.orgId, address(), 'viewer');
  });
});

describe('what administrators can read', () => {
  it('owners and administrators list invitations without the token hash; others see none', async () => {
    await invite(owner, org, address(), 'viewer');
    const list = (u: TestUser) =>
      asUser(u.userId, (c) =>
        c.query(`select id, email, role, expires_at from public.organisation_invitations where organisation_id = $1`, [
          org,
        ]),
      );
    for (const u of [owner, admin]) expect((await list(u)).rowCount).toBeGreaterThan(0);
    for (const u of [editor, viewer, outsider]) expect((await list(u)).rowCount).toBe(0);
    expect(
      await errorOf(
        asUser(owner.userId, (c) => c.query(`select token_hash from public.organisation_invitations limit 1`)),
      ),
    ).toMatch(/permission denied/);
  });
});

describe('the migration and its rollback', () => {
  const functions = async (c: PoolClient) =>
    (
      await c.query(
        `select p.oid::regprocedure::text as sig, p.prosrc, p.proacl::text from pg_proc p
          where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) order by 1`,
      )
    ).rows;
  async function inTx(fn: (c: PoolClient) => Promise<void>) {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await fn(c);
    } finally {
      await c.query('rollback').catch(() => undefined);
      c.release();
    }
  }

  it('the rollback refuses without the development acknowledgement', async () => {
    await inTx(async (c) => expect(await errorOf(c.query(ROLLBACK))).toMatch(/M3970_ROLLBACK_REFUSED/));
  });

  it('the rollback removes exactly the five functions, keeps the rows, and the migration applies again', async () => {
    await inTx(async (c) => {
      const before = await functions(c);
      const rows = `select count(*)::int as n from public.organisation_invitations`;
      const n = (await c.query(rows)).rows[0].n;
      await c.query(`select set_config('pif.allow_pre_3970_rollback', 'development', true)`);
      await c.query(ROLLBACK);
      const after = (await functions(c)).map((f) => f.sig);
      expect(
        before
          .map((f) => f.sig.split('(')[0])
          .filter((_, i) => !after.includes(before[i].sig))
          .sort(),
      ).toEqual([
        'app.session_user_id',
        'invitation_state',
        'invite_member',
        'join_organisation',
        'withdraw_invitation',
      ]);
      expect((await c.query(rows)).rows[0].n).toBe(n);
      await c.query(MIGRATION);
      expect(await functions(c)).toEqual(before);
    });
  });

  it('the migration refuses to apply twice', async () => {
    await inTx(async (c) => expect(await errorOf(c.query(MIGRATION))).toMatch(/M3970_PRECONDITION/));
  });
});
