/**
 * Option A of the same-organisation specification (sections 3 and 6.1): T-211 to T-219 and the faults of A in T-257.
 * "Old" is the frozen 3930, taken from its reference copy after its checksum was verified. Throwaway local databases,
 * synthetic data; no time is measured.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scene } from '@/tests/support/charging';
import {
  MIGRATION,
  apply,
  connect,
  connected,
  definition,
  frozenMigration,
  query,
  rollBack,
  throwaway,
  url,
  type Tools,
} from '@/tests/support/databases';
import { nodesOf, plansOf, session } from '@/tests/support/plans';

const own = throwaway('a');
const NEW = readFileSync(MIGRATION, 'utf8');
const EARLIER = readFileSync('supabase/migrations/20261215001900_pdf_engine.sql', 'utf8');
const INELIGIBILITY = 'app.generation_ineligibility';
/** The present 3930 and the frozen one; and the present one with the old functions beside the new ones. */
let base: string;
let frozen: string;
let both: string;

/** The changed expression alone, as a function of the list. */
const expression = (text: string) => {
  const found = definition(text, INELIGIBILITY).match(
    /exists \(select 1 from public\.pif_documents d where d\.id = any[\s\S]*?is not null\)\)/,
  );
  if (!found) throw new Error('the expression was not found');
  return found[0];
};
const beside = (text: string, name: string) =>
  definition(text, name).replace(`function ${name}(`, `function ${name}_former(`);

beforeAll(async () => {
  base = await own.base();
  frozen = await own.copy(base, 'frozen');
  for (const r of [rollBack(frozen), apply(frozen, frozenMigration())]) if (r.code !== 0) throw new Error(r.output);
  both = await own.copy(base, 'both');
  await query(both, beside(EARLIER, INELIGIBILITY));
  await query(both, beside(frozenMigration(), 'app.classify_generation'));
  for (const [name, text] of [
    ['expression_new', NEW],
    ['expression_former', EARLIER],
  ])
    await query(
      both,
      `create function app.${name}(v_ids uuid[]) returns boolean language plpgsql stable as $$ begin return ${expression(text)}; end; $$`,
    );
}, 120_000);
afterAll(() => own.drop());

type Doc = {
  id?: string;
  org?: string;
  rec?: string | null;
  kind?: string;
  status?: string;
  sha?: string | null;
  deletion?: boolean;
  replaces?: string;
};
/** Documents written directly. Every check of the table stays on; the triggers of the customer's way do not run. */
async function documents(s: Tools['s'], x: Scene, docs: Doc[]): Promise<string[]> {
  return s.owner(async (c) => {
    await c.query('set local session_replication_role = replica');
    const ids: string[] = [];
    for (const d of docs)
      ids.push(
        (
          await c.query(
            `insert into public.pif_documents (id, organisation_id, pif_record_id, kind, storage_bucket, storage_path,
               original_filename, mime_type, size_bytes, sha256, status, supersedes_id, deletion_requested_at,
               deletion_reason, updated_at, pif_version_id, rendition_no)
             values ($1, $2, $3, $4::text::public.document_kind, 'documents', $5, 'x.pdf', 'application/pdf', 1, $6, $7, $8, $9, $10, '2020-01-01',
                     case when $4 = 'generated_pif' then gen_random_uuid() end, case when $4 = 'generated_pif' then 1 end)
             returning id`,
            [
              d.id ?? randomUUID(),
              d.org ?? x.u.orgId,
              d.rec === undefined ? x.rec : d.rec,
              d.kind ?? 'other',
              randomUUID(),
              d.sha === undefined ? '0'.repeat(64) : d.sha,
              d.status ?? 'available',
              d.replaces ?? null,
              d.deletion ? '2026-01-01' : null,
              d.deletion ? 'test' : null,
            ],
          )
        ).rows[0].id,
      );
    return ids;
  });
}
const code = (e: string) => e.match(/^(?:NOT_ELIGIBLE: \w+|[A-Z_]+)/)?.[0] ?? e;

/** Every result of the eligibility check, each reached by changing one thing of an eligible request. */
async function results(t: Tools, f: string, warm: number) {
  const { h, s } = t;
  const x = await s.scene(0);
  const cpsr = (await h.currentCpsrId(x.rec))!;
  const [good, other, marked, unread] = await documents(s, x, [
    {},
    {},
    { rec: null, deletion: true },
    { rec: null, status: 'quarantined', sha: null },
  ]);
  const snapshot = await h.snapshotFor(x.rec, {}, [cpsr, good]);
  type Case = { row?: object; snapshot?: object; docs?: (string | null)[] | null; before?: string };
  const cases: Record<string, Case> = {
    eligible: {},
    'never checked': { before: 'delete from app.completeness_checks' },
    'changed since the check': { row: { updated_at: '2099-01-01' } },
    'documentation incomplete': { row: { documentation_status: 'incomplete' } },
    'CPSR not declared': { row: { cpsr_status: 'uploaded_pending_declaration' } },
    'CPSR not in the list': { docs: [good] },
    'no list': { docs: null },
    'empty list': { docs: [] },
    'another market': { snapshot: { ...snapshot, market: 'EU' } },
    'another profile': { snapshot: { ...snapshot, regulatoryProfileId: randomUUID() } },
    'another profile version': { snapshot: { ...snapshot, regulatoryProfileVersion: 99 } },
    'another document': { docs: [cpsr, good, other] },
    'document marked for deletion': { docs: [cpsr, marked], snapshot: await h.snapshotFor(x.rec, {}, [cpsr, marked]) },
    'document without a checksum': { docs: [cpsr, unread], snapshot: await h.snapshotFor(x.rec, {}, [cpsr, unread]) },
  };
  const c = await h.pool.connect();
  const out: Record<string, string | null> = {};
  try {
    const ask = async (k: Case) =>
      (
        await c.query(
          `select ${f}(jsonb_populate_record(r, $2), $3, $4) as why from public.pif_records r where r.id = $1`,
          [
            x.rec,
            JSON.stringify(k.row ?? {}),
            JSON.stringify(k.snapshot ?? snapshot),
            k.docs === undefined ? [cpsr, good] : k.docs,
          ],
        )
      ).rows[0].why as string | null;
    for (let i = 0; i < warm; i++) await ask({});
    for (const [name, k] of Object.entries(cases)) {
      await c.query('begin');
      if (k.before) await c.query(`${k.before} where pif_record_id = $1`, [x.rec]);
      out[name] = await ask(k);
      await c.query('rollback');
    }
  } finally {
    c.release();
  }
  return out;
}
const RESULTS = {
  eligible: null,
  'never checked': 'stale_completeness',
  'changed since the check': 'stale_completeness',
  'documentation incomplete': 'documentation_incomplete',
  'CPSR not declared': 'cpsr_not_declared',
  'CPSR not in the list': 'cpsr_not_included',
  'no list': 'cpsr_not_included',
  'empty list': 'cpsr_not_included',
  'another market': 'snapshot_mismatch',
  'another profile': 'snapshot_mismatch',
  'another profile version': 'snapshot_mismatch',
  'another document': 'snapshot_mismatch',
  'document marked for deletion': 'documents_unavailable',
  'document without a checksum': 'documents_unavailable',
};

/** T-214 and T-215: the complete request, with the code the customer's application gets. */
const REFUSED: Record<string, string> = {
  quarantined: 'INVALID_DOCUMENTS',
  rejected: 'INVALID_DOCUMENTS',
  'integrity failed': 'INVALID_DOCUMENTS',
  'generated PDF': 'INVALID_DOCUMENTS',
  'unknown id': 'INVALID_DOCUMENTS',
  'empty element': 'INVALID_DOCUMENTS',
  'another organisation': 'INVALID_DOCUMENTS',
  'another PIF': 'INVALID_DOCUMENTS',
  'of this PIF, marked, not checked again': 'NOT_ELIGIBLE: stale_completeness',
  'of this PIF, marked, checked again': 'NOT_ELIGIBLE: documents_unavailable',
  'of no PIF, marked': 'NOT_ELIGIBLE: documents_unavailable',
  'CPSR replaced, new one not declared': 'NOT_ELIGIBLE: documentation_incomplete',
  'CPSR replaced, only the old one listed': 'NOT_ELIGIBLE: cpsr_not_included',
  'CPSR replaced, both listed': 'credit',
  'only CPSR, marked': 'NOT_ELIGIBLE: documentation_incomplete',
  'no checksum': 'check constraint',
};
async function requests(t: Tools) {
  const { h, s } = t;
  const out: Record<string, string> = {};
  const nothing = { versions: 0, reservations: 0, attempts: 0, jobs: 0, ledger: 1, audits: 0, limits: 0 };
  const attempt = async (name: string, x: Scene, opts: Parameters<typeof s.ask>[3]) => {
    const books = await h.balance(x.u.orgId);
    const r = await s.ask(x, 'c', 'm', opts).then(
      (a) => a.outcome,
      (e: Error) => code(e.message),
    );
    out[name] = r;
    if (r !== 'credit') {
      expect(await s.created(x.u.orgId), name).toEqual(nothing);
      expect(await h.balance(x.u.orgId), name).toEqual(books);
    }
    await s.reconciled(x.u.orgId);
  };
  const mark = (id: string) =>
    h.sql(`update public.pif_documents set deletion_requested_at = now(), deletion_reason = 'test' where id = $1`, [
      id,
    ]);
  const elsewhere = await s.scene(0);
  const simple: [string, (x: Scene) => Doc][] = [
    ['quarantined', () => ({ status: 'quarantined', sha: null })],
    ['rejected', () => ({ status: 'rejected' })],
    ['integrity failed', () => ({ status: 'integrity_failed' })],
    ['generated PDF', () => ({ kind: 'generated_pif' })],
    ['another organisation', () => ({ org: elsewhere.u.orgId, rec: elsewhere.rec })],
    ['of no PIF, marked', () => ({ rec: null, deletion: true })],
  ];
  for (const [name, doc] of simple) {
    const x = await s.scene(1);
    await attempt(name, x, { docs: await documents(s, x, [doc(x)]) });
  }
  {
    const x = await s.scene(1);
    const { recordId } = await h.createPifRecord(x.u.orgId, 'GB', { eligible: true });
    await attempt('another PIF', x, { docs: await documents(s, x, [{ rec: recordId }]) });
    await attempt('unknown id', x, { docs: [randomUUID()] });
    await attempt('empty element', x, { docs: [null as unknown as string] });
    const refused = await h.errorOf(documents(s, x, [{ sha: null }]));
    out['no checksum'] = refused.match(/check constraint/)?.[0] ?? refused;
  }
  for (const again of [false, true]) {
    const x = await s.scene(1);
    const docs = await documents(s, x, [{}]);
    await h.markSupplied(x.u.orgId, x.rec);
    const { token } = await h.preview(x.u, x.rec, 'c', 'm');
    await mark(docs[0]);
    await attempt(`of this PIF, marked, ${again ? '' : 'not '}checked again`, x, {
      docs,
      token,
      skipCompleteness: !again,
    });
  }
  /** The customer's way: a new CPSR replaces the current one, with its triggers. */
  const replaced = async (declared: boolean) => {
    const x = await s.scene(1);
    const old = (await h.currentCpsrId(x.rec))!;
    const { id } = await h.one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, supersedes_id, cpsr_signed_declaration,
         cpsr_assessor_name, cpsr_declared_at)
       values ($1, $2, 'cpsr', 'documents', $3, 'CPSR.pdf', 'application/pdf', 1, $4, 'available', $5, $6::boolean,
               case when $6 then 'Dr B. Assessor (fictional)' end, case when $6 then now() end) returning id`,
      [x.u.orgId, x.rec, randomUUID(), h.hash(randomUUID()), old, declared],
    );
    if (declared)
      await h.sql(`update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = $1`, [x.rec]);
    return { x, old, id };
  };
  {
    const { x } = await replaced(false);
    await attempt('CPSR replaced, new one not declared', x, {});
    const only = await replaced(true);
    await attempt('CPSR replaced, only the old one listed', only.x, { docs: [only.old], withoutCpsr: true });
    const two = await replaced(true);
    await attempt('CPSR replaced, both listed', two.x, { docs: [two.old, two.id] });
    const last = await s.scene(1);
    const cpsr = (await h.currentCpsrId(last.rec))!;
    await mark(cpsr);
    await attempt('only CPSR, marked', last, { docs: [cpsr], withoutCpsr: true });
  }
  return out;
}

describe('A1: documents that are unavailable', { timeout: 180_000 }, () => {
  it('T-211 every result of the check, old and new, on a new connection and with kept plans', async () => {
    const db = await own.copy(both);
    for (const warm of [0, 12])
      for (const f of [INELIGIBILITY, `${INELIGIBILITY}_former`])
        expect(await connected(db, (t) => results(t, f, warm)), `${f}, ${warm}`).toEqual(RESULTS);
  });

  it('T-213 the changed expression alone: every kind of list, the bad document in every place', async () => {
    await connected(await own.copy(both), async ({ h, s }) => {
      const x = await s.scene(0);
      const good = await documents(
        s,
        x,
        Array.from({ length: 120 }, () => ({})),
      );
      const [marked, unread] = await documents(s, x, [{ deletion: true }, { status: 'quarantined', sha: null }]);
      const at = (i: number, bad: string) => good.map((g, n) => (n === i ? bad : g));
      const lists: [string, (string | null)[] | null, boolean][] = [
        ['missing', null, false],
        ['empty', [], false],
        ['one', [good[0]], false],
        ['one, marked', [marked], true],
        ['one without a checksum', [unread], true],
        ['repeated', [good[0], good[0], good[1]], false],
        ['repeated, marked', [marked, good[0], marked], true],
        ['unknown', [randomUUID()], false],
        ['unknown and marked', [randomUUID(), marked], true],
        ['an empty element', [null], false],
        ['an empty element and good', [null, good[0]], false],
        ['an empty element and marked', [null, marked], true],
        ['120', good, false],
        ...[0, 60, 119].flatMap((i): [string, string[], boolean][] => [
          [`120, marked at ${i}`, at(i, marked), true],
          [`120, no checksum at ${i}`, at(i, unread), true],
        ]),
      ];
      const c = await h.pool.connect();
      try {
        // Twice: the first round plans for each list, the second one uses the kept plan.
        for (const round of [1, 2])
          for (const [name, list, expected] of lists) {
            const { rows } = await c.query(`select app.expression_new($1) as n, app.expression_former($1) as f`, [
              list,
            ]);
            expect(rows[0], `${name}, round ${round}`).toEqual({ n: expected, f: expected });
          }
      } finally {
        c.release();
      }
    });
  });

  describe('T-212 among 60,000 other documents', () => {
    const SIZES = [1, 3, 10, 11, 120];
    const INSIDE = 'sha256 is null';
    let db: string;
    const scenes: Record<number, { rec: string; docs: string[]; snapshot: string }> = {};
    const WHY = (f: string) => `select ${f}(r, $2, $3) as why from public.pif_records r where r.id = $1`;

    beforeAll(async () => {
      db = await own.copy(both, 'plans');
      await connected(db, async ({ h, s }) => {
        for (const n of SIZES) {
          const x = await s.scene(0);
          const docs = [
            (await h.currentCpsrId(x.rec))!,
            ...(await documents(
              s,
              x,
              Array.from({ length: n - 1 }, () => ({})),
            )),
          ];
          await h.markSupplied(x.u.orgId, x.rec);
          scenes[n] = { rec: x.rec, docs, snapshot: JSON.stringify(await h.snapshotFor(x.rec, {}, docs)) };
        }
      });
      await query(
        db,
        `create extension pg_stat_statements schema extensions;
         alter table public.pif_documents set (autovacuum_enabled = false);
         set session_replication_role = replica;
         insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
             original_filename, mime_type, size_bytes, sha256, status)
           select gen_random_uuid(), gen_random_uuid(), 'other', 'documents', gen_random_uuid(), 'x.pdf',
                  'application/pdf', 1, repeat('0', 64), 'available' from generate_series(1, 60000);
         analyze public.pif_documents;`,
        'supabase_admin',
      );
    }, 120_000);
    const ask = async (c: Client, f: string, n: number) => {
      const x = scenes[n];
      expect((await c.query(WHY(f), [x.rec, x.snapshot, x.docs])).rows[0].why).toBeNull();
    };

    it('Method P: planning stops, for every length and for changing lengths; the old text goes on planning', async () => {
      const count = (f: string, lengths: number[]) =>
        session(url(db, 'supabase_admin'), async (c) => {
          const p = await plansOf(c, INSIDE);
          for (let i = 0; i < 20; i++) await ask(c, f, lengths[i % lengths.length]);
          const first = await p.counts();
          for (let i = 0; i < 20; i++) await ask(c, f, lengths[i % lengths.length]);
          return { first, second: await p.counts() };
        });
      const report: Record<string, unknown> = {};
      for (const lengths of [...SIZES.map((n) => [n]), SIZES, [120, 1], [1, 120]]) {
        const { first, second } = await count(INELIGIBILITY, lengths);
        report[`new ${lengths}`] = [first.plans, second.plans];
        expect(first.calls).toBe(20);
        expect(first.plans, String(lengths)).toBeLessThanOrEqual(10);
        expect(second, String(lengths)).toEqual({ plans: first.plans, calls: 40 });
      }
      for (const lengths of [[1], [3]]) {
        const { first, second } = await count(`${INELIGIBILITY}_former`, lengths);
        report[`old ${lengths}`] = [first.plans, second.plans];
        expect(second.plans - first.plans, `control ${lengths}`).toBe(20);
      }
      console.log(`T-212 plannings after 20 and 40 calls: ${JSON.stringify(report)}`);
    });

    it('Method S: the kept plan reads through the primary key, also for 120 documents', async () => {
      for (const [warm, n] of [
        [1, 1],
        [1, 120],
        [120, 120],
        [120, 1],
      ]) {
        const nodes = await session(url(db, 'supabase_admin'), async (c) => {
          const p = await plansOf(c, INSIDE);
          for (let i = 0; i < 20; i++) await ask(c, INELIGIBILITY, warm);
          const { plans } = await p.counts();
          const found = await nodesOf(c, INSIDE, () => ask(c, INELIGIBILITY, n));
          expect((await p.counts()).plans, 'the kept plan was used').toBe(plans);
          return found;
        });
        expect(nodes.map((x) => x['Node Type'])).not.toContain('Seq Scan');
        const through = nodes.filter((x) => x['Index Name'] === 'pif_documents_pkey');
        expect(through, `${warm}, then ${n}`).toHaveLength(1);
        expect(through[0]['Index Cond']).toMatch(/id = ANY \(/); // the ids come from the running query, not the plan
        expect(through[0]['Index Cond']).not.toMatch(/[0-9a-f]{8}-/);
      }
    });
  });

  it('T-214, T-215 documents in every state: the exact code, first on the frozen 3930, then on the present one', async () => {
    expect(await connected(await own.copy(frozen), requests)).toEqual(REFUSED);
    expect(await connected(await own.copy(base), requests)).toEqual(REFUSED);
  });

  it('T-219 a document marked while the request waits for the lock, on a new connection and with a kept plan', async () => {
    for (const warm of [0, 12])
      await connected(await own.copy(base), async ({ h, s }) => {
        const x = await s.scene(1);
        const [doc] = await documents(s, x, [{ rec: null }]);
        const args = await h.requestArgs(x.u, x.rec, 'c', 'm', { docs: [doc] });
        const c = await h.pool.connect();
        try {
          for (let i = 0; i < warm; i++)
            expect(
              (
                await c.query(
                  `select app.generation_ineligibility(r, $2, $3) as why from public.pif_records r where r.id = $1`,
                  [x.rec, args[3], args[8]],
                )
              ).rows[0].why,
            ).toBeNull();
          const lock = await s.lockBalance(x.u.orgId);
          const { asked } = await s.holding(lock, async () => {
            const result = h.errorOf(s.svcOn(c, 'request_generation', args));
            await s.blocked(lock);
            await h.sql(
              `update public.pif_documents set deletion_requested_at = now(), deletion_reason = 'test' where id = $1`,
              [doc],
            );
            return { asked: result };
          });
          expect(await asked).toBe('NOT_ELIGIBLE: documents_unavailable');
        } finally {
          c.release();
        }
        expect(await s.created(x.u.orgId)).toMatchObject({ versions: 0, reservations: 0, attempts: 0, ledger: 1 });
        expect(await h.balance(x.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
        await s.reconciled(x.u.orgId);
      });
  });
});

/** An attempt that ended without its credit being returned yet. */
async function unsettled({ h, s }: Tools) {
  const x = await s.scene(5);
  const a = await s.ask(x, 'c', 'm');
  await h.sql(`update public.jobs set status = 'dead', dead_at = now() where id = $1`, [
    await s.jobOf(a.generation_job_id),
  ]);
  await h.sql(`update public.generation_jobs set status = 'dead' where id = $1`, [a.generation_job_id]);
  return { x, a };
}

/** The four situations of step 13, as text. */
async function settling(t: Tools) {
  const { h, s } = t;
  const out: Record<string, unknown> = {};
  const x = await s.scene(5);
  const first = await s.make(x, 'c1', 'm1');
  out['a new version'] = [first.outcome, first.charged];
  const failed = await s.make(x, 'c2', 'm2', 'fatal', { changes: s.changed });
  const again = await s.make(x, 'c2', 'm2', 'success', { changes: s.changed });
  out['a failed version, credit returned'] = [again.outcome, again.charged, again.version_id === failed.version_id];
  const minor = await s.make(x, 'c3', 'm2');
  out['a free version'] = [minor.outcome, minor.charged];
  out.used = await s.usedCredits(x.u.orgId);
  await s.reconciled(x.u.orgId);
  const held = await unsettled(t);
  out['a failed version, credit still held'] = await s.ask(held.x, 'c', 'm').then(
    (r) => r.outcome,
    (e: Error) => code(e.message),
  );
  out.reservations = (await s.created(held.x.u.orgId)).reservations;
  await h.sql(
    `update public.credit_reservations set expires_at = now() - interval '1 minute' where pif_version_id = $1`,
    [held.a.version_id],
  );
  await h.svc('sweep_expired_reservations', []);
  const settled = await s.make(held.x, 'c', 'm');
  out['the same after the credit was returned'] = [settled.outcome, settled.version_id === held.a.version_id];
  await s.reconciled(held.x.u.orgId);
  return out;
}
const SETTLING = {
  'a new version': ['credit', true],
  'a failed version, credit returned': ['credit', true, true],
  'a free version': ['free_minor_revision', false],
  used: 2,
  'a failed version, credit still held': 'CREDIT_SETTLING',
  reservations: 1,
  'the same after the credit was returned': ['credit', true],
};

describe('A2: step 13', { timeout: 120_000 }, () => {
  it('T-216 a new version, a failed one used again, one whose credit is still held, and a free one', async () => {
    expect(await connected(await own.copy(frozen), settling)).toEqual(SETTLING);
    expect(await connected(await own.copy(base), settling)).toEqual(SETTLING);
  });

  it('a version that this call created has no credit, before step 13: no trigger of the versions writes one', async () => {
    await connected(await own.copy(base), async ({ h, s }) => {
      const x = await s.scene(1);
      const rows = await s.owner(async (c) => {
        const v = await s.insertVersion(c, x, { major: 1 });
        return (await c.query(`select 1 from public.credit_reservations where pif_version_id = $1`, [v])).rows;
      });
      expect(rows).toEqual([]);
      const triggers = await h.sql<{ f: string; text: string }>(
        `select t.tgfoid::regproc::text as f, p.prosrc as text from pg_trigger t join pg_proc p on p.oid = t.tgfoid
          where t.tgrelid = 'public.pif_versions'::regclass and not t.tgisinternal`,
      );
      expect(triggers.length).toBeGreaterThan(0);
      for (const t of triggers) expect(t.text, t.f).not.toMatch(/(?:insert into|update) public\.credit_reservations/i);
    });
  });

  it('T-218 without step 13, INV-5 alone still refuses the second credit', async () => {
    const db = await own.copy(base);
    const text = definition(NEW, 'app.request_generation_impl');
    const without = text.replace("raise exception 'CREDIT_SETTLING", "raise notice 'CREDIT_SETTLING");
    expect(without).not.toBe(text);
    await query(db, without.replace(/(raise notice 'CREDIT_SETTLING[^']*') using errcode = 'P0001'/, '$1'));
    await connected(db, async (t) => {
      const { x } = await unsettled(t);
      expect(await t.s.refusal(t.s.ask(x, 'c', 'm'))).toMatchObject({
        constraint: 'credit_reservations_one_live_per_version',
      });
      expect(await t.s.created(x.u.orgId)).toMatchObject({ versions: 1, reservations: 1, attempts: 1 });
    });
  });
});

/** One active attempt of every kind, and each condition of "stranded" false in turn. */
async function attempts({ h, s }: Tools) {
  type State = {
    charge?: 'credit' | 'free_minor_revision';
    credit?: 'own' | 'version' | 'version used' | 'version returned' | 'own returned';
    job?: string | null;
    other?: 'queued' | 'dead' | 'another kind' | 'upper case';
  };
  const states: Record<string, State | null> = {
    'no attempt': null,
    'active, paid': { charge: 'credit', credit: 'own', job: 'queued' },
    'active, paid, its job has ended': { charge: 'credit', credit: 'own', job: 'dead' },
    'active, free': { job: 'running' },
    'active, free, waiting for another try': { job: 'retry_scheduled' },
    'stranded: dead': { job: 'dead' },
    'stranded: cancelled': { job: 'cancelled' },
    'stranded: succeeded': { job: 'succeeded' },
    'stranded: an ended job names it too': { job: 'dead', other: 'dead' },
    'stranded: a job of another kind names it': { job: 'dead', other: 'another kind' },
    'stranded: a returned credit of the version': { job: 'dead', credit: 'version returned' },
    'not stranded: a paid version without a credit': { charge: 'credit', job: 'dead' },
    'not stranded: the version holds a credit': { job: 'dead', credit: 'version' },
    'not stranded: the version used a credit': { job: 'dead', credit: 'version used' },
    'not stranded: the job is queued': { job: 'queued' },
    'not stranded: the attempt names a credit': { job: 'dead', credit: 'own returned' },
    'not stranded: no job at all': { job: null },
    'not stranded: another job names it': { job: 'dead', other: 'queued' },
    'not stranded: another job names it in capitals': { job: 'dead', other: 'upper case' },
  };
  const out: Record<string, { rec: string; attempt: string | null }> = {};
  for (const [name, state] of Object.entries(states)) {
    const x = await s.scene(0);
    let attempt: string | null = null;
    await s.owner(async (c) => {
      await c.query('set local session_replication_role = replica');
      const first = await s.insertVersion(c, x, { major: 1, content: 'c1', material: 'm1', generated: true });
      if (!state) return;
      const free = (state.charge ?? 'free_minor_revision') !== 'credit';
      const v = await s.insertVersion(c, x, {
        major: free ? 1 : 2,
        minor: free ? 1 : 0,
        content: 'c2',
        material: free ? 'm1' : 'm2',
        charge: state.charge ?? 'free_minor_revision',
        base: free ? first : null,
      });
      // Written directly: without the lot that a real credit belongs to, so nothing else is asked of this organisation.
      const credit = state.credit
        ? ((
            await c.query(
              `insert into public.credit_reservations (organisation_id, source, pif_version_id, expires_at, idempotency_key,
                 grant_id, status, settled_at)
               values ($1, 'purchased', $2, now(), gen_random_uuid(), gen_random_uuid(), $3::public.reservation_status,
                       case when $3::text <> 'held' then now() end) returning id`,
              [
                x.u.orgId,
                v,
                {
                  own: 'held',
                  version: 'held',
                  'version used': 'consumed',
                  'version returned': 'released',
                  'own returned': 'released',
                }[state.credit],
              ],
            )
          ).rows[0].id as string)
        : null;
      const job = async (status: string, kind = 'pif_generation', id: string | null = null) =>
        (
          await c.query(
            `insert into public.jobs (organisation_id, kind, payload, status, idempotency_key, lease_token)
             values ($1, $2, jsonb_build_object('generation_job_id', $3::text), $4::public.job_status, gen_random_uuid(),
                     case when $4::text = 'running' then gen_random_uuid() end) returning id`,
            [x.u.orgId, kind, id, status],
          )
        ).rows[0].id as string;
      attempt = await s.insertAttempt(c, x, v, {
        reservation: state.credit?.startsWith('own') ? credit : null,
        job: state.job ? await job(state.job) : null,
      });
      if (state.other === 'another kind') await job('queued', 'pif_export', attempt);
      else if (state.other === 'upper case') await job('queued', 'pif_generation', attempt!.toUpperCase());
      else if (state.other) await job(state.other, 'pif_generation', attempt);
    });
    out[name] = { rec: x.rec, attempt };
  }
  return { out, hash: h.hash };
}

describe('A3: the stranded attempt', { timeout: 180_000 }, () => {
  const QUESTIONS: [string, string, string][] = [
    ['c1', 'm1', '[]'], // identical
    ['c2', 'm1', '[]'], // the free attempt or a new free version
    ['c2', 'm2', '[]'], // the paid attempt or a new paid version
    ['c3', 'm1', '[]'],
    ['c3', 'm3', JSON.stringify([{ field: 'name', area: 'product', classification: 'auto_spelling_correction' }])],
  ];
  const kind = (a: string | null, r: Record<string, unknown>) =>
    r.stranded_attempt_id ? 'stranded' : r.active_attempt ? 'active' : a ? 'neither' : 'none';
  /** The answer to every question in every state, with `f`; and whether the attempt was active or stranded. */
  async function answers(t: Tools, f: string) {
    const { out, hash } = await attempts(t);
    const found: Record<string, string> = {};
    for (const [name, { rec, attempt }] of Object.entries(out))
      for (const [content, material, changes] of QUESTIONS) {
        const { v } = await t.h.one<{ v: Record<string, unknown> }>(`select ${f}($1, $2, $3, $4) as v`, [
          rec,
          hash(content),
          hash(material),
          changes,
        ]);
        if (attempt && v.stranded_attempt_id) expect(v.stranded_attempt_id, name).toBe(attempt);
        found[name] = kind(attempt, v);
      }
    return found;
  }
  const EXPECTED = (name: string) =>
    name === 'no attempt' ? 'none' : name.startsWith('stranded') ? 'stranded' : 'active';

  it('T-217 every field of the decision, in every state of the attempt', async () => {
    await connected(await own.copy(both), async (t) => {
      const { out, hash } = await attempts(t);
      let compared = 0;
      const c = await t.h.pool.connect();
      try {
        for (let round = 0; round < 3; round++)
          for (const [name, { rec, attempt }] of Object.entries(out))
            for (const [content, material, changes] of QUESTIONS) {
              const { rows } = await c.query(
                `select app.classify_generation($1, $2, $3, $4) as n, app.classify_generation_former($1, $2, $3, $4) as f`,
                [rec, hash(content), hash(material), changes],
              );
              expect(rows[0].n, `${name}, ${content}, ${material}`).toEqual(rows[0].f);
              expect(Object.keys(rows[0].n)).toHaveLength(12);
              expect(kind(attempt, rows[0].n), name).toBe(EXPECTED(name));
              compared++;
            }
      } finally {
        c.release();
      }
      expect(compared).toBe(3 * 19 * 5);
    });
  });

  it('T-217 every field in 400 random histories', async () => {
    await connected(await own.copy(both), async (t) => {
      const { h, s } = t;
      let seed = 217;
      const pick = <T>(xs: readonly T[]) => xs[(seed = (seed * 48271) % 2147483647) % xs.length];
      const org = await s.scene(0);
      const seen: Record<string, number> = {};
      const records: string[] = [];
      await s.owner(async (c) => {
        await c.query('set local session_replication_role = replica');
        for (let i = 0; i < 400; i++) {
          const rec = (
            await c.query(
              `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
               select organisation_id, gen_random_uuid(), market, regulatory_profile_id from public.pif_records where id = $1
               returning id`,
              [org.rec],
            )
          ).rows[0].id as string;
          records.push(rec);
          const x = { u: org.u, rec };
          let paid: string | null = null;
          const contents = new Set<string>();
          const materials = new Set<string>();
          for (let n = 1; n <= pick([0, 1, 2, 3, 4]); n++) {
            const [content, material] = [pick(['c1', 'c2', 'c3']), pick(['m1', 'm2'])];
            const charge = paid ? pick(['credit', 'free_minor_revision', 'free_correction'] as const) : 'credit';
            const taken = contents.has(content) || (charge !== 'free_minor_revision' && materials.has(material));
            const generated = !taken && pick([true, false]);
            if (generated) contents.add(content);
            if (generated && charge !== 'free_minor_revision') materials.add(material);
            const v = await s.insertVersion(c, x, {
              major: n,
              content,
              material,
              charge,
              base: charge === 'credit' ? null : paid,
              generated,
              rules: pick(['materiality-v1', 'materiality-v0']),
              changes: charge === 'free_correction' ? s.spelling : [],
            });
            if (generated && charge === 'credit') paid = v;
            const job = (
              await c.query(
                `insert into public.jobs (organisation_id, kind, payload, status, idempotency_key)
                   values ($1, 'pif_generation', '{}', $2, gen_random_uuid()) returning id`,
                [x.u.orgId, pick(['dead', 'queued', 'cancelled'])],
              )
            ).rows[0].id as string;
            await s.insertAttempt(c, x, v, { status: generated ? 'succeeded' : 'failed', job });
            if (!generated && n > 2)
              await c.query(
                `update public.generation_jobs set status = 'queued' where pif_version_id = $1 and not exists
                   (select 1 from public.generation_jobs where pif_record_id = $2 and status = 'queued')`,
                [v, rec],
              );
          }
        }
      });
      const c = await h.pool.connect();
      try {
        for (const rec of records)
          for (const [content, material, changes] of QUESTIONS) {
            const { n, f } = (
              await c.query(
                `select app.classify_generation($1, $2, $3, $4) as n, app.classify_generation_former($1, $2, $3, $4) as f`,
                [rec, h.hash(content), h.hash(material), changes],
              )
            ).rows[0];
            expect(n).toEqual(f);
            const k = `${n.outcome}${n.active_attempt ? ' active' : ''}${n.stranded_attempt_id ? ' stranded' : ''}`;
            seen[k] = (seen[k] ?? 0) + 1;
          }
      } finally {
        c.release();
      }
      console.log(`T-217: ${JSON.stringify(seen)}`);
      for (const o of ['identical', 'free_minor_revision', 'free_correction', 'credit'])
        for (const a of ['', ' active', ' stranded']) expect(seen[o + a], o + a).toBeGreaterThan(5);
    });
  });

  describe('T-257 a deliberate fault is found', () => {
    /** The present function with one change, in a database of its own. */
    const faulty = async (name: string, from: string | RegExp, to: string) => {
      const text = definition(NEW, name);
      const changed = text.replace(from, to);
      expect(changed).not.toBe(text);
      const db = await own.copy(base);
      await query(db, changed);
      return db;
    };
    it('A1 without the deletion condition', async () => {
      const a = await faulty(INELIGIBILITY, ' or d.deletion_requested_at is not null', '');
      expect(await connected(a, (t) => results(t, INELIGIBILITY, 0))).not.toEqual(RESULTS);
      expect((await connected(a, requests))['of no PIF, marked']).toBe('credit');
    });
    it('A2 with the condition inverted', async () => {
      const db = await faulty(
        'app.request_generation_impl',
        'if not v_new then\n      if exists',
        'if v_new then\n      if exists',
      );
      const found = await connected(db, async (t) => {
        const { x } = await unsettled(t);
        return t.h.errorOf(t.s.ask(x, 'c', 'm'));
      });
      expect(found).not.toContain('CREDIT_SETTLING');
    });
    it.each([
      ['the outer condition on the credit', ' and v_attempt.reservation_id is null then', ' then'],
      ['the kind of the version', " and v.charge_type <> 'credit'", ''],
      [
        'the credit of the version',
        /and not exists \(select 1 from public\.credit_reservations r\s[^)]*\([^)]*\)\)/,
        '',
      ],
      ['the end of its job', " and j.status in ('succeeded', 'dead', 'cancelled')", ''],
      ['another job that names it', /and not exists \(select 1 from public\.jobs j\s[\s\S]*?v_attempt\.id::text\)/, ''],
    ])('A3 without %s', async (_label, from, to) => {
      const db = await faulty('app.classify_generation', from, to);
      const found = await connected(db, (t) => answers(t, 'app.classify_generation'));
      expect(Object.entries(found).filter(([name, k]) => k !== EXPECTED(name))).not.toEqual([]);
    });
    it('without a fault nothing is found', async () => {
      const t = await connect(await own.copy(base));
      try {
        const found = await answers(t, 'app.classify_generation');
        expect(Object.entries(found).filter(([name, k]) => k !== EXPECTED(name))).toEqual([]);
      } finally {
        await t.h.pool.end();
      }
    });
  });
});
