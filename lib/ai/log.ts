/**
 * Content-free logging for the AI pipeline (ai-data-processing.md §2 item 7). Only these
 * whitelisted keys with codes, identifiers and numbers are written; document text, prompts,
 * responses, quotes and values are never passed here.
 */
type LogFields = {
  task?: string;
  outcome?: string;
  code?: string;
  documentId?: string;
  organisationId?: string;
  inputTokens?: number;
  outputTokens?: number;
  costMicroGbp?: number;
  latencyMs?: number;
  status?: number;
};

const ALLOWED = new Set<keyof LogFields>([
  'task',
  'outcome',
  'code',
  'documentId',
  'organisationId',
  'inputTokens',
  'outputTokens',
  'costMicroGbp',
  'latencyMs',
  'status',
]);

export function aiLog(event: string, fields: LogFields = {}) {
  const safe: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k as keyof LogFields)) continue;
    if (typeof v === 'number') safe[k] = v;
    else if (typeof v === 'string' && /^[A-Za-z0-9_\-]{1,64}$/.test(v)) safe[k] = v;
  }
  console.info(JSON.stringify({ ai: event, ...safe }));
}
