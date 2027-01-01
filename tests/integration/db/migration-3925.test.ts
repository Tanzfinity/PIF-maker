/**
 * Migration 20261224003925 (explicit service_role reads) on the local database: its effect from every known starting
 * state, what it refuses, that nothing else changes, its guarded development rollback, and real reads through the Data
 * API. Every change runs in a transaction that is rolled back. A new project without automatic grants, and the Supabase
 * tool itself, are tested in tests/migration/clean-install-3925.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AFTER,
  CLOSED,
  EXPORTS,
  FIVE,
  LOCAL_BEFORE,
  MIGRATION,
  REST,
  ROLLBACK,
  SERVICE_RIGHTS,
  STAGING_BEFORE,
} from '@/tests/support/service-role-reads';
import { asAnon, asService, asUser, balance, buyPack, createUser, pool, sql, svc } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const API = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(API)) throw new Error('these tests need the local stack');

afterAll(async () => {
  await pool.end();
});

const ALLOW = `select set_config('pif.allow_pre_3925_rollback', 'development', true)`;
const ALL_FIVE = FIVE.map((t) => `public.${t}`).join(', ');
const TO_STAGING = `revoke select on ${ALL_FIVE} from service_role`;

/** A session of the owner (as the Supabase tool has), able to act as the local superuser for a test's own set-up. */
async function inTx(fn: (d: ReturnType<typeof bind>) => Promise<void>) {
  const local = new URL(process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres');
  local.username = 'supabase_admin';
  const c = new Client({ connectionString: local.toString() });
  await c.connect();
  try {
    await c.query('begin');
    await c.query('set local role postgres');
    await fn(bind(c));
  } finally {
    await c.query('rollback').catch(() => undefined);
    await c.end();
  }
}
function bind(c: Client) {
  const run = async (text: string) => void (await c.query(text));
  return {
    run,
    async superuser(text: string) {
      await run('set local role supabase_admin');
      await run(text);
      await run('set local role postgres');
    },
    /** The error message, or null; an error undoes the statement only. */
    async error(text: string) {
      await run('savepoint s');
      try {
        await run(text);
        await run('release savepoint s');
        return null;
      } catch (e) {
        await run('rollback to savepoint s');
        return (e as Error).message;
      }
    },
    rights: async () => (await c.query(SERVICE_RIGHTS)).rows,
    rest: async () => (await c.query(REST)).rows.map((r) => r.x as string),
    /** The five tables must exist for these two queries. */
    async complete() {
      const r = await c.query(
        `select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace
                                 and relname = any ($1)`,
        [FIVE],
      );
      return r.rows[0].n === FIVE.length;
    },
    /** The state before 3925 on the ordinary local stack. */
    async before() {
      await run(ALLOW);
      await run(ROLLBACK);
      await run(`select set_config('pif.allow_pre_3925_rollback', '', true)`);
    },
  };
}

describe('the state after migration 3925', () => {
  it('service_role holds SELECT on pif_exports and nothing else on the five tables, effective, direct or by column', async () => {
    expect(await sql(SERVICE_RIGHTS)).toEqual(AFTER);
    // Not through PUBLIC, and not through another role either.
    expect(
      await sql(`select c.relname from pg_class c cross join lateral aclexplode(c.relacl) a
                  where a.grantee = 0 and c.relnamespace = 'public'::regnamespace`),
    ).toEqual([]);
    expect(await sql(`select 1 from pg_auth_members where member = 'service_role'::regrole`)).toEqual([]);
  });

  it('customers keep exactly SELECT behind row-level security; anonymous visitors have nothing', async () => {
    const rows = await sql<{ t: string; r: string; direct: string | null; rls: boolean; policies: string }>(
      `select c.relname as t, r.r, c.relrowsecurity as rls,
              (select string_agg(a.privilege_type || a.is_grantable, ',') from aclexplode(c.relacl) a
                where a.grantee = r.r::regrole) as direct,
              (select string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polroles::regrole[]::text, ',')
                 from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c cross join (values ('anon'), ('authenticated')) r(r)
        where c.relnamespace = 'public'::regnamespace and c.relname = any ($1) order by 1, 2`,
      [FIVE],
    );
    expect(rows).toHaveLength(10);
    for (const r of rows) {
      expect(r.direct, `${r.r} ${r.t}`).toBe(r.r === 'anon' ? null : 'SELECTfalse');
      expect(r.rls).toBe(true);
      expect(r.policies).toMatch(/^\w+:r:\{authenticated\}$/);
    }
  });

  it('Data API: service_role reads pif_exports and is refused on the four closed tables', async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
    const get = (t: string) =>
      fetch(`${API}/rest/v1/${t}?limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const ok = await get(EXPORTS);
    expect(ok.status).toBe(200);
    expect(Array.isArray(await ok.json())).toBe(true);
    for (const t of CLOSED) {
      const r = await get(t);
      expect(r.status, t).toBe(403);
      expect(await r.json()).toMatchObject({ code: '42501', message: `permission denied for table ${t}` });
    }
  });

  it('service_role cannot write any of the five, nor add a trigger to them', async () => {
    for (const t of FIVE) {
      for (const s of [
        `insert into public.${t} default values`,
        `update public.${t} set created_at = now()`,
        `delete from public.${t}`,
        `truncate public.${t}`,
        `create trigger x before insert on public.${t} for each row execute function app.set_updated_at()`,
      ]) {
        const e = await asService((c) => c.query(s)).then(
          () => null,
          (x) => x as { code: string },
        );
        expect(e?.code, s).toBe('42501');
      }
    }
  });

  it('the server functions that use the closed tables still work, and run with the rights of their owner', async () => {
    // No function that service_role may call reads one of the tables with service_role's own rights.
    const users = await sql<{ f: string; definer: boolean; callable: boolean; owner: string }>(
      `select p.oid::regprocedure::text as f, p.prosecdef as definer, p.proowner::regrole::text as owner,
              has_function_privilege('service_role', p.oid, 'EXECUTE') as callable
         from pg_proc p where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) and p.prosrc ~ $1`,
      [`\\m(${FIVE.join('|')})\\M`],
    );
    expect(users.length).toBeGreaterThan(15);
    expect(users.filter((u) => u.callable && !(u.definer && u.owner === 'postgres'))).toEqual([]);

    const u = await createUser();
    // credit_grants
    await buyPack(u.orgId, 'credits_5', 645);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 5 });
    expect(await sql(`select 1 from public.credit_grants where organisation_id = $1`, [u.orgId])).toHaveLength(1);
    // checkout_sessions
    const session = `cs_test_${randomUUID().replaceAll('-', '')}`;
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    await svc('record_checkout_session', [u.orgId, u.userId, session, 'payment', 'credits_1', false, soon]);
    const own = `select 1 from public.checkout_sessions where stripe_checkout_session_id = '${session}'`;
    expect(await sql(own)).toHaveLength(1);
    expect((await asUser(u.userId, (c) => c.query(own))).rows).toHaveLength(1);
    const other = await createUser();
    expect((await asUser(other.userId, (c) => c.query(own))).rows).toHaveLength(0);
    await expect(asAnon((c) => c.query(own))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('applying migration 3925', () => {
  const starts: [string, string, typeof AFTER][] = [
    ['the ordinary local state', '', LOCAL_BEFORE],
    ['a project without automatic grants', TO_STAGING, STAGING_BEFORE],
  ];
  it.each(starts)('from %s: the same result, and nothing else changes', async (_, prepare, start) => {
    await inTx(async (d) => {
      await d.before();
      if (prepare) await d.run(prepare);
      expect(await d.rights()).toEqual(start);
      const rest = await d.rest();
      expect(rest.length).toBeGreaterThan(500);
      expect(await d.error(MIGRATION)).toBeNull();
      expect(await d.rights()).toEqual(AFTER);
      expect(await d.rest()).toEqual(rest);
    });
  });

  it('twice changes nothing, and leftover rights of service_role are removed', async () => {
    await inTx(async (d) => {
      const rest = await d.rest();
      expect(await d.error(MIGRATION)).toBeNull();
      expect(await d.rights()).toEqual(AFTER);
      await d.run(`grant all on ${ALL_FIVE} to service_role with grant option`);
      await d.run(`grant select (id), update (id) on public.credit_grants to service_role`);
      expect(await d.error(MIGRATION)).toBeNull();
      expect(await d.rights()).toEqual(AFTER);
      expect(await d.rest()).toEqual(rest);
    });
  });

  const refused: [string, string, RegExp][] = [
    ['3890 missing', `alter table app.m3890_service_role_grants rename to x`, /PRECONDITION: migrations 3890 and 3920/],
    ['3920 missing', `alter table app.job_recovery_failures rename to x`, /PRECONDITION: migrations 3890 and 3920/],
    [
      'a table missing',
      `alter table public.credit_grants rename to x`,
      /PRECONDITION: table public\.credit_grants does/,
    ],
    ['another owner', `alter table public.credit_grants owner to supabase_admin`, /PRECONDITION: .*not owned by/],
    ['no RLS', `alter table public.pif_exports disable row level security`, /PRECONDITION: .*no row-level security/],
    ['a PUBLIC read', `grant select on public.credit_grants to public`, /POSTCONDITION: unexpected effective SELECT/],
    ['a PUBLIC column read', `grant select (id) on public.credit_grants to public`, /unexpected column SELECT/],
    ['an inherited read', `grant pg_read_all_data to service_role`, /POSTCONDITION: unexpected effective SELECT/],
    ['any membership', `grant dashboard_user to service_role`, /POSTCONDITION: service_role is a member/],
    ['anon with a right', `grant references on public.pif_exports to anon`, /POSTCONDITION: anon holds REFERENCES/],
    ['a customer write', `grant insert on public.pif_exports to authenticated`, /effective INSERT for authenticated/],
    [
      'no customer read',
      `revoke select on public.pif_exports from authenticated`,
      /effective SELECT for authenticated/,
    ],
  ];
  it.each(refused)('is refused with %s, and leaves everything as it was', async (_, wrong, message) => {
    await inTx(async (d) => {
      await d.before();
      await d.superuser(wrong);
      const rest = (await d.complete()) ? await d.rest() : null;
      expect(await d.error(MIGRATION)).toMatch(message);
      if (rest) {
        expect(await d.rest()).toEqual(rest);
        expect((await d.rights()).map((r) => r.direct)).toEqual(LOCAL_BEFORE.map((r) => r.direct));
      }
    });
  });

  // A faulty copy of the migration: its own last check must stop each change outside the approved scope.
  const outside = [
    `revoke select on public.products from service_role`,
    `grant select on public.platform_admin_changes to service_role`,
    `grant select (id) on public.products to anon`,
    `alter table public.products disable row level security`,
    `drop policy pif_exports_select on public.pif_exports`,
    `alter default privileges for role postgres in schema public grant select on tables to anon`,
    `grant usage on all sequences in schema public to anon`,
  ];
  it.each(outside)('a change outside the scope makes the whole migration fail: %s', async (extra) => {
    await inTx(async (d) => {
      await d.before();
      if (/sequences/.test(extra)) await d.run('create sequence public.m3925_probe');
      const rest = await d.rest();
      const grant = `grant select on public.pif_exports to service_role;`;
      expect(MIGRATION.split(grant)).toHaveLength(2);
      const faulty = MIGRATION.replace(grant, `${grant}\n  ${extra};`);
      expect(await d.error(faulty)).toMatch(/M3925_POSTCONDITION: something outside the approved scope changed/);
      expect(await d.rights()).toEqual(LOCAL_BEFORE);
      expect(await d.rest()).toEqual(rest);
    });
  });
});

describe('the development rollback of migration 3925', () => {
  it('is refused without the setting, or with another value, and changes nothing', async () => {
    await inTx(async (d) => {
      const rest = await d.rest();
      expect(await d.error(ROLLBACK)).toMatch(/M3925_ROLLBACK_REFUSED/);
      for (const v of ['', 'true', 'production', 'staging']) {
        await d.run(`select set_config('pif.allow_pre_3925_rollback', '${v}', true)`);
        expect(await d.error(ROLLBACK), v).toMatch(/M3925_ROLLBACK_REFUSED/);
      }
      expect(await d.rights()).toEqual(AFTER);
      expect(await d.rest()).toEqual(rest);
    });
  });

  it('restores the four rights on the five tables and nothing else; the migration can be applied again', async () => {
    await inTx(async (d) => {
      const rest = await d.rest();
      await d.run(ALLOW);
      expect(await d.error(ROLLBACK)).toBeNull();
      expect(await d.rights()).toEqual(LOCAL_BEFORE);
      expect(await d.rest()).toEqual(rest);
      expect(await d.error(ROLLBACK)).toMatch(/M3925_ROLLBACK: the state of migration 20261224003925 was not found/);
      expect(await d.error(MIGRATION)).toBeNull();
      expect(await d.rights()).toEqual(AFTER);
      expect(await d.rest()).toEqual(rest);
    });
  });

  const unexpected = [
    TO_STAGING.replace('revoke select', 'revoke all'),
    `grant references on ${ALL_FIVE} to service_role`,
    `grant select on public.credit_grants to service_role`,
    `grant select on public.pif_exports to service_role with grant option`,
    `grant select (id) on public.credit_grants to service_role`,
    `grant select on public.credit_grants to public`,
    `grant pg_read_all_data to service_role`,
    `alter table public.credit_grants rename to x`,
  ];
  it.each(unexpected)('is refused from an unexpected state: %s', async (wrong) => {
    await inTx(async (d) => {
      await d.superuser(wrong);
      await d.run(ALLOW);
      const rights = (await d.complete()) ? await d.rights() : null;
      expect(await d.error(ROLLBACK)).toMatch(/M3925_ROLLBACK: /);
      if (rights) expect(await d.rights()).toEqual(rights);
    });
  });

  it('a partial or excessive result is refused, and undone', async () => {
    const grant = 'grant select, references, trigger, maintain on';
    expect(ROLLBACK.split(grant)).toHaveLength(2);
    for (const wrong of [
      'grant select, references, trigger on',
      'grant select, insert, references, trigger, maintain on',
    ])
      await inTx(async (d) => {
        await d.run(ALLOW);
        expect(await d.error(ROLLBACK.replace(grant, wrong))).toMatch(/M3925_ROLLBACK_POSTCONDITION/);
        expect(await d.rights()).toEqual(AFTER);
      });
  });
});
