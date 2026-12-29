/**
 * WP3, migration 3930, revision 6: the new functions beside the former ones (approved specification, sections 19.5 and
 * 20.7). Same answers (T-120 to T-123, T-126, T-127, T-130, T-132, T-133), kept and suitable plans (T-128, T-129,
 * T-136, T-137), no shortcut (T-135), the same end-of-transaction checks (T-160 to T-163), and exactly ten changed
 * functions (T-164, T-173, T-175). The former migration comes from the reference copy, whose checksum is verified
 * first. Options A and B beside the frozen 3930: exactly five (T-251, T-252) and the rollback (T-254). Throwaway local databases with synthetic data; no time is measured.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scene } from '@/tests/support/charging';
import {
  ALLOW,
  apply,
  connect,
  connected,
  definition,
  frozenMigration,
  query,
  referenceMigration,
  rollBack,
  suite,
  throwaway,
  url,
  type Tools,
} from '@/tests/support/databases';
import { FROZEN } from '@/tests/support/reference-3930';

const own = throwaway('o');
const DOCUMENTS = readFileSync('supabase/migrations/20261215001100_documents_lifecycle.sql', 'utf8');
/** The present 3930 and the reference 3930, without data. */
let base: string;
let former: string;
/** The present one with both former read functions beside the new ones. */
let both: string;

beforeAll(async () => {
  base = await own.base();
  former = await own.copy(base, 'former');
  for (const r of [rollBack(former), apply(former, referenceMigration())]) if (r.code !== 0) throw new Error(r.output);
  both = await own.copy(base, 'both');
  for (const [text, name] of [
    [DOCUMENTS, 'app.current_cpsr'],
    [referenceMigration(), 'app.next_credit_source'],
  ]) {
    const d = definition(text, name);
    await query(both, d.replace(`function ${name}(`, `function ${name}_former(`));
    const [{ stored }] = await query<{ stored: string }>(
      both,
      `select prosrc as stored from pg_proc where oid::regproc::text = '${name}_former'`,
    );
    expect(d.split('$$')[1]).toBe(stored);
  }
}, 120_000);
afterAll(() => own.drop());

/** The first call on a new connection, and later calls on one that is used again. */
async function onBoth<T>(db: string, ask: (c: Client) => Promise<T>, used: Client): Promise<T[]> {
  const fresh = new Client({ connectionString: url(db) });
  await fresh.connect();
  try {
    return [await ask(fresh), await ask(used)];
  } finally {
    await fresh.end();
  }
}

describe('app.current_cpsr: the former and the new function', { timeout: 120_000 }, () => {
  const SAME = `select to_jsonb(n) as n, to_jsonb(f) as f, n is null as n_empty, n is not distinct from f as same,
                       n::text is not distinct from f::text as same_text
                  from (select app.current_cpsr($1) as n, app.current_cpsr_former($1) as f) x`;
  type Doc = { id: string; at?: string; status?: string; kind?: string; deletion?: boolean; replaces?: string };
  const [A, B, C] = ['a', 'b', 'c'].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000001`);
  const states: [string, Doc[], string | null][] = [
    ['no document', [], null],
    ['one', [{ id: A }], A],
    ['several: the newest', [{ id: A }, { id: B, at: '2027-02-01' }, { id: C, at: '2027-01-15' }], B],
    ['equal upload dates: the smaller id', [{ id: B }, { id: A }, { id: C }], A],
    ['withheld', [{ id: A }, { id: B, at: '2027-02-01', status: 'integrity_failed' }], A],
    ['only withheld', [{ id: A, status: 'integrity_failed' }], null],
    ['rejected', [{ id: A, status: 'rejected' }], null],
    ['deletion requested', [{ id: A }, { id: B, at: '2027-02-01', deletion: true }], A],
    ['replaced', [{ id: A }, { id: B, at: '2026-01-01', replaces: A }], B],
    ['replacement not available', [{ id: A }, { id: B, at: '2027-02-01', status: 'quarantined', replaces: A }], A],
    ['deletion of the replacement requested', [{ id: A }, { id: B, at: '2027-02-01', deletion: true, replaces: A }], A],
    ['a newer document of another kind', [{ id: A }, { id: B, at: '2027-02-01', kind: 'stability' }], A],
    ['replaced twice', [{ id: A }, { id: B, replaces: A }, { id: C, replaces: B }], C],
  ];

  it('T-120, T-122 the same row in every state, on a new and on a used connection, for two PIFs in turn', async () => {
    const db = await own.copy(both);
    const used = new Client({ connectionString: url(db) });
    await used.connect();
    const t = await connect(db);
    try {
      const other = await t.s.scene(0); // another organisation, with its own CPSR
      const theirs = await t.h.currentCpsrId(other.rec);
      for (let i = 0; i < 12; i++) await used.query(SAME, [other.rec]);
      const suffix = (id: string, n: number) => id.replace('0001', String(n).padStart(4, '0')).replace(/1$/, '1');
      for (const [n, [name, docs, expected]] of states.entries()) {
        const { recordId } = await t.h.createPifRecord(other.u.orgId, 'GB');
        const u = await t.h.createUser('CPSR (fictional)');
        const mine = (await t.h.createPifRecord(u.orgId, 'GB')).recordId;
        expect(recordId).not.toBe(mine);
        const id = (x: string) => suffix(x, n + 100);
        await t.s.owner(async (c) => {
          await c.query('set local session_replication_role = replica'); // states that a customer reaches in many steps
          for (const d of docs)
            await c.query(
              `insert into public.pif_documents (id, organisation_id, pif_record_id, kind, storage_bucket, storage_path,
                 original_filename, mime_type, size_bytes, sha256, status, uploaded_at, supersedes_id,
                 deletion_requested_at, deletion_reason)
               values ($1, $2, $3, $4, 'documents', $5, 'x.pdf', 'application/pdf', 1, $6, $7, $8, $9, $10, $11)`,
              [
                id(d.id),
                u.orgId,
                mine,
                d.kind ?? 'cpsr',
                randomUUID(),
                t.h.hash('x'),
                d.status ?? 'available',
                d.at ?? '2027-01-01',
                d.replaces ? id(d.replaces) : null,
                d.deletion ? '2027-03-01' : null,
                d.deletion ? 'test' : null,
              ],
            );
        });
        for (const r of await onBoth(db, async (c) => (await c.query(SAME, [mine])).rows[0], used)) {
          expect(r, name).toMatchObject({ same: true, same_text: true, n_empty: expected === null });
          expect(r.n?.id ?? null, name).toBe(expected && id(expected));
          expect(r.n, name).toEqual(r.f);
        }
        expect((await used.query(SAME, [other.rec])).rows[0]).toMatchObject({ same: true, n: { id: theirs } });
        // No row at all, and not a row of empty fields.
        const alone = await used.query(`select app.current_cpsr($1) is not distinct from null as empty`, [mine]);
        expect(alone.rows[0].empty, name).toBe(expected === null);
      }
    } finally {
      await used.end();
      await t.h.pool.end();
    }
  });

  it('T-123, T-126 a kept plan always reads the present rows', async () => {
    const t = await connect(await own.copy(both));
    const c = await t.h.pool.connect();
    try {
      const s = await t.s.scene(0);
      const first = await t.h.currentCpsrId(s.rec);
      const now = async () => {
        const { n, same, same_text } = (await c.query(SAME, [s.rec])).rows[0];
        expect({ same, same_text }).toEqual({ same: true, same_text: true });
        return n?.id ?? null;
      };
      for (let i = 0; i < 12; i++) expect(await now()).toBe(first);
      const replace = async (old: string | null, q: Pick<PoolClient, 'query'> = t.h.pool) =>
        (
          await q.query(
            `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
               original_filename, mime_type, size_bytes, sha256, status, supersedes_id)
             values ($1, $2, 'cpsr', 'documents', $3, 'x.pdf', 'application/pdf', 1, $4, 'available', $5) returning id`,
            [s.u.orgId, s.rec, randomUUID(), t.h.hash('x'), old],
          )
        ).rows[0].id as string;
      const second = await replace(first);
      expect(await now()).toBe(second);
      await t.h.sql(`update public.pif_documents set status = 'integrity_failed' where id = $1`, [second]);
      expect(await now()).toBe(first); // the replacement is not available, so the first one counts again
      await t.h.sql(
        `update public.pif_documents set deletion_requested_at = now(), deletion_reason = 'test' where id = $1`,
        [first],
      );
      expect(await now()).toBeNull();
      // Inside one transaction: the trigger on documents calls the function after each change.
      await c.query('begin');
      const third = await replace(null, c);
      expect(await now()).toBe(third);
      const status = `select cpsr_status from public.pif_records where id = $1`;
      expect((await c.query(status, [s.rec])).rows[0].cpsr_status).toBe('uploaded_pending_declaration');
      await c.query(`update public.pif_documents set status = 'integrity_failed' where id = $1`, [third]);
      expect(await now()).toBeNull();
      expect((await c.query(status, [s.rec])).rows[0].cpsr_status).toBe('missing');
      await c.query('rollback');
      // T-126: new statistics and a table change between two calls.
      const last = await replace(null);
      await t.h.sql('analyze public.pif_documents');
      expect(await now()).toBe(last);
      await t.h.sql('alter table public.pif_documents add column wp3_test integer');
      expect(await now()).toBe(last);
      await t.h.sql('alter table public.pif_documents drop column wp3_test');
      expect(await now()).toBe(last);
    } finally {
      c.release();
      await t.h.pool.end();
    }
  });

  it('T-121 its four callers behave the same, with and without a current CPSR', async () => {
    const run = (db: string) =>
      connected(db, async ({ h, s }) => {
        const out: Record<string, unknown> = {};
        for (const present of [true, false]) {
          const x = await s.scene(1);
          const id = await h.currentCpsrId(x.rec);
          const { token } = await h.preview(x.u, x.rec, 'c', 'm');
          if (!present) await h.sql(`update public.pif_documents set status = 'integrity_failed' where id = $1`, [id]);
          const state = async () =>
            h.one(
              `select r.cpsr_status, r.documentation_status, d.cpsr_signed_declaration as declared
                 from public.pif_records r, public.pif_documents d where r.id = $1 and d.id = $2`,
              [x.rec, id],
            );
          await h.sql(`select app.refresh_cpsr_status($1)`, [x.rec]);
          const refreshed = await state();
          const upload = await h.errorOf(
            h
              .svc('create_upload_intent', [
                x.u.orgId,
                x.u.userId,
                x.rec,
                'cpsr',
                'CPSR.pdf',
                'application/pdf',
                10,
                'customer',
                null,
                null,
                null,
                1e9,
                1e9,
              ])
              .then(() => Promise.reject(new Error('accepted'))),
          );
          // Without the CPSR status of the PIF, so that the function itself decides.
          await h.sql(`alter table public.pif_records disable trigger user`);
          await h.sql(
            `update public.pif_records set cpsr_status = 'uploaded_declared_signed', documentation_status = 'documentation_supplied'
              where id = $1`,
            [x.rec],
          );
          await h.sql(`alter table public.pif_records enable trigger user`);
          await h.markSupplied(x.u.orgId, x.rec);
          const eligible = await h.one(
            `select app.generation_ineligibility(r, '{}', array[$2::uuid]) as why from public.pif_records r where r.id = $1`,
            [x.rec, id],
          );
          await h.sql(
            `update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete' where id = $1`,
            [x.rec],
          );
          out[String(present)] = { refreshed, upload, eligible, reset: await state(), token: token.length };
        }
        return out;
      });
    const [n, f] = [await run(await own.copy(base)), await run(await own.copy(former))];
    expect(n).toEqual(f);
    expect(n).toMatchObject({
      true: {
        refreshed: { cpsr_status: 'uploaded_declared_signed' },
        upload: expect.stringMatching(/^USE_REPLACE/),
        reset: { declared: false },
      },
      false: { refreshed: { cpsr_status: 'missing' }, upload: 'accepted', reset: { declared: true } },
    });
    expect(n).not.toMatchObject({ true: { eligible: { why: 'cpsr_not_included' } } });
    expect(n).toMatchObject({ false: { eligible: { why: 'cpsr_not_included' } } });
  });
});

/** Credits of one organisation, written directly: monthly periods, a signup grant and purchased credits. */
async function credits(
  c: Pick<PoolClient, 'query'>,
  org: string,
  x: { monthly?: number[][]; signup?: number[] | null; purchased?: number; sameTime?: boolean },
) {
  const at = (h: number) => new Date(Date.UTC(2027, 5, 1) + h * 3600_000).toISOString();
  for (const [free, held, restricted, from, to] of x.monthly ?? [])
    await c.query(
      `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start,
         period_end, expires_at, granted, held, restricted, created_at)
       values ($1, gen_random_uuid(), 0, $2, $3, $3, $4::int + $5::int + $6::int, $5, $6, $7)`,
      [org, at(from), at(to), free, held, restricted, x.sameTime ? at(-9000) : at(from)],
    );
  if (x.signup) {
    const [held, to] = x.signup;
    await c.query(
      `insert into public.signup_credit_grants (organisation_id, creator_user_id, granted, held, expires_at, granted_at)
       select $1, gen_random_uuid(), 3, $2, x, timezone('UTC', timezone('UTC', x) - interval '12 months')
         from (select $3::timestamptz) t(x)`,
      [org, held, at(to)],
    );
  }
  await c.query(`insert into public.credit_balances (organisation_id, purchased_available) values ($1, $2)`, [
    org,
    x.purchased ?? 0,
  ]);
}

describe('app.next_credit_source: the former and the new function', { timeout: 120_000 }, () => {
  it('T-130, T-133 the same kind of credit in 1,500 mixtures, on a new and on a used connection', async () => {
    const db = await own.copy(both, 'sources');
    await connected(db, async ({ h, s }) => {
      await h.setClock('2027-06-01T00:00:00Z');
      let seed = 3930;
      const pick = <T>(xs: readonly T[]) => xs[(seed = (seed * 48271) % 2147483647) % xs.length];
      const orgs: string[] = [];
      await s.owner(async (c) => {
        await c.query('set local session_replication_role = replica'); // the check constraints stay on
        for (let i = 0; i < 1_500; i++) {
          const org = randomUUID();
          orgs.push(org);
          await credits(c, org, {
            // [free, held, restricted by a dispute, from, to]; also ended, future, ending at the same moment,
            // and beginning or ending exactly now.
            monthly: Array.from({ length: pick([0, 0, 1, 1, 2, 3]) }, () => [
              pick([0, 0, 1, 5]),
              pick([0, 1]),
              pick([0, 0, 2]),
              pick([-700, -700, -10, 0, 5]),
              pick([-5, 0, 6, 24, 24, 700]),
            ]).map((m) => (m[4] <= m[3] ? [...m.slice(0, 4), m[3] + 700] : m)),
            signup: pick([null, null, [0, 24], [1, 700], [3, 700], [0, -5], [0, 0]]),
            purchased: pick([0, 0, 1, 7]),
            sameTime: pick([true, false]),
          });
        }
      });
      const ONE = `select app.next_credit_source($1)::text as n, app.next_credit_source_former($1)::text as f`;
      const used = new Client({ connectionString: url(db) });
      await used.connect();
      const seen: Record<string, number> = {};
      try {
        for (const org of orgs) {
          // Organisation after organisation on one connection: an answer of the one before would be found here.
          const { n, f } = (await used.query(ONE, [org])).rows[0];
          expect(n, org).toBe(f);
          seen[String(n)] = (seen[String(n)] ?? 0) + 1;
        }
        for (const org of orgs.slice(0, 60))
          for (const r of await onBoth(db, async (c) => (await c.query(ONE, [org])).rows[0], used))
            expect(r.n).toBe(r.f);
      } finally {
        await used.end();
      }
      expect(Object.keys(seen).sort()).toEqual(['null', 'purchased', 'signup', 'subscription']);
      for (const n of Object.values(seen)) expect(n).toBeGreaterThan(100);
    });
  });

  it('T-132 a credit that is granted, used, refunded or expires is seen at once', async () => {
    await connected(await own.copy(both), async ({ h, s }) => {
      await h.setClock('2027-06-10T00:00:00Z');
      const x = await s.scene(0);
      const c = await h.pool.connect();
      const next = async () => {
        const { n, f } = (
          await c.query(`select app.next_credit_source($1)::text as n, app.next_credit_source_former($1)::text as f`, [
            x.u.orgId,
          ])
        ).rows[0];
        expect(n).toBe(f);
        return n;
      };
      try {
        for (let i = 0; i < 12; i++) expect(await next()).toBeNull();
        await h.buyPack(x.u.orgId, 'credits_1', 129);
        expect(await next()).toBe('purchased');
        const a = await s.ask(x, 'c', 'm');
        expect(await next()).toBeNull();
        await h.runGeneration(a.generation_job_id, 'fatal');
        expect(await next()).toBe('purchased');
        const { id } = await h.one<{ id: string }>(`select id from public.payments where organisation_id = $1`, [
          x.u.orgId,
        ]);
        await h.svc('refund_purchase', [id, 1, 129, 'full refund', `t:${randomUUID()}`]);
        expect(await next()).toBeNull();
        await h.buyPack(x.u.orgId, 'credits_1', 129);
        await h.subscribe(x.u.orgId, 'plan_monthly', '2027-06-01T00:00:00Z');
        expect(await next()).toBe('subscription');
        await h.setClock('2027-07-01T00:00:01Z');
        expect(await next()).toBe('purchased');
      } finally {
        c.release();
      }
    });
  });

  it('T-135 there is no shortcut: the preview always names what the function answers', async () => {
    await connected(await own.copy(base), async ({ h, s }) => {
      const people = [await s.scene(1), await s.scene(0), await s.scene(0)];
      await h.subscribe(people[1].u.orgId, 'plan_monthly', new Date(Date.now() - 86_400_000).toISOString());
      const named = async () => {
        const out = [];
        for (const x of people) out.push(await h.preview(x.u, x.rec, 'c', 'm'));
        return out;
      };
      expect((await named()).map((p) => p.credit_source)).toEqual(['purchased', 'subscription', null]);
      await h.sql(`create or replace function app.next_credit_source(p_org uuid) returns public.credit_source
        language sql stable security definer set search_path = '' as $$ select 'signup'::public.credit_source $$`);
      const wrong = await named();
      expect(wrong.map((p) => p.credit_source)).toEqual(['signup', 'signup', 'signup']);
      const codes = [];
      for (const [i, x] of people.entries())
        codes.push((await h.errorOf(s.ask(x, 'c', 'm', { token: wrong[i].token as string }))).split(':')[0]);
      expect(codes).toEqual(['CREDIT_SOURCE_CHANGED', 'CREDIT_SOURCE_CHANGED', 'INSUFFICIENT_CREDITS']);
      for (const x of people) expect(await s.created(x.u.orgId)).toMatchObject({ versions: 0, reservations: 0 });
    });
  });
});

describe('kept plans, among many other rows', { timeout: 180_000 }, () => {
  const TABLES = ['pif_documents', 'subscription_allowances', 'signup_credit_grants', 'credit_balances'];
  let db: string;
  const [few, many] = [randomUUID(), randomUUID()]; // used as PIF and as organisation
  const [monthly, signup, purchased, none] = [few, randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    db = await own.copy(both, 'plans');
    await query(
      db,
      `create extension pg_stat_statements schema extensions;
       ${TABLES.map((t) => `alter table public.${t} set (autovacuum_enabled = false);`).join('\n')}`,
      'supabase_admin',
    );
    const period = (org: string, i: string, from: string) =>
      `select ${org}, gen_random_uuid(), 0, ${from}, ${from} + interval '1 month', ${from} + interval '1 month', 5, now() from ${i}`;
    const columns = `(organisation_id, subscription_id, period_index, period_start, period_end, expires_at, granted, created_at)`;
    await query(
      db,
      `set session_replication_role = replica; -- rows of PIFs and organisations that do not exist; all checks stay on
       create temp table other as select gen_random_uuid() as id from generate_series(1, 2500);
       create temp table docs as select id as rec, n from other, generate_series(1, 8) n
         union all select '${few}', 1 union all select '${many}', n from generate_series(1, 500) n;
       insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename,
           mime_type, size_bytes, sha256, status, uploaded_at)
         select gen_random_uuid(), rec, case when n % 3 = 1 then 'cpsr' else 'other' end::public.document_kind, 'documents',
                gen_random_uuid(), 'x.pdf', 'application/pdf', 1, repeat('0', 64),
                case when n % 7 = 0 then 'integrity_failed' else 'available' end::public.document_status,
                now() - n * interval '1 minute' from docs;
       insert into public.subscription_allowances ${columns}
         ${period('id', 'other, generate_series(1, 8) n', `now() - n * interval '1 month' + interval '1 day'`)};
       insert into public.subscription_allowances ${columns}
         ${period(`'${many}'::uuid`, 'generate_series(1, 301) n', `now() - n * interval '1 month' + interval '1 day'`)};
       insert into public.subscription_allowances ${columns}
         ${period(`'${few}'::uuid`, 'generate_series(1, 1)', `now() - interval '1 day'`)};
       create temp table org as select id from other union all select unnest(array['${few}', '${many}', '${signup}',
         '${purchased}', '${none}']::uuid[]);
       insert into public.signup_credit_grants (organisation_id, creator_user_id, granted, expires_at, granted_at)
         select id, gen_random_uuid(), 3, x, timezone('UTC', timezone('UTC', x) - interval '12 months')
           from org, (select date_trunc('day', now()) + interval '100 days') t(x) where id not in ('${purchased}', '${none}');
       insert into public.credit_balances (organisation_id, purchased_available)
         select id, case when id = '${none}' then 0 else 2 end from org;
       analyze ${TABLES.map((t) => `public.${t}`).join(', ')};`,
      'supabase_admin',
    );
    const [size] = await query(
      db,
      `select (select count(*) from public.pif_documents)::int as documents, (select count(distinct pif_record_id) from
         public.pif_documents)::int as pifs, (select count(*) from public.subscription_allowances)::int as allowances,
         (select count(distinct organisation_id) from public.subscription_allowances)::int as organisations`,
    );
    expect(size).toEqual({ documents: 20_501, pifs: 2_502, allowances: 20_302, organisations: 2_502 });
  }, 60_000);

  /** A new connection of its own whose function calls are counted, or whose plans are recorded. */
  async function session<T>(fn: (c: Client) => Promise<T>) {
    const c = new Client({ connectionString: url(db, 'supabase_admin') });
    await c.connect();
    try {
      await c.query(`set pg_stat_statements.track = 'all'; set pg_stat_statements.track_planning = on;`);
      return await fn(c);
    } finally {
      await c.end();
    }
  }
  /** How often PostgreSQL planned and ran the query inside the function since the last reset. */
  const counts = async (c: Client, inside: string) => {
    const { rows } = await c.query(
      `select plans::int, calls::int from extensions.pg_stat_statements where not toplevel and query ilike $1
         and dbid = (select oid from pg_database where datname = current_database())`,
      [`%${inside}%`],
    );
    expect(rows).toHaveLength(1);
    return rows[0] as { plans: number; calls: number };
  };
  const reset = (c: Client) => c.query('select extensions.pg_stat_statements_reset()');
  const call = async (c: Client, f: string, arg: string) =>
    (await c.query(`select ${f}($1)::text as v`, [arg])).rows[0].v as string | null;

  describe.each([
    ['T-128', 'app.current_cpsr', 'supersedes_id', [few, many, none], few] as const,
    ['T-136', 'app.next_credit_source', 'signup_credit_grants', [monthly, signup, purchased, none], monthly] as const,
  ])('%s %s', (_id, f, inside, args, main) => {
    it('planning stops after the selection period, and the answer stays that of the former function', async () => {
      const report: Record<string, unknown> = {};
      for (const arg of args)
        await session(async (c) => {
          const expected = await call(c, `${f}_former`, arg);
          await reset(c);
          for (let i = 0; i < 20; i++) expect(await call(c, f, arg)).toBe(expected);
          const first = await counts(c, inside);
          for (let i = 0; i < 20; i++) expect(await call(c, f, arg)).toBe(expected);
          const second = await counts(c, inside);
          report[arg === main ? 'main' : `other ${Object.keys(report).length}`] = { first, second };
          expect(first.calls).toBe(20);
          expect(first.plans).toBeLessThanOrEqual(10);
          expect(second).toEqual({ plans: first.plans, calls: 40 });
        });
      // Control: the former SQL function is planned on every call. Without this, the count proves nothing.
      await session(async (c) => {
        await reset(c);
        for (let i = 0; i < 20; i++) await call(c, `${f}_former`, main);
        const first = await counts(c, inside);
        for (let i = 0; i < 20; i++) await call(c, `${f}_former`, main);
        const second = await counts(c, inside);
        report.former = { first, second };
        expect(second.plans - first.plans).toBe(20);
      });
      // A second new connection plans again.
      await session(async (c) => {
        await reset(c);
        await call(c, f, main);
        expect((await counts(c, inside)).plans).toBe(1);
      });
      console.log(`${f}: ${JSON.stringify(report)}`);
    });

    it('new data is seen at once without planning again', async () => {
      await session(async (c) => {
        await reset(c);
        for (let i = 0; i < 20; i++) await call(c, f, main);
        const { plans } = await counts(c, inside);
        const before = await call(c, f, main);
        // From another connection: the setting that switches the triggers off also clears the plans of its own one.
        const change = (text: string) => query(db, `set session_replication_role = replica; ${text}`, 'supabase_admin');
        const [there, back] =
          f === 'app.current_cpsr'
            ? ['integrity_failed', 'available'].map(
                (x) => `update public.pif_documents set status = '${x}' where pif_record_id = '${main}'`,
              )
            : ['granted', '0'].map(
                (x) => `update public.subscription_allowances set consumed = ${x} where organisation_id = '${main}'`,
              );
        await change(there);
        const after = await call(c, f, main);
        await change(back);
        const again = await call(c, f, main);
        expect(await counts(c, inside)).toEqual({ plans, calls: 23 });
        expect(before).not.toBeNull();
        expect(after).toBe(f === 'app.current_cpsr' ? null : 'signup');
        expect(again).toBe(before);
      });
    });
  });

  type Node = {
    'Node Type': string;
    'Relation Name'?: string;
    'Index Name'?: string;
    'Index Cond'?: string;
    Plans?: Node[];
  };
  const flat = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(flat)];
  /** The plan that was really used for `arg`, after the connection kept its plan with `warm`. */
  const used = (f: string, inside: string, warm: string, arg: string) =>
    session(async (c) => {
      await reset(c);
      for (let i = 0; i < 20; i++) await call(c, f, warm);
      const { plans } = await counts(c, inside);
      const notices: string[] = [];
      c.on('notice', (n) => notices.push(n.message ?? ''));
      await c.query(`set client_min_messages = log; set auto_explain.log_min_duration = 0;
        set auto_explain.log_nested_statements = on; set auto_explain.log_format = 'json';`);
      const answer = await call(c, f, arg);
      await c.query(`reset client_min_messages; set auto_explain.log_min_duration = -1;`);
      expect((await counts(c, inside)).plans, 'the kept plan was used').toBe(plans);
      expect(answer).toBe(await call(c, `${f}_former`, arg));
      const found = notices
        .filter((n) => n.includes(inside) && n.includes('"Plan"'))
        .map((n) => JSON.parse(n.slice(n.indexOf('{'))) as { Plan: Node });
      expect(found).toHaveLength(1);
      const nodes = flat(found[0].Plan).filter((n) => n['Relation Name'] ?? n['Index Name']);
      console.log(
        `${f}: ${nodes.map((n) => `${n['Node Type']} ${n['Index Name'] ?? n['Relation Name']} ${n['Index Cond'] ?? ''}`).join('; ')}`,
      );
      return nodes;
    });

  it('T-129 the kept CPSR plan of a PIF with one document suits one with 500: through the PIF index', async () => {
    const nodes = await used('app.current_cpsr', 'supersedes_id', few, many);
    expect(nodes.map((n) => n['Node Type'])).not.toContain('Seq Scan');
    const found = nodes.filter((n) => n['Index Name'] === 'pif_documents_record_idx');
    expect(found).toHaveLength(1);
    expect(found[0]['Index Cond']).toMatch(/pif_record_id = \$1/); // a general plan, not one for a single PIF
  });

  it('T-137 the kept credit plan of one allowance suits 301: always through an index on the organisation', async () => {
    const nodes = await used('app.next_credit_source', 'signup_credit_grants', few, many);
    expect(nodes.map((n) => n['Node Type'])).not.toContain('Seq Scan');
    const indexes = nodes.filter((n) => n['Index Cond']).map((n) => n['Index Name']);
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^subscription_allowances_(?:org|active_expiry)_idx$/),
        'signup_credit_grants_organisation_id_key',
        'credit_balances_pkey',
      ]),
    );
    for (const n of nodes) if (n['Index Cond']) expect(n['Index Cond']).toMatch(/organisation_id = \$1/);
  });
});

describe('INV-7 and INV-8 with less reading: the former and the new check', { timeout: 180_000 }, () => {
  /** What happens to one action, as the code of the refusal or "accepted", and what is stored afterwards. */
  const outcomes =
    ({ h, s }: Tools) =>
    async (label: string, action: (c: PoolClient, x: Scene) => Promise<unknown>) => {
      const x = await s.scene(1);
      const result = await s
        .owner((c) => action(c, x))
        .then(
          () => 'accepted',
          (e: Error & { code?: string }) => `${e.code} ${e.message.replace(/[0-9a-f-]{36}/g, 'id')}`,
        );
      const stored = await h.sql(
        `select v.major_no, v.minor_no, v.charge_type, v.generated_at is not null as generated,
              (select array_agg(r.status::text order by r.status) from public.credit_reservations r where r.pif_version_id = v.id) as credits
         from public.pif_versions v where v.pif_record_id = $1 order by 1, 2`,
        [x.rec],
      );
      return [label, { result, stored }] as const;
    };

  const scenarios = (t: Tools) => {
    const { s } = t;
    const generate = (c: PoolClient, v: string) =>
      c.query(`update public.pif_versions set generated_at = now() where id = $1`, [v]);
    const paid = async (
      c: PoolClient,
      x: Scene,
      major: number,
      credit: 'consumed' | 'held' | null,
      snapshot = '{}',
      generated = false,
    ) => {
      const v = await s.insertVersion(c, x, { major, snapshot, generated });
      const r = credit && (await s.insertReservation(c, x, v, credit));
      await s.insertAttempt(c, x, v, { reservation: r, status: 'succeeded' });
      return { v, r };
    };
    const quiet = (c: PoolClient) =>
      c.query('alter table public.credit_reservations disable trigger credit_reservations_live_credit');
    const list: [string, (c: PoolClient, x: Scene) => Promise<unknown>][] = [];
    // T-160: small, ordinary and large version records. Random text, because PostgreSQL would compress a repeated one.
    for (const [size, bytes] of [
      ['0.3 KB', 300],
      ['14 KB', 14_000],
      ['140 KB', 140_000],
    ] as const)
      for (const credit of ['consumed', null] as const)
        list.push([
          `T-160 ${size}, ${credit ? 'correct' : 'violated'}`,
          async (c, x) => {
            const text = Array.from({ length: Math.ceil(bytes / 36) }, () => randomUUID()).join('');
            const { v } = await paid(c, x, 1, credit, JSON.stringify({ text }));
            await generate(c, v);
          },
        ]);
    // T-161
    for (const credit of ['consumed', 'held', null] as const)
      list.push([`T-161 inserted as generated, ${credit}`, (c, x) => paid(c, x, 1, credit, '{}', true)]);
    list.push(
      [
        'T-161 another field of a generated version',
        async (c, x) => {
          const { v } = await paid(c, x, 1, 'consumed', '{}', true);
          await c.query('set constraints all immediate');
          await c.query(`update public.pif_versions set content_hash = content_hash where id = $1`, [v]);
        },
      ],
      [
        'T-161 the used credit is returned',
        async (c, x) => {
          const { v, r } = await paid(c, x, 1, 'consumed', '{}', true);
          await c.query('set constraints all immediate');
          await c.query(`update public.credit_reservations set status = 'released' where id = $1`, [r]);
          return v;
        },
      ],
      [
        'T-161 the used credit is deleted',
        async (c, x) => {
          await quiet(c);
          const v = await s.insertVersion(c, x, { major: 1, generated: true });
          const r = await s.insertReservation(c, x, v, 'consumed');
          await c.query('set constraints all immediate');
          await c.query('set constraints all deferred');
          await c.query(`delete from public.credit_reservations where id = $1`, [r]);
        },
      ],
      [
        'T-161 a free version with a used credit',
        async (c, x) => {
          await quiet(c);
          const { v: base } = await paid(c, x, 1, 'consumed', '{}', true);
          const v = await s.insertVersion(c, x, {
            major: 1,
            minor: 1,
            charge: 'free_minor_revision',
            base,
            content: 'c2',
            generated: true,
          });
          await s.insertReservation(c, x, v, 'consumed');
        },
      ],
      // T-162
      [
        'T-162 corrected before the end',
        async (c, x) => {
          const { v } = await paid(c, x, 1, null);
          await generate(c, v);
          const r = await s.insertReservation(c, x, v, 'consumed');
          await s.insertAttempt(c, x, v, { reservation: r, status: 'succeeded' });
        },
      ],
      [
        'T-162 undone to a savepoint',
        async (c, x) => {
          const { v } = await paid(c, x, 1, null);
          await c.query('savepoint a');
          await generate(c, v);
          await c.query('rollback to savepoint a');
        },
      ],
      [
        'T-162 stays',
        async (c, x) => {
          const { v } = await paid(c, x, 1, null);
          await generate(c, v);
        },
      ],
    );
    return list;
  };

  it('T-160 to T-162 the same acceptance, refusal and stored rows', async () => {
    const run = (db: string) =>
      connected(db, async (t) => {
        const out: Record<string, { result: string; stored: unknown }> = {};
        const outcome = outcomes(t);
        for (const [label, action] of scenarios(t)) {
          const [k, v] = await outcome(label, action);
          out[k] = v;
        }
        return out;
      });
    const [n, f] = [await run(await own.copy(base)), await run(await own.copy(former))];
    expect(n).toEqual(f);
    const refused = expect.stringMatching(/^P0001 CHARGE_INVARIANT: INV-7/);
    expect(Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v.result]))).toEqual({
      'T-160 0.3 KB, correct': 'accepted',
      'T-160 0.3 KB, violated': refused,
      'T-160 14 KB, correct': 'accepted',
      'T-160 14 KB, violated': refused,
      'T-160 140 KB, correct': 'accepted',
      'T-160 140 KB, violated': refused,
      'T-161 inserted as generated, consumed': 'accepted',
      'T-161 inserted as generated, held': refused,
      'T-161 inserted as generated, null': refused,
      'T-161 another field of a generated version': 'P0001 IMMUTABLE: PIF versions cannot be modified',
      'T-161 the used credit is returned': refused,
      'T-161 the used credit is deleted': refused,
      'T-161 a free version with a used credit': refused,
      'T-162 corrected before the end': 'accepted',
      'T-162 undone to a savepoint': 'accepted',
      'T-162 stays': refused,
    });
    for (const [k, v] of Object.entries(n)) if (v.result !== 'accepted') expect(v.stored, k).toEqual([]);
  });

  it('T-163 the tests T-27 to T-30c give the same results with the former check', async () => {
    const files = ['tests/integration/db/generation-charging-invariants.test.ts'];
    const filter = 'T-27|T-28|T-29|T-30';
    const [n, f] = [
      await suite(await own.copy(base), files, filter),
      await suite(await own.copy(former), files, filter),
    ];
    expect(n.failed).toEqual([]);
    expect(n.passed).toBeGreaterThanOrEqual(6);
    expect(f).toEqual(n);
  });
});

describe('exactly the ten functions changed', { timeout: 120_000 }, () => {
  type Entry = Record<string, unknown>;
  /** Every function with all its attributes, and every trigger, constraint and index, of `app` and `public`. */
  async function catalogue(db: string) {
    const list = await query<{ name: string; value: Entry }>(
      db,
      `select 'function ' || p.oid::regproc::text as name, to_jsonb(p) - array['oid', 'proowner', 'pronamespace', 'prolang',
              'prorettype', 'proargtypes', 'proallargtypes', 'provariadic', 'prosupport', 'protrftypes', 'prosqlbody', 'proargdefaults']
              || jsonb_build_object('owner', p.proowner::regrole::text, 'language', l.lanname, 'proacl', p.proacl::text,
                   'arguments', pg_get_function_arguments(p.oid), 'result', pg_get_function_result(p.oid)) as value
         from pg_proc p join pg_language l on l.oid = p.prolang
        where p.pronamespace in ('app'::regnamespace, 'public'::regnamespace) and p.prokind <> 'a'
       union all
       select 'trigger ' || t.tgrelid::regclass::text || '.' || t.tgname, jsonb_build_object('text', pg_get_triggerdef(t.oid),
              'on', t.tgenabled) from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where c.relnamespace in ('app'::regnamespace, 'public'::regnamespace) and not t.tgisinternal
       union all
       select 'constraint ' || c.conrelid::regclass::text || '.' || c.conname, jsonb_build_object('text',
              pg_get_constraintdef(c.oid), 'valid', c.convalidated, 'type', c.contype) from pg_constraint c
        where c.connamespace in ('app'::regnamespace, 'public'::regnamespace) and c.contype <> 't'
       union all
       select 'index ' || i.indexrelid::regclass::text, jsonb_build_object('text', pg_get_indexdef(i.indexrelid), 'valid',
              i.indisvalid) from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.relnamespace in ('app'::regnamespace, 'public'::regnamespace)`,
    );
    const out: Record<string, Entry> = {};
    // Functions with one name and several parameter lists stand under that name together.
    for (const { name, value } of list) out[name] = { ...out[name], [`${value.arguments ?? ''}`]: value };
    return out;
  }
  const differences = (a: Record<string, Entry>, b: Record<string, Entry>) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
      .sort();
  const attributes = (a: Entry, b: Entry) => {
    const [x, y] = [Object.values(a)[0] as Entry, Object.values(b)[0] as Entry];
    return Object.keys(x)
      .filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
      .sort();
  };
  const TEN = [
    'app.check_generated_charge',
    'app.classify_generation',
    'app.current_cpsr',
    'app.entitled_subscription',
    'app.generation_ineligibility',
    'app.next_credit_source',
    'app.refresh_allowance_cache',
    'app.request_generation_impl',
    'app.request_rerender_impl',
    'app.start_generation_job',
  ];

  it('T-164, T-173 the ten, each only as stated; every other function, trigger, constraint and index is the same', async () => {
    const [n, f] = [await catalogue(base), await catalogue(former)];
    expect(differences(n, f)).toEqual(TEN.map((x) => `function ${x}`));
    const changed = Object.fromEntries(TEN.map((x) => [x, attributes(n[`function ${x}`], f[`function ${x}`])]));
    expect(changed).toEqual({
      'app.check_generated_charge': ['prosrc'],
      'app.classify_generation': ['prosrc'],
      'app.current_cpsr': ['language', 'prosrc'],
      'app.entitled_subscription': ['language', 'prosrc'],
      'app.generation_ineligibility': ['prosrc'],
      'app.next_credit_source': ['language', 'prosrc'],
      'app.refresh_allowance_cache': ['language', 'prosrc'],
      'app.request_generation_impl': ['prosrc'],
      'app.request_rerender_impl': ['prosrc'],
      'app.start_generation_job': ['arguments', 'proargnames', 'pronargs', 'prosrc'],
    });
    for (const x of [
      'function app.preview_generation_impl',
      'function app.hold_credit',
      'function app.check_live_credit',
      'trigger pif_versions.pif_versions_generated_charge',
      'trigger credit_reservations.credit_reservations_used_credit_kept',
      'trigger credit_reservations.credit_reservations_live_credit',
    ]) {
      expect(n[x], x).toBeDefined();
      expect(n[x], x).toEqual(f[x]);
    }
  });

  it('T-127 current_cpsr differs from 3920 only in its language; after the rollback it is identical', async () => {
    const back = await own.copy(base);
    expect(rollBack(back).code).toBe(0);
    const [n, b] = [await catalogue(base), await catalogue(back)];
    const [x, y] = [n, b].map((c) => Object.values(c['function app.current_cpsr'])[0] as Entry);
    expect(attributes({ x }, { x: y })).toEqual(['language', 'prosrc']);
    expect(y).toMatchObject({ language: 'sql', prosrc: definition(DOCUMENTS, 'app.current_cpsr').split('$$')[1] });
    // The query itself, word for word.
    const text = (s: unknown) => String(s).replace(/\s+/g, ' ');
    const inner = text(y.prosrc).trim().replace(/;$/, '');
    expect(text(x.prosrc)).toContain(`${inner} into v_cpsr;`);
  });

  const FIVE = [
    'app.classify_generation',
    'app.entitled_subscription',
    'app.generation_ineligibility',
    'app.refresh_allowance_cache',
    'app.request_generation_impl',
  ];

  it('T-251 beside the frozen 3930: exactly five functions, A in text only, B in text and language', async () => {
    const frozen = await own.copy(base, 'frozen');
    for (const r of [rollBack(frozen), apply(frozen, frozenMigration())]) expect(r.code, r.output).toBe(0);
    const [n, f] = [await catalogue(base), await catalogue(frozen)];
    expect(Object.keys(n).length).toBeGreaterThan(500);
    expect(differences(n, f)).toEqual(FIVE.map((x) => `function ${x}`));
    expect(Object.fromEntries(FIVE.map((x) => [x, attributes(n[`function ${x}`], f[`function ${x}`])]))).toEqual({
      'app.classify_generation': ['prosrc'],
      'app.entitled_subscription': ['language', 'prosrc'],
      'app.generation_ineligibility': ['prosrc'],
      'app.refresh_allowance_cache': ['language', 'prosrc'],
      'app.request_generation_impl': ['prosrc'],
    });
  });

  it('T-252 the five stay closed to customers and the server, and keep owner, rights and search path', async () => {
    const at3920 = await own.copy(base);
    expect(rollBack(at3920).code).toBe(0);
    for (const db of [base, at3920]) {
      const found = await query(
        db,
        `select p.oid::regproc::text as f, p.provolatile::text as volatility, p.prosecdef as definer, p.proconfig as config,
                p.proowner::regrole::text as owner,
                (select array_agg(r order by r) from unnest(array['anon', 'authenticated', 'service_role']) r
                  where has_function_privilege(r, p.oid, 'execute')) as open_to,
                exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) or p.proacl is null as public
           from pg_proc p where p.oid::regproc::text = any (array[${FIVE.map((x) => `'${x}'`)}]) order by 1`,
      );
      const same = { definer: true, config: ['search_path=""'], owner: 'postgres', open_to: null, public: false };
      expect(found).toEqual([
        { f: 'app.classify_generation', volatility: 's', ...same },
        { f: 'app.entitled_subscription', volatility: 's', ...same },
        { f: 'app.generation_ineligibility', volatility: 's', ...same },
        { f: 'app.refresh_allowance_cache', volatility: 'v', ...same },
        { f: 'app.request_generation_impl', volatility: 'v', ...same },
      ]);
    }
    for (const role of ['anon', 'authenticated', 'service_role'])
      for (const f of ['entitled_subscription', 'refresh_allowance_cache'])
        await expect(query(base, `set role ${role}; select app.${f}(gen_random_uuid())`)).rejects.toThrow(
          /permission denied/,
        );
  });

  it('T-254 the rollback restores the three added functions completely, also what disputes restrict', async () => {
    const back = await own.copy(base);
    expect(rollBack(back).code).toBe(0);
    const c = await catalogue(back);
    const from = (f: string) => readFileSync(`supabase/migrations/${f}.sql`, 'utf8');
    for (const [f, text, language] of [
      ['app.generation_ineligibility', from('20261215001900_pdf_engine'), 'plpgsql'],
      ['app.entitled_subscription', from('20261215000600_credit_functions'), 'sql'],
      ['app.refresh_allowance_cache', from('20261215001800_disputes_and_billing_email'), 'sql'],
    ])
      expect(Object.values(c[`function ${f}`])[0], f).toMatchObject({
        language,
        prosrc: definition(text, f).split('$$')[1],
      });
    expect(Object.values(c['function app.refresh_allowance_cache'])[0]).toMatchObject({
      prosrc: expect.stringContaining('- a.restricted'),
    });
    // The whole catalogue of 3920 is that of the rollback of the frozen 3930.
    const frozen = await own.copy(base);
    for (const r of [rollBack(frozen), apply(frozen, frozenMigration())]) expect(r.code, r.output).toBe(0);
    const text = readFileSync(`${FROZEN}/20261225003930_generation_charging.down.sql.txt`, 'utf8');
    await query(frozen, `${ALLOW}; ${text}`);
    expect(differences(c, await catalogue(frozen))).toEqual([]);
  });

  it('T-175 another search path or a removed permission outside the ten would be found', async () => {
    const db = await own.copy(base);
    const before = await catalogue(db);
    await query(db, `alter function app.hold_credit set search_path = 'pg_temp'`);
    expect(differences(before, await catalogue(db))).toEqual(['function app.hold_credit']);
    await query(db, `alter function app.hold_credit set search_path = ''`);
    expect(differences(before, await catalogue(db))).toEqual([]);
    await query(db, `revoke execute on function app.require_role from service_role`);
    expect(differences(before, await catalogue(db))).toEqual(['function app.require_role']);
  });
});
