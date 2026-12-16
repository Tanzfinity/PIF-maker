/**
 * Milestone 2 records: optimistic concurrency (autosave never silently overwrites newer changes),
 * PIF record set-up, wizard section links, ingredients, membership audit, completeness results.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, asUser, createPifRecord, createUser, errorOf, one, pool, sql, svc, type TestUser } from './helpers';

afterAll(() => pool.end());

let A: TestUser;
let B: TestUser;
let editor: TestUser;
let viewer: TestUser;

beforeAll(async () => {
  A = await createUser('Records A');
  B = await createUser('Records B');
  editor = await createUser();
  viewer = await createUser();
  await addMember(A.orgId, editor.userId, 'editor');
  await addMember(A.orgId, viewer.userId, 'viewer');
});

const section = (recordId: string, step: number) =>
  one<{ id: string; revision: number; data: Record<string, unknown> }>(
    `select id, revision, data from public.pif_sections where pif_record_id = $1 and step = $2`,
    [recordId, step],
  );

describe('PIF record set-up', () => {
  it('creates seven sections, with step 1 pre-filled from the product', async () => {
    const { recordId } = await createPifRecord(A.orgId, 'NI');
    const rows = await sql<{ step: number }>(
      `select step from public.pif_sections where pif_record_id = $1 order by step`,
      [recordId],
    );
    expect(rows.map((r) => r.step)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect((await section(recordId, 1)).data.name).toMatch(/^Product /);
  });

  it('refuses a regulatory profile of another market', async () => {
    const p = await one<{ id: string }>(
      `insert into public.products (organisation_id, name) values ($1, 'P') returning id`,
      [A.orgId],
    );
    const gb = await one<{ id: string }>(`select id from public.regulatory_profiles where market = 'GB'`);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(
            `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id) values ($1, $2, 'EU', $3)`,
            [A.orgId, p.id, gb.id],
          ),
        ),
      ),
    ).toMatch(/INVALID_PROFILE/);
  });

  it('a GB, an NI and an EU record can exist for the same product, one active record per market', async () => {
    const p = await one<{ id: string }>(
      `insert into public.products (organisation_id, name) values ($1, 'Multi') returning id`,
      [A.orgId],
    );
    for (const market of ['GB', 'NI', 'EU']) {
      await asUser(A.userId, (c) =>
        c.query(
          `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
           select $1, $2, $3::public.market, id from public.regulatory_profiles where market = $3::public.market`,
          [A.orgId, p.id, market],
        ),
      );
    }
    expect(
      await errorOf(
        pool.query(
          `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
           select $1, $2, 'GB', id from public.regulatory_profiles where market = 'GB'`,
          [A.orgId, p.id],
        ),
      ),
    ).toMatch(/duplicate key/);
  });
});

describe('autosave conflicts', () => {
  it('a save based on the current revision succeeds; a stale or blind save fails with CONFLICT', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const s = await section(recordId, 4);
    // Two browser tabs load revision 0.
    const save = (u: TestUser, rev: number, method: string) =>
      asUser(u.userId, (c) =>
        c.query(`update public.pif_sections set data = $2, revision = $3 where id = $1`, [
          s.id,
          JSON.stringify({ method }),
          rev,
        ]),
      );
    await save(A, s.revision + 1, 'first tab');
    expect(await errorOf(save(editor, s.revision + 1, 'second tab, stale'))).toMatch(/CONFLICT/);
    // A blind write (revision not advanced) is refused too.
    expect(await errorOf(save(editor, s.revision, 'blind'))).toMatch(/CONFLICT/);
    expect((await section(recordId, 4)).data).toEqual({ method: 'first tab' });
    // After reloading, the second tab can save on top of the newer revision.
    const fresh = await section(recordId, 4);
    await save(editor, fresh.revision + 1, 'second tab, reloaded');
    expect((await section(recordId, 4)).data).toEqual({ method: 'second tab, reloaded' });
  });

  it('applies to products, Responsible Persons, formulations and the organisation profile', async () => {
    const p = await one<{ id: string; revision: number }>(
      `insert into public.products (organisation_id, name) values ($1, 'Rev') returning id, revision`,
      [A.orgId],
    );
    await asUser(A.userId, (c) => c.query(`update public.products set name = 'a', revision = 1 where id = $1`, [p.id]));
    expect(
      await errorOf(
        asUser(A.userId, (c) => c.query(`update public.products set name = 'b', revision = 1 where id = $1`, [p.id])),
      ),
    ).toMatch(/CONFLICT/);
    const org = await one<{ revision: number }>(`select revision from public.organisations where id = $1`, [A.orgId]);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(`update public.organisations set name = 'x', revision = $2 where id = $1`, [A.orgId, org.revision]),
        ),
      ),
    ).toMatch(/CONFLICT/);
    await asUser(A.userId, (c) =>
      c.query(`update public.organisations set name = 'Records A Ltd', revision = $2 where id = $1`, [
        A.orgId,
        org.revision + 1,
      ]),
    );
  });

  it('server functions bump revisions automatically', async () => {
    const { productId } = await createPifRecord(A.orgId);
    const f = await svc<string>('create_formulation', [A.orgId, A.userId, productId, 'v1', null]);
    const r0 = (await one<{ revision: number }>(`select revision from public.product_formulations where id = $1`, [f]))
      .revision;
    const r1 = await svc<number>('save_formulation_ingredients', [
      A.orgId,
      A.userId,
      f,
      r0,
      JSON.stringify([{ inci_name: 'AQUA', concentration_value: 70 }]),
    ]);
    expect(r1).toBe(r0 + 1);
  });
});

describe('wizard sections link the Responsible Person and formulation safely', () => {
  it('mirrors valid choices onto the record and rejects foreign or mismatched ones', async () => {
    const { recordId, productId } = await createPifRecord(A.orgId);
    const other = await createPifRecord(A.orgId);
    const rp = await one<{ id: string }>(
      `insert into public.responsible_persons (organisation_id, name, address, country) values ($1, 'RP', '1 St', 'GB') returning id`,
      [A.orgId],
    );
    const foreignRp = await one<{ id: string }>(
      `insert into public.responsible_persons (organisation_id, name, country) values ($1, 'B RP', 'GB') returning id`,
      [B.orgId],
    );
    const f = await svc<string>('create_formulation', [A.orgId, A.userId, productId, null, null]);
    const otherF = await svc<string>('create_formulation', [A.orgId, A.userId, other.productId, null, null]);

    const set = async (step: number, data: Record<string, unknown>) => {
      const s = await section(recordId, step);
      return asUser(A.userId, (c) =>
        c.query(`update public.pif_sections set data = $2, revision = $3 where id = $1`, [
          s.id,
          JSON.stringify(data),
          s.revision + 1,
        ]),
      );
    };
    expect(await errorOf(set(2, { responsible_person_id: foreignRp.id }))).toMatch(/INVALID_REFERENCE/);
    expect(await errorOf(set(2, { responsible_person_id: 'not-a-uuid' }))).toMatch(/INVALID_REFERENCE/);
    expect(await errorOf(set(3, { formulation_id: otherF }))).toMatch(/INVALID_REFERENCE/);
    await set(2, { responsible_person_id: rp.id, manufacturer_name: 'Maker' });
    await set(3, { formulation_id: f });
    const rec = await one(
      `select responsible_person_id, formulation_id, last_autosaved_at is not null as saved from public.pif_records where id = $1`,
      [recordId],
    );
    expect(rec).toEqual({ responsible_person_id: rp.id, formulation_id: f, saved: true });
  });

  it('customers cannot set record links, statuses or sections directly', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    for (const q of [
      `update public.pif_records set formulation_id = null where id = '${recordId}'`,
      `update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = '${recordId}'`,
      `insert into public.pif_sections (organisation_id, pif_record_id, step) values ('${A.orgId}', '${recordId}', 1)`,
      `delete from public.pif_sections where pif_record_id = '${recordId}'`,
      `insert into public.ingredients (organisation_id, formulation_id, position, inci_name) values ('${A.orgId}', '${randomUUID()}', 0, 'X')`,
    ]) {
      expect(await errorOf(asUser(A.userId, (c) => c.query(q))), q).toMatch(/permission denied/);
    }
    // Moving between steps is allowed.
    const r = await asUser(A.userId, (c) =>
      c.query(`update public.pif_records set current_step = 3 where id = $1`, [recordId]),
    );
    expect(r.rowCount).toBe(1);
  });

  it('viewers cannot save sections', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const s = await section(recordId, 1);
    const r = await asUser(viewer.userId, (c) =>
      c.query(`update public.pif_sections set data = '{}', revision = $2 where id = $1`, [s.id, s.revision + 1]),
    );
    expect(r.rowCount).toBe(0);
  });

  it('records each changed field in the change history, without autosave bookkeeping', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const s = await section(recordId, 6);
    await asUser(editor.userId, (c) =>
      c.query(
        `update public.pif_sections set data = '{"animal_testing_statement":"None"}', revision = $2 where id = $1`,
        [s.id, s.revision + 1],
      ),
    );
    const h = await one<{ changed_fields: string[]; actor_user_id: string }>(
      `select changed_fields, actor_user_id from public.change_history where row_id = $1 order by id desc limit 1`,
      [s.id],
    );
    expect(h.changed_fields).toEqual(['data', 'updated_by']);
    expect(h.actor_user_id).toBe(editor.userId);
    const recHistory = await sql<{ changed_fields: string[] }>(
      `select changed_fields from public.change_history where row_id = $1 and operation = 'update'`,
      [recordId],
    );
    expect(recHistory.every((r) => !r.changed_fields.includes('last_autosaved_at'))).toBe(true);
  });
});

describe('formulations and ingredients', () => {
  it('numbers versions, copies ingredients, and saves the list atomically with conflict detection', async () => {
    const { productId } = await createPifRecord(A.orgId);
    const f1 = await svc<string>('create_formulation', [A.orgId, editor.userId, productId, 'Original', null]);
    const items = [
      { inci_name: 'AQUA', concentration_value: 70, concentration_original: '70 %', function: 'Solvent' },
      { inci_name: 'GLYCERIN', concentration_value: 5, supplier_name: 'Supplier Ltd' },
      { inci_name: 'PARFUM', concentration_value: null },
    ];
    await svc('save_formulation_ingredients', [A.orgId, editor.userId, f1, 0, JSON.stringify(items)]);
    expect(
      await errorOf(svc('save_formulation_ingredients', [A.orgId, editor.userId, f1, 0, JSON.stringify(items)])),
    ).toMatch(/CONFLICT/);

    const rows = await sql<{ id: string; inci_name: string; position: number }>(
      `select id, inci_name, position from public.ingredients where formulation_id = $1 order by position`,
      [f1],
    );
    expect(rows.map((r) => r.inci_name)).toEqual(['AQUA', 'GLYCERIN', 'PARFUM']);
    // Reorder, edit, remove one, add one; ids are kept for unchanged rows.
    await svc('save_formulation_ingredients', [
      A.orgId,
      editor.userId,
      f1,
      1,
      JSON.stringify([
        { id: rows[1].id, inci_name: 'GLYCERIN', concentration_value: 4 },
        { id: rows[0].id, inci_name: 'AQUA', concentration_value: 71 },
        { inci_name: 'TOCOPHEROL', concentration_value: 0.5 },
      ]),
    ]);
    const after = await sql<{ id: string; inci_name: string }>(
      `select id, inci_name from public.ingredients where formulation_id = $1 order by position`,
      [f1],
    );
    expect(after.map((r) => r.inci_name)).toEqual(['GLYCERIN', 'AQUA', 'TOCOPHEROL']);
    expect(after[0].id).toBe(rows[1].id);

    const f2 = await svc<string>('create_formulation', [A.orgId, editor.userId, productId, 'Copy', f1]);
    const v = await one<{ version_no: number; n: number }>(
      `select version_no, (select count(*)::int from public.ingredients where formulation_id = f.id) as n
         from public.product_formulations f where id = $1`,
      [f2],
    );
    expect(v).toEqual({ version_no: 2, n: 3 });
  });

  it('enforces roles and organisation ownership; invalid values are rejected by the database', async () => {
    const { productId } = await createPifRecord(A.orgId);
    expect(await errorOf(svc('create_formulation', [A.orgId, viewer.userId, productId, null, null]))).toMatch(
      /FORBIDDEN/,
    );
    expect(await errorOf(svc('create_formulation', [B.orgId, B.userId, productId, null, null]))).toMatch(/NOT_FOUND/);
    const f = await svc<string>('create_formulation', [A.orgId, A.userId, productId, null, null]);
    expect(await errorOf(svc('save_formulation_ingredients', [B.orgId, B.userId, f, 0, '[]']))).toMatch(/NOT_FOUND/);
    expect(
      await errorOf(
        svc('save_formulation_ingredients', [
          A.orgId,
          A.userId,
          f,
          0,
          JSON.stringify([{ inci_name: 'X', concentration_value: 150 }]),
        ]),
      ),
    ).toMatch(/check constraint/);
    expect(
      await errorOf(
        svc('save_formulation_ingredients', [A.orgId, A.userId, f, 0, JSON.stringify([{ inci_name: '' }])]),
      ),
    ).toMatch(/check constraint/);
  });
});

describe('membership audit', () => {
  it('records added members, role changes and removals', async () => {
    const u = await createUser();
    await addMember(A.orgId, u.userId, 'viewer');
    await pool.query(
      `update public.organisation_members set role = 'editor' where organisation_id = $1 and user_id = $2`,
      [A.orgId, u.userId],
    );
    await pool.query(`delete from public.organisation_members where organisation_id = $1 and user_id = $2`, [
      A.orgId,
      u.userId,
    ]);
    const rows = await sql<{ action: string; metadata: Record<string, string> }>(
      `select action, metadata from public.audit_logs where organisation_id = $1 and target_id = $2 order by created_at, id`,
      [A.orgId, u.userId],
    );
    expect(rows.map((r) => r.action).sort()).toEqual(['member.added', 'member.removed', 'member.role_changed']);
    expect(rows.find((r) => r.action === 'member.role_changed')?.metadata).toEqual({ from: 'viewer', to: 'editor' });
  });
});

describe('completeness results', () => {
  it('stores results and never records "documentation supplied" without a declared CPSR', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const status = await svc<string>('record_completeness', [
      A.orgId,
      recordId,
      'completeness-v1',
      true,
      JSON.stringify([{ code: 'PRODUCT.NAME', severity: 'blocking', outcome: 'pass', message: 'Present' }]),
    ]);
    expect(status).toBe('incomplete');
    const v = await one<{ n: number; linked: boolean }>(
      `select count(*)::int as n, bool_and(rule_id is not null) as linked from public.validation_results where pif_record_id = $1`,
      [recordId],
    );
    expect(v).toEqual({ n: 1, linked: true });
    expect(await errorOf(svc('record_completeness', [B.orgId, recordId, 'v1', false, '[]']))).toMatch(/NOT_FOUND/);
  });

  it('draft rules exist for GB, NI and EU and none is approved', async () => {
    const rows = await sql<{ market: string; status: string; n: number }>(
      `select p.market, p.status, count(r.id)::int as n from public.regulatory_profiles p
         join public.regulatory_rules r on r.profile_id = p.id group by p.market, p.status order by p.market`,
    );
    expect(rows).toEqual([
      { market: 'GB', status: 'draft', n: 18 },
      { market: 'NI', status: 'draft', n: 18 },
      { market: 'EU', status: 'draft', n: 18 },
    ]);
  });
});

describe('ownership columns are immutable for customers (migration 12)', () => {
  it('a member of two organisations cannot move a product or Responsible Person between them', async () => {
    const both = await createUser('Two orgs');
    await addMember(A.orgId, both.userId, 'editor');
    const product = await one<{ id: string }>(
      `insert into public.products (organisation_id, name) values ($1, 'Movable?') returning id`,
      [A.orgId],
    );
    const rp = await one<{ id: string }>(
      `insert into public.responsible_persons (organisation_id, name, address, country) values ($1, 'RP', 'Addr', 'GB') returning id`,
      [A.orgId],
    );
    expect(
      await errorOf(
        asUser(both.userId, (c) =>
          c.query(`update public.products set organisation_id = $1, revision = revision + 1 where id = $2`, [
            both.orgId,
            product.id,
          ]),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await errorOf(
        asUser(both.userId, (c) =>
          c.query(`update public.responsible_persons set organisation_id = $1, revision = revision + 1 where id = $2`, [
            both.orgId,
            rp.id,
          ]),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await errorOf(asUser(both.userId, (c) => c.query(`delete from public.products where id = $1`, [product.id]))),
    ).toMatch(/permission denied/);
    // Ordinary edits and archiving still work.
    await asUser(both.userId, (c) =>
      c.query(
        `update public.products set name = 'Renamed', archived_at = now(), revision = revision + 1 where id = $1`,
        [product.id],
      ),
    );
    expect(
      (await one(`select organisation_id, name from public.products where id = $1`, [product.id])).organisation_id,
    ).toBe(A.orgId);
  });
});

describe('job claiming prefers jobs that fit the remaining budget (migration 13)', () => {
  // Since migration 2500 no job may ask for more than 45 s and claim_jobs claims only jobs that fit
  // the budget (tests/integration/jobs/claim-deadlines.test.ts); the ordering is unchanged.
  it('claims a short job before an older long one, and still claims long jobs when nothing else is due', async () => {
    const tag = randomUUID()
      .replace(/[^a-f]/g, '')
      .slice(0, 10); // job kinds are [a-z_]+
    const kinds = [`long_${tag}`, `short_${tag}`];
    const long = await one<{ id: string }>(
      `insert into public.jobs (kind, payload, idempotency_key, run_after, timeout_seconds)
       values ($1, '{}', $2, '1990-01-01', 45) returning id`,
      [kinds[0], randomUUID()],
    );
    const short = await one<{ id: string }>(
      `insert into public.jobs (kind, payload, idempotency_key, run_after, timeout_seconds)
       values ($1, '{}', $2, '1991-01-01', 30) returning id`,
      [kinds[1], randomUUID()],
    );
    const first = await sql<{ id: string }>(`select id from public.claim_jobs('w1', 1, $1, 30)`, [kinds]);
    expect(first.map((r) => r.id)).toEqual([short.id]);
    const second = await sql<{ id: string }>(`select id from public.claim_jobs('w1', 1, $1, 45)`, [kinds]);
    expect(second.map((r) => r.id)).toEqual([long.id]);
  });
});
