/**
 * Migrations 20270101003975 (owner-only administrators, the person in the change history) and
 * 20270101003980 (which CPSR counts, the formula a declaration covers, the limit for trying a version
 * again, the switch for the worker), with their guarded rollbacks.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asAnon,
  asService,
  asUser,
  attachDeclaredCpsr,
  buyPack,
  createPifRecord,
  createUser,
  currentCpsrId,
  hash,
  one,
  pool,
  requestGen,
  runGeneration,
  sql,
  svc,
  type TestUser,
} from './helpers';

const ROLLBACK = (name: string) => readFileSync(`supabase/rollback/${name}.down.sql`, 'utf8');
const M3975 = ROLLBACK('20270101003975_owner_only_admins_and_history_actor');
const M3980 = ROLLBACK('20270101003980_cpsr_selection_and_generation_limits');

let A: TestUser;
const statusOf = async (recordId: string) =>
  (await one<{ s: string }>(`select cpsr_status::text as s from public.pif_records where id = $1`, [recordId])).s;
const declared = async (id: string) =>
  (await one<{ d: boolean }>(`select cpsr_signed_declaration as d from public.pif_documents where id = $1`, [id])).d;

/** An available CPSR that replaces another one, one minute later. */
async function replaceCpsr(oldId: string, status = 'available', bucket = 'documents') {
  return (
    await one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, uploaded_at, supersedes_id)
       select organisation_id, pif_record_id, kind, $4, $2, 'newer.pdf', mime_type, size_bytes, $3, $5::public.document_status,
              uploaded_at + interval '1 minute', id from public.pif_documents where id = $1 returning id`,
      [oldId, `x/${randomUUID()}.pdf`, hash(randomUUID()), bucket, status],
    )
  ).id;
}
const withhold = (id: string) => svc('record_integrity_check', [id, false, 'sweep']);
const declare = (id: string) => svc('declare_cpsr', [A.orgId, A.userId, id, 'Dr A. Assessor (fictional)', true]);

beforeAll(async () => {
  A = await createUser();
  await sql(`update app.feature_flags set enabled = true where key = 'pdf_generation'`);
});
afterAll(async () => {
  await sql(`update app.feature_flags set enabled = false where key = 'pdf_generation'`);
  await pool.end();
});

describe('3975: only an owner makes someone an administrator', () => {
  const setRole = (actor: string, userId: string, role: string) =>
    asUser(actor, (c) =>
      c.query(
        `update public.organisation_members set role = $3::public.member_role
          where organisation_id = $1 and user_id = $2 returning role::text`,
        [A.orgId, userId, role],
      ),
    );

  it('an administrator manages viewers and editors, and can lower or remove another administrator', async () => {
    const [admin, other, viewer] = await Promise.all([createUser(), createUser(), createUser()]);
    await addMember(A.orgId, admin.userId, 'admin');
    await addMember(A.orgId, other.userId, 'admin');
    await addMember(A.orgId, viewer.userId, 'viewer');
    await expect(setRole(admin.userId, viewer.userId, 'admin')).rejects.toThrow(/row-level security/);
    await expect(setRole(admin.userId, viewer.userId, 'owner')).rejects.toThrow(/row-level security/);
    expect((await setRole(admin.userId, viewer.userId, 'editor')).rows).toEqual([{ role: 'editor' }]);
    expect((await setRole(admin.userId, other.userId, 'editor')).rows).toEqual([{ role: 'editor' }]);
    expect((await setRole(admin.userId, A.userId, 'viewer')).rows).toEqual([]);
    // An owner can.
    expect((await setRole(A.userId, viewer.userId, 'admin')).rows).toEqual([{ role: 'admin' }]);
  });
});

describe('3975: the change history names who changed a formula', () => {
  it('a server function records the person it checked; nobody else, and never across transactions', async () => {
    const r = await createPifRecord(A.orgId);
    const editor = await createUser();
    await addMember(A.orgId, editor.userId, 'editor');
    const f = await svc<string>('create_formulation', [A.orgId, editor.userId, r.productId, 'v1', null]);
    await svc('save_formulation_ingredients', [
      A.orgId,
      editor.userId,
      f,
      0,
      JSON.stringify([{ inci_name: 'Aqua', concentration_value: 100, concentration_unit: '%' }]),
    ]);
    const rows = await sql<{ table_name: string; actor_user_id: string | null }>(
      `select distinct table_name, actor_user_id from public.change_history
        where organisation_id = $1 and (row_id = $2 or new_values ->> 'formulation_id' = $2::text) order by 1`,
      [A.orgId, f],
    );
    expect(rows).toEqual([
      { table_name: 'ingredients', actor_user_id: editor.userId },
      { table_name: 'product_formulations', actor_user_id: editor.userId },
    ]);
    // A change without a checked person stays without one.
    await sql(`update public.product_formulations set notes = 'system' where id = $1`, [f]);
    expect(
      await one(
        `select actor_user_id from public.change_history where row_id = $1 and new_values ->> 'notes' = 'system'`,
        [f],
      ),
    ).toEqual({ actor_user_id: null });
  });

  it('a person checked in one organisation is not recorded for another; a session always wins', async () => {
    const other = await createUser();
    const p = (
      await one<{ id: string }>(`insert into public.products (organisation_id, name) values ($1, 'X') returning id`, [
        other.orgId,
      ])
    ).id;
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`select app.require_role($1, $2, 'editor')`, [A.orgId, A.userId]);
      await c.query(`update public.products set name = 'Y' where id = $1`, [p]);
      await c.query(`select app.require_role($1, $2, 'editor')`, [other.orgId, other.userId]);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A.userId })]);
      await c.query(`update public.products set name = 'Z' where id = $1`, [p]);
      await c.query('commit');
    } finally {
      c.release();
    }
    expect(
      await sql(
        `select new_values ->> 'name' as name, actor_user_id from public.change_history
          where row_id = $1 and operation = 'update' order by id`,
        [p],
      ),
    ).toEqual(
      expect.arrayContaining([
        { name: 'Y', actor_user_id: null },
        { name: 'Z', actor_user_id: A.userId },
      ]),
    );
  });
});

describe('3980: which CPSR counts', () => {
  it('a withheld replacement never brings the earlier CPSR back; a new upload does resolve it', async () => {
    const r = await createPifRecord(A.orgId, 'GB', { eligible: true });
    const newer = await replaceCpsr(r.cpsrId!);
    await declare(newer);
    expect([await currentCpsrId(r.recordId), await statusOf(r.recordId)]).toEqual([newer, 'uploaded_declared_signed']);
    await withhold(newer);
    expect([await currentCpsrId(r.recordId), await statusOf(r.recordId)]).toEqual([null, 'missing']);
    await expect(
      requestGen(A, r.recordId, 'c', 'm', { withoutCpsr: true, docs: [r.cpsrId!], skipCompleteness: true }),
    ).rejects.toThrow(/NOT_ELIGIBLE/);
    const fresh = await attachDeclaredCpsr(A.orgId, r.recordId);
    expect([await currentCpsrId(r.recordId), await statusOf(r.recordId)]).toEqual([fresh, 'uploaded_declared_signed']);
  });

  it('an upload that failed before it was in use replaces nothing', async () => {
    const r = await createPifRecord(A.orgId, 'GB', { eligible: true });
    await replaceCpsr(r.cpsrId!, 'integrity_failed', 'quarantine');
    await replaceCpsr(r.cpsrId!, 'rejected', 'quarantine');
    expect(await currentCpsrId(r.recordId)).toBe(r.cpsrId);
  });

  it('of several CPSRs that do not replace each other the newest counts, and only that one can be included', async () => {
    const r = await createPifRecord(A.orgId, 'GB', { eligible: true });
    await sql(`update public.pif_documents set uploaded_at = uploaded_at - interval '1 day' where id = $1`, [
      r.cpsrId,
    ]).catch(() => {});
    const second = await attachDeclaredCpsr(A.orgId, r.recordId);
    expect(await currentCpsrId(r.recordId)).toBe(second);
    await expect(requestGen(A, r.recordId, 'c', 'm', { docs: [r.cpsrId!] })).rejects.toThrow(
      /NOT_ELIGIBLE: cpsr_not_included/,
    );
    await expect(requestGen(A, r.recordId, 'c', 'm')).rejects.not.toThrow(/cpsr_not_included/);
  });
});

describe('3980: a declaration covers the formula it was made for', () => {
  const items = (conc: number, extra: Record<string, unknown> = {}) =>
    JSON.stringify([
      { inci_name: 'Aqua', concentration_value: 100 - conc, concentration_unit: '%', function: 'Solvent' },
      { inci_name: 'Glycerin', concentration_value: conc, concentration_unit: '%', ...extra },
    ]);
  async function setup() {
    const r = await createPifRecord(A.orgId);
    const f = await svc<string>('create_formulation', [A.orgId, A.userId, r.productId, 'v1', null]);
    let rev = await svc<number>('save_formulation_ingredients', [A.orgId, A.userId, f, 0, items(5)]);
    await sql(`update public.pif_records set formulation_id = $2 where id = $1`, [r.recordId, f]);
    const cpsr = await attachDeclaredCpsr(A.orgId, r.recordId);
    const save = async (body: string) => {
      rev = await svc<number>('save_formulation_ingredients', [A.orgId, A.userId, f, rev, body]);
    };
    return { ...r, f, cpsr, save };
  }

  it('a changed concentration clears it and is audited; the customer confirms again', async () => {
    const r = await setup();
    await r.save(items(6));
    expect([await declared(r.cpsr), await statusOf(r.recordId)]).toEqual([false, 'uploaded_pending_declaration']);
    expect(
      await one(
        `select metadata ->> 'reason' as reason from public.audit_logs
          where target_id = $1 and action = 'cpsr.declaration_reset'`,
        [r.cpsr],
      ),
    ).toEqual({ reason: 'formula changed' });
    await declare(r.cpsr);
    expect([await declared(r.cpsr), await statusOf(r.recordId)]).toEqual([true, 'uploaded_declared_signed']);
    await r.save(items(6));
    expect(await declared(r.cpsr)).toBe(true);
  });

  it('supplier, function, letter case and order do not clear it', async () => {
    const r = await setup();
    await r.save(items(5, { inci_name: 'GLYCERIN', supplier_name: 'Other Ltd', function: 'Humectant' }));
    await r.save(JSON.stringify((JSON.parse(items(5)) as unknown[]).reverse()));
    expect([await declared(r.cpsr), await statusOf(r.recordId)]).toEqual([true, 'uploaded_declared_signed']);
  });

  it('another formula version clears it only when the formula differs; an added ingredient does', async () => {
    const r = await setup();
    const copy = await svc<string>('create_formulation', [A.orgId, A.userId, r.productId, 'v2', r.f]);
    await sql(`update public.pif_records set formulation_id = $2 where id = $1`, [r.recordId, copy]);
    expect(await declared(r.cpsr)).toBe(true);
    await sql(`update public.pif_records set formulation_id = null where id = $1`, [r.recordId]);
    expect(await declared(r.cpsr)).toBe(false);
    const q = await setup();
    await q.save(JSON.stringify([...(JSON.parse(items(5)) as unknown[]), { inci_name: 'Parfum' }]));
    expect(await declared(q.cpsr)).toBe(false);
  });

  it('an earlier CPSR that counts again after a deletion request is checked against the formula as it is now', async () => {
    const r = await setup();
    const newer = await replaceCpsr(r.cpsr);
    await declare(newer);
    await r.save(items(7)); // clears the current one only
    await declare(newer);
    expect(await declared(r.cpsr)).toBe(true);
    await svc('request_document_deletion', [A.orgId, A.userId, newer, 'Uploaded by mistake']);
    expect(await currentCpsrId(r.recordId)).toBe(r.cpsr);
    expect([await declared(r.cpsr), await statusOf(r.recordId)]).toEqual([false, 'uploaded_pending_declaration']);
  });

  it('a formula change while an earlier declared CPSR comes back: cleared, and nobody is refused by a deadlock', async () => {
    for (let n = 0; n < 25; n++) {
      const r = await setup();
      const newer = await replaceCpsr(r.cpsr); // not declared
      const results = await Promise.allSettled([
        r.save(items(6)),
        svc('request_document_deletion', [A.orgId, A.userId, newer, 'Uploaded by mistake']),
      ]);
      expect(results.map((x) => (x.status === 'rejected' ? String(x.reason) : 'ok'))).toEqual(['ok', 'ok']);
      expect(await currentCpsrId(r.recordId)).toBe(r.cpsr);
      expect([await declared(r.cpsr), await statusOf(r.recordId)]).toEqual([false, 'uploaded_pending_declaration']);
    }
  });

  it('a formula change while the declared CPSR is withheld or deleted: no deadlock', async () => {
    for (let n = 0; n < 25; n++) {
      const r = await setup();
      const results = await Promise.allSettled([
        r.save(items(6)),
        n % 2 ? withhold(r.cpsr) : svc('request_document_deletion', [A.orgId, A.userId, r.cpsr, 'Uploaded by mistake']),
      ]);
      expect(results.map((x) => (x.status === 'rejected' ? String(x.reason) : 'ok'))).toEqual(['ok', 'ok']);
      expect(await statusOf(r.recordId)).toBe('missing');
    }
  });

  it('two people changing the formula and declaring at the same time never leave a stale declaration', async () => {
    for (let n = 0; n < 25; n++) {
      const r = await setup();
      await r.save(items(8));
      await Promise.allSettled([declare(r.cpsr), r.save(items(9 + n))]);
      const s = await one<{ d: boolean; same: boolean | null }>(
        `select d.cpsr_signed_declaration as d, f.formula_fingerprint = app.formula_fingerprint($2) as same
           from public.pif_documents d left join app.cpsr_formula_declarations f on f.document_id = d.id where d.id = $1`,
        [r.cpsr, r.f],
      );
      expect(s.d && !s.same).toBe(false);
    }
  });
});

describe('3980: trying the same version again', () => {
  it('five attempts in 24 hours, the sixth is refused with nothing reserved; later it works', async () => {
    const r = await createPifRecord(A.orgId, 'GB', { eligible: true });
    await buyPack(A.orgId, 'credits_1', 129);
    const go = () => requestGen(A, r.recordId, 'content', 'material');
    for (let n = 0; n < 5; n++) await runGeneration((await go()).generation_job_id as string, 'fatal');
    const held = `select count(*)::int as n from public.credit_reservations where organisation_id = $1 and status = 'held'`;
    await expect(go()).rejects.toThrow(/ATTEMPT_LIMIT/);
    expect(await one(held, [A.orgId])).toEqual({ n: 0 });
    await sql(
      `update public.generation_jobs set created_at = created_at - interval '25 hours' where pif_record_id = $1`,
      [r.recordId],
    );
    await runGeneration((await go()).generation_job_id as string);
  });
});

describe('3980: privileges, switch and rollback', () => {
  it('only the server reads the switch; the fingerprints are not readable through the API', async () => {
    expect(await svc('generation_switched_on', [])).toBe(true);
    await expect(asAnon((c) => c.query('select public.generation_switched_on()'))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId, (c) => c.query('select public.generation_switched_on()'))).rejects.toThrow(
      /permission denied/,
    );
    for (const as of [asService, asAnon]) {
      await expect(as((c) => c.query('select * from app.cpsr_formula_declarations'))).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it.each([
    ['3980', M3980],
    ['3975', M3975],
  ])(
    'the rollback of %s refuses without the development guard, and restores the earlier functions',
    async (n, down) => {
      const c = await pool.connect();
      const defs = () =>
        c.query<{ d: string }>(
          `select md5(pg_get_functiondef(p.oid)) as d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'app' and proname in ('current_cpsr', 'generation_ineligibility', 'require_role', 'record_change')
          order by proname`,
        );
      try {
        await c.query('begin');
        const before = (await defs()).rows;
        await c.query('savepoint s');
        await expect(c.query(down)).rejects.toThrow(`M${n}_ROLLBACK_REFUSED`);
        await c.query('rollback to s');
        await c.query(`select set_config('pif.allow_pre_${n}_rollback', 'development', true)`);
        await c.query(down);
        expect((await defs()).rows.filter((x, i) => x.d !== before[i].d)).toHaveLength(2);
        await c.query('savepoint s');
        await expect(c.query(down)).rejects.toThrow(`M${n}_ROLLBACK: migration`);
      } finally {
        await c.query('rollback');
        c.release();
      }
    },
  );
});
