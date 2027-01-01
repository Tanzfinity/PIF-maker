import { afterEach, expect, it, vi } from 'vitest';

const user = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock('@/lib/auth/session', () => ({ getUser: async () => user.value }));
const { GET } = await import('@/app/api/pdf-test/route');
const ask = (q = '') => GET(new Request(`http://localhost/api/pdf-test${q}`));
afterEach(() => vi.unstubAllEnvs());

it('the PDF test exists on preview deployments only, and only for a signed-in user', async () => {
  user.value = { id: 'u' };
  for (const env of [undefined, '', 'production', 'development']) {
    vi.stubEnv('VERCEL_ENV', env);
    expect((await ask()).status).toBe(404);
  }
  vi.stubEnv('VERCEL_ENV', 'preview');
  expect((await ask('?sample=unknown')).status).toBe(400);
  user.value = null;
  expect((await ask()).status).toBe(401);
});
