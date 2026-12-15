/**
 * The live provider's request builder (NOT active: configuration refuses it without owner approval).
 * Every request must be stateless: store false, no Files API, no tools, no conversation state.
 */
import { describe, expect, it } from 'vitest';
import { OPENAI_RESPONSES_URL, buildOpenAiRequestBody, openAiProvider } from '@/lib/ai/providers/openai';
import { TASKS, jsonSchemaFor } from '@/lib/ai/tasks';

const req = {
  task: TASKS.document_extraction,
  model: 'test-model',
  instructions: 'rules',
  input: 'BEGIN DOC-1\n[Page 1]\nx\nEND DOC-1',
  jsonSchema: jsonSchemaFor(TASKS.document_extraction),
  maxOutputTokens: 100,
  timeoutMs: 1000,
};

describe('OpenAI request', () => {
  it('is stateless, text-only and strictly structured', () => {
    const b = buildOpenAiRequestBody(req) as Record<string, unknown>;
    expect(b.store).toBe(false);
    expect(Object.keys(b).sort()).toEqual(['input', 'instructions', 'max_output_tokens', 'model', 'store', 'text']);
    expect(b).not.toHaveProperty('tools');
    expect(b).not.toHaveProperty('previous_response_id');
    expect(b).not.toHaveProperty('metadata');
    expect(JSON.stringify(b)).not.toMatch(/file_id|input_file|vector_store/);
    expect(b.text).toEqual({
      format: { type: 'json_schema', name: 'document_extraction', schema: req.jsonSchema, strict: true },
    });
  });

  it('sends to the Responses endpoint and parses only the output text and usage', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(
        JSON.stringify({
          model: 'test-model',
          output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":1}' }] }],
          usage: { input_tokens: 12, output_tokens: 3 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const r = await openAiProvider('sk-test', fake).complete(req);
    expect(seen!.url).toBe(OPENAI_RESPONSES_URL);
    expect((seen!.init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    expect(JSON.parse(String(seen!.init.body)).store).toBe(false);
    expect(r).toEqual({ text: '{"a":1}', inputTokens: 12, outputTokens: 3, model: 'test-model' });
  });

  it('errors carry a status only, never the response body', async () => {
    const fake = (async () => new Response('secret document text echoed', { status: 500 })) as unknown as typeof fetch;
    await expect(openAiProvider('k', fake).complete(req)).rejects.toMatchObject({ code: 'PROVIDER_HTTP', status: 500 });
    await openAiProvider('k', fake)
      .complete(req)
      .catch((e: Error) => expect(e.message).not.toContain('secret'));
    const refusal = (async () =>
      new Response(
        JSON.stringify({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }),
      )) as unknown as typeof fetch;
    await expect(openAiProvider('k', refusal).complete(req)).rejects.toMatchObject({ code: 'PROVIDER_REFUSED' });
  });
});
