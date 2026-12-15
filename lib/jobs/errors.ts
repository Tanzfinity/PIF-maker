/** A handler throws JobError(retryable=false) for permanent failures. Messages carry codes, never content. */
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
