/** M3 of A1: what is measured, and above all what can never be in the line. Synthetic data only. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/database/service', () => ({ serviceClient: () => db }));
const role = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('@/lib/auth/session', async () => ({ requireOrgRole: role.check }));
vi.mock('@/lib/config', () => ({
  serverEnv: () => ({ FREE_GENERATIONS_PER_RECORD_PER_DAY: 10, RESERVATION_MINUTES: 30 }),
}));
const { requestGeneration } = await import('@/lib/credits');
const { CREDIT_ERROR_CODES } = await import('@/lib/credits/errors');
const { FAILURE_REASONS, logGenerationRequest, REQUEST_RESULTS } =
  await import('@/lib/observability/generation-request');
const { p95, parseRecord, summarise } = await import('../../scripts/generation-latency.mjs');

/** Every kind of protected information, each with a mark that is easy to find. */
const SECRET = {
  organisation: '11111111-1111-4111-8111-111111111111',
  record: '22222222-2222-4222-8222-222222222222',
  user: '33333333-3333-4333-8333-333333333333',
  document: '44444444-4444-4444-8444-444444444444',
  version: '55555555-5555-4555-8555-555555555555',
  job: '66666666-6666-4666-8666-666666666666',
  email: 'person-7f3a@example.test',
  person: 'Marker Person Name',
  product: 'Marker Product Name',
  ingredient: 'MARKER INCI NAME',
  concentration: '12.3456',
  method: 'Marker manufacturing step at 71 degrees',
  extracted: 'Marker sentence from a safety report',
  file: 'marker-report.pdf',
  token: 'marker-classification-token',
  key: 'marker-request-key',
  hash: 'a7'.repeat(32),
  credential: 'sb_secret_marker_value',
  payment: 'pi_marker_payment',
};
const request = {
  organisationId: SECRET.organisation,
  recordId: SECRET.record,
  snapshot: {
    product: { name: SECRET.product, method: SECRET.method },
    people: [{ name: SECRET.person, email: SECRET.email }],
    formula: [{ inci: SECRET.ingredient, concentration: SECRET.concentration }],
    documents: [{ id: SECRET.document, name: SECRET.file, text: SECRET.extracted }],
  },
  contentHash: SECRET.hash,
  materialHash: SECRET.hash,
  rulesVersion: 'v1',
  changes: [{ to: SECRET.ingredient }],
  documentIds: [SECRET.document],
  classificationToken: SECRET.token,
  confirmCharge: true,
  idempotencyKey: SECRET.key,
};
const everything = Object.values(SECRET).join(' | ');
const accepted = { outcome: 'credit', version_id: SECRET.version, generation_job_id: SECRET.job, charged: true };

let lines: string[];
beforeEach(() => {
  lines = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
  role.check.mockReset().mockResolvedValue({ user: { id: SECRET.user, email: SECRET.email } });
  db.rpc.mockReset();
});
afterEach(() => vi.restoreAllMocks());

/** Sends one request through the real function and returns the only line that was written. */
async function lineFor(answer: () => Promise<unknown>) {
  db.rpc.mockImplementationOnce(answer);
  await requestGeneration(request).catch(() => null);
  expect(lines).toHaveLength(1);
  return JSON.parse(lines.pop()!) as Record<string, unknown>;
}
const error =
  (code: string, message = everything) =>
  async () => ({
    data: null,
    error: { code, message, details: everything, hint: everything },
  });

describe('what is recorded', () => {
  it.each([
    ['a new version', async () => ({ data: accepted, error: null }), 'accepted', 'none'],
    [
      'the same press again',
      async () => ({ data: { ...accepted, outcome: 'duplicate' }, error: null }),
      'repeated',
      'none',
    ],
    ['a refusal', error('P0001', `NOT_ELIGIBLE: ${everything}`), 'refused', 'none'],
    ['a refusal with another state', error('42501', 'FORBIDDEN'), 'refused', 'none'],
    ['a lock timeout', error('55P03'), 'failed', 'lock_timeout'],
    ['a statement timeout', error('57014'), 'failed', 'statement_timeout'],
    ['a deadlock', error('40P01'), 'failed', 'deadlock'],
    ['an invariant of the database', error('P0001', `CHARGE_INVARIANT: ${everything}`), 'failed', 'other'],
    ['no permission in the database', error('42501', `permission denied ${everything}`), 'failed', 'other'],
    ['a state that looks like a property', error('constructor'), 'failed', 'other'],
    ['no network', error(''), 'failed', 'no_answer'],
    ['a call that throws', async () => Promise.reject(new Error(everything)), 'failed', 'no_answer'],
  ])('%s', async (_name, answer, result, reason) => {
    const line = await lineFor(answer as () => Promise<unknown>);
    expect(line).toEqual({
      source: 'metrics',
      event: 'request_generation',
      duration_ms: expect.any(Number),
      result,
      reason,
    });
  });

  it('records the time of the call itself', async () => {
    const line = await lineFor(
      () => new Promise((done) => setTimeout(() => done({ data: accepted, error: null }), 60)),
    );
    expect(line.duration_ms).toBeGreaterThanOrEqual(58);
    expect(line.duration_ms).toBeLessThan(2_000);
  });

  it('changes neither the arguments, nor the answer, nor the error', async () => {
    db.rpc.mockResolvedValueOnce({ data: accepted, error: null });
    expect(await requestGeneration(request)).toBe(accepted);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('request_generation', {
      p_org: SECRET.organisation,
      p_actor: SECRET.user,
      p_record: SECRET.record,
      p_snapshot: request.snapshot,
      p_content_hash: SECRET.hash,
      p_material_hash: SECRET.hash,
      p_rules_version: 'v1',
      p_changes: request.changes,
      p_document_ids: request.documentIds,
      p_classification_token: SECRET.token,
      p_confirm_charge: true,
      p_key: SECRET.key,
      p_free_daily_limit: 10,
      p_reservation_minutes: 30,
    });
    db.rpc.mockImplementationOnce(error('P0001', 'INSUFFICIENT_CREDITS'));
    await expect(requestGeneration(request)).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' });
    const thrown = new Error('x');
    db.rpc.mockRejectedValueOnce(thrown);
    await expect(requestGeneration(request)).rejects.toBe(thrown);
  });

  it('a failing log never fails the request', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {
      throw new Error('log is full');
    });
    db.rpc.mockResolvedValueOnce({ data: accepted, error: null });
    expect(await requestGeneration(request)).toBe(accepted);
  });

  it('the role is still checked first: without it nothing is sent and nothing is measured', async () => {
    role.check.mockRejectedValueOnce(new Error('FORBIDDEN'));
    await expect(requestGeneration(request)).rejects.toThrow('FORBIDDEN');
    expect(role.check).toHaveBeenCalledExactlyOnceWith(SECRET.organisation, 'editor');
    expect(db.rpc).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });
});

describe('what is never recorded', () => {
  const answers: [string, () => Promise<unknown>][] = [
    ['success', async () => ({ data: { ...accepted, note: everything }, error: null })],
    ['an unknown outcome', async () => ({ data: { outcome: everything }, error: null })],
    ['no answer data', async () => ({ data: null, error: null })],
    ['an error state that carries text', error(everything)],
    ...CREDIT_ERROR_CODES.map((c): [string, () => Promise<unknown>] => [c, error('P0001', `${c}: ${everything}`)]),
    ['a database fault', error('XX000')],
    ['a thrown error', async () => Promise.reject(new Error(everything))],
  ];
  it.each(answers)('%s: only a number and fixed words, no protected value', async (_name, answer) => {
    const line = await lineFor(answer);
    const text = JSON.stringify(line);
    for (const [what, value] of Object.entries(SECRET)) expect(text, what).not.toContain(value);
    expect(Object.keys(line)).toEqual(['source', 'event', 'duration_ms', 'result', 'reason']);
    expect(REQUEST_RESULTS).toContain(line.result);
    expect(FAILURE_REASONS).toContain(line.reason);
  });

  it('a value outside the fixed words is replaced, even when a caller is wrong', () => {
    logGenerationRequest({ durationMs: Number.NaN, result: everything, reason: everything } as never);
    expect(JSON.parse(lines.pop()!)).toEqual({
      source: 'metrics',
      event: 'request_generation',
      duration_ms: null,
      result: 'failed',
      reason: 'other',
    });
  });

  it('at most 24 different combinations of words exist', () => {
    expect(REQUEST_RESULTS.length * FAILURE_REASONS.length).toBe(24);
  });

  it('is server code only: no client component imports it', () => {
    const files = execFileSync('git', ['ls-files', 'app', 'components', 'lib'], { encoding: 'utf8' }).split('\n');
    const users = files.filter(
      (f) => /\.tsx?$/.test(f) && readFileSync(f, 'utf8').includes('@/lib/observability/generation-request'),
    );
    expect(users).toEqual(['lib/credits/index.ts']);
    expect(readFileSync('lib/credits/index.ts', 'utf8')).toContain("import 'server-only'");
  });
});

describe('from lines to a p95', () => {
  const T = Date.parse('2026-01-01T00:00:00Z');
  const rec = (minute: number, durationMs: number, result = 'accepted', reason = 'none') => ({
    at: T + minute * 60_000,
    durationMs,
    result,
    reason,
  });

  it('is the nearest rank of the single values', () => {
    expect(p95([])).toBeNull();
    expect(p95([7])).toBe(7);
    expect(p95(Array.from({ length: 20 }, (_, i) => 20 - i))).toBe(19);
    expect(p95(Array.from({ length: 100 }, (_, i) => i + 1))).toBe(95);
    expect(p95(Array.from({ length: 101 }, (_, i) => i + 1))).toBe(96);
  });

  it('is not the mean of the p95 of two servers', () => {
    const a = Array.from({ length: 90 }, () => 10);
    const b = Array.from({ length: 10 }, () => 1000);
    expect(p95([...a, ...b])).toBe(1000);
    expect((p95(a) + p95(b)) / 2).toBe(505);
  });

  it('gives no p95 below 20 requests, leaves refusals out and keeps timeouts in', () => {
    const nineteen = Array.from({ length: 19 }, () => rec(1, 100));
    const refused = Array.from({ length: 50 }, () => rec(2, 1, 'refused'));
    expect(summarise([...nineteen, ...refused])[0]).toMatchObject({ requests: 19, p95_ms: null, refused: 50 });
    const slow = [rec(3, 8000, 'failed', 'lock_timeout'), rec(3, 8001, 'failed', 'statement_timeout')];
    expect(summarise([...nineteen, ...refused, ...slow])[0]).toMatchObject({
      requests: 21,
      p95_ms: 8000,
      failed: 2,
      lock_timeouts: 1,
      statement_timeouts: 1,
    });
  });

  it('separates windows of 15 minutes', () => {
    const r = summarise([rec(14.99, 1), rec(15, 1), rec(31, 1)]);
    expect(r.map((w: { window_start: string }) => w.window_start)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:15:00.000Z',
      '2026-01-01T00:30:00.000Z',
    ]);
  });

  it('reads the line that the application writes and skips every other one', () => {
    logGenerationRequest({ durationMs: 12.4, result: 'accepted', reason: 'none' });
    const message = lines.pop()!;
    expect(parseRecord({ timestamp: T, message })).toEqual({
      at: T,
      durationMs: 12,
      result: 'accepted',
      reason: 'none',
    });
    for (const other of ['text', '{"source":"jobs","event":"done"}', 'null'])
      expect(parseRecord({ timestamp: T, message: other })).toBeNull();
    const out = execFileSync('node', ['scripts/generation-latency.mjs'], {
      input: `not json ${everything}\n${JSON.stringify({ timestamp: '2026-01-01T00:01:00Z', message })}\n`,
      encoding: 'utf8',
    });
    expect(out).not.toContain(SECRET.person);
    expect(JSON.parse(out)).toMatchObject({ requests: 1, p95_ms: null });
  });
});
