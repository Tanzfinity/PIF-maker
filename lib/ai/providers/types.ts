import type { TaskDefinition } from '../tasks';

export type ProviderRequest = {
  task: TaskDefinition;
  model: string;
  instructions: string;
  input: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
  timeoutMs: number;
};

export type ProviderResponse = { text: string; inputTokens: number; outputTokens: number; model: string };

export interface AiProvider {
  readonly name: string;
  /** True when requests leave this server. */
  readonly external: boolean;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}

export class ProviderError extends Error {
  constructor(
    readonly code: 'PROVIDER_TIMEOUT' | 'PROVIDER_HTTP' | 'PROVIDER_REFUSED' | 'PROVIDER_EMPTY',
    readonly status?: number,
  ) {
    super(code);
    this.name = 'ProviderError';
  }
}
