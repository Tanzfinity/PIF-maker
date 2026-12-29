/**
 * Server-side credit operations. Balances always come from the database; the client never
 * supplies them. Every call checks the caller's role first, then uses the service client to
 * run the SECURITY DEFINER function (which checks the role again).
 */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { requireOrgRole } from '@/lib/auth/session';
import { serviceClient } from '@/lib/database/service';
import { toCreditError } from './errors';
import { measureGenerationRequest } from '@/lib/observability/generation-request';

export type CreditSummary = {
  subscribed: boolean;
  allowance_available: number;
  purchased_available: number;
  purchased_held: number;
  subscription_status: string | null;
  interval: 'month' | 'year' | null;
  cancel_at_period_end: boolean | null;
  next_billing_date: string | null;
  subscription_period_end: string | null;
  /** D8: credits on hold while a payment dispute is open. */
  purchased_restricted: number;
  allowance_restricted: number;
  current_allowance_ends: string | null;
  /** Stage 7.2 (additive): free signup credits (D63), 0 and null while none are active. */
  signup_available: number;
  signup_expires_at: string | null;
  /** Stage 7.2 (additive): active subscription lots, soonest-expiring first (rollover, D59). */
  subscription_lots: { available: number; expires_at: string }[];
};

export async function getCreditSummary(organisationId: string): Promise<CreditSummary> {
  const { user } = await requireOrgRole(organisationId, 'viewer');
  const { data, error } = await serviceClient().rpc('get_credit_summary', { p_org: organisationId, p_actor: user.id });
  if (error) throw toCreditError(error.message);
  return data as CreditSummary;
}

export type GenerationRequest = {
  organisationId: string;
  recordId: string;
  snapshot: unknown;
  contentHash: string;
  materialHash: string;
  rulesVersion: string;
  changes: unknown[];
  documentIds: string[];
  classificationToken: string;
  confirmCharge: boolean;
  idempotencyKey: string;
};

export async function requestGeneration(r: GenerationRequest) {
  const { user } = await requireOrgRole(r.organisationId, 'editor');
  const env = serverEnv();
  const { data, error } = await measureGenerationRequest(() =>
    serviceClient().rpc('request_generation', {
      p_org: r.organisationId,
      p_actor: user.id,
      p_record: r.recordId,
      p_snapshot: r.snapshot,
      p_content_hash: r.contentHash,
      p_material_hash: r.materialHash,
      p_rules_version: r.rulesVersion,
      p_changes: r.changes,
      p_document_ids: r.documentIds,
      p_classification_token: r.classificationToken,
      p_confirm_charge: r.confirmCharge,
      p_key: r.idempotencyKey,
      p_free_daily_limit: env.FREE_GENERATIONS_PER_RECORD_PER_DAY,
      p_reservation_minutes: env.RESERVATION_MINUTES,
    }),
  );
  if (error) throw toCreditError(error.message);
  return data as { outcome: string; version_id: string; generation_job_id?: string; charged: boolean };
}
