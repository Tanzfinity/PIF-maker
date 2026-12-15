/**
 * Wires the AI pipeline to configuration. The provider is the mock unless the owner has approved
 * the live provider (configuration refuses `openai` otherwise, lib/config.ts).
 */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { readObject, type Bucket } from '@/lib/storage';
import { AI_DISCLOSURE_VERSION } from './disclosure';
import { mockProvider } from './providers/mock';
import { openAiProvider } from './providers/openai';
import type { AiProvider } from './providers/types';
import { runAiTask, type AiDeps, type AiSettings, type RunRequest } from './run';

export const MOCK_MODEL = 'mock-v1';

export function aiSettings(): AiSettings {
  const env = serverEnv();
  return {
    platformEnabled: env.AI_EXTERNAL_PROCESSING_ENABLED,
    disclosureVersion: AI_DISCLOSURE_VERSION,
    model: env.AI_PROVIDER === 'openai' ? (env.AI_MODEL_STANDARD as string) : MOCK_MODEL,
    maxInputChars: env.AI_MAX_INPUT_CHARS,
    maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
    timeoutMs: env.AI_REQUEST_TIMEOUT_SECONDS * 1000,
    prices: {
      inputMicroGbpPer1k: env.AI_PRICE_INPUT_MICRO_GBP_PER_1K,
      outputMicroGbpPer1k: env.AI_PRICE_OUTPUT_MICRO_GBP_PER_1K,
    },
    limits: {
      runs_per_month_free: env.AI_RUNS_PER_MONTH_FREE,
      runs_per_month_subscriber: env.AI_RUNS_PER_MONTH_SUBSCRIBER,
      runs_per_hour: env.AI_RUNS_PER_HOUR,
      cost_ceiling_micro_gbp: env.AI_MONTHLY_COST_CEILING_MICRO_GBP,
    },
  };
}

export function configuredProvider(): AiProvider {
  const env = serverEnv();
  if (env.AI_PROVIDER === 'openai' && env.AI_LIVE_PROVIDER_APPROVED && env.OPENAI_API_KEY) {
    return openAiProvider(env.OPENAI_API_KEY);
  }
  return mockProvider();
}

export function aiDeps(): AiDeps {
  const db = serviceClient();
  return {
    db,
    provider: configuredProvider(),
    settings: aiSettings(),
    readBytes: (bucket, path) => readObject(bucket as Bucket, path, db),
  };
}

export function runConfiguredAiTask(req: RunRequest) {
  return runAiTask(aiDeps(), req);
}
