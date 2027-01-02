/**
 * Final PIF generation, server side (Milestone 5). The browser never supplies the snapshot, the
 * hashes or the charge: it only asks for a plan, then confirms it.
 *
 *   planGeneration    recomputes completeness, builds the snapshot from the database, works out the
 *                     change items against the latest generated version and asks the database
 *                     for the charging decision (preview_generation: read-only, never charges).
 *   confirmGeneration rebuilds everything, then calls request_generation with the preview token.
 *                     While the product plans are switched on, a place in the plan is needed and no
 *                     credit (migration 4020). If anything changed since the plan, the database
 *                     refuses (CLASSIFICATION_CHANGED) and nothing is created or charged. A credit is only reserved when the
 *                     customer confirmed the charge, and only consumed when the PDF is committed.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { unstable_rethrow } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireOrgRole } from '@/lib/auth/session';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { requestGeneration } from '@/lib/credits';
import { CreditError, toCreditError, type CreditErrorCode } from '@/lib/credits/errors';
import { dispatchWorker } from '@/lib/jobs/dispatch';
import { hashObject, signedDownloadUrl } from '@/lib/storage';
import { packageMatchesRecords } from './package-check';
import {
  applyDeclarations,
  diffMaterial,
  hashes,
  materialState,
  MATERIALITY_RULES_VERSION,
  toDbItems,
  type ChangeItem,
  type Declaration,
  type PifSnapshot,
} from '@/lib/regulatory/materiality/v1';
import { productAllowance } from '@/lib/plans/allowance';
import { chargeBlock, type ChargeBlock } from './charge-guard';
import { loadAttempts, type Attempts, type VersionView } from './generation-status';
import { recomputeCompleteness } from './records';
import { buildSnapshot, snapshotCpsr, withheldDocuments, withheldFiles, type FinalSnapshot } from './snapshot';
import { snapshotTextIssues, type TextIssue } from './text-check';

/** `plan`: a new major version while the product plans are switched on (migration 4020). No credit is involved. */
export type GenerationOutcome = 'identical' | 'free_minor_revision' | 'free_correction' | 'credit' | 'plan';

export type CreditSource = 'subscription' | 'signup' | 'purchased';

/** What this PIF means for the product plan, from the database (app.generation_place). */
export type PlanPlace = {
  plan: 'free' | 'maker' | 'studio' | 'brand';
  limit: number;
  /** Generating it takes a place that is not taken yet. */
  counts: boolean;
  /** Why the request would be refused now; null when there is room. */
  problem: CreditErrorCode | null;
};

export type GenerationPlan = {
  /** Server-side eligibility (mirrors request_generation, which decides). */
  eligible: boolean;
  problems: string[];
  generationAvailable: boolean;
  outcome: GenerationOutcome;
  creditRequired: boolean;
  /** An identical version that was already generated: downloading it is free; nothing new is made. */
  existingGenerated: boolean;
  latestLabel: string | null;
  items: ChangeItem[];
  token: string;
  documentCount: number;
  cpsrFilename: string | null;
  /**
   * D44 / S3-U4: saved text a PIF cannot print (values from before the input check). While any
   * remains, the record is not eligible and confirmGeneration refuses (UNSUPPORTED_TEXT).
   */
  textIssues: TextIssue[];
  /** WP2: originals withheld now that nothing stands in for, and the step they belong to. */
  withheld: { filename: string; step: number }[];
  withheldIds: string[];
  /** WP2: earlier attempts of this PIF; null when they could not be read. */
  attempts: Attempts | null;
  /** The generated version with exactly this content; otherwise the failed version that would be tried again. */
  existing: VersionView | null;
  /** The attempt that is running for this PIF. `joins`: it is for this content and this decision. */
  active: { version: VersionView | null; joins: boolean } | null;
  /**
   * The last attempt for exactly this content ended with a document problem, or is not known: the same
   * content is not offered again, whatever it would cost.
   */
  sameContentBlocked: boolean;
  /** The failed version with this content that was tried last. */
  failed: VersionView | null;
  /** The kind of credit that would be used now; the token carries it to the server. */
  creditSource: CreditSource | null;
  /** Why this charge cannot be confirmed; a free correction still can. */
  noCharge: 'INSUFFICIENT_CREDITS' | 'RULES_VERSION_CHANGED' | null;
  /** Set while the product plans are switched on: a place is needed then, and no credit. */
  place: PlanPlace | null;
  /** Temporary safeguard (./charge-guard.ts): why a charged generation is not offered. */
  chargeBlock: ChargeBlock | null;
};

async function organisationName(db: SupabaseClient, orgId: string) {
  const { data } = await db.from('organisations').select('name').eq('id', orgId).single();
  return (data?.name as string) ?? '';
}

/**
 * Everything a plan and a confirmation are computed from, rebuilt from the database each time.
 * `db` is the service client; callers have checked the user's role (the database checks again).
 */
export async function buildGenerationInput(
  db: SupabaseClient,
  orgId: string,
  recordId: string,
  declarations: Declaration[] = [],
) {
  const completeness = await recomputeCompleteness(db, orgId, recordId);
  const snapshot = buildSnapshot(completeness.bundle, await organisationName(db, orgId));
  const { data: latest } = await db
    .from('pif_versions')
    .select('snapshot')
    .eq('pif_record_id', recordId)
    .eq('organisation_id', orgId)
    .not('generated_at', 'is', null)
    .order('major_no', { ascending: false })
    .order('minor_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  const base = latest?.snapshot as PifSnapshot | undefined;
  const current = snapshot as unknown as PifSnapshot;
  let items = base?.product ? diffMaterial(materialState(base), materialState(current)) : [];
  items = applyDeclarations(items, declarations);
  const problems = [
    ...completeness.blockingMissing.map((m) => m.message),
    ...(completeness.bundle.record.cpsr_status !== 'uploaded_declared_signed' &&
    !completeness.blockingMissing.some((m) => m.code === 'SAFETY.CPSR')
      ? ['Confirm the CPSR declaration on the Safety documentation step.']
      : []),
  ];
  const { record } = completeness.bundle;
  const textIssues = snapshotTextIssues(snapshot, {
    recordId,
    productId: record.product_id,
    formulationId: record.formulation_id,
  });
  return {
    snapshot,
    items,
    hashes: hashes(current),
    problems,
    textIssues,
    documentationStatus: completeness.documentationStatus,
    withheld: withheldFiles(completeness.bundle.documents),
    withheldIds: withheldDocuments(completeness.bundle.documents).map((d) => d.id),
  };
}

type GenerationInput = Awaited<ReturnType<typeof buildGenerationInput>>;

/** The database's charging decision for this content (read-only), and the WP2 safeguard on it. */
async function previewGeneration(orgId: string, recordId: string, userId: string, b: GenerationInput) {
  const { data, error } = await serviceClient().rpc('preview_generation', {
    p_org: orgId,
    p_actor: userId,
    p_record: recordId,
    p_content_hash: b.hashes.contentHash,
    p_material_hash: b.hashes.materialHash,
    p_changes: toDbItems(b.items),
  });
  if (error) throw toCreditError(error.message);
  const p = data as {
    outcome: GenerationOutcome;
    credit_required: boolean;
    token: string;
    generation_available: boolean;
    latest_label: string | null;
    existing_generated?: boolean;
    existing_version_id?: string | null;
    credit_source?: CreditSource | null;
    active_attempt?: { version_id: string; joins: boolean } | null;
    failed_version_id?: string | null;
    paid_rules_versions?: string[];
    place?: PlanPlace;
  };
  // A database before migration 3930 does not name the credit: nothing is offered or requested.
  if (p.credit_source === undefined) p.generation_available = false;
  return { ...p, block: await chargeBlock(serviceClient(), orgId, recordId, b.hashes.materialHash, p) };
}

/**
 * Whether the server accepts generation requests now (D37), for a page that would offer one. Null: not
 * known. The database answers it with any preview; the hashes match no version and nothing is planned.
 */
export async function generationAvailable(orgId: string, recordId: string): Promise<boolean | null> {
  try {
    const { user } = await requireOrgRole(orgId, 'editor');
    const { data, error } = await serviceClient().rpc('preview_generation', {
      p_org: orgId,
      p_actor: user.id,
      p_record: recordId,
      p_content_hash: '',
      p_material_hash: '',
      p_changes: [],
    });
    const available = (data as { generation_available?: unknown } | null)?.generation_available;
    return error || typeof available !== 'boolean' ? null : available;
  } catch (e) {
    unstable_rethrow(e);
    return null;
  }
}

export async function planGeneration(orgId: string, recordId: string, declarations: Declaration[] = []) {
  const { user } = await requireOrgRole(orgId, 'editor');
  const b = await buildGenerationInput(serviceClient(), orgId, recordId, declarations);
  const p = await previewGeneration(orgId, recordId, user.id, b);
  const attempts = await loadAttempts(await userClient(), orgId, recordId, !!p.place);
  const view = (id: string | null | undefined) => attempts?.versions.find((v) => v.id === id) ?? null;
  const failed = view(p.failed_version_id);
  const otherRules = (p.paid_rules_versions ?? []).some((v) => v !== MATERIALITY_RULES_VERSION);
  const plan: GenerationPlan = {
    eligible:
      b.problems.length === 0 && b.textIssues.length === 0 && b.documentationStatus === 'documentation_supplied',
    problems: b.problems,
    generationAvailable: p.generation_available,
    outcome: p.outcome,
    creditRequired: p.credit_required,
    existingGenerated: p.existing_generated === true,
    latestLabel: p.latest_label,
    items: b.items,
    token: p.token,
    documentCount: b.snapshot.documents.length,
    cpsrFilename: snapshotCpsr(b.snapshot)?.filename ?? null,
    textIssues: b.textIssues,
    withheld: b.withheld,
    withheldIds: b.withheldIds,
    attempts,
    existing: view(p.existing_version_id),
    active: p.active_attempt
      ? { version: view(p.active_attempt.version_id), joins: p.active_attempt.joins === true }
      : null,
    failed,
    sameContentBlocked:
      typeof p.failed_version_id === 'string' &&
      (!failed || ['integrity', 'document_changed', 'unknown'].includes(failed.state)),
    creditSource: p.credit_source ?? null,
    noCharge: !p.credit_required
      ? null
      : otherRules
        ? 'RULES_VERSION_CHANGED'
        : !p.credit_source
          ? 'INSUFFICIENT_CREDITS'
          : null,
    place: p.place ?? null,
    chargeBlock: p.block,
  };
  return plan;
}

/**
 * Whether the product plans are switched on (migration 4000), for the wording alone: the database decides
 * every request by itself. False when it cannot be read.
 */
export async function coveredByPlans(orgId: string): Promise<boolean> {
  try {
    const { user } = await requireOrgRole(orgId, 'viewer');
    return (await productAllowance(orgId, user.id)).enforced;
  } catch (e) {
    unstable_rethrow(e);
    return false;
  }
}

/** Once a request was sent, an unrecognised error does not tell whether it was accepted. */
function sentRequestError(e: unknown): never {
  throw e instanceof CreditError && e.code === 'UNEXPECTED' ? new CreditError('OUTCOME_UNKNOWN') : e;
}

/** The request is accepted: whatever happens to the wake-up call, it is not reported as a failure. */
const wakeWorker = () => dispatchWorker().catch(() => false);

export async function confirmGeneration(
  orgId: string,
  recordId: string,
  input: { token: string; declarations: Declaration[]; confirmCharge: boolean; idempotencyKey: string },
) {
  const b = await buildGenerationInput(serviceClient(), orgId, recordId, input.declarations);
  // S3-U4: never generate a final PIF while printed fields hold text it cannot print. Checked here,
  // on the server, before anything is reserved or created; nothing is charged.
  if (b.textIssues.length) throw new CreditError('UNSUPPORTED_TEXT');
  // WP2 (temporary, until the database is corrected): checked again from facts read now.
  const { user } = await requireOrgRole(orgId, 'editor');
  const p = await previewGeneration(orgId, recordId, user.id, b);
  if (!p.generation_available) throw new CreditError('GENERATION_UNAVAILABLE');
  if (p.block) throw new CreditError(p.block);
  const snapshot: FinalSnapshot = b.snapshot;
  const result = await requestGeneration({
    organisationId: orgId,
    recordId,
    snapshot,
    contentHash: b.hashes.contentHash,
    materialHash: b.hashes.materialHash,
    rulesVersion: MATERIALITY_RULES_VERSION,
    changes: toDbItems(b.items),
    documentIds: snapshot.documents.map((d) => d.id),
    classificationToken: input.token,
    confirmCharge: input.confirmCharge,
    idempotencyKey: input.idempotencyKey,
  }).catch(sentRequestError);
  // An empty or unrecognised answer proves nothing: the request may have been accepted. Only content
  // that is already generated is answered without a job.
  if (!result?.version_id || (!result.generation_job_id && result.outcome !== 'identical')) {
    throw new CreditError('OUTCOME_UNKNOWN');
  }
  if (result.generation_job_id) await wakeWorker();
  return result;
}

/**
 * The first answer to this request key, or null: for a reply that was lost, or the same press sent twice. Reads
 * only. An answer that cannot be read says nothing about whether the earlier press was accepted.
 */
export async function originalRequest(orgId: string, recordId: string, idempotencyKey: string) {
  const { user } = await requireOrgRole(orgId, 'editor');
  const { data, error } = await serviceClient().rpc('generation_request_result', {
    p_org: orgId,
    p_actor: user.id,
    p_record: recordId,
    p_key: idempotencyKey,
  });
  if (error) sentRequestError(toCreditError(error.message));
  const result = data as { version_id: string; generation_job_id: string } | null;
  // The reply that was lost may have taken the wake-up call with it.
  if (result) await wakeWorker();
  return result;
}

/** Re-renders an already generated version (free; technical re-render, ADR 0003). */
export async function rerenderVersion(orgId: string, versionId: string) {
  const { user } = await requireOrgRole(orgId, 'editor');
  const { data, error } = await serviceClient().rpc('request_rerender', {
    p_org: orgId,
    p_actor: user.id,
    p_version: versionId,
    p_key: `rerender_${randomUUID()}`,
    p_free_daily_limit: serverEnv().FREE_GENERATIONS_PER_RECORD_PER_DAY,
  });
  if (error) sentRequestError(toCreditError(error.message));
  const result = data as { generation_job_id: string } | null;
  if (!result?.generation_job_id) throw new CreditError('OUTCOME_UNKNOWN');
  await wakeWorker();
  return result;
}

/** Requests the export package for a generated PIF rendition (free; built in the background). */
export async function requestPifExport(orgId: string, documentId: string) {
  const { user } = await requireOrgRole(orgId, 'viewer');
  const { data, error } = await serviceClient().rpc('request_pif_export', {
    p_org: orgId,
    p_actor: user.id,
    p_document: documentId,
    p_max_per_hour: serverEnv().PIF_EXPORTS_PER_HOUR,
  });
  if (error) throw toCreditError(error.message);
  const r = data as { export_id: string; status: string; existing: boolean };
  if (!r.existing) await dispatchWorker();
  return r;
}

/**
 * A 60-second download link for a ready package, issued only after the stored archive passed its
 * integrity check: its bytes match the recorded SHA-256; it unpacks with every manifest file present
 * and matching, nothing unlisted, SHA256SUMS consistent; and the PIF PDF and every original carry
 * exactly the SHA-256 in the version snapshot, which must still equal each document's record.
 */
export async function pifExportDownloadUrl(orgId: string, exportId: string) {
  const { user } = await requireOrgRole(orgId, 'viewer');
  const db = serviceClient();
  const { data, error } = await db.rpc('authorise_pif_package_download', {
    p_org: orgId,
    p_actor: user.id,
    p_export: exportId,
  });
  if (error) throw toCreditError(error.message);
  const d = data as { path: string; sha256: string; filename: string };
  const stored = await hashObject('generated', d.path, db);
  if (stored.sha256 !== d.sha256) throw new CreditError('INTEGRITY_FAILED');
  if (!(await packageMatchesRecords(db, exportId, stored.bytes))) throw new CreditError('INTEGRITY_FAILED');
  return signedDownloadUrl('generated', d.path, d.filename, 'application/zip', db);
}
