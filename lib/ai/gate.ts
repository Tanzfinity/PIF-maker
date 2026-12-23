/**
 * Shared AI types and request options. Whether anything may be sent to an AI provider is decided in
 * `policy.ts` (ADR 0003, Amendment 1 to §3); consent scopes are kept for historical records only.
 */
export type AiScope = 'general_documents' | 'formulation_data';

/** OpenAI request options that every call must use: stateless, nothing stored by the provider. */
export const STATELESS_AI_OPTIONS = { store: false } as const;
