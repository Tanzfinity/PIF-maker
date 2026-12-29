/**
 * M3 of A1 with the real database and data interface: a call that waits for a lock is timed over the whole wait, and
 * the limit that ends it is counted. Final generation stays OFF: the call never gets past the switch.
 * LOCAL stack and synthetic data only.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { measureGenerationRequest } from '@/lib/observability/generation-request';
import { createUser, pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('this test needs the local stack (.env.local)');
const client = (address: string) =>
  createClient(address, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const ids = { p_org: '', p_actor: '', p_record: randomUUID() };
beforeAll(async () => {
  const u = await createUser('MARKER business');
  Object.assign(ids, { p_org: u.orgId, p_actor: u.userId });
});
const request = (address = url) =>
  measureGenerationRequest(() =>
    client(address).rpc('request_generation', {
      ...ids,
      p_snapshot: { marker: 'MARKER INCI NAME' },
      p_content_hash: 'a',
      p_material_hash: 'b',
      p_rules_version: 'v1',
      p_changes: [],
      p_document_ids: [],
      p_classification_token: '',
      p_confirm_charge: false,
      p_key: randomUUID(),
    }),
  );

let lines: string[];
beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'info').mockImplementation((l: string) => void lines.push(l));
});
afterEach(() => {
  expect(lines).toHaveLength(1);
  for (const value of [...Object.values(ids), 'MARKER']) expect(lines[0]).not.toContain(value);
  vi.restoreAllMocks();
});
afterAll(() => pool.end());

it('final generation is off: a refusal of the database, quickly', async () => {
  expect((await request()).error?.message).toMatch(/^GENERATION_UNAVAILABLE/);
  expect(JSON.parse(lines[0]!)).toMatchObject({ result: 'refused', reason: 'none' });
});

it('a real lock wait: the whole wait is measured and the limit is counted', { timeout: 30_000 }, async () => {
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table app.feature_flags in access exclusive mode');
    const { error } = await request();
    expect(['55P03', '57014']).toContain(error?.code);
    const line = JSON.parse(lines[0]!);
    expect(line.result).toBe('failed');
    // Both limits are 8 seconds, so either may end the call first.
    expect(line.reason).toBe(error?.code === '55P03' ? 'lock_timeout' : 'statement_timeout');
    expect(line.duration_ms).toBeGreaterThanOrEqual(7_900);
    expect(line.duration_ms).toBeLessThan(15_000);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
});

it('no database at the address: counted as no answer', async () => {
  expect((await request('http://127.0.0.1:9')).error).not.toBeNull();
  expect(JSON.parse(lines[0]!)).toMatchObject({ result: 'failed', reason: 'no_answer' });
});
