/**
 * Job handler registry. A handler throws JobError(retryable=false) for permanent failures.
 * Milestone 1 registers only infrastructure handlers; the PDF renderer for pif_generation is
 * built in Milestone 5. Until then a pif_generation job fails permanently (NO_HANDLER), which
 * marks it dead and releases its reserved credit: customers are never charged for it.
 */
export class JobError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = true,
  ) {
    super(message);
  }
}

export type ClaimedJob = {
  id: string;
  kind: string;
  organisation_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  lease_token: string;
  timeout_seconds: number;
};

export type JobHandler = (job: ClaimedJob) => Promise<Record<string, unknown> | void>;

export const handlers: Record<string, JobHandler> = {
  noop: async () => ({ ok: true }),
};

export function handlerFor(kind: string): JobHandler {
  const h = handlers[kind];
  if (!h) {
    return async () => {
      throw new JobError('NO_HANDLER', `no handler registered for job kind ${kind}`, false);
    };
  }
  return h;
}
