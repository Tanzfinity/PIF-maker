import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/jobs/handlers', () => ({
  handlerFor: () => async () => ({ ok: true }),
  handlers: {
    noop: 0,
    document_scan: 0,
    billing_daily: 0,
    billing_email: 0,
    pif_generation: 0,
    pif_export: 0,
    data_export: 0,
  },
}));
const { drainJobs, RENDER_KINDS, DEFAULT_RENDER_CAP } = await import('@/lib/jobs/runner');

type Job = { id: string; kind: string };
/** A fake queue: claim_jobs returns the first due job whose kind passes the filter. */
function fakeQueue(jobs: Job[]) {
  const kindsAsked: Array<string[] | null> = [];
  const order: string[] = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name !== 'claim_jobs') return { data: true, error: null };
      const kinds = args.p_kinds as string[] | null;
      kindsAsked.push(kinds);
      const i = jobs.findIndex((j) => !kinds || kinds.includes(j.kind));
      if (i < 0) return { data: [], error: null };
      const [j] = jobs.splice(i, 1);
      order.push(j!.kind);
      return { data: [{ ...j, lease_token: 't', timeout_seconds: 5, attempts: 1 }], error: null };
    }),
  };
  return { db, kindsAsked, order };
}

describe('render cap per drain (Stage 4.6)', () => {
  it('defaults to 3 and treats generation, export packages and data exports as rendering', () => {
    expect(DEFAULT_RENDER_CAP).toBe(3);
    expect(RENDER_KINDS.sort()).toEqual(['data_export', 'pif_export', 'pif_generation']);
  });

  it('after 3 rendering jobs, other waiting kinds are taken before more rendering', async () => {
    const jobs: Job[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, kind: 'pif_export' })),
      { id: 'b1', kind: 'billing_email' },
      { id: 's1', kind: 'document_scan' },
    ];
    const q = fakeQueue(jobs);
    const r = await drainJobs(q.db as never, { worker: 'w', budgetSeconds: 55, maxJobs: 8 });
    expect(r.processed).toBe(8);
    expect(q.order).toEqual([
      'pif_export',
      'pif_export',
      'pif_export', // up to the cap
      'billing_email',
      'document_scan', // the other kinds first
      'pif_export',
      'pif_export',
      'pif_export', // nothing else waiting: rendering continues
    ]);
    // After the cap the drain asked for the non-rendering kinds (never for rendering kinds).
    const capped = q.kindsAsked.filter((k) => k !== null);
    expect(capped.length).toBeGreaterThan(0);
    for (const k of capped) for (const kind of RENDER_KINDS) expect(k).not.toContain(kind);
  });

  it('an explicit kinds filter is never narrowed by the cap', async () => {
    const q = fakeQueue(Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, kind: 'pif_generation' })));
    await drainJobs(q.db as never, { worker: 'w', budgetSeconds: 55, kinds: ['pif_generation'], maxJobs: 5 });
    expect(q.kindsAsked.every((k) => k?.length === 1 && k[0] === 'pif_generation')).toBe(true);
    expect(q.order).toHaveLength(5);
  });

  it('the cap is configurable', async () => {
    const q = fakeQueue([
      { id: 'r1', kind: 'pif_export' },
      { id: 'r2', kind: 'pif_export' },
      { id: 'b1', kind: 'billing_daily' },
    ]);
    await drainJobs(q.db as never, { worker: 'w', budgetSeconds: 55, renderCap: 1, maxJobs: 3 });
    expect(q.order).toEqual(['pif_export', 'billing_daily', 'pif_export']);
  });
});
