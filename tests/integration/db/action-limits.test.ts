/**
 * Decision D52 / closure finding N6: PIF export packages and GDPR data exports use separate
 * per-organisation buckets, so package requests (any member) cannot use up the administrator's
 * data export. Runs the real limiter (public.consume_rate_limit) through lib/security/action-limits.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { serverEnv } from '@/lib/config';
import { withinLimit } from '@/lib/security/action-limits';
import { pool } from './helpers';

// Server configuration of the local stack (written by scripts/local-env.sh; CI does the same).
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

afterAll(async () => {
  await pool.end();
});

describe('export limits (D52)', () => {
  it('exhausting package exports leaves the data export available, and the reverse', async () => {
    const org = randomUUID();
    const { EXPORTS_PER_DAY, DATA_EXPORTS_PER_DAY } = serverEnv();
    for (let i = 0; i < EXPORTS_PER_DAY; i++) expect(await withinLimit('package', org)).toBe(true);
    expect(await withinLimit('package', org)).toBe(false);
    expect(await withinLimit('data-export', org)).toBe(true);

    const other = randomUUID();
    for (let i = 0; i < DATA_EXPORTS_PER_DAY; i++) expect(await withinLimit('data-export', other)).toBe(true);
    expect(await withinLimit('data-export', other)).toBe(false);
    expect(await withinLimit('package', other)).toBe(true);
  });

  it('keeps organisations apart', async () => {
    const a = randomUUID();
    const { DATA_EXPORTS_PER_DAY } = serverEnv();
    for (let i = 0; i < DATA_EXPORTS_PER_DAY; i++) await withinLimit('data-export', a);
    expect(await withinLimit('data-export', a)).toBe(false);
    expect(await withinLimit('data-export', randomUUID())).toBe(true);
  });
});
