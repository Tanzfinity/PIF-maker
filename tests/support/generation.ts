/** Requests a final generation for a real record, as the confirm action does (tests only). */
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildGenerationInput } from '@/lib/pif/generation';
import { MATERIALITY_RULES_VERSION, toDbItems } from '@/lib/regulatory/materiality/v1';
import { svc, type TestUser } from '@/tests/integration/db/helpers';

export async function requestFinalGeneration(db: SupabaseClient, u: TestUser, recordId: string) {
  const input = await buildGenerationInput(db, u.orgId, recordId);
  const changes = JSON.stringify(toDbItems(input.items));
  const preview = await svc<{ token: string }>('preview_generation', [
    u.orgId,
    u.userId,
    recordId,
    input.hashes.contentHash,
    input.hashes.materialHash,
    changes,
  ]);
  return svc<{ outcome: string; version_id: string; generation_job_id: string; charged: boolean }>(
    'request_generation',
    [
      u.orgId,
      u.userId,
      recordId,
      JSON.stringify(input.snapshot),
      input.hashes.contentHash,
      input.hashes.materialHash,
      MATERIALITY_RULES_VERSION,
      changes,
      input.snapshot.documents.map((d) => d.id),
      preview.token,
      true,
      `gen_${randomUUID()}`,
    ],
  );
}
