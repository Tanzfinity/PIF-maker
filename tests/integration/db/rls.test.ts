/**
 * Organisation isolation and access control. Every customer-owned table is populated for org A,
 * then read and written as an outsider, as each role inside A, and as anonymous.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminImpl,
  addMember,
  asAnon,
  asUser,
  buyPack,
  createPifRecord,
  createUser,
  errorOf,
  hash,
  makePlatformAdmin,
  one,
  pool,
  requestGen,
  runGeneration,
  sql,
  addMonths,
  payInvoice,
  svc,
  type TestUser,
  setGenerationEnabled,
} from './helpers';

// These suites exercise the generation mechanics, so they switch generation on for their run.
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

let A: TestUser; // owner of org A
let B: TestUser; // owner of org B (outsider to A)
let viewer: TestUser;
let editor: TestUser;
let admin: TestUser;
let fx: { recordId: string; productId: string; docId: string; formulationId: string; versionId: string };

beforeAll(async () => {
  A = await createUser('Org A');
  B = await createUser('Org B');
  viewer = await createUser();
  editor = await createUser();
  admin = await createUser();
  await addMember(A.orgId, viewer.userId, 'viewer');
  await addMember(A.orgId, editor.userId, 'editor');
  await addMember(A.orgId, admin.userId, 'admin');

  // Populate every organisation-owned table for A.
  const anchor = new Date(Date.now() - 3_600_000).toISOString();
  // Stage 7.4b: test-mode prices, identical to tests/integration/db/plan-changes-db.test.ts. A's
  // subscription is created as the webhook creates it (observe_subscription, first sight), which
  // also writes its initial subscription_terms row.
  const testPrices: Record<string, [string, number, string]> = {
    plan_monthly: ['price_tplanmonthly', 200, 'month'],
    plan_annual: ['price_tplanannual', 1800, 'year'],
    plan_starter: ['price_tplanstarter', 500, 'month'],
    plan_basic: ['price_tplanbasic', 700, 'month'],
    plan_professional: ['price_tplanprofessional', 1000, 'month'],
    plan_business: ['price_tplanbusiness', 1400, 'month'],
  };
  await svc('sync_stripe_prices', [
    JSON.stringify(
      Object.entries(testPrices).map(([key, [id, amount, interval]]) => ({
        key,
        stripe_price_id: id,
        amount_minor: amount,
        currency: 'gbp',
        interval,
        tax_behavior: 'inclusive',
        active: true,
        livemode: false,
      })),
    ),
  ]);
  const sub = { subId: `sub_${randomUUID()}`, end: addMonths(anchor, 1) };
  await svc('observe_subscription', [
    A.orgId,
    sub.subId,
    testPrices.plan_monthly[0],
    'plan_monthly',
    'active',
    anchor,
    anchor,
    sub.end,
    false,
    null,
    'webhook',
    null,
  ]);
  await payInvoice(A.orgId, sub.subId, anchor, sub.end, 200);
  // Stage 7.4a: an anchor change reported by Stripe (subscription_changes) and its resolution by a
  // platform administrator (subscription_change_resolutions). The staff user belongs to no role of A.
  await svc('observe_subscription', [
    A.orgId,
    sub.subId,
    'price_fixture',
    'plan_monthly',
    'active',
    new Date(Date.now() - 1_800_000).toISOString(),
    anchor,
    sub.end,
    false,
    null,
    'webhook',
    null,
  ]);
  const staff = await createUser();
  await makePlatformAdmin(staff.userId);
  const change = await one<{ id: string }>(`select id from public.subscription_changes where organisation_id = $1`, [
    A.orgId,
  ]);
  await adminImpl('resolve_subscription_change', [change.id, staff.userId, 'stored_terms_kept', 'Fixture resolution']);
  // A plan change request (plan_change_requests) through begin_plan_change. The plan_changes switch
  // is on only for this call in the local test database and is switched off again at once.
  await pool.query(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
  try {
    await svc('begin_plan_change', [
      A.orgId,
      A.userId,
      'plan_starter',
      'rls-fixture-confirmation',
      randomUUID(),
      JSON.stringify({
        subscription_id: sub.subId,
        status: 'active',
        price: testPrices.plan_monthly[0],
        anchor,
        current_period_end: sub.end,
        cancel_at: null,
        cancel_at_period_end: false,
        schedule: null,
      }),
    ]);
  } finally {
    await pool.query(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
  }
  await buyPack(A.orgId, 'credits_5', 645);
  // Stage 7.2: a real signup grant for A (signup_credit_grants and its lot). The switch is on only for
  // this call in the local test database and is switched off again at once.
  await pool.query(`update auth.users set email_confirmed_at = now() where id = $1`, [A.userId]);
  await pool.query(`update app.feature_flags set enabled = true where key = 'signup_credits'`);
  try {
    await svc('ensure_current_allowance', [A.orgId]);
  } finally {
    await pool.query(`update app.feature_flags set enabled = false where key = 'signup_credits'`);
  }
  const { recordId, productId } = await createPifRecord(A.orgId);
  const rp = await one<{ id: string }>(
    `insert into public.responsible_persons (organisation_id, name, country) values ($1, 'RP Ltd', 'GB') returning id`,
    [A.orgId],
  );
  const f = await one<{ id: string }>(
    `insert into public.product_formulations (organisation_id, product_id, version_no) values ($1, $2, 1) returning id`,
    [A.orgId, productId],
  );
  await pool.query(
    `insert into public.ingredients (organisation_id, formulation_id, position, inci_name, concentration_value) values ($1, $2, 1, 'AQUA', 70)`,
    [A.orgId, f.id],
  );
  await pool.query(
    `insert into public.product_labels (organisation_id, product_id, name) values ($1, $2, 'Jar label')`,
    [A.orgId, productId],
  );
  await pool.query(`update public.pif_records set formulation_id = $2, responsible_person_id = $3 where id = $1`, [
    recordId,
    f.id,
    rp.id,
  ]);
  // The seven wizard sections are created by the database with the record.
  await pool.query(`update public.pif_sections set data = '{"name":"Cream"}' where pif_record_id = $1 and step = 1`, [
    recordId,
  ]);
  const doc = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256, status, cpsr_signed_declaration, cpsr_assessor_name)
     values ($1, $2, 'cpsr', 'documents', $3, 'cpsr.pdf', 'application/pdf', 100, $4, 'available', true, 'Dr A. Assessor (fictional)') returning id`,
    [A.orgId, recordId, `${A.orgId}/${randomUUID()}.pdf`, hash('cpsr-bytes')],
  );
  await pool.query(`update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = $1`, [recordId]);
  // An extraction from before ADR 0003 Amendment 1 to §3 (new ones are refused by the guards).
  const spec = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256, status)
     values ($1, $2, 'supplier_spec', 'documents', $3, 'spec.pdf', 'application/pdf', 100, $4, 'available') returning id`,
    [A.orgId, recordId, `${A.orgId}/${randomUUID()}.pdf`, hash('spec-bytes')],
  );
  const legacy = await pool.connect();
  try {
    await legacy.query('begin');
    await legacy.query('set local session_replication_role = replica');
    await legacy.query(
      `insert into public.document_extractions (organisation_id, document_id, engine, model, prompt_version, input_sha256, output)
       values ($1, $2, 'document_extraction', 'test-model', 'v1', $3, '{}')`,
      [A.orgId, spec.id, hash('in')],
    );
    await legacy.query('commit');
  } finally {
    legacy.release();
  }
  const r = await requestGen(A, recordId, 'c1', 'm1', { docs: [doc.id] });
  const pdfId = await runGeneration(r.generation_job_id as string);
  await svc('request_pif_export', [A.orgId, A.userId, pdfId]);
  await pool.query(
    `insert into public.validation_results (organisation_id, pif_version_id, rule_code, severity, outcome) values ($1, $2, 'GB-CPSR', 'blocking', 'pass')`,
    [A.orgId, r.version_id],
  );
  await pool.query(
    `insert into public.organisation_invitations (organisation_id, email, role, token_hash, expires_at) values ($1, 'x@example.test', 'editor', $2, now() + interval '7 days')`,
    [A.orgId, hash(randomUUID())],
  );
  // A consent from before ADR 0003 Amendment 1 to §3 (new ones are refused).
  await pool.query(
    `insert into public.organisation_ai_consents (organisation_id, scope, disclosure_version, accepted_by)
     values ($1, 'general_documents', 'ai-notice-v1', $2)`,
    [A.orgId, A.userId],
  );
  await pool.query(
    `insert into public.ai_suggestions (organisation_id, pif_record_id, engine, target, target_step, target_field, label, proposed)
     values ($1, $2, 'document_extraction', 'section_field', 1, 'brand', 'Brand', '"Fixture brand"')`,
    [A.orgId, recordId],
  );
  await pool.query(
    `insert into public.ai_usage_events (organisation_id, engine, outcome) values ($1, 'document_extraction', 'ok')`,
    [A.orgId],
  );
  await pool.query(`update public.products set name = 'Renamed cream' where id = $1`, [productId]);
  await svc('request_data_export', [A.orgId, A.userId]);
  // Milestone 4: a recorded Checkout session and a processed Stripe event for organisation A.
  await svc('record_checkout_session', [
    A.orgId,
    A.userId,
    `cs_test_${randomUUID().replaceAll('-', '')}`,
    'payment',
    'credits_5',
    false,
    new Date(Date.now() + 1_800_000).toISOString(),
  ]);
  const evt = `evt_${randomUUID().replaceAll('-', '')}`;
  await svc('begin_stripe_event', [evt, 'checkout.session.completed', false, '2026-11-18.endive', 'cs_fixture']);
  await svc('finish_stripe_event', [evt, 'processed', A.orgId, null]);
  fx = { recordId, productId, docId: doc.id, formulationId: f.id, versionId: r.version_id as string };
});

async function orgScopedTables() {
  const rows = await sql<{ table_name: string }>(
    `select table_name from information_schema.columns
      where table_schema = 'public' and column_name = 'organisation_id' order by table_name`,
  );
  return rows.map((r) => r.table_name);
}

describe('organisation isolation', () => {
  it('every public table has RLS enabled', async () => {
    const rows = await sql(`select tablename from pg_tables where schemaname = 'public' and not rowsecurity`);
    expect(rows).toEqual([]);
    // Table inventory: 38 after Stage 7.1, + signup_credit_grants (Stage 7.2, migration 3300),
    // + subscription_changes and subscription_change_resolutions (Stage 7.4a, migration 3700),
    // + plan_change_requests and subscription_terms (Stage 7.4b, migration 3800),
    // + platform_admin_changes (N10-1, migration 3880).
    expect((await sql(`select 1 from pg_tables where schemaname = 'public'`)).length).toBe(45);
  });

  it('an outsider sees none of another organisation’s rows in any table', async () => {
    const tables = await orgScopedTables();
    // 30 after Stage 7.1, + signup_credit_grants (Stage 7.2), which is organisation-owned,
    // + subscription_changes and subscription_change_resolutions (Stage 7.4a), both organisation-owned,
    // + plan_change_requests and subscription_terms (Stage 7.4b), both organisation-owned.
    // + product_labels (label maker, migration 3990).
    expect(tables.length).toBe(36);
    for (const t of tables) {
      const out = await asUser(B.userId, async (c) => {
        try {
          return (await c.query(`select count(*)::int as n from public.${t} where organisation_id = $1`, [A.orgId]))
            .rows[0].n as number;
        } catch (e) {
          return (e as Error).message;
        }
      });
      // Either no grant at all (server-only table) or zero visible rows.
      if (typeof out === 'string') expect(out, t).toMatch(/permission denied/);
      else expect(out, t).toBe(0);
    }
  });

  it('the fixture populated every organisation-scoped table, and the owner can read them', async () => {
    const tables = await orgScopedTables();
    for (const t of tables) {
      const n = (
        await one<{ n: number }>(`select count(*)::int as n from public.${t} where organisation_id = $1`, [A.orgId])
      ).n;
      expect(n, `fixture rows in ${t}`).toBeGreaterThan(0);
      const visible = await asUser(A.userId, async (c) => {
        try {
          return (await c.query(`select count(*)::int as n from public.${t} where organisation_id = $1`, [A.orgId]))
            .rows[0].n as number;
        } catch {
          return 'denied';
        }
      });
      if (['jobs', 'stripe_events'].includes(t)) expect(visible, t).toBe('denied');
      else expect(visible, t).toBe(n);
    }
  });

  it('an outsider cannot see the other organisation or its members’ profiles', async () => {
    await asUser(B.userId, async (c) => {
      expect((await c.query(`select 1 from public.organisations where id = $1`, [A.orgId])).rowCount).toBe(0);
      expect((await c.query(`select 1 from public.profiles where id = $1`, [A.userId])).rowCount).toBe(0);
      expect((await c.query(`select 1 from public.profiles where id = $1`, [B.userId])).rowCount).toBe(1);
    });
    await asUser(viewer.userId, async (c) => {
      expect((await c.query(`select 1 from public.profiles where id = $1`, [A.userId])).rowCount).toBe(1);
    });
  });

  it('an outsider cannot write into, update or delete another organisation’s data', async () => {
    expect(
      await errorOf(
        asUser(B.userId, (c) =>
          c.query(`insert into public.products (organisation_id, name) values ($1, 'x')`, [A.orgId]),
        ),
      ),
    ).toMatch(/row-level security/);
    const upd = await asUser(B.userId, (c) =>
      c.query(`update public.products set name = 'hacked' where id = $1`, [fx.productId]),
    );
    expect(upd.rowCount).toBe(0);
    // Document rows are never deleted by customers (D18): deletion is an audited request.
    expect(
      await errorOf(asUser(B.userId, (c) => c.query(`delete from public.pif_documents where id = $1`, [fx.docId]))),
    ).toMatch(/permission denied/);
    // Cross-tenant references are impossible: B cannot attach A's product to B's record.
    const profile = await one<{ id: string }>(`select id from public.regulatory_profiles where market = 'EU' limit 1`);
    expect(
      await errorOf(
        asUser(B.userId, (c) =>
          c.query(
            `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id) values ($1, $2, 'EU', $3)`,
            [B.orgId, fx.productId, profile.id],
          ),
        ),
      ),
    ).toMatch(/foreign key|violates/);
  });

  it('anonymous users cannot read any table', async () => {
    const tables = (
      await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public'`)
    ).map((r) => r.tablename);
    for (const t of tables) {
      expect(await errorOf(asAnon((c) => c.query(`select 1 from public.${t} limit 1`))), t).toMatch(
        /permission denied/,
      );
    }
  });

  it('customers cannot call any service-only function', async () => {
    const fns = await sql<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('service_role', p.oid, 'execute')`,
    );
    expect(fns.length).toBeGreaterThan(20);
    for (const f of fns) {
      const auth = await one<{ ok: boolean }>(
        `select has_function_privilege('authenticated', $1::regprocedure, 'execute') as ok`,
        [f.sig],
      );
      const anon = await one<{ ok: boolean }>(
        `select has_function_privilege('anon', $1::regprocedure, 'execute') as ok`,
        [f.sig],
      );
      expect(auth.ok, f.sig).toBe(false);
      expect(anon.ok, f.sig).toBe(false);
    }
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(`select public.grant_purchased_credits($1, 'credits_25', 'cs_fake', '{}')`, [A.orgId]),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it('customers can never write balances, ledger, payments, versions or subscriptions', async () => {
    for (const q of [
      `update public.credit_balances set purchased_available = 999`,
      `insert into public.credit_transactions (organisation_id, type, source, quantity, available_before, available_after, held_before, held_after, idempotency_key) values ('${A.orgId}', 'admin_adjustment', 'purchased', 10, 0, 10, 0, 0, 'x')`,
      `update public.payments set status = 'paid'`,
      `update public.subscriptions set paid_through = now() + interval '10 years'`,
      `update public.subscription_allowances set granted = 100`,
      `delete from public.pif_versions`,
      `update public.pif_records set cpsr_status = 'uploaded_declared_signed', documentation_status = 'documentation_supplied'`,
      `update public.organisations set storage_quota_bytes = 999999999999`,
      `insert into public.platform_admins (user_id) values ('${A.userId}')`,
    ]) {
      expect(await errorOf(asUser(A.userId, (c) => c.query(q))), q).toMatch(/permission denied/);
    }
  });
});

describe('roles inside an organisation', () => {
  it('viewers read but cannot change data', async () => {
    await asUser(viewer.userId, async (c) => {
      expect((await c.query(`select 1 from public.products where id = $1`, [fx.productId])).rowCount).toBe(1);
      expect((await c.query(`update public.products set name = 'v' where id = $1`, [fx.productId])).rowCount).toBe(0);
    });
    expect(
      await errorOf(
        asUser(viewer.userId, (c) =>
          c.query(`insert into public.products (organisation_id, name) values ($1, 'x')`, [A.orgId]),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('editors change product data but not billing, members or organisation settings', async () => {
    await asUser(editor.userId, async (c) => {
      expect(
        (
          await c.query(`update public.products set description = 'edited', revision = revision + 1 where id = $1`, [
            fx.productId,
          ])
        ).rowCount,
      ).toBe(1);
      expect((await c.query(`select 1 from public.payments where organisation_id = $1`, [A.orgId])).rowCount).toBe(0);
      expect((await c.query(`select 1 from public.audit_logs where organisation_id = $1`, [A.orgId])).rowCount).toBe(0);
      expect((await c.query(`update public.organisations set name = 'x' where id = $1`, [A.orgId])).rowCount).toBe(0);
      expect(
        (
          await c.query(
            `update public.organisation_members set role = 'admin' where user_id = $1 and organisation_id = $2`,
            [editor.userId, A.orgId],
          )
        ).rowCount,
      ).toBe(0);
    });
  });

  it('admins see payments and manage members, but cannot create or alter owners', async () => {
    await asUser(admin.userId, async (c) => {
      expect(
        (await c.query(`select 1 from public.payments where organisation_id = $1`, [A.orgId])).rowCount,
      ).toBeGreaterThan(0);
      expect(
        (
          await c.query(
            `update public.organisation_members set role = 'owner' where user_id = $1 and organisation_id = $2`,
            [admin.userId, A.orgId],
          )
        ).rowCount,
      ).toBe(0);
    }).catch((e) => expect(String(e)).toMatch(/row-level security/));
    expect(
      (
        await asUser(admin.userId, (c) =>
          c.query(`delete from public.organisation_members where user_id = $1 and organisation_id = $2`, [
            A.userId,
            A.orgId,
          ]),
        )
      ).rowCount,
    ).toBe(0);
  });

  it('the last owner cannot be removed or demoted', async () => {
    const solo = await createUser();
    expect(
      await errorOf(
        pool.query(`update public.organisation_members set role = 'admin' where organisation_id = $1`, [solo.orgId]),
      ),
    ).toMatch(/LAST_OWNER/);
    expect(
      await errorOf(pool.query(`delete from public.organisation_members where organisation_id = $1`, [solo.orgId])),
    ).toMatch(/LAST_OWNER/);
  });
});

describe('immutability and history', () => {
  it('PIF versions cannot be modified or deleted', async () => {
    expect(
      await errorOf(pool.query(`update public.pif_versions set snapshot = '{}' where id = $1`, [fx.versionId])),
    ).toMatch(/IMMUTABLE/);
    expect(await errorOf(pool.query(`delete from public.pif_versions where id = $1`, [fx.versionId]))).toMatch(
      /IMMUTABLE/,
    );
  });

  it('original documents keep their bytes identity; referenced and generated documents cannot be deleted', async () => {
    expect(
      await errorOf(pool.query(`update public.pif_documents set sha256 = $2 where id = $1`, [fx.docId, hash('other')])),
    ).toMatch(/IMMUTABLE/);
    expect(
      await errorOf(pool.query(`update public.pif_documents set storage_path = 'elsewhere' where id = $1`, [fx.docId])),
    ).toMatch(/IMMUTABLE/);
    expect(
      await errorOf(asUser(A.userId, (c) => c.query(`delete from public.pif_documents where id = $1`, [fx.docId]))),
    ).toMatch(/permission denied/);
    expect(await errorOf(pool.query(`delete from public.pif_documents where id = $1`, [fx.docId]))).toMatch(
      /DOCUMENT_REFERENCED/,
    );
    const gen = await one<{ id: string }>(`select id from public.pif_documents where pif_version_id = $1 limit 1`, [
      fx.versionId,
    ]);
    expect(await errorOf(pool.query(`delete from public.pif_documents where id = $1`, [gen.id]))).toMatch(/IMMUTABLE/);
  });

  it('CPSR uploads are confidential and AI-excluded by default', async () => {
    const d = await one(`select confidentiality, ai_excluded from public.pif_documents where id = $1`, [fx.docId]);
    expect(d).toEqual({ confidentiality: 'confidential_formulation', ai_excluded: true });
    expect(await svc('ai_processing_allowed', [A.orgId, 'general_documents', fx.docId])).toBeNull();
  });

  it('records who changed which fields, and the history is append-only', async () => {
    const h = await sql<{ changed_fields: string[]; old_values: { name: string }; new_values: { name: string } }>(
      `select changed_fields, old_values, new_values from public.change_history
        where table_name = 'products' and row_id = $1 and operation = 'update' order by id`,
      [fx.productId],
    );
    expect(h[0].changed_fields).toEqual(['name']);
    expect(h[0].new_values).toEqual({ name: 'Renamed cream' });
    expect(
      await errorOf(pool.query(`update public.change_history set new_values = '{}' where row_id = $1`, [fx.productId])),
    ).toMatch(/IMMUTABLE/);
    // The actor is recorded from the session.
    await asUser(editor.userId, (c) =>
      c.query(`update public.products set brand = 'B', revision = revision + 1 where id = $1`, [fx.productId]),
    );
    const last = await one(
      `select actor_user_id from public.change_history where row_id = $1 order by id desc limit 1`,
      [fx.productId],
    );
    expect(last.actor_user_id).toBe(editor.userId);
  });

  it('audit log rows cannot be edited', async () => {
    expect(
      await errorOf(pool.query(`update public.audit_logs set action = 'x' where organisation_id = $1`, [A.orgId])),
    ).toMatch(/IMMUTABLE/);
  });
});

describe('storage', () => {
  it('buckets are private and customers have no direct storage access', async () => {
    const buckets = await sql(`select id, public from storage.buckets order by id`);
    expect(buckets).toEqual([
      { id: 'documents', public: false },
      { id: 'exports', public: false },
      { id: 'generated', public: false },
      { id: 'quarantine', public: false },
    ]);
    const policies = await sql(
      `select policyname from pg_policies where schemaname = 'storage' and tablename = 'objects'`,
    );
    expect(policies).toEqual([]);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(`insert into storage.objects (bucket_id, name, owner) values ('documents', $1, $2)`, [
            `${A.orgId}/x.pdf`,
            A.userId,
          ]),
        ),
      ),
    ).toMatch(/row-level security|permission denied/);
  });
});

describe('AI data (Milestone 3)', () => {
  it('customers can read their AI suggestions but never write them or extraction results directly', async () => {
    const s = await one<{ id: string }>(`select id from public.ai_suggestions where organisation_id = $1 limit 1`, [
      A.orgId,
    ]);
    await asUser(A.userId, async (c) => {
      expect((await c.query(`select 1 from public.ai_suggestions where id = $1`, [s.id])).rowCount).toBe(1);
    });
    expect(
      await errorOf(
        asUser(A.userId, (c) => c.query(`update public.ai_suggestions set status = 'accepted' where id = $1`, [s.id])),
      ),
    ).toMatch(/permission denied/);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(
            `insert into public.ai_suggestions (organisation_id, engine, target, label, proposed) values ($1, 'x', 'note', 'x', '{}')`,
            [A.orgId],
          ),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(`update public.document_extractions set status = 'confirmed' where organisation_id = $1`, [A.orgId]),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await errorOf(
        asUser(A.userId, (c) =>
          c.query(`update public.ai_usage_events set cost_micro_gbp = 0 where organisation_id = $1`, [A.orgId]),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it('AI functions are callable by the server only', async () => {
    for (const call of [
      `select public.ai_authorise($1, $2, 'general_documents', null, 'v')`,
      `select public.decide_ai_suggestion($1, $2, gen_random_uuid(), true, false, null)`,
      `select public.begin_ai_run($1, $2, 'x', 'general_documents', null, 'mock', 'm', 'v', null, null, '{}', 100)`,
      `select public.store_ai_result($1, $2, 'general_documents', 'v', null, null, null, null, '[]')`,
      `select public.ai_usage_summary($1, $2)`,
      `select public.record_ai_event($1, $2, 'x', null, 'ok')`,
    ]) {
      expect(await errorOf(asUser(A.userId, (c) => c.query(call, [A.orgId, A.userId]))), call).toMatch(
        /permission denied/,
      );
    }
  });

  it('an AI suggestion can only target permitted wizard fields', async () => {
    expect(
      await errorOf(
        pool.query(
          `insert into public.ai_suggestions (organisation_id, pif_record_id, engine, target, target_step, target_field, label, proposed)
           values ($1, $2, 'document_extraction', 'section_field', 5, 'safety_notes', 'x', '"x"')`,
          [A.orgId, fx.recordId],
        ),
      ),
    ).toMatch(/ai_suggestions_field_allowed/);
  });
});

// ---------------------------------------------------------------------------
// Milestone 6 Stage 2B: permission matrix. Every table, every role (anonymous, an outsider, and each
// role inside the organisation) and every command is probed against organisation A's rows, inside a
// transaction that is always rolled back. UPDATE is tried on every column the role may update. The
// observed matrix must equal the declared one, so any policy, grant or trigger change that widens
// or narrows access fails here until the matrix is reviewed and updated on purpose.
// Cell codes: r = rows readable; i = insert passes access control (it may still fail a constraint);
// u / d = rows updated / deleted; ! = allowed by access control but refused by a trigger or a
// constraint (e.g. a foreign key still referencing the row); - = refused by grants or RLS.
// ---------------------------------------------------------------------------
type Actor = 'anon' | 'outsider' | 'viewer' | 'editor' | 'admin' | 'owner';
const ACTORS: Actor[] = ['anon', 'outsider', 'viewer', 'editor', 'admin', 'owner'];

async function probe(actor: Actor, stmt: string, params: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    if (actor === 'anon') {
      await c.query(`select set_config('role', 'anon', true)`);
      await c.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
    } else {
      const user = { outsider: B, viewer, editor, admin, owner: A }[actor];
      await c.query(`select set_config('role', 'authenticated', true)`);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: user.userId, role: 'authenticated' }),
      ]);
    }
    const r = await c.query(stmt, params);
    return { rows: r.rowCount ?? 0, value: r.rows[0], error: null as string | null };
  } catch (e) {
    return { rows: 0, value: undefined, error: (e as Error).message };
  } finally {
    await c.query('rollback').catch(() => {});
    c.release();
  }
}

const denied = (msg: string) => /permission denied|row-level security/.test(msg);

async function scopeOf(t: string): Promise<{ where: string; params: unknown[] }> {
  if (t === 'organisations') return { where: 'id = $1', params: [A.orgId] };
  if (t === 'profiles') return { where: 'id = $1', params: [A.userId] };
  const hasOrg = await sql(
    `select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'organisation_id'`,
    [t],
  );
  return hasOrg.length ? { where: 'organisation_id = $1', params: [A.orgId] } : { where: 'true', params: [] };
}

async function observe(t: string, actor: Actor): Promise<string> {
  const { where, params } = await scopeOf(t);
  const cell: string[] = [];
  const s = await probe(actor, `select count(*)::int as n from public.${t} where ${where}`, params);
  cell.push(!s.error && s.value.n > 0 ? 'r' : '-');

  const role = actor === 'anon' ? 'anon' : 'authenticated';
  const cols = (
    await sql<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`,
      [t],
    )
  ).map((r) => r.column_name);
  const allowed = async (col: string, cmd: 'INSERT' | 'UPDATE') =>
    (await one<{ ok: boolean }>(`select has_column_privilege($1, $2, $3, $4) as ok`, [role, `public.${t}`, col, cmd]))
      .ok;

  // INSERT: a copy of one of A's rows (so validation triggers that run before RLS are satisfied),
  // limited to the columns the role may insert. Constraint errors come after access control.
  const sample = await sql<{ row: unknown }>(
    `select to_jsonb(x) as row from public.${t} x where ${where} limit 1`,
    params,
  );
  const insCols: string[] = [];
  for (const col of cols) if (await allowed(col, 'INSERT')) insCols.push(col);
  let ins = { error: 'permission denied (no insertable column)' as string | null };
  if (insCols.length) {
    const list = insCols.join(', ');
    ins = await probe(
      actor,
      `insert into public.${t} (${list}) select ${list} from jsonb_populate_record(null::public.${t}, $1)`,
      [sample[0]?.row ?? {}],
    );
  }
  cell.push(ins.error && denied(ins.error) ? '-' : 'i');
  if (process.env.PRINT_MATRIX && ins.error && !denied(ins.error)) console.log('WHY', t, actor, 'insert', ins.error);

  const bump = cols.includes('revision') && (await allowed('revision', 'UPDATE'));
  let u = '-';
  for (const col of cols) {
    if (!(await allowed(col, 'UPDATE'))) continue;
    // Optimistic concurrency: the application always moves the revision on.
    const set = bump
      ? col === 'revision'
        ? 'revision = revision + 1'
        : `${col} = ${col}, revision = revision + 1`
      : `${col} = ${col}`;
    const r = await probe(actor, `update public.${t} set ${set} where ${where}`, params);
    if (!r.error && r.rows > 0) u = 'u';
    else if (r.error && !denied(r.error) && u === '-') u = '!';
    if (process.env.PRINT_MATRIX && r.error && !denied(r.error)) console.log('WHY', t, actor, 'update', col, r.error);
  }
  cell.push(u);

  const d = await probe(actor, `delete from public.${t} where ${where}`, params);
  cell.push(!d.error && d.rows > 0 ? 'd' : d.error && !denied(d.error) ? '!' : '-');
  if (process.env.PRINT_MATRIX && d.error && !denied(d.error)) console.log('WHY', t, actor, 'delete', d.error);
  return cell.join('');
}

describe('permission matrix (Stage 2)', () => {
  it('matches the declared matrix for every table, role and command', { timeout: 120_000 }, async () => {
    const tables = (
      await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' order by 1`)
    ).map((r) => r.tablename);
    const observed: Record<string, string> = {};
    for (const t of tables) {
      observed[t] = (await Promise.all(ACTORS.map((a) => observe(t, a)))).join(' ');
    }
    if (process.env.PRINT_MATRIX) console.log(JSON.stringify(observed, null, 2));
    expect(observed).toEqual(MATRIX);
  });
});

// Columns: anon, outsider, viewer, editor, admin, owner. Each cell: select, insert, update, delete.
const MATRIX: Record<string, string> = {
  ai_suggestions: '---- ---- r--- r--- r--- r---',
  ai_usage_events: '---- ---- r--- r--- r--- r---',
  audit_logs: '---- ---- ---- ---- r--- r---',
  change_history: '---- ---- r--- r--- r--- r---',
  checkout_sessions: '---- ---- ---- ---- r--- r---',
  credit_balances: '---- ---- r--- r--- r--- r---',
  // Stage 7.1 credit lots: read-only for members, written only by the credit functions.
  credit_grants: '---- ---- r--- r--- r--- r---',
  credit_products: '---- r--- r--- r--- r--- r---',
  credit_reservations: '---- ---- r--- r--- r--- r---',
  credit_transactions: '---- ---- r--- r--- r--- r---',
  data_requests: '---- ---- ---- ---- r--- r---',
  document_extractions: '---- ---- r--- r--- r--- r---',
  generation_jobs: '---- ---- r--- r--- r--- r---',
  ingredients: '---- ---- r--- r--- r--- r---',
  jobs: '---- ---- ---- ---- ---- ----',
  organisation_ai_consents: '---- ---- r--- r--- r--- r---',
  organisation_invitations: '---- ---- ---- ---- r--- r---',
  // Admin update: the probe also writes the rows of administrators, which only an owner may write as such
  // (migration 3975). What an administrator can change: release-blockers.test.ts, batch2-members-profile.test.ts.
  organisation_members: '---- ---- r--- r--- r--d r-ud',
  organisations: '---- ---- r--- r--- r-u- r-u-',
  payments: '---- ---- ---- ---- r--- r---',
  pif_documents: '---- ---- r--- r-u- r-u- r-u-',
  pif_exports: '---- ---- r--- r--- r--- r---',
  pif_records: '---- ---- r--- riu- riu- riu-',
  pif_sections: '---- ---- r--- r-u- r-u- r-u-',
  pif_versions: '---- ---- r--- r--- r--- r---',
  platform_admin_changes: '---- ---- ---- ---- ---- ----',
  platform_admins: '---- ---- ---- ---- ---- ----',
  product_labels: '---- ---- r--- riud riud riud',
  product_formulations: '---- ---- r--- r-u! r-u! r-u!',
  products: '---- ---- r--- riu- riu- riu-',
  profiles: '---- ---- r--- r--- r--- r-u-',
  rate_limit_buckets: '---- ---- ---- ---- ---- ----',
  regulatory_profiles: '---- r--- r--- r--- r--- r---',
  regulatory_rules: '---- r--- r--- r--- r--- r---',
  responsible_persons: '---- ---- r--- riu- riu- riu-',
  retention_policies: '---- r--- r--- r--- r--- r---',
  // Stage 7.2 signup credits: read-only for members, written only by the credit functions.
  signup_credit_grants: '---- ---- r--- r--- r--- r---',
  stripe_events: '---- ---- ---- ---- ---- ----',
  subscription_allowances: '---- ---- r--- r--- r--- r---',
  // Stage 7.4a: billing detail, organisation admins and owners only (as payments); append-only.
  subscription_change_resolutions: '---- ---- ---- ---- r--- r---',
  subscription_changes: '---- ---- ---- ---- r--- r---',
  // Stage 7.4b: plan changes and the terms history, organisation admins and owners only; written only
  // by the plan-change functions (§11).
  plan_change_requests: '---- ---- ---- ---- r--- r---',
  subscription_terms: '---- ---- ---- ---- r--- r---',
  subscriptions: '---- ---- r--- r--- r--- r---',
  validation_results: '---- ---- r--- r--- r--- r---',
};

// ---------------------------------------------------------------------------
// Batch 1 (migration 20261220003890, N10 finding M-1): service_role is read-only on every public
// table. Cells: SELECT privilege, then INSERT, UPDATE, DELETE observed by actually trying each
// command as service_role (PostgREST's role and claims) in a rolled-back transaction. Every write
// must be refused by grants ("permission denied"); SELECT stays, with five exceptions: the registry
// history, closed to every API role since 3880, and the four tables closed since 20261224003925. Server
// writes go through SECURITY DEFINER functions only.
// ---------------------------------------------------------------------------
async function asServiceRole(stmt: string, params: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', 'service_role', true)`);
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await c.query(stmt, params);
    return null;
  } catch (e) {
    return (e as Error).message;
  } finally {
    await c.query('rollback').catch(() => {});
    c.release();
  }
}

async function observeService(t: string): Promise<string> {
  const { where, params } = await scopeOf(t);
  const sel = await one<{ ok: boolean }>(`select has_table_privilege('service_role', $1, 'SELECT') as ok`, [
    `public.${t}`,
  ]);
  // Identity (ALWAYS) and generated columns would be refused by the rewriter before access control.
  const cols = (
    await sql<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1
          and coalesce(identity_generation, '') <> 'ALWAYS' and is_generated = 'NEVER'
        order by ordinal_position`,
      [t],
    )
  ).map((r) => r.column_name);
  const sample = await sql<{ row: unknown }>(
    `select to_jsonb(x) as row from public.${t} x where ${where} limit 1`,
    params,
  );
  const list = cols.join(', ');
  const ins = await asServiceRole(
    `insert into public.${t} (${list}) select ${list} from jsonb_populate_record(null::public.${t}, $1)`,
    [sample[0]?.row ?? {}],
  );
  let upd: string | null = 'permission denied';
  for (const col of cols) {
    upd = await asServiceRole(`update public.${t} set ${col} = ${col} where ${where}`, params);
    if (upd === null || !/permission denied/.test(upd)) break;
  }
  const del = await asServiceRole(`delete from public.${t} where ${where}`, params);
  const cell = (e: string | null, code: string) => (e !== null && /permission denied/.test(e) ? '-' : code);
  return [sel.ok ? 'r' : '-', cell(ins, 'i'), cell(upd, 'u'), cell(del, 'd')].join('');
}

/** No direct access at all, not even SELECT. */
const CLOSED_TO_SERVICE_ROLE = [
  'ai_suggestions',
  'checkout_sessions',
  'credit_grants',
  'platform_admin_changes',
  'signup_credit_grants',
];

describe('service_role least privilege (Batch 1, M-1; explicit reads, 3925)', () => {
  it('service_role writes no public table and reads all but five', { timeout: 120_000 }, async () => {
    const tables = (
      await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' order by 1`)
    ).map((r) => r.tablename);
    const observed: Record<string, string> = {};
    for (const t of tables) observed[t] = await observeService(t);
    const expected = Object.fromEntries(
      Object.keys(MATRIX).map((t) => [t, CLOSED_TO_SERVICE_ROLE.includes(t) ? '----' : 'r---']),
    );
    expect(observed).toEqual(expected);
    // No column-level write privilege either.
    const cols = await sql(
      `select c.table_name, c.column_name from information_schema.columns c
        where c.table_schema = 'public'
          and (has_column_privilege('service_role', format('public.%I', c.table_name), c.column_name, 'INSERT')
               or has_column_privilege('service_role', format('public.%I', c.table_name), c.column_name, 'UPDATE'))`,
    );
    expect(cols).toEqual([]);
  });

  it('a table created later by the migration role gives service_role no write privilege', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('create table public.m3890_later (id int)');
      const r = await c.query(
        `select has_table_privilege('service_role', 'public.m3890_later', 'INSERT') as i,
                has_table_privilege('service_role', 'public.m3890_later', 'UPDATE') as u,
                has_table_privilege('service_role', 'public.m3890_later', 'DELETE') as d`,
      );
      expect(r.rows[0]).toEqual({ i: false, u: false, d: false });
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
