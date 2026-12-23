/**
 * The document AI pipeline of Milestone 3 (docs/architecture/ai-core.md). DISCONNECTED: ADR 0003,
 * Amendment 1 to §3 prohibits AI processing of every customer document, so step 0 refuses every
 * call before a document is looked up or read, and nothing in the application calls it. The
 * database refuses independently (migration 3910). The later steps are kept as reference only.
 *
 *  0. AI input policy (policy.ts)                             -> AI_PROHIBITED
 *  1. platform switch (AI_EXTERNAL_PROCESSING_ENABLED)        -> AI_DISABLED
 *  2. document belongs to the organisation and suits the task -> NOT_FOUND / DOCUMENT_INELIGIBLE
 *  3. database authorisation: role, consent for the scope and current disclosure version,
 *     per-document exclusion, confidentiality scope           -> NO_CONSENT, DOCUMENT_EXCLUDED, ...
 *  4. original bytes read and checked against the recorded SHA-256, text extracted
 *  5. organisation-scoped cache (no provider call, no budget)
 *  6. fair-use budget and hourly rate reserved                -> AI_BUDGET_EXCEEDED / AI_RATE_LIMITED
 *  7. provider call (stateless), strict schema validation    -> SCHEMA_INVALID
 *  8. source-traceability and regulatory language checks
 *  9. store, re-checking authorisation in the same transaction -> CONSENT_WITHDRAWN (discarded)
 * Every outcome is recorded in ai_usage_events without content.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { costMicroGbp, worstCaseCostMicroGbp, type TokenPrices } from './cost';
import { aiLog } from './log';
import { buildPrompt } from './prompt';
import { ProviderError, type AiProvider } from './providers/types';
import { extractDocumentText, isAiReadable } from './text';
import { TASKS, jsonSchemaFor, type TaskId } from './tasks';
import {
  verifyClassification,
  verifyExtraction,
  verifyIngredients,
  verifySummary,
  normalise,
  type SuggestionDraft,
  type VerifyStats,
} from './verify';
import type { AiScope } from './gate';
import { decideAiInput } from './policy';

export type AiLimits = {
  runs_per_month_free: number;
  runs_per_month_subscriber: number;
  runs_per_hour: number;
  cost_ceiling_micro_gbp: number;
};

export type AiSettings = {
  platformEnabled: boolean;
  disclosureVersion: string;
  model: string;
  maxInputChars: number;
  maxOutputTokens: number;
  timeoutMs: number;
  prices: TokenPrices;
  limits: AiLimits;
};

export type AiDeps = {
  db: SupabaseClient;
  provider: AiProvider;
  settings: AiSettings;
  readBytes: (bucket: string, path: string) => Promise<Uint8Array>;
};

export type RunRequest = {
  organisationId: string;
  actorId: string;
  task: TaskId;
  documentId: string;
  recordId: string | null;
  formulationId?: string | null;
};

export type AiErrorCode =
  | 'AI_PROHIBITED'
  | 'AI_DISABLED'
  | 'NOT_FOUND'
  | 'DOCUMENT_INELIGIBLE'
  | 'DOCUMENT_NOT_AVAILABLE'
  | 'DOCUMENT_EXCLUDED'
  | 'NO_CONSENT'
  | 'CONSENT_OUTDATED'
  | 'SCOPE_MISMATCH'
  | 'FORMULATION_REQUIRED'
  | 'UNREADABLE'
  | 'TOO_LARGE'
  | 'INTEGRITY_FAILED'
  | 'AI_BUDGET_EXCEEDED'
  | 'AI_RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'SCHEMA_INVALID'
  | 'CONSENT_WITHDRAWN'
  | 'FORBIDDEN';

export type RunResult =
  | { ok: true; outcome: string; suggestions: number; stats: VerifyStats; cacheHit: boolean }
  | { ok: false; code: AiErrorCode };

type DocRow = {
  id: string;
  organisation_id: string;
  pif_record_id: string | null;
  kind: string;
  status: string;
  mime_type: string;
  storage_bucket: string;
  storage_path: string;
  sha256: string | null;
  confidentiality: 'standard' | 'confidential_formulation';
};

const AUTH_REASONS: Record<string, AiErrorCode> = {
  AI_PROHIBITED: 'AI_PROHIBITED',
  NO_CONSENT: 'NO_CONSENT',
  CONSENT_OUTDATED: 'CONSENT_OUTDATED',
  SCOPE_MISMATCH: 'SCOPE_MISMATCH',
  DOCUMENT_NOT_FOUND: 'NOT_FOUND',
  DOCUMENT_NOT_AVAILABLE: 'DOCUMENT_NOT_AVAILABLE',
  DOCUMENT_EXCLUDED: 'DOCUMENT_EXCLUDED',
  DOCUMENT_INELIGIBLE: 'DOCUMENT_INELIGIBLE',
};

function sha256(s: string) {
  return createHash('sha256').update(s).digest('hex');
}

export async function runAiTask(deps: AiDeps, req: RunRequest): Promise<RunResult> {
  const { db, settings } = deps;
  const task = TASKS[req.task];
  const started = Date.now();

  const event = async (
    outcome: string,
    scope: AiScope | null,
    extra: { consent?: string; cacheHit?: boolean; document?: string | null } = {},
  ) => {
    const { data, error } = await db.rpc('record_ai_event', {
      p_org: req.organisationId,
      p_actor: req.actorId,
      p_engine: task.id,
      p_scope: scope,
      p_outcome: outcome,
      p_document: extra.document === undefined ? req.documentId : extra.document,
      p_record: extra.document === undefined ? req.recordId : null,
      p_consent: extra.consent ?? null,
      p_cache_hit: extra.cacheHit ?? false,
    });
    if (error) throw new AiRunError(/FORBIDDEN/.test(error.message) ? 'FORBIDDEN' : 'NOT_FOUND');
    return data as string;
  };
  const refuse = async (code: AiErrorCode, scope: AiScope | null): Promise<RunResult> => {
    await event(`refused_${code.toLowerCase()}`, scope);
    aiLog('refused', { task: task.id, code, documentId: req.documentId });
    return { ok: false, code };
  };

  try {
    // 0. AI input policy: refused before the document is looked up, so neither its id nor the
    // record's is verified, and neither is written to the event.
    if (!decideAiInput({ source: 'document' }).allowed) {
      await event('refused_ai_prohibited', null, { document: null });
      aiLog('refused', { task: task.id, code: 'AI_PROHIBITED' });
      return { ok: false, code: 'AI_PROHIBITED' };
    }

    // 1. Platform switch.
    if (!settings.platformEnabled) return await refuse('AI_DISABLED', null);

    // 2. Document and task eligibility (organisation-scoped lookup).
    const { data: doc } = await db
      .from('pif_documents')
      .select(
        'id, organisation_id, pif_record_id, kind, status, mime_type, storage_bucket, storage_path, sha256, confidentiality',
      )
      .eq('id', req.documentId)
      .eq('organisation_id', req.organisationId)
      .maybeSingle<DocRow>();
    if (!doc) return await refuse('NOT_FOUND', null);
    const scope = task.scope(doc.confidentiality);
    if (!task.kinds.includes(doc.kind)) return await refuse('DOCUMENT_INELIGIBLE', scope);
    if (req.recordId && doc.pif_record_id !== req.recordId) return await refuse('NOT_FOUND', scope);
    if (task.id === 'ingredient_extraction') {
      if (!req.formulationId || !req.recordId) return await refuse('FORMULATION_REQUIRED', scope);
      const { data: rec } = await db
        .from('pif_records')
        .select('formulation_id')
        .eq('id', req.recordId)
        .eq('organisation_id', req.organisationId)
        .maybeSingle<{ formulation_id: string | null }>();
      if (!rec || rec.formulation_id !== req.formulationId) return await refuse('FORMULATION_REQUIRED', scope);
    }

    // 3. Authorisation in the database.
    const { data: auth, error: authError } = await db.rpc('ai_authorise', {
      p_org: req.organisationId,
      p_actor: req.actorId,
      p_scope: scope,
      p_document: doc.id,
      p_disclosure_version: settings.disclosureVersion,
    });
    if (authError) return { ok: false, code: /FORBIDDEN/.test(authError.message) ? 'FORBIDDEN' : 'NOT_FOUND' };
    const decision = auth as { allowed: boolean; consent_id?: string; reason?: string };
    if (!decision.allowed) return await refuse(AUTH_REASONS[decision.reason ?? ''] ?? 'NO_CONSENT', scope);
    const consentId = decision.consent_id as string;

    // 4. Original bytes (verified) and text.
    if (!isAiReadable(doc.mime_type)) return await refuse('UNREADABLE', scope);
    const bytes = await deps.readBytes(doc.storage_bucket, doc.storage_path);
    if (createHash('sha256').update(bytes).digest('hex') !== doc.sha256) {
      return await refuse('INTEGRITY_FAILED', scope);
    }
    const pages = await extractDocumentText(bytes, doc.mime_type);
    if (!pages) return await refuse('UNREADABLE', scope);
    const prompt = buildPrompt(task, { pages });
    if (prompt.inputChars > settings.maxInputChars) return await refuse('TOO_LARGE', scope);
    const inputSha = sha256(pages.map(normalise).join('\f'));

    const verify = (parsed: unknown) => {
      const ctx = {
        documentId: doc.id,
        pages,
        recordId: req.recordId,
        formulationId: req.formulationId ?? null,
        injectionSuspected: prompt.injectionSuspected,
      };
      switch (task.id) {
        case 'document_extraction':
          return verifyExtraction(parsed as never, ctx);
        case 'ingredient_extraction':
          return verifyIngredients(parsed as never, ctx);
        case 'document_classification':
          return verifyClassification(parsed as never, ctx, doc.kind);
        case 'evidence_summary':
          return verifySummary(parsed as never, ctx);
      }
    };

    const store = async (eventId: string, stored: unknown, suggestions: SuggestionDraft[]) => {
      const { data, error } = await db.rpc('store_ai_result', {
        p_org: req.organisationId,
        p_actor: req.actorId,
        p_scope: scope,
        p_disclosure_version: settings.disclosureVersion,
        p_event: eventId,
        p_document: doc.id,
        p_record: req.recordId,
        p_extraction: {
          engine: task.id,
          model: settings.model,
          prompt_version: task.promptVersion,
          input_sha256: inputSha,
          output: stored ?? {},
          field_confidences: null,
        },
        p_suggestions: suggestions,
      });
      if (error) throw new AiRunError('NOT_FOUND');
      return data as { stored: boolean; reason?: string; suggestions?: number };
    };

    // 5. Organisation-scoped cache: identical text, task, prompt version and model.
    const { data: cached } = await db
      .from('document_extractions')
      .select('output')
      .eq('organisation_id', req.organisationId)
      .eq('input_sha256', inputSha)
      .eq('engine', task.id)
      .eq('prompt_version', task.promptVersion)
      .eq('model', settings.model)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ output: unknown }>();
    if (cached) {
      const parsed = task.schema.safeParse(cached.output);
      if (parsed.success) {
        const v = verify(parsed.data);
        const eventId = await event('cache_hit', scope, { consent: consentId, cacheHit: true });
        const s = await store(eventId, v.stored, v.suggestions);
        if (!s.stored) return { ok: false, code: 'CONSENT_WITHDRAWN' };
        aiLog('cache_hit', { task: task.id, documentId: doc.id });
        return { ok: true, outcome: 'cache_hit', suggestions: s.suggestions ?? 0, stats: v.stats, cacheHit: true };
      }
    }

    // 6. Budget.
    const { data: eventId, error: budgetError } = await db.rpc('begin_ai_run', {
      p_org: req.organisationId,
      p_actor: req.actorId,
      p_engine: task.id,
      p_scope: scope,
      p_consent: consentId,
      p_provider: deps.provider.name,
      p_model: settings.model,
      p_prompt_version: task.promptVersion,
      p_document: doc.id,
      p_record: req.recordId,
      p_limits: settings.limits,
      p_estimated_cost_micro_gbp: worstCaseCostMicroGbp(
        prompt.instructions.length + prompt.input.length,
        settings.maxOutputTokens,
        settings.prices,
      ),
    });
    if (budgetError) {
      if (/AI_BUDGET_EXCEEDED/.test(budgetError.message)) return await refuse('AI_BUDGET_EXCEEDED', scope);
      if (/AI_RATE_LIMITED/.test(budgetError.message)) return await refuse('AI_RATE_LIMITED', scope);
      return { ok: false, code: /FORBIDDEN/.test(budgetError.message) ? 'FORBIDDEN' : 'NOT_FOUND' };
    }

    const finish = async (outcome: string, tokens: { in: number; out: number }) => {
      const cost = costMicroGbp(tokens.in, tokens.out, settings.prices);
      await db.rpc('finish_ai_run', {
        p_event: eventId,
        p_outcome: outcome,
        p_input_tokens: tokens.in,
        p_output_tokens: tokens.out,
        p_cost_micro_gbp: cost,
        p_latency_ms: Date.now() - started,
        p_injection_suspected: prompt.injectionSuspected,
      });
      aiLog('finished', {
        task: task.id,
        outcome,
        documentId: doc.id,
        inputTokens: tokens.in,
        outputTokens: tokens.out,
        costMicroGbp: cost,
        latencyMs: Date.now() - started,
      });
    };

    // 7. Provider call and strict schema validation.
    let response;
    try {
      response = await deps.provider.complete({
        task,
        model: settings.model,
        instructions: prompt.instructions,
        input: prompt.input,
        jsonSchema: jsonSchemaFor(task),
        maxOutputTokens: settings.maxOutputTokens,
        timeoutMs: settings.timeoutMs,
      });
    } catch (e) {
      await finish('provider_error', { in: 0, out: 0 });
      aiLog('provider_error', { task: task.id, code: e instanceof ProviderError ? e.code : 'UNKNOWN' });
      return { ok: false, code: 'PROVIDER_ERROR' };
    }
    const tokens = { in: response.inputTokens, out: response.outputTokens };
    let json: unknown;
    try {
      json = JSON.parse(response.text);
    } catch {
      await finish('schema_invalid', tokens);
      return { ok: false, code: 'SCHEMA_INVALID' };
    }
    const parsed = task.schema.safeParse(json);
    if (!parsed.success) {
      await finish('schema_invalid', tokens);
      return { ok: false, code: 'SCHEMA_INVALID' };
    }

    // 8. Traceability and language checks.
    const v = verify(parsed.data);

    // 9. Store with authorisation re-checked.
    let s;
    try {
      s = await store(eventId as string, v.stored, v.suggestions);
    } catch (e) {
      await finish('store_failed', tokens);
      throw e;
    }
    if (!s.stored) {
      await finish('discarded_consent_withdrawn', tokens);
      return { ok: false, code: 'CONSENT_WITHDRAWN' };
    }
    const outcome = v.stats.blocked_assertions > 0 ? 'blocked_assertion' : 'ok';
    await finish(outcome, tokens);
    return { ok: true, outcome, suggestions: s.suggestions ?? 0, stats: v.stats, cacheHit: false };
  } catch (e) {
    if (e instanceof AiRunError) return { ok: false, code: e.code };
    aiLog('error', { task: task.id, code: 'UNEXPECTED' });
    return { ok: false, code: 'PROVIDER_ERROR' };
  }
}

export class AiRunError extends Error {
  constructor(readonly code: AiErrorCode) {
    super(code);
    this.name = 'AiRunError';
  }
}
