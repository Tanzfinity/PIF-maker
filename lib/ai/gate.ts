/**
 * AI privacy gate (ADR 0003, docs/security/ai-data-processing.md). Customer content may be sent
 * to an external AI service only when ALL of these hold:
 *   1. the platform switch AI_EXTERNAL_PROCESSING_ENABLED is on (default off);
 *   2. the organisation has an active consent for the data scope;
 *   3. the document (if any) is not AI-excluded, is available (scanned) and belongs to the org.
 * Conditions 2–3 are checked in the database (ai_processing_allowed). The decision is pure so it
 * can be unit-tested; callers must pass the consent id to the AI usage record.
 */
export type AiScope = 'general_documents' | 'formulation_data';

export type AiGateInput = {
  platformEnabled: boolean;
  /** Result of public.ai_processing_allowed(org, scope, document): a consent id or null. */
  consentId: string | null;
};

export type AiGateDecision =
  { allowed: true; consentId: string } | { allowed: false; reason: 'PLATFORM_DISABLED' | 'NO_CONSENT_OR_EXCLUDED' };

export function decideAiProcessing(input: AiGateInput): AiGateDecision {
  if (!input.platformEnabled) return { allowed: false, reason: 'PLATFORM_DISABLED' };
  if (!input.consentId) return { allowed: false, reason: 'NO_CONSENT_OR_EXCLUDED' };
  return { allowed: true, consentId: input.consentId };
}

/** OpenAI request options that every call must use: stateless, nothing stored by the provider. */
export const STATELESS_AI_OPTIONS = { store: false } as const;
