/**
 * Milestone 6 Stage 1 — SEC-H1 (membership injection) and invitations (migration 2100).
 * Memberships are only created by the sign-up trigger or by accepting an invitation through
 * public.accept_invitation (service role). Customers cannot insert memberships, cannot backdate
 * them, and invitations are hashed, single-use, expiring and bound to the invited e-mail address.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, asUser, createUser, errorOf, one, pool, sql, svc, type TestUser } from './helpers';

const token = () => randomBytes(32).toString('base64url');
const hashOf = (t: string) => createHash('sha256').update(t).digest('hex');
const confirm = (u: TestUser) =>
  pool.query(`update auth.users set email_confirmed_at = now() where id = $1`, [u.userId]);

async function invite(org: TestUser, email: string, role = 'editor', seconds = 7 * 24 * 3600) {
  const t = token();
  const id = await svc<string>('create_invitation', [org.orgId, org.userId, email, role, hashOf(t), seconds]);
  return { id, token: t };
}
async function acceptAs(u: TestUser, t: string) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', 'service_role', true)`);
    const r = await c.query(`select * from public.accept_invitation($1, $2)`, [u.userId, hashOf(t)]);
    await c.query('commit');
    return r.rows[0] as { organisation_id: string; role: string };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

let owner: TestUser;
let attacker: TestUser;
let victim: TestUser;

beforeAll(async () => {
  owner = await createUser('Inviting business');
  attacker = await createUser('Attacker business');
  victim = await createUser('Victim business');
  await Promise.all([confirm(owner), confirm(attacker), confirm(victim)]);
});

afterAll(async () => {
  await pool.end();
});

describe('SEC-H1: membership injection', () => {
  it('reproduction: an owner cannot add another user to their organisation directly', async () => {
    const msg = await errorOf(
      asUser(attacker.userId, (c) =>
        c.query(
          `insert into public.organisation_members (organisation_id, user_id, role, created_at) values ($1, $2, 'owner', '2000-01-01')`,
          [attacker.orgId, victim.userId],
        ),
      ),
    );
    expect(msg).toMatch(/permission denied/);
    const rows = await sql(`select 1 from public.organisation_members where organisation_id = $1 and user_id = $2`, [
      attacker.orgId,
      victim.userId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('no customer role, even admin, can insert memberships', async () => {
    const admin = await createUser();
    await addMember(owner.orgId, admin.userId, 'admin');
    const other = await createUser();
    expect(
      await errorOf(
        asUser(admin.userId, (c) =>
          c.query(
            `insert into public.organisation_members (organisation_id, user_id, role) values ($1, $2, 'viewer')`,
            [owner.orgId, other.userId],
          ),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it('membership ids and timestamps are server-controlled, so backdating is impossible', async () => {
    const u = await createUser();
    const fixedId = randomUUID();
    await pool.query(
      `insert into public.organisation_members (id, organisation_id, user_id, role, created_at, updated_at)
       values ($1, $2, $3, 'viewer', '2000-01-01', '2000-01-01')`,
      [fixedId, owner.orgId, u.userId],
    );
    const m = await one<{ id: string; recent: boolean }>(
      `select id, created_at > now() - interval '1 minute' as recent from public.organisation_members where organisation_id = $1 and user_id = $2`,
      [owner.orgId, u.userId],
    );
    expect(m.id).not.toBe(fixedId);
    expect(m.recent).toBe(true);
    // The membership's identity and creation time cannot be rewritten afterwards either.
    for (const set of [
      `created_at = '2000-01-01'`,
      `user_id = '${attacker.userId}'`,
      `organisation_id = '${attacker.orgId}'`,
      `id = gen_random_uuid()`,
    ]) {
      expect(
        await errorOf(
          pool.query(`update public.organisation_members set ${set} where organisation_id = $1 and user_id = $2`, [
            owner.orgId,
            u.userId,
          ]),
        ),
      ).toMatch(/IMMUTABLE/);
    }
  });

  it('existing owners and members keep working: role changes by admins still succeed', async () => {
    const admin = await createUser();
    const ed = await createUser();
    await addMember(owner.orgId, admin.userId, 'admin');
    await addMember(owner.orgId, ed.userId, 'viewer');
    const r = await asUser(admin.userId, (c) =>
      c.query(`update public.organisation_members set role = 'editor' where organisation_id = $1 and user_id = $2`, [
        owner.orgId,
        ed.userId,
      ]),
    );
    expect(r.rowCount).toBe(1);
    const mine = await asUser(owner.userId, (c) =>
      c.query(`select role from public.organisation_members where organisation_id = $1 and user_id = $2`, [
        owner.orgId,
        owner.userId,
      ]),
    );
    expect(mine.rows[0].role).toBe('owner');
  });
});

describe('invitations', () => {
  it('can only be created by admins, never with the owner role, and only as hashes', async () => {
    const viewer = await createUser();
    await addMember(owner.orgId, viewer.userId, 'viewer');
    expect(
      await errorOf(
        svc('create_invitation', [owner.orgId, viewer.userId, 'x@example.test', 'editor', hashOf(token()), 3600]),
      ),
    ).toMatch(/FORBIDDEN/);
    expect(
      await errorOf(
        svc('create_invitation', [owner.orgId, owner.userId, 'x@example.test', 'owner', hashOf(token()), 3600]),
      ),
    ).toMatch(/FORBIDDEN/);
    expect(
      await errorOf(
        svc('create_invitation', [owner.orgId, owner.userId, 'x@example.test', 'editor', 'plain-token', 3600]),
      ),
    ).toMatch(/INVALID/);
    expect(
      await errorOf(
        svc('create_invitation', [owner.orgId, owner.userId, 'x@example.test', 'editor', hashOf(token()), 60]),
      ),
    ).toMatch(/INVALID/);
    // Customers cannot call the function or read token hashes.
    expect(
      await errorOf(
        asUser(owner.userId, (c) =>
          c.query(`select public.create_invitation($1, $2, 'x@example.test', 'editor', $3, 3600)`, [
            owner.orgId,
            owner.userId,
            hashOf(token()),
          ]),
        ),
      ),
    ).toMatch(/permission denied/);
    await invite(owner, 'visible@example.test');
    expect(
      await errorOf(
        asUser(owner.userId, (c) =>
          c.query(`select token_hash from public.organisation_invitations where organisation_id = $1`, [owner.orgId]),
        ),
      ),
    ).toMatch(/permission denied/);
    const listed = await asUser(owner.userId, (c) =>
      c.query(`select email, role, expires_at from public.organisation_invitations where organisation_id = $1`, [
        owner.orgId,
      ]),
    );
    expect(listed.rowCount).toBeGreaterThan(0);
  });

  it('are accepted only by the intended, confirmed user, once', async () => {
    const invitee = await createUser('Invitee business');
    const inv = await invite(owner, invitee.email.toUpperCase(), 'editor');

    // Someone else holding the link is refused.
    expect(await errorOf(acceptAs(attacker, inv.token))).toMatch(/INVITATION_EMAIL_MISMATCH/);
    // The intended user must have confirmed their e-mail address.
    expect(await errorOf(acceptAs(invitee, inv.token))).toMatch(/EMAIL_NOT_CONFIRMED/);
    await confirm(invitee);

    const joined = await acceptAs(invitee, inv.token);
    expect(joined).toEqual({ organisation_id: owner.orgId, role: 'editor' });
    const m = await one<{ role: string }>(
      `select role from public.organisation_members where organisation_id = $1 and user_id = $2`,
      [owner.orgId, invitee.userId],
    );
    expect(m.role).toBe('editor');
    const row = await one<{ accepted_by: string; accepted_at: string | null }>(
      `select accepted_by, accepted_at from public.organisation_invitations where id = $1`,
      [inv.id],
    );
    expect(row.accepted_by).toBe(invitee.userId);
    expect(row.accepted_at).not.toBeNull();
    // Single use.
    expect(await errorOf(acceptAs(invitee, inv.token))).toMatch(/INVITATION_USED/);
    // Audited.
    const audit = await sql(
      `select action from public.audit_logs where organisation_id = $1 and action in ('invitation.created', 'invitation.accepted')`,
      [owner.orgId],
    );
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['invitation.created', 'invitation.accepted']));
  });

  it('refuse expired, revoked, unknown and malformed tokens', async () => {
    const invitee = await createUser();
    await confirm(invitee);

    const expired = await invite(owner, invitee.email, 'viewer', 900);
    await pool.query(
      `update public.organisation_invitations set expires_at = now() - interval '1 second' where id = $1`,
      [expired.id],
    );
    expect(await errorOf(acceptAs(invitee, expired.token))).toMatch(/INVITATION_EXPIRED/);

    const revoked = await invite(owner, invitee.email, 'viewer');
    await svc('revoke_invitation', [owner.orgId, owner.userId, revoked.id]);
    expect(await errorOf(acceptAs(invitee, revoked.token))).toMatch(/INVITATION_REVOKED/);

    expect(await errorOf(acceptAs(invitee, token()))).toMatch(/INVITATION_INVALID/);
    const c = await pool.connect();
    try {
      await c.query(`set role service_role`);
      expect(
        await errorOf(c.query(`select * from public.accept_invitation($1, 'not-a-hash')`, [invitee.userId])),
      ).toMatch(/INVITATION_INVALID/);
    } finally {
      await c.query('reset role');
      c.release();
    }
    const none = await sql(`select 1 from public.organisation_members where organisation_id = $1 and user_id = $2`, [
      owner.orgId,
      invitee.userId,
    ]);
    expect(none).toHaveLength(0);
  });

  it('a new invitation replaces earlier open ones for the same address', async () => {
    const invitee = await createUser();
    await confirm(invitee);
    const first = await invite(owner, invitee.email, 'viewer');
    const second = await invite(owner, invitee.email, 'editor');
    expect(await errorOf(acceptAs(invitee, first.token))).toMatch(/INVITATION_REVOKED/);
    expect((await acceptAs(invitee, second.token)).role).toBe('editor');
  });

  it('are refused for existing members', async () => {
    const member = await createUser();
    await confirm(member);
    await addMember(owner.orgId, member.userId, 'viewer');
    expect(
      await errorOf(
        svc('create_invitation', [owner.orgId, owner.userId, member.email, 'editor', hashOf(token()), 3600]),
      ),
    ).toMatch(/ALREADY_MEMBER/);
  });

  it('accepting does not reach other organisations (isolation)', async () => {
    const invitee = await createUser();
    await confirm(invitee);
    const inv = await invite(owner, invitee.email, 'viewer');
    await acceptAs(invitee, inv.token);
    const seen = await asUser(invitee.userId, (c) =>
      c.query(`select organisation_id from public.organisation_members where user_id = $1 order by organisation_id`, [
        invitee.userId,
      ]),
    );
    expect(seen.rows.map((r) => r.organisation_id).sort()).toEqual([invitee.orgId, owner.orgId].sort());
    const products = await asUser(invitee.userId, (c) =>
      c.query(`select 1 from public.products where organisation_id = $1`, [attacker.orgId]),
    );
    expect(products.rowCount).toBe(0);
  });

  it('cannot be called by customers', async () => {
    const inv = await invite(owner, victim.email, 'viewer');
    expect(
      await errorOf(
        asUser(victim.userId, (c) =>
          c.query(`select * from public.accept_invitation($1, $2)`, [victim.userId, hashOf(inv.token)]),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});
