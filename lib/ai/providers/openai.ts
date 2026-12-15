/**
 * Live provider: OpenAI Responses API over HTTPS (no SDK). NOT ACTIVE: configuration refuses it
 * until the owner approves activation (D11), and it is never called in development or CI.
 *
 * Every request is stateless and minimal (ai-data-processing.md §3):
 *  - `store: false` (no provider-side conversation storage), no Files API, no vector stores, no
 *    tools, no previous_response_id;
 *  - text only, inline in the request; structured output with a strict JSON schema;
 *  - no organisation, user or product identifiers in the request or its metadata.
 * Errors carry only an HTTP status, never the response body (which could echo content).
 */
import { STATELESS_AI_OPTIONS } from '../gate';
import { ProviderError, type AiProvider, type ProviderRequest, type ProviderResponse } from './types';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

export function buildOpenAiRequestBody(req: ProviderRequest) {
  return {
    model: req.model,
    instructions: req.instructions,
    input: [{ role: 'user', content: [{ type: 'input_text', text: req.input }] }],
    text: {
      format: { type: 'json_schema', name: req.task.id, schema: req.jsonSchema, strict: true },
    },
    max_output_tokens: req.maxOutputTokens,
    ...STATELESS_AI_OPTIONS,
  };
}

type ResponsesPayload = {
  status?: string;
  output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
};

export function openAiProvider(apiKey: string, fetchImpl: typeof fetch = fetch): AiProvider {
  return {
    name: 'openai',
    external: true,
    async complete(req: ProviderRequest): Promise<ProviderResponse> {
      let res: Response;
      try {
        res = await fetchImpl(OPENAI_RESPONSES_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(buildOpenAiRequestBody(req)),
          signal: AbortSignal.timeout(req.timeoutMs),
        });
      } catch {
        throw new ProviderError('PROVIDER_TIMEOUT');
      }
      if (!res.ok) throw new ProviderError('PROVIDER_HTTP', res.status);
      const body = (await res.json()) as ResponsesPayload;
      const parts = (body.output ?? []).flatMap((o) => (o.type === 'message' ? (o.content ?? []) : []));
      if (parts.some((p) => p.type === 'refusal')) throw new ProviderError('PROVIDER_REFUSED');
      const text = parts
        .filter((p) => p.type === 'output_text')
        .map((p) => p.text ?? '')
        .join('');
      if (!text) throw new ProviderError('PROVIDER_EMPTY');
      return {
        text,
        inputTokens: body.usage?.input_tokens ?? 0,
        outputTokens: body.usage?.output_tokens ?? 0,
        model: body.model ?? req.model,
      };
    },
  };
}
