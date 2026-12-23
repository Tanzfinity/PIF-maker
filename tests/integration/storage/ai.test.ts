/**
 * ADR 0003, Amendment 1 to §3, against the LOCAL Supabase stack with SYNTHETIC data only.
 *
 * Proves that no customer document reaches an AI provider (mock or live) whatever its kind, the
 * consent, the per-document switch or the settings; that the database refuses independently of the
 * application; and that suggestions, extractions and accepted values from before the amendment
 * stay intact while no stored suggestion can be newly accepted.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockProvider } from '@/lib/ai/providers/mock';
import { openAiProvider } from '@/lib/ai/providers/openai';
import type { AiProvider } from '@/lib/ai/providers/types';
import { runAiTask, type AiSettings, type RunRequest } from '@/lib/ai/run';
import { TASKS, type TaskId } from '@/lib/ai/tasks';
import {
  addMember,
  asUser,
  createPifRecord,
  createUser,
  errorOf,
  one,
  pool,
  sql,
  svc,
  type TestUser,
} from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('AI tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

const PROHIBITED = /AI_PROCESSING_PROHIBITED/;
const INELIGIBLE = /AI_DOCUMENT_INELIGIBLE/;
const NOTICE = 'ai-disclosure-v1-draft';
const LIMITS = {
  runs_per_month_free: 1000,
  runs_per_month_subscriber: 1000,
  runs_per_hour: 1000,
  cost_ceiling_micro_gbp: 1e9,
};
/** The most permissive settings the pipeline accepts: the refusal must not depend on them. */
const OPEN: AiSettings = {
  platformEnabled: true,
  disclosureVersion: NOTICE,
  model: 'any-model',
  maxInputChars: 60_000,
  maxOutputTokens: 4000,
  timeoutMs: 5000,
  prices: { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 },
  limits: LIMITS,
};

let KINDS: string[];
let A: TestUser;
let B: TestUser;
let viewer: TestUser;
let rec: { recordId: string; productId: string };
let spec: string;

/** Rows written before the amendment: the guards are off for this one transaction only. */
async function beforeAmendment<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

async function addDoc(org: string, recordId: string, kind: string, aiExcluded = false) {
  const d = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
       original_filename, mime_type, size_bytes, sha256, status, ai_excluded)
     values ($1, $2, $3, 'documents', $4, 'synthetic.pdf', 'application/pdf', 10, $5, 'available', $6) returning id`,
    [org, recordId, kind, `${org}/${randomUUID()}.pdf`, 'a'.repeat(64), aiExcluded],
  );
  if (!aiExcluded) await pool.query(`update public.pif_documents set ai_excluded = false where id = $1`, [d.id]);
  return d.id;
}

async function oldConsents(u: TestUser) {
  await pool.query(
    `insert into public.organisation_ai_consents (organisation_id, scope, disclosure_version, accepted_by, accepted_at)
     select $1, s, $3, $2, now() from unnest(enum_range(null::public.ai_consent_scope)) s
      where not exists (select 1 from public.organisation_ai_consents c
                         where c.organisation_id = $1 and c.scope = s and c.withdrawn_at is null)`,
    [u.orgId, u.userId, NOTICE],
  );
}

/** A suggestion (with its extraction) stored before the amendment. */
async function oldSuggestion(o: {
  status?: 'proposed' | 'accepted';
  step?: number;
  field?: string;
  value: unknown;
  ingredientFor?: string;
}) {
  return beforeAmendment(async (c) => {
    const ex = await c.query(
      `insert into public.document_extractions (organisation_id, document_id, engine, model, prompt_version, input_sha256, output, status)
       values ($1, $2, $3, 'mock-v1', 'v1', $4, '{"synthetic": true}', $5) returning id`,
      [
        A.orgId,
        spec,
        o.ingredientFor ? 'ingredient_extraction' : 'document_extraction',
        randomUUID().replaceAll('-', '').repeat(2),
        o.status === 'accepted' ? 'confirmed' : 'proposed',
      ],
    );
    const s = await c.query(
      `insert into public.ai_suggestions (organisation_id, pif_record_id, formulation_id, extraction_id, source_document_id,
         engine, target, target_step, target_field, label, proposed, evidence, status, decided_by, decided_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Synthetic', $10, $11, $12, $13, $14) returning id`,
      [
        A.orgId,
        rec.recordId,
        o.ingredientFor ?? null,
        ex.rows[0].id,
        spec,
        o.ingredientFor ? 'ingredient_extraction' : 'document_extraction',
        o.ingredientFor ? 'ingredient' : 'section_field',
        o.ingredientFor ? null : (o.step ?? 1),
        o.ingredientFor ? null : (o.field ?? 'category'),
        JSON.stringify(o.value),
        JSON.stringify([{ document_id: spec, page: 1, quote: 'synthetic' }]),
        o.status ?? 'proposed',
        o.status === 'accepted' ? A.userId : null,
        o.status === 'accepted' ? new Date() : null,
      ],
    );
    return { id: s.rows[0].id as string, extraction: ex.rows[0].id as string };
  });
}

const decide = (id: string, accept: boolean | null, user = A, value: string | null = null) =>
  svc('decide_ai_suggestion', [user.orgId, user.userId, id, accept, true, value]);
const snapshot = async (table: string, id: string) =>
  (await one<{ j: unknown }>(`select to_jsonb(t) as j from public.${table} t where id = $1`, [id])).j;
const section = async (step: number) =>
  (
    await one<{ data: Record<string, unknown> }>(
      `select data from public.pif_sections where pif_record_id = $1 and step = $2`,
      [rec.recordId, step],
    )
  ).data;
const aiRows = async (org: string) =>
  one<{ e: number; s: number; u: number }>(
    `select (select count(*)::int from public.document_extractions where organisation_id = $1) as e,
            (select count(*)::int from public.ai_suggestions where organisation_id = $1) as s,
            (select count(*)::int from public.ai_usage_events where organisation_id = $1 and (provider_called or cache_hit)) as u`,
    [org],
  );

beforeAll(async () => {
  KINDS = (await sql<{ k: string }>(`select unnest(enum_range(null::public.document_kind))::text as k`)).map(
    (r) => r.k,
  );
  A = await createUser('AI A');
  B = await createUser('AI B');
  viewer = await createUser('AI viewer');
  await addMember(A.orgId, viewer.userId, 'viewer');
});
beforeEach(async () => {
  rec = await createPifRecord(A.orgId);
  spec = await addDoc(A.orgId, rec.recordId, 'supplier_spec');
  await oldConsents(A);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await pool.end();
});

describe('the application pipeline refuses before anything is looked up or read', () => {
  const fetchSpy = vi.fn(async () => new Response('{}'));
  const providers: [string, () => AiProvider][] = [
    ['mock', () => mockProvider()],
    ['live (fake transport)', () => openAiProvider('sk-synthetic', fetchSpy as unknown as typeof fetch)],
  ];

  for (const [name, make] of providers) {
    it(`${name} provider: every document kind and task, with every earlier consent in place`, async () => {
      const real = make();
      const complete = vi.fn(real.complete.bind(real));
      const readBytes = vi.fn();
      const from = vi.spyOn(db, 'from');
      for (const kind of KINDS.filter((k) => k !== 'generated_pif')) {
        const documentId = await addDoc(A.orgId, rec.recordId, kind);
        for (const task of Object.keys(TASKS) as TaskId[]) {
          const req: RunRequest = {
            organisationId: A.orgId,
            actorId: A.userId,
            task,
            documentId,
            recordId: rec.recordId,
          };
          const r = await runAiTask(
            { db, provider: { name: real.name, external: real.external, complete }, settings: OPEN, readBytes },
            req,
          );
          expect(r, `${kind}/${task}`).toEqual({ ok: false, code: 'AI_PROHIBITED' });
        }
      }
      expect(complete).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(readBytes).not.toHaveBeenCalled();
      expect(from).not.toHaveBeenCalled(); // no document, cache or record lookup
      expect(await aiRows(A.orgId)).toMatchObject({ u: 0 });
    });
  }

  it('records the refusal without the document, and refuses non-members too', async () => {
    const req: RunRequest = {
      organisationId: A.orgId,
      actorId: A.userId,
      task: 'document_extraction',
      documentId: spec,
      recordId: rec.recordId,
    };
    const deps = { db, provider: mockProvider(), settings: OPEN, readBytes: vi.fn() };
    await runAiTask(deps, req);
    expect(
      await one(
        `select outcome, provider_called, cache_hit, document_id from public.ai_usage_events
          where organisation_id = $1 order by created_at desc limit 1`,
        [A.orgId],
      ),
    ).toEqual({ outcome: 'refused_ai_prohibited', provider_called: false, cache_hit: false, document_id: null });
    expect(await runAiTask(deps, { ...req, actorId: B.userId })).toEqual({ ok: false, code: 'FORBIDDEN' });
  });
});

describe('the database refuses independently of the application', () => {
  it('no document kind can be authorised, started or stored, under any consent scope', async () => {
    const before = await aiRows(A.orgId);
    for (const kind of [...KINDS.filter((k) => k !== 'generated_pif'), null]) {
      const doc = kind ? await addDoc(A.orgId, rec.recordId, kind) : null;
      for (const scope of ['general_documents', 'formulation_data']) {
        expect(await svc('ai_authorise', [A.orgId, A.userId, scope, doc, NOTICE]), `${kind}`).toEqual({
          allowed: false,
          reason: 'AI_PROHIBITED',
        });
        expect(await svc('ai_processing_allowed', [A.orgId, scope, doc])).toBeNull();
        for (const provider of ['mock', 'openai']) {
          expect(
            await errorOf(
              svc('begin_ai_run', [
                A.orgId,
                A.userId,
                'document_extraction',
                scope,
                null,
                provider,
                'm',
                'v',
                doc,
                rec.recordId,
                JSON.stringify(LIMITS),
                10,
              ]),
            ),
          ).toMatch(PROHIBITED);
        }
        expect(
          await svc('store_ai_result', [
            A.orgId,
            A.userId,
            scope,
            NOTICE,
            null,
            doc,
            rec.recordId,
            JSON.stringify({
              engine: 'document_extraction',
              model: 'm',
              prompt_version: 'v',
              input_sha256: 'a'.repeat(64),
              output: {},
            }),
            '[]',
          ]),
        ).toEqual({ stored: false, reason: 'AI_PROHIBITED' });
      }
    }
    expect(await aiRows(A.orgId)).toEqual(before);
  });

  it('extracted document contents cannot be written, reused from the cache or cited, even by the owner role', async () => {
    for (const kind of KINDS.filter((k) => k !== 'generated_pif')) {
      const doc = await addDoc(A.orgId, rec.recordId, kind);
      expect(
        await errorOf(
          pool.query(
            `insert into public.document_extractions (organisation_id, document_id, engine, model, prompt_version, input_sha256, output)
             values ($1, $2, 'document_extraction', 'm', 'v', $3, '{}')`,
            [A.orgId, doc, 'b'.repeat(64)],
          ),
        ),
        kind,
      ).toMatch(INELIGIBLE);
      for (const [source, evidence] of [
        [doc, '[]'],
        [null, JSON.stringify([{ document_id: doc, page: 1, quote: 'x' }])],
      ]) {
        expect(
          await errorOf(
            pool.query(
              `insert into public.ai_suggestions (organisation_id, pif_record_id, source_document_id, engine, target, label, proposed, evidence)
               values ($1, $2, $3, 'document_extraction', 'note', 'x', '{}', $4)`,
              [A.orgId, rec.recordId, source, evidence],
            ),
          ),
          kind,
        ).toMatch(INELIGIBLE);
      }
      expect(
        await errorOf(
          svc('record_ai_event', [
            A.orgId,
            A.userId,
            'document_extraction',
            'general_documents',
            'cache_hit',
            doc,
            rec.recordId,
            null,
            true,
          ]),
        ),
        kind,
      ).toMatch(INELIGIBLE);
    }
  });

  it('no AI job can be created, and no unknown job kind may name a document; the malware scan still can', async () => {
    const enqueue = (kind: string, payload: object) =>
      svc<string>('enqueue_job', [
        kind,
        A.orgId,
        JSON.stringify(payload),
        `t-${randomUUID()}`,
        new Date(Date.now() + 3_600_000).toISOString(),
      ]);
    expect(await errorOf(enqueue('ai_document_extraction', { document_id: spec }))).toMatch(PROHIBITED);
    expect(await errorOf(enqueue('ai_anything', {}))).toMatch(PROHIBITED);
    expect(await errorOf(enqueue('some_future_kind', { document_id: spec }))).toMatch(INELIGIBLE);
    expect(await errorOf(enqueue('some_future_kind', { document_ids: [spec] }))).toMatch(INELIGIBLE);
    const scan = await enqueue('document_scan', { document_id: spec });
    await pool.query(`update public.jobs set status = 'cancelled' where id = $1`, [scan]);
  });

  it('no new consent can be recorded; an earlier one can be withdrawn', async () => {
    expect(await errorOf(svc('record_ai_consent', [A.orgId, A.userId, 'general_documents', NOTICE]))).toMatch(
      PROHIBITED,
    );
    expect(await errorOf(svc('record_ai_consent', [A.orgId, viewer.userId, 'general_documents', NOTICE]))).toMatch(
      /FORBIDDEN/,
    );
    expect(await svc('withdraw_ai_consent', [A.orgId, A.userId, 'general_documents'])).toBe(true);
  });

  it('new uploads are marked AI-excluded and customers cannot switch that off', async () => {
    const d = await one<{ id: string; ai_excluded: boolean }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256)
       values ($1, $2, 'supplier_spec', 'documents', $3, 'n.pdf', 'application/pdf', 1, $4) returning id, ai_excluded`,
      [A.orgId, rec.recordId, `${A.orgId}/${randomUUID()}.pdf`, 'c'.repeat(64)],
    );
    expect(d.ai_excluded).toBe(true);
    expect(
      await errorOf(
        asUser(A.userId, (c) => c.query(`update public.pif_documents set ai_excluded = false where id = $1`, [d.id])),
      ),
    ).toMatch(/permission denied/);
  });
});

describe('suggestions stored before the amendment', () => {
  it('cannot be accepted (as proposed, edited, or with an unclear decision); nothing changes', async () => {
    const s = await oldSuggestion({ value: 'Face care' });
    const before = [
      await snapshot('ai_suggestions', s.id),
      await snapshot('document_extractions', s.extraction),
      await section(1),
    ];
    expect(await errorOf(decide(s.id, true))).toMatch(PROHIBITED);
    expect(await errorOf(decide(s.id, true, A, JSON.stringify('Edited')))).toMatch(PROHIBITED);
    expect(await errorOf(decide(s.id, null))).toMatch(PROHIBITED);
    expect([
      await snapshot('ai_suggestions', s.id),
      await snapshot('document_extractions', s.extraction),
      await section(1),
    ]).toEqual(before);
    // The table itself refuses, whatever writes it.
    expect(
      await errorOf(pool.query(`update public.ai_suggestions set status = 'accepted' where id = $1`, [s.id])),
    ).toMatch(PROHIBITED);
  });

  it('an ingredient suggestion cannot be accepted into a formulation', async () => {
    const f = await one<{ id: string }>(`select public.create_formulation($1, $2, $3, 'v1', null) as id`, [
      A.orgId,
      A.userId,
      rec.productId,
    ]);
    const s = await oldSuggestion({ value: { inci_name: 'Glycerin' }, ingredientFor: f.id });
    expect(await errorOf(decide(s.id, true))).toMatch(PROHIBITED);
    expect(await sql(`select 1 from public.ingredients where formulation_id = $1`, [f.id])).toEqual([]);
  });

  it('can still be rejected by an editor, without touching the record; roles and organisations still apply', async () => {
    const s = await oldSuggestion({ value: 'Face care' });
    const before = await section(1);
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, viewer.userId, s.id, false, false, null]))).toMatch(
      /FORBIDDEN/,
    );
    expect(await errorOf(decide(s.id, false, B))).toMatch(/NOT_FOUND/);
    expect(await decide(s.id, false)).toEqual({ status: 'rejected' });
    expect(await section(1)).toEqual(before);
    expect(await errorOf(decide(s.id, false))).toMatch(/ALREADY_DECIDED/);
  });

  it('accepted values and their history stay intact, readable and editable by the customer', async () => {
    const f = await one<{ id: string }>(`select public.create_formulation($1, $2, $3, 'v1', null) as id`, [
      A.orgId,
      A.userId,
      rec.productId,
    ]);
    const s = await oldSuggestion({ status: 'accepted', value: 'Face care' });
    const i = await oldSuggestion({ status: 'accepted', value: { inci_name: 'Glycerin' }, ingredientFor: f.id });
    await pool.query(
      `update public.pif_sections set data = data || '{"category": "Face care"}' where pif_record_id = $1 and step = 1`,
      [rec.recordId],
    );
    const ing = await one<{ id: string }>(
      `insert into public.ingredients (organisation_id, formulation_id, position, inci_name, concentration_value, source_extraction_id)
       values ($1, $2, 0, 'Glycerin', 5, $3) returning id`,
      [A.orgId, f.id, i.extraction],
    );
    const before = await Promise.all([
      snapshot('ai_suggestions', s.id),
      snapshot('document_extractions', s.extraction),
      snapshot('ingredients', ing.id),
    ]);
    // Attempts to run, store or decide change none of it.
    await svc('ai_authorise', [A.orgId, A.userId, 'general_documents', spec, NOTICE]);
    expect(await errorOf(decide(s.id, false))).toMatch(/ALREADY_DECIDED/);
    await svc('withdraw_ai_consent', [A.orgId, A.userId, 'general_documents']);
    expect(
      await Promise.all([
        snapshot('ai_suggestions', s.id),
        snapshot('document_extractions', s.extraction),
        snapshot('ingredients', ing.id),
      ]),
    ).toEqual(before);
    expect((await section(1)).category).toBe('Face care');
    await asUser(viewer.userId, async (c) => {
      expect((await c.query(`select 1 from public.ai_suggestions where id = $1`, [s.id])).rowCount).toBe(1);
    });
    // The customer can still edit the accepted value by hand.
    await pool.query(`update public.ingredients set concentration_value = 6 where id = $1`, [ing.id]);
    expect(await one(`select source_extraction_id from public.ingredients where id = $1`, [ing.id])).toEqual({
      source_extraction_id: i.extraction,
    });
    // Evidence tracking of accepted values keeps working after the amendment.
    await svc('request_document_deletion', [A.orgId, A.userId, spec, 'Wrong supplier file']);
    expect(await one(`select status, evidence_state from public.ai_suggestions where id = $1`, [s.id])).toEqual({
      status: 'accepted',
      evidence_state: 'source_removal_requested',
    });
    await svc('cancel_document_deletion', [A.orgId, A.userId, spec]);
    expect(await one(`select status, evidence_state from public.ai_suggestions where id = $1`, [s.id])).toEqual({
      status: 'accepted',
      evidence_state: 'current',
    });
  });
});

describe('migration 3910 rollback', () => {
  const down = readFileSync('supabase/rollback/20261223003910_ai_processing_prohibited.down.sql', 'utf8');
  const up = readFileSync('supabase/migrations/20261223003910_ai_processing_prohibited.sql', 'utf8');

  it('is refused without the development acknowledgement; with it, the migration can be applied again', async () => {
    const c = await pool.connect();
    const state = async () =>
      (
        await c.query(
          `select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '' order by p.oid::regprocedure::text)) as h
             from pg_proc p where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) and p.prokind = 'f'`,
        )
      ).rows[0].h as string;
    try {
      await c.query('begin');
      const applied = await state();
      await c.query('savepoint s');
      expect(await errorOf(c.query(down))).toMatch(/M3910_ROLLBACK_REFUSED/);
      await c.query('rollback to savepoint s');
      await c.query(`select set_config('pif.allow_pre_3910_rollback', 'development', true)`);
      await c.query(down);
      expect(await state()).not.toBe(applied);
      await c.query(up);
      expect(await state()).toBe(applied);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
