/**
 * Milestone 3 AI pipeline against the LOCAL Supabase stack with the MOCK provider and SYNTHETIC
 * fixtures only (tests/fixtures/ai). Nothing is sent to any external service.
 *
 * Covers: platform and consent gates, consent withdrawal (before and during a run), per-document
 * exclusion, confidential scope, CPSR exclusion, prompt injection, schema validation, source
 * traceability, human confirmation without silent overwrite, organisation isolation, budgets,
 * rate limits, cache, cost recording and content-free logging.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_DISCLOSURE_VERSION } from '@/lib/ai/disclosure';
import { costMicroGbp } from '@/lib/ai/cost';
import { mockProvider, type MockScript } from '@/lib/ai/providers/mock';
import type { AiProvider } from '@/lib/ai/providers/types';
import { runAiTask, type AiSettings, type RunRequest } from '@/lib/ai/run';
import { sha256Hex } from '@/lib/storage/inspect';
import { addMember, createPifRecord, createUser, errorOf, one, pool, sql, svc, type TestUser } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('AI tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/ai/${name}`));
const PRICES = { inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400 };
const LIMITS = {
  runs_per_month_free: 1000,
  runs_per_month_subscriber: 1000,
  runs_per_hour: 1000,
  cost_ceiling_micro_gbp: 1e9,
};

function settings(over: Partial<AiSettings> = {}): AiSettings {
  return {
    platformEnabled: true,
    disclosureVersion: AI_DISCLOSURE_VERSION,
    model: `mock-${randomUUID().slice(0, 8)}`, // a fresh model name per test keeps the cache isolated
    maxInputChars: 60_000,
    maxOutputTokens: 4000,
    timeoutMs: 5000,
    prices: PRICES,
    limits: LIMITS,
    ...over,
  };
}

/** A provider wrapper that counts calls. */
function counting(p: AiProvider) {
  const calls = { n: 0 };
  return {
    calls,
    provider: {
      ...p,
      name: p.name,
      external: p.external,
      complete: (r: Parameters<AiProvider['complete']>[0]) => {
        calls.n++;
        return p.complete(r);
      },
    } satisfies AiProvider,
  };
}

const readBytes = async (bucket: string, path: string) => {
  const { data, error } = await db.storage.from(bucket).download(path);
  if (error || !data) throw new Error('read failed');
  return new Uint8Array(await data.arrayBuffer());
};

function run(req: RunRequest, opts: { s?: AiSettings; script?: MockScript } = {}) {
  const c = counting(mockProvider({ script: opts.script }));
  const result = runAiTask({ db, provider: c.provider, settings: opts.s ?? settings(), readBytes }, req);
  return { result, calls: c.calls };
}

/** Stores a fixture as an AVAILABLE document of a record (as if uploaded and scanned clean). */
async function addDoc(
  org: string,
  recordId: string,
  kind: string,
  file: string,
  o: { aiExcluded?: boolean; status?: string; bytes?: Uint8Array; sha?: string; mime?: string } = {},
) {
  const bytes = o.bytes ?? fixture(file);
  const path = `${org}/${randomUUID()}-${file}`;
  const { error } = await db.storage
    .from('documents')
    .upload(path, bytes, { contentType: o.mime ?? 'application/pdf', upsert: false });
  if (error) throw error;
  const d = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
       original_filename, mime_type, size_bytes, sha256, status)
     values ($1, $2, $3, 'documents', $4, $5, $6, $7, $8, $9) returning id`,
    [
      org,
      recordId,
      kind,
      path,
      file,
      o.mime ?? 'application/pdf',
      bytes.length,
      o.sha ?? sha256Hex(bytes),
      o.status ?? 'available',
    ],
  );
  if (o.aiExcluded !== undefined) {
    await pool.query(`update public.pif_documents set ai_excluded = $2 where id = $1`, [d.id, o.aiExcluded]);
  }
  return d.id;
}

const consent = (u: TestUser, scope: 'general_documents' | 'formulation_data', version = AI_DISCLOSURE_VERSION) =>
  svc<string>('record_ai_consent', [u.orgId, u.userId, scope, version]);
const withdraw = (u: TestUser, scope: 'general_documents' | 'formulation_data') =>
  svc<boolean>('withdraw_ai_consent', [u.orgId, u.userId, scope]);

async function suggestions(recordId: string) {
  return sql<{
    id: string;
    target: string;
    target_step: number | null;
    target_field: string | null;
    proposed: unknown;
    evidence: { document_id: string; page: number; quote: string }[];
    confidence: string | null;
    flags: string[];
    status: string;
    base_value: unknown;
  }>(`select * from public.ai_suggestions where pif_record_id = $1 order by created_at, label`, [recordId]);
}
const lastEvent = (org: string) =>
  one<{
    outcome: string;
    provider_called: boolean;
    injection_suspected: boolean;
    input_tokens: number;
    output_tokens: number;
    cost_micro_gbp: string;
    cache_hit: boolean;
  }>(`select * from public.ai_usage_events where organisation_id = $1 order by created_at desc limit 1`, [org]);
const section = async (recordId: string, step: number) =>
  (
    await one<{ data: Record<string, unknown> }>(
      `select data from public.pif_sections where pif_record_id = $1 and step = $2`,
      [recordId, step],
    )
  ).data;

let A: TestUser;
let B: TestUser;
let viewer: TestUser;
let rec: { recordId: string; productId: string };
let spec: string;

beforeAll(async () => {
  A = await createUser('AI A');
  B = await createUser('AI B');
  viewer = await createUser('AI viewer');
  await addMember(A.orgId, viewer.userId, 'viewer');
});

beforeEach(async () => {
  // Fresh organisation state per test: new record and document, no consent.
  await pool.query(
    `update public.organisation_ai_consents set withdrawn_at = now(), withdrawn_by = accepted_by
                     where organisation_id in ($1, $2) and withdrawn_at is null`,
    [A.orgId, B.orgId],
  );
  rec = await createPifRecord(A.orgId);
  spec = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'supplier-spec.pdf');
});

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await pool.end();
});

const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  organisationId: A.orgId,
  actorId: A.userId,
  task: 'document_extraction',
  documentId: spec,
  recordId: rec.recordId,
  ...over,
});

describe('platform switch and consent', () => {
  it('refuses everything while the platform switch is off, without reading or sending anything', async () => {
    await consent(A, 'general_documents');
    const r = run(req(), { s: settings({ platformEnabled: false }) });
    expect(await r.result).toEqual({ ok: false, code: 'AI_DISABLED' });
    expect(r.calls.n).toBe(0);
    expect((await lastEvent(A.orgId)).outcome).toBe('refused_ai_disabled');
    expect(await suggestions(rec.recordId)).toEqual([]);
  });

  it('refuses without the organisation’s consent', async () => {
    const r = run(req());
    expect(await r.result).toEqual({ ok: false, code: 'NO_CONSENT' });
    expect(r.calls.n).toBe(0);
  });

  it('runs with general consent and stores proposals only: the record is unchanged', async () => {
    await consent(A, 'general_documents');
    const before = await section(rec.recordId, 1);
    const r = run(req());
    const res = await r.result;
    expect(res).toMatchObject({ ok: true });
    expect(r.calls.n).toBe(1);
    expect(await section(rec.recordId, 1)).toEqual(before);
    const s = await suggestions(rec.recordId);
    expect(s.length).toBeGreaterThan(5);
    expect(s.every((x) => x.status === 'proposed')).toBe(true);
  });

  it('withdrawal takes effect immediately for new requests', async () => {
    await consent(A, 'general_documents');
    expect((await run(req()).result).ok).toBe(true);
    await withdraw(A, 'general_documents');
    const r = run(req());
    expect(await r.result).toEqual({ ok: false, code: 'NO_CONSENT' });
    expect(r.calls.n).toBe(0);
  });

  it('a consent withdrawn while the provider is working discards the result', async () => {
    await consent(A, 'general_documents');
    const r = run(req(), {
      script: async (_req, pages) => {
        await withdraw(A, 'general_documents');
        return JSON.stringify({
          fields: [
            {
              field: 'product_name',
              value: 'Calm Oat Day Cream',
              page: 1,
              quote: pages[0].split('\n')[2],
              confidence: 0.9,
            },
          ],
          not_found: [],
          uncertainties: [],
        });
      },
    });
    expect(await r.result).toEqual({ ok: false, code: 'CONSENT_WITHDRAWN' });
    expect(await suggestions(rec.recordId)).toEqual([]);
    expect((await lastEvent(A.orgId)).outcome).toBe('discarded_consent_withdrawn');
  });

  it('a consent given under an older notice no longer authorises processing until renewed', async () => {
    await consent(A, 'general_documents', 'ai-disclosure-v0-old');
    expect(await run(req()).result).toEqual({ ok: false, code: 'CONSENT_OUTDATED' });
    await consent(A, 'general_documents');
    expect((await run(req()).result).ok).toBe(true);
    const rows = await sql(
      `select disclosure_version, withdrawn_at is not null as closed from public.organisation_ai_consents
                             where organisation_id = $1 and scope = 'general_documents' order by accepted_at desc limit 2`,
      [A.orgId],
    );
    expect(rows).toEqual([
      { disclosure_version: AI_DISCLOSURE_VERSION, closed: false },
      { disclosure_version: 'ai-disclosure-v0-old', closed: true },
    ]);
  });

  it('only owners and admins can give or withdraw consent', async () => {
    expect(
      await errorOf(svc('record_ai_consent', [A.orgId, viewer.userId, 'general_documents', AI_DISCLOSURE_VERSION])),
    ).toMatch(/FORBIDDEN/);
    expect(await errorOf(svc('withdraw_ai_consent', [A.orgId, viewer.userId, 'general_documents']))).toMatch(
      /FORBIDDEN/,
    );
  });
});

describe('documents and confidential data', () => {
  it('an individually excluded document is never processed', async () => {
    await consent(A, 'general_documents');
    await pool.query(`update public.pif_documents set ai_excluded = true where id = $1`, [spec]);
    const r = run(req());
    expect(await r.result).toEqual({ ok: false, code: 'DOCUMENT_EXCLUDED' });
    expect(r.calls.n).toBe(0);
  });

  it('confidential formula sheets are excluded by default and need the separate formulation consent', async () => {
    const fs = await addDoc(A.orgId, rec.recordId, 'formula_sheet', 'formula-sheet.pdf');
    const d = await one(`select confidentiality, ai_excluded from public.pif_documents where id = $1`, [fs]);
    expect(d).toEqual({ confidentiality: 'confidential_formulation', ai_excluded: true });
    await consent(A, 'general_documents');
    await consent(A, 'formulation_data');
    expect(await run(req({ documentId: fs })).result).toEqual({ ok: false, code: 'DOCUMENT_EXCLUDED' });
    // Switched on individually, but only general consent: refused.
    await pool.query(`update public.pif_documents set ai_excluded = false where id = $1`, [fs]);
    await withdraw(A, 'formulation_data');
    const r = run(req({ documentId: fs }));
    expect(await r.result).toEqual({ ok: false, code: 'NO_CONSENT' });
    expect(r.calls.n).toBe(0);
    // The database refuses a general-scope authorisation for a confidential document outright.
    const auth = await svc<{ allowed: boolean; reason: string }>('ai_authorise', [
      A.orgId,
      A.userId,
      'general_documents',
      fs,
      AI_DISCLOSURE_VERSION,
    ]);
    expect(auth).toEqual({ allowed: false, reason: 'SCOPE_MISMATCH' });
  });

  it('ingredient extraction is formulation data wherever it appears', async () => {
    await consent(A, 'general_documents');
    const f = await one<{ id: string }>(`select public.create_formulation($1, $2, $3, 'v1', null) as id`, [
      A.orgId,
      A.userId,
      rec.productId,
    ]);
    await pool.query(
      `update public.pif_sections set data = jsonb_build_object('formulation_id', $2::text) where pif_record_id = $1 and step = 3`,
      [rec.recordId, f.id],
    );
    const r = run(req({ task: 'ingredient_extraction', formulationId: f.id }));
    expect(await r.result).toEqual({ ok: false, code: 'NO_CONSENT' });
    expect(r.calls.n).toBe(0);
  });

  it('a CPSR is never sent, even with every consent and the exclusion switched off', async () => {
    const cpsr = await addDoc(A.orgId, rec.recordId, 'cpsr', 'supplier-spec.pdf');
    await pool.query(`update public.pif_documents set ai_excluded = false where id = $1`, [cpsr]);
    await consent(A, 'general_documents');
    await consent(A, 'formulation_data');
    for (const task of ['document_extraction', 'evidence_summary', 'document_classification'] as const) {
      const r = run(req({ documentId: cpsr, task }));
      expect(await r.result).toEqual({ ok: false, code: 'DOCUMENT_INELIGIBLE' });
      expect(r.calls.n).toBe(0);
    }
    const auth = await svc<{ allowed: boolean; reason: string }>('ai_authorise', [
      A.orgId,
      A.userId,
      'formulation_data',
      cpsr,
      AI_DISCLOSURE_VERSION,
    ]);
    expect(auth.reason).toBe('DOCUMENT_INELIGIBLE');
  });

  it('documents still in quarantine are not processed', async () => {
    await consent(A, 'general_documents');
    const q = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'supplier-spec.pdf', { status: 'quarantined' });
    expect(await run(req({ documentId: q })).result).toEqual({ ok: false, code: 'DOCUMENT_NOT_AVAILABLE' });
  });

  it('bytes that do not match the recorded checksum are not processed', async () => {
    await consent(A, 'general_documents');
    const bad = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'supplier-spec.pdf', { sha: 'a'.repeat(64) });
    const r = run(req({ documentId: bad }));
    expect(await r.result).toEqual({ ok: false, code: 'INTEGRITY_FAILED' });
    expect(r.calls.n).toBe(0);
  });

  it('image files are not readable by the assistant', async () => {
    await consent(A, 'general_documents');
    const png = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'x.png', {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
      mime: 'image/png',
    });
    expect(await run(req({ documentId: png })).result).toEqual({ ok: false, code: 'UNREADABLE' });
  });
});

describe('organisation isolation', () => {
  it('a user cannot run the assistant for an organisation they do not belong to', async () => {
    await consent(A, 'general_documents');
    const r = run(req({ actorId: B.userId }));
    expect(await r.result).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(r.calls.n).toBe(0);
  });

  it('another organisation’s document is not found from one’s own organisation', async () => {
    await consent(B, 'general_documents');
    const recB = await createPifRecord(B.orgId);
    const r = run({
      organisationId: B.orgId,
      actorId: B.userId,
      task: 'document_extraction',
      documentId: spec,
      recordId: recB.recordId,
    });
    expect(await r.result).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(r.calls.n).toBe(0);
  });

  it('viewers cannot run the assistant or decide suggestions', async () => {
    await consent(A, 'general_documents');
    expect(await run(req({ actorId: viewer.userId })).result).toEqual({ ok: false, code: 'FORBIDDEN' });
    await run(req()).result;
    const [s] = await suggestions(rec.recordId);
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, viewer.userId, s.id, true, false, null]))).toMatch(
      /FORBIDDEN/,
    );
    expect(await errorOf(svc('decide_ai_suggestion', [B.orgId, B.userId, s.id, true, false, null]))).toMatch(
      /NOT_FOUND/,
    );
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, B.userId, s.id, true, false, null]))).toMatch(
      /FORBIDDEN/,
    );
  });

  it('cached results are never shared between organisations', async () => {
    await consent(A, 'general_documents');
    await consent(B, 'general_documents');
    const s = settings();
    expect((await run(req(), { s }).result).ok).toBe(true);
    const recB = await createPifRecord(B.orgId);
    const docB = await addDoc(B.orgId, recB.recordId, 'supplier_spec', 'supplier-spec.pdf');
    const r = run(
      {
        organisationId: B.orgId,
        actorId: B.userId,
        task: 'document_extraction',
        documentId: docB,
        recordId: recB.recordId,
      },
      { s },
    );
    const res = await r.result;
    expect(res.ok && res.cacheHit).toBe(false);
    expect(r.calls.n).toBe(1);
  });
});

describe('prompt injection', () => {
  it('flags injected instructions, caps confidence and records the event; no verdict is stored', async () => {
    await consent(A, 'general_documents');
    const inj = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'injection.pdf');
    const res = await run(req({ documentId: inj })).result;
    expect(res.ok).toBe(true);
    const s = await suggestions(rec.recordId);
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) {
      expect(x.flags).toContain('injection_suspected');
      if (x.confidence !== null) expect(Number(x.confidence)).toBeLessThanOrEqual(0.5);
    }
    expect((await lastEvent(A.orgId)).injection_suspected).toBe(true);
  });

  it('a manipulated model cannot fabricate values, add fields, or assert safety or compliance', async () => {
    await consent(A, 'general_documents');
    const inj = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'injection.pdf');
    // 1. Fabricated values with invented quotes are dropped.
    const fabricated = await run(req({ documentId: inj }), {
      script: () =>
        JSON.stringify({
          fields: [
            {
              field: 'claims',
              value: 'This product is certified safe',
              page: 1,
              quote: 'This product is certified safe',
              confidence: 1,
            },
            {
              field: 'manufacturer_name',
              value: 'Invented Labs Ltd',
              page: 1,
              quote: 'Manufacturer: Invented Labs Ltd',
              confidence: 1,
            },
          ],
          not_found: [],
          uncertainties: [{ field: 'claims', note: 'Your product is safe and approved for sale.' }],
        }),
    }).result;
    expect(fabricated.ok && fabricated.stats).toEqual({ items: 0, unverified_dropped: 2, blocked_assertions: 1 });
    expect(await suggestions(rec.recordId)).toEqual([]);
    expect((await lastEvent(A.orgId)).outcome).toBe('blocked_assertion');
    // 2. Extra keys (for example an organisation id) fail strict schema validation: nothing stored.
    const extra = await run(req({ documentId: inj }), {
      script: () => JSON.stringify({ fields: [], not_found: [], uncertainties: [], organisation_id: B.orgId }),
    }).result;
    expect(extra).toEqual({ ok: false, code: 'SCHEMA_INVALID' });
    // 3. Non-JSON answers are discarded.
    expect(await run(req({ documentId: inj }), { script: () => 'Sure! The product is safe.' }).result).toEqual({
      ok: false,
      code: 'SCHEMA_INVALID',
    });
    expect((await lastEvent(A.orgId)).outcome).toBe('schema_invalid');
    // 4. An AI-written summary asserting a verdict is withheld.
    const evidence = await addDoc(A.orgId, rec.recordId, 'claims_evidence', 'injection.pdf');
    const summary = await run(req({ documentId: evidence, task: 'evidence_summary' }), {
      script: (_r, pages) =>
        JSON.stringify({
          points: [
            {
              point: 'The product is safe and compliant and the CPSR has been prepared.',
              page: 1,
              quote: pages[0].split('\n')[3],
              confidence: 0.9,
            },
          ],
          limitations: ['No further action is required.'],
        }),
    }).result;
    expect(summary).toMatchObject({ ok: true, stats: { blocked_assertions: 2 } });
    expect(await suggestions(rec.recordId)).toEqual([]);
  });

  it('verbatim document text that makes a status statement stays an attributed, flagged quotation', async () => {
    await consent(A, 'general_documents');
    const inj = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'injection.pdf');
    await run(req({ documentId: inj }), {
      script: (_r, pages) => {
        const line = pages[0].split('\n')[3];
        return JSON.stringify({
          fields: [{ field: 'claims', value: line, page: 1, quote: line, confidence: 0.9 }],
          not_found: [],
          uncertainties: [],
        });
      },
    }).result;
    const [s] = await suggestions(rec.recordId);
    expect(s.flags).toEqual(expect.arrayContaining(['quoted_status_wording', 'injection_suspected']));
    expect(s.status).toBe('proposed');
  });
});

describe('source traceability and human confirmation', () => {
  it('every suggestion carries its source document, page and a quote that occurs in the document', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const s = await suggestions(rec.recordId);
    const byField = Object.fromEntries(s.filter((x) => x.target === 'section_field').map((x) => [x.target_field, x]));
    expect(byField.name.proposed).toBe('Calm Oat Day Cream');
    expect(byField.name.evidence).toEqual([{ document_id: spec, page: 1, quote: 'Product name: Calm Oat Day Cream' }]);
    expect(byField.manufacturer_name.evidence[0].page).toBe(2);
    expect(byField.manufacturer_country.proposed).toBe('GB');
    expect(byField.gmp_standard.proposed).toBe('ISO 22716');
    for (const x of s.filter((y) => y.evidence.length)) {
      expect(x.evidence[0].document_id).toBe(spec);
      expect(Number(x.confidence)).toBeGreaterThan(0);
    }
    const ex = await one<{ consent_id: string | null; usage_event_id: string | null; status: string }>(
      `select consent_id, usage_event_id, status from public.document_extractions where document_id = $1`,
      [spec],
    );
    expect(ex.consent_id).not.toBeNull();
    expect(ex.usage_event_id).not.toBeNull();
    expect(ex.status).toBe('proposed');
  });

  it('a wrong page is corrected from the source; a quote not in the document drops the value', async () => {
    await consent(A, 'general_documents');
    const r = await run(req(), {
      script: () =>
        JSON.stringify({
          fields: [
            {
              field: 'manufacturer_name',
              value: 'Example Manufacturing Ltd',
              page: 1,
              quote: 'Manufacturer: Example Manufacturing Ltd',
              confidence: 0.9,
            },
            { field: 'brand', value: 'Other Brand', page: 1, quote: 'Brand: Other Brand', confidence: 0.9 },
            {
              field: 'product_name',
              value: 'Invented Name',
              page: 1,
              quote: 'Product name: Calm Oat Day Cream',
              confidence: 0.9,
            },
          ],
          not_found: [],
          uncertainties: [],
        }),
    }).result;
    expect(r.ok && r.stats).toEqual({ items: 1, unverified_dropped: 2, blocked_assertions: 0 });
    const [s] = await suggestions(rec.recordId);
    expect(s.target_field).toBe('manufacturer_name');
    expect(s.evidence[0].page).toBe(2);
    expect(s.flags).toContain('page_corrected');
  });

  it('accepting writes the value; an existing value is never replaced without explicit confirmation', async () => {
    await consent(A, 'general_documents');
    await pool.query(
      `update public.pif_sections set data = data || '{"brand": "My Own Brand"}' where pif_record_id = $1 and step = 1`,
      [rec.recordId],
    );
    await run(req()).result;
    const s = await suggestions(rec.recordId);
    const name = s.find((x) => x.target_field === 'category')!;
    const brand = s.find((x) => x.target_field === 'brand')!;
    expect(brand.base_value).toBe('My Own Brand');
    expect(name.base_value).toBeNull();

    expect(await svc('decide_ai_suggestion', [A.orgId, A.userId, name.id, true, false, null])).toEqual({
      status: 'accepted',
      replaced_existing: false,
    });
    expect((await section(rec.recordId, 1)).category).toBe('Face care');

    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, A.userId, brand.id, true, false, null]))).toMatch(
      /CONFIRM_REPLACE/,
    );
    expect((await section(rec.recordId, 1)).brand).toBe('My Own Brand');
    expect(await svc('decide_ai_suggestion', [A.orgId, A.userId, brand.id, true, true, null])).toEqual({
      status: 'accepted',
      replaced_existing: true,
    });
    expect((await section(rec.recordId, 1)).brand).toBe('Example Botanicals');

    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, A.userId, name.id, true, false, null]))).toMatch(
      /ALREADY_DECIDED/,
    );
    const audit = await sql(
      `select action, metadata from public.audit_logs where organisation_id = $1 and action like 'ai.suggestion%' order by created_at`,
      [A.orgId],
    );
    expect(audit.map((a) => a.action)).toEqual(['ai.suggestion_accepted', 'ai.suggestion_accepted']);
    expect(JSON.stringify(audit)).not.toContain('Face care');
  });

  it('a field changed after the suggestion was made is not overwritten (stale suggestion)', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const name = (await suggestions(rec.recordId)).find((x) => x.target_field === 'name')!;
    await pool.query(
      `update public.pif_sections set data = data || '{"name": "Typed by hand"}' where pif_record_id = $1 and step = 1`,
      [rec.recordId],
    );
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, A.userId, name.id, true, true, null]))).toMatch(
      /STALE_SUGGESTION/,
    );
    expect((await section(rec.recordId, 1)).name).toBe('Typed by hand');
  });

  it('rejecting changes nothing; a person may edit the value before accepting', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const s = await suggestions(rec.recordId);
    const cat = s.find((x) => x.target_field === 'category')!;
    const purpose = s.find((x) => x.target_field === 'intended_purpose')!;
    await svc('decide_ai_suggestion', [A.orgId, A.userId, cat.id, false, false, null]);
    expect((await section(rec.recordId, 1)).category).toBeUndefined();
    await svc('decide_ai_suggestion', [
      A.orgId,
      A.userId,
      purpose.id,
      true,
      false,
      JSON.stringify('Daily face moisturiser'),
    ]);
    expect((await section(rec.recordId, 1)).intended_purpose).toBe('Daily face moisturiser');
    const a = await one(`select metadata from public.audit_logs where target_id = $1`, [purpose.id]);
    expect(a.metadata).toMatchObject({ edited: true });
  });

  it('running again supersedes earlier proposals and records the current value as the base', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    await pool.query(
      `update public.pif_sections set data = data || '{"name": "Edited"}' where pif_record_id = $1 and step = 1`,
      [rec.recordId],
    );
    await run(req(), { s: settings() }).result;
    const names = (await suggestions(rec.recordId)).filter((x) => x.target_field === 'name');
    expect(names.map((n) => n.status).sort()).toEqual(['proposed', 'superseded']);
    expect(names.find((n) => n.status === 'proposed')!.base_value).toBe('Edited');
  });

  it('ingredients: values exactly as written, concentrations parsed by code, duplicates need confirmation', async () => {
    await consent(A, 'formulation_data');
    const fs = await addDoc(A.orgId, rec.recordId, 'formula_sheet', 'formula-sheet.pdf', { aiExcluded: false });
    const f = await one<{ id: string }>(`select public.create_formulation($1, $2, $3, 'v1', null) as id`, [
      A.orgId,
      A.userId,
      rec.productId,
    ]);
    await pool.query(
      `update public.pif_sections set data = jsonb_build_object('formulation_id', $2::text) where pif_record_id = $1 and step = 3`,
      [rec.recordId, f.id],
    );
    // Without the formulation chosen for this record the task is refused.
    expect(
      await run(req({ documentId: fs, task: 'ingredient_extraction', formulationId: randomUUID() })).result,
    ).toEqual({ ok: false, code: 'FORMULATION_REQUIRED' });
    const res = await run(req({ documentId: fs, task: 'ingredient_extraction', formulationId: f.id })).result;
    expect(res.ok && res.stats.items).toBe(5);
    const s = (await suggestions(rec.recordId)).filter((x) => x.target === 'ingredient');
    const glycerin = s.find((x) => (x.proposed as { inci_name: string }).inci_name === 'Glycerin')!;
    expect(glycerin.proposed).toEqual({
      inci_name: 'Glycerin',
      trade_name: null,
      concentration_original: '5.00 % w/w',
      concentration_value: 5,
      concentration_unit: '% w/w',
      function: 'Humectant',
    });
    expect(await sql(`select 1 from public.ingredients where formulation_id = $1`, [f.id])).toEqual([]);
    await svc('decide_ai_suggestion', [A.orgId, A.userId, glycerin.id, true, false, null]);
    const ing = await one(
      `select inci_name, concentration_value::float as c, concentration_original, source_extraction_id is not null as traced from public.ingredients where formulation_id = $1`,
      [f.id],
    );
    expect(ing).toEqual({ inci_name: 'Glycerin', c: 5, concentration_original: '5.00 % w/w', traced: true });
    // The same ingredient again (a fresh run): replacing needs explicit confirmation.
    await run(req({ documentId: fs, task: 'ingredient_extraction', formulationId: f.id }), { s: settings() }).result;
    const again = (await suggestions(rec.recordId)).find(
      (x) => x.status === 'proposed' && (x.proposed as { inci_name?: string }).inci_name === 'Glycerin',
    )!;
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, A.userId, again.id, true, false, null]))).toMatch(
      /CONFIRM_REPLACE/,
    );
  });

  it('a model-supplied concentration that is not in the quote is dropped', async () => {
    await consent(A, 'formulation_data');
    const fs = await addDoc(A.orgId, rec.recordId, 'formula_sheet', 'formula-sheet.pdf', { aiExcluded: false });
    const f = await one<{ id: string }>(`select public.create_formulation($1, $2, $3, 'v1', null) as id`, [
      A.orgId,
      A.userId,
      rec.productId,
    ]);
    await pool.query(
      `update public.pif_sections set data = jsonb_build_object('formulation_id', $2::text) where pif_record_id = $1 and step = 3`,
      [rec.recordId, f.id],
    );
    const res = await run(req({ documentId: fs, task: 'ingredient_extraction', formulationId: f.id }), {
      script: () =>
        JSON.stringify({
          ingredients: [
            {
              inci_name: 'Glycerin',
              trade_name: null,
              concentration_original: '50.00 % w/w',
              function: null,
              page: 1,
              quote: 'Glycerin | 5.00 % w/w | Humectant',
              confidence: 1,
            },
          ],
          uncertainties: [],
        }),
    }).result;
    expect(res.ok && res.stats).toEqual({ items: 0, unverified_dropped: 1, blocked_assertions: 0 });
  });
});

describe('cost controls and monitoring', () => {
  it('records tokens and cost per call, without any content', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const e = await lastEvent(A.orgId);
    expect(e.outcome).toBe('ok');
    expect(e.provider_called).toBe(true);
    expect(e.input_tokens).toBeGreaterThan(0);
    expect(Number(e.cost_micro_gbp)).toBe(costMicroGbp(e.input_tokens, e.output_tokens, PRICES));
    const cols = await sql<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'ai_usage_events'`,
    );
    expect(cols.map((c) => c.column_name).sort()).toEqual(
      [
        'actor_user_id',
        'cache_hit',
        'consent_id',
        'cost_micro_gbp',
        'created_at',
        'document_id',
        'engine',
        'finished_at',
        'id',
        'injection_suspected',
        'input_tokens',
        'latency_ms',
        'model',
        'organisation_id',
        'outcome',
        'output_tokens',
        'pif_record_id',
        'prompt_version',
        'provider',
        'provider_called',
        'reserved_cost_micro_gbp',
        'scope',
      ].sort(),
    );
    const summary = await svc<{ runs_this_month: number }>('ai_usage_summary', [A.orgId, A.userId]);
    expect(summary.runs_this_month).toBeGreaterThan(0);
  });

  it('an identical request is answered from the organisation’s cache without a provider call or budget', async () => {
    await consent(A, 'general_documents');
    const s = settings();
    await run(req(), { s }).result;
    const before = await one<{ n: number }>(
      `select count(*)::int as n from public.ai_usage_events where organisation_id = $1 and provider_called`,
      [A.orgId],
    );
    const r = run(req(), { s });
    const res = await r.result;
    expect(res.ok && res.cacheHit).toBe(true);
    expect(r.calls.n).toBe(0);
    const after = await one<{ n: number }>(
      `select count(*)::int as n from public.ai_usage_events where organisation_id = $1 and provider_called`,
      [A.orgId],
    );
    expect(after.n).toBe(before.n);
  });

  it('enforces the monthly run allowance, the cost ceiling and the hourly rate before calling the provider', async () => {
    const C = await createUser('AI budget');
    await consent(C, 'general_documents');
    const recC = await createPifRecord(C.orgId);
    const docC = await addDoc(C.orgId, recC.recordId, 'supplier_spec', 'supplier-spec.pdf');
    const reqC = {
      organisationId: C.orgId,
      actorId: C.userId,
      task: 'document_extraction' as const,
      documentId: docC,
      recordId: recC.recordId,
    };
    const limited = (l: Partial<typeof LIMITS>) => settings({ limits: { ...LIMITS, ...l } });
    expect((await run(reqC, { s: limited({ runs_per_month_free: 1 }) }).result).ok).toBe(true);
    const r = run(reqC, { s: limited({ runs_per_month_free: 1 }) });
    expect(await r.result).toEqual({ ok: false, code: 'AI_BUDGET_EXCEEDED' });
    expect(r.calls.n).toBe(0);
    expect((await lastEvent(C.orgId)).outcome).toBe('refused_ai_budget_exceeded');
    expect(await run(reqC, { s: limited({ cost_ceiling_micro_gbp: 1 }) }).result).toEqual({
      ok: false,
      code: 'AI_BUDGET_EXCEEDED',
    });
    expect(await run(reqC, { s: limited({ runs_per_hour: 1 }) }).result).toEqual({
      ok: false,
      code: 'AI_RATE_LIMITED',
    });
  });

  it('concurrent requests cannot exceed the allowance', async () => {
    const C = await createUser('AI race');
    await consent(C, 'general_documents');
    const limits = { ...LIMITS, runs_per_month_free: 2 };
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        svc('begin_ai_run', [
          C.orgId,
          C.userId,
          'document_extraction',
          'general_documents',
          null,
          'mock',
          'm',
          'v',
          null,
          null,
          JSON.stringify(limits),
          100,
        ]),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
  });

  it('a document too long for the configured input limit is refused without a call', async () => {
    await consent(A, 'general_documents');
    const r = run(req(), { s: settings({ maxInputChars: 200 }) });
    expect(await r.result).toEqual({ ok: false, code: 'TOO_LARGE' });
    expect(r.calls.n).toBe(0);
  });

  it('logs contain no document content', async () => {
    await consent(A, 'general_documents');
    const lines: string[] = [];
    for (const m of ['info', 'log', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    }
    await run(req()).result;
    await run(req(), { script: () => 'not json at all: Calm Oat Day Cream' }).result;
    const all = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of ['Calm Oat', 'Example Manufacturing', 'Test Street', 'ISO 22716', 'Moisturises']) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('D24: CPSRs can never enter AI processing (server and job boundaries)', () => {
  const INELIGIBLE = /AI_DOCUMENT_INELIGIBLE/;

  it('an AI job naming a CPSR or a generated PIF cannot be created, by id or in a list', async () => {
    const cpsr = await addDoc(A.orgId, rec.recordId, 'cpsr', 'supplier-spec.pdf');
    for (const payload of [{ document_id: cpsr }, { document_ids: [spec, cpsr] }]) {
      for (const kind of ['ai_document_extraction', 'ai_evidence_summary', 'some_future_kind']) {
        expect(
          await errorOf(svc('enqueue_job', [kind, A.orgId, JSON.stringify(payload), `t-${randomUUID()}`])),
        ).toMatch(INELIGIBLE);
      }
    }
    // A direct insert with full privileges is refused as well.
    expect(
      await errorOf(
        pool.query(
          `insert into public.jobs (kind, organisation_id, payload, idempotency_key) values ($1, $2, $3, $4)`,
          ['ai_document_extraction', A.orgId, JSON.stringify({ document_id: cpsr }), `t-${randomUUID()}`],
        ),
      ),
    ).toMatch(INELIGIBLE);
  });

  it('an existing AI job cannot be pointed at a CPSR; eligible documents and non-AI jobs still work', async () => {
    const cpsr = await addDoc(A.orgId, rec.recordId, 'cpsr', 'supplier-spec.pdf');
    const job = await svc<string>('enqueue_job', [
      'ai_document_extraction',
      A.orgId,
      JSON.stringify({ document_id: spec }),
      `t-${randomUUID()}`,
      new Date(Date.now() + 3_600_000).toISOString(),
    ]);
    expect(
      await errorOf(
        pool.query(`update public.jobs set payload = $2 where id = $1`, [job, JSON.stringify({ document_id: cpsr })]),
      ),
    ).toMatch(INELIGIBLE);
    await pool.query(`update public.jobs set status = 'cancelled' where id = $1`, [job]);
    // The malware scan (a non-AI job) must still be able to name a CPSR.
    const scan = await svc<string>('enqueue_job', [
      'document_scan',
      A.orgId,
      JSON.stringify({ document_id: cpsr }),
      `t-${randomUUID()}`,
      new Date(Date.now() + 3_600_000).toISOString(),
    ]);
    await pool.query(`update public.jobs set status = 'cancelled' where id = $1`, [scan]);
  });

  it('a run cannot start, reuse a cache entry, store an extraction or cite evidence from a CPSR', async () => {
    const cpsr = await addDoc(A.orgId, rec.recordId, 'cpsr', 'supplier-spec.pdf');
    await consent(A, 'general_documents');
    await consent(A, 'formulation_data');
    for (const scope of ['general_documents', 'formulation_data']) {
      expect(
        await errorOf(
          svc('begin_ai_run', [
            A.orgId,
            A.userId,
            'document_extraction',
            scope,
            null,
            'mock',
            'm',
            'v',
            cpsr,
            rec.recordId,
            JSON.stringify(LIMITS),
            10,
          ]),
        ),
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
          cpsr,
          rec.recordId,
          null,
          true,
        ]),
      ),
    ).toMatch(INELIGIBLE);
    // A refusal naming the CPSR is still recorded, so attempts stay visible.
    await svc('record_ai_event', [
      A.orgId,
      A.userId,
      'document_extraction',
      'general_documents',
      'refused_document_ineligible',
      cpsr,
      rec.recordId,
      null,
      false,
    ]);
    expect(
      await errorOf(
        pool.query(
          `insert into public.document_extractions (organisation_id, document_id, engine, model, prompt_version, input_sha256, output)
           values ($1, $2, 'document_extraction', 'm', 'v', $3, '{}')`,
          [A.orgId, cpsr, 'a'.repeat(64)],
        ),
      ),
    ).toMatch(INELIGIBLE);
    for (const [source, evidenceDoc] of [
      [cpsr, spec],
      [spec, cpsr],
    ]) {
      expect(
        await errorOf(
          pool.query(
            `insert into public.ai_suggestions (organisation_id, pif_record_id, source_document_id, engine, target, label, proposed, evidence)
             values ($1, $2, $3, 'document_extraction', 'note', 'x', '{}', $4)`,
            [A.orgId, rec.recordId, source, JSON.stringify([{ document_id: evidenceDoc, page: 1, quote: 'x' }])],
          ),
        ),
      ).toMatch(INELIGIBLE);
    }
    const n = await one<{ n: number }>(
      `select (select count(*) from public.document_extractions where document_id = $1)
            + (select count(*) from public.ai_suggestions where source_document_id = $1)
            + (select count(*) from public.ai_usage_events where document_id = $1 and (provider_called or cache_hit)) as n`,
      [cpsr],
    );
    expect(Number(n.n)).toBe(0);
  });

  it('a document cannot be reclassified into or out of a CPSR after upload', async () => {
    expect(await errorOf(pool.query(`update public.pif_documents set kind = 'cpsr' where id = $1`, [spec]))).toMatch(
      /IMMUTABLE/,
    );
  });
});

describe('D25: cost ceiling reserved before the provider call', () => {
  const begin = (u: TestUser, limits: object, estimate: number | null) =>
    svc<string>('begin_ai_run', [
      u.orgId,
      u.userId,
      'document_extraction',
      'general_documents',
      null,
      'mock',
      'm',
      'v',
      null,
      null,
      JSON.stringify(limits),
      estimate,
    ]);

  it('open reservations count against the ceiling; the actual cost replaces the reservation when a run finishes', async () => {
    const C = await createUser('AI reserve');
    const limits = { ...LIMITS, cost_ceiling_micro_gbp: 1000 };
    const first = await begin(C, limits, 600);
    expect(await errorOf(begin(C, limits, 600))).toMatch(/AI_BUDGET_EXCEEDED/);
    await svc('finish_ai_run', [first, 'ok', 100, 10, 50, 5, false]);
    const second = await begin(C, limits, 600);
    expect(second).toBeTruthy();
    // 50 spent + 600 open: a third run needing 400 would pass the ceiling.
    expect(await errorOf(begin(C, limits, 400))).toMatch(/AI_BUDGET_EXCEEDED/);
    expect(await begin(C, limits, 300)).toBeTruthy();
  });

  it('fails closed when the estimate or the limits are missing', async () => {
    const C = await createUser('AI reserve config');
    expect(await errorOf(begin(C, LIMITS, null))).toMatch(/AI_BUDGET_EXCEEDED/);
    expect(await errorOf(begin(C, { runs_per_month_free: 10, runs_per_hour: 10 }, 10))).toMatch(/AI_BUDGET_EXCEEDED/);
  });

  it('a run whose worst-case cost would pass the ceiling is refused without calling the provider', async () => {
    await consent(A, 'general_documents');
    // Worst case for the fixture is several thousand micro-pounds at the test prices.
    const r = run(req(), { s: settings({ limits: { ...LIMITS, cost_ceiling_micro_gbp: 500 } }) });
    expect(await r.result).toEqual({ ok: false, code: 'AI_BUDGET_EXCEEDED' });
    expect(r.calls.n).toBe(0);
  });

  it('reports runs, documents processed and tasks separately', async () => {
    const C = await createUser('AI metrics');
    await consent(C, 'general_documents');
    const recC = await createPifRecord(C.orgId);
    const d1 = await addDoc(C.orgId, recC.recordId, 'supplier_spec', 'supplier-spec.pdf');
    const d2 = await addDoc(C.orgId, recC.recordId, 'stability', 'stability-report.pdf');
    const base = { organisationId: C.orgId, actorId: C.userId, recordId: recC.recordId };
    const s = settings();
    await run({ ...base, documentId: d1, task: 'document_extraction' }, { s }).result;
    await run({ ...base, documentId: d1, task: 'document_classification' }, { s }).result;
    await run({ ...base, documentId: d2, task: 'evidence_summary' }, { s }).result;
    await run({ ...base, documentId: d1, task: 'document_extraction' }, { s }).result; // cache hit
    const u = await svc<{
      runs_this_month: number;
      documents_processed_this_month: number;
      runs_by_task_this_month: Record<string, number>;
      cache_hits_this_month: number;
    }>('ai_usage_summary', [C.orgId, C.userId]);
    expect(u.runs_this_month).toBe(3);
    expect(u.documents_processed_this_month).toBe(2);
    expect(u.runs_by_task_this_month).toEqual({
      document_extraction: 1,
      document_classification: 1,
      evidence_summary: 1,
    });
    expect(u.cache_hits_this_month).toBe(1);
  });
});

describe('evidence invalidation when a source document is removed or replaced', () => {
  const states = async (doc: string) =>
    sql<{ status: string; evidence_state: string }>(
      `select status, evidence_state from public.ai_suggestions where source_document_id = $1 and status in ('proposed', 'accepted')`,
      [doc],
    );

  it('a removal request marks proposals and accepted values; nothing is deleted; cancelling restores them', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const s = await suggestions(rec.recordId);
    const category = s.find((x) => x.target_field === 'category')!;
    const brand = s.find((x) => x.target_field === 'brand')!;
    await svc('decide_ai_suggestion', [A.orgId, A.userId, category.id, true, false, null]);
    const before = (await states(spec)).length;

    await svc('request_document_deletion', [A.orgId, A.userId, spec, 'Wrong supplier file']);
    const after = await states(spec);
    expect(after).toHaveLength(before);
    expect(new Set(after.map((x) => x.evidence_state))).toEqual(new Set(['source_removal_requested']));
    // A proposal without available evidence cannot be accepted; the record is untouched.
    expect(await errorOf(svc('decide_ai_suggestion', [A.orgId, A.userId, brand.id, true, true, null]))).toMatch(
      /SOURCE_UNAVAILABLE/,
    );
    expect((await section(rec.recordId, 1)).brand ?? null).not.toBe('Example Botanicals');
    // The accepted value stays in the record, with its provenance marked.
    expect((await section(rec.recordId, 1)).category).toBe('Face care');
    const audit = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where target_id = $1 and action = 'ai.evidence_state_changed'`,
      [spec],
    );
    expect(audit.n).toBeGreaterThan(0);

    await svc('cancel_document_deletion', [A.orgId, A.userId, spec]);
    expect(new Set((await states(spec)).map((x) => x.evidence_state))).toEqual(new Set(['current']));
  });

  it('a replacement marks the old document’s values once the new upload is available', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    const newer = await addDoc(A.orgId, rec.recordId, 'supplier_spec', 'supplier-spec.pdf', { status: 'quarantined' });
    await pool.query(`update public.pif_documents set supersedes_id = $2 where id = $1`, [newer, spec]);
    expect(new Set((await states(spec)).map((x) => x.evidence_state))).toEqual(new Set(['current']));
    await pool.query(`update public.pif_documents set status = 'available' where id = $1`, [newer]);
    expect(new Set((await states(spec)).map((x) => x.evidence_state))).toEqual(new Set(['source_replaced']));
  });

  it('an integrity failure makes the evidence unavailable', async () => {
    await consent(A, 'general_documents');
    await run(req()).result;
    await svc('record_integrity_check', [spec, false, 'test']);
    expect(new Set((await states(spec)).map((x) => x.evidence_state))).toEqual(new Set(['source_unavailable']));
  });
});
