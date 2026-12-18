/**
 * Stage 7.4b Option O-1: throwaway twin databases for the migration project (spec revision 6, §13):
 * R at 3850 and N at 3860, each built from the same template and file set, optionally served by its
 * own local PostgREST container (the local stack's configuration with only the database name
 * changed; the environment file is written mode 600, used once and deleted, never printed) behind
 * an in-process proxy mapping `/rest/v1/*` as the gateway does. Local stack and synthetic data only.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect } from 'vitest';
import { applyWithCli, createDb, readRepo, stage72Files, type Db } from './harness';

export const FILES_74 = [
  '20261217003400_catalogue_offered.sql',
  '20261217003500_catalogue_tiers.sql',
  '20261217003600_price_link_guard.sql',
  '20261217003700_subscription_change_safety.sql',
  '20261217003800_plan_changes.sql',
  '20261218003850_invoice_read_context.sql',
];
export const M3860 = '20261218003860_invoice_write_classification.sql';

export type Rest = { db: string; container: string; port: number };

/** A twin at 3850 (`o1 = false`) or 3860 (`o1 = true`); every switch off, asserted. */
export async function buildTwin(name: string, o1: boolean): Promise<Db> {
  const db = await createDb(name);
  const files = await stage72Files();
  for (const f of FILES_74) files[f] = await readRepo(`supabase/migrations/${f}`);
  if (o1) files[M3860] = await readRepo(`supabase/migrations/${M3860}`);
  const r = await applyWithCli(db, files);
  expect(r.code, r.output).toBe(0);
  const fn = await db.sql(`select 1 from pg_proc where proname = 'record_subscription_invoice_paid'`);
  expect(fn.length).toBe(o1 ? 1 : 0);
  const flags = await db.sql<{ enabled: boolean }>(
    `select enabled from app.feature_flags where key in ('plan_changes', 'credit_rollover', 'signup_credits')`,
  );
  expect(flags.length).toBe(3);
  expect(flags.every((f) => !f.enabled)).toBe(true);
  return db;
}

export const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

/** The local stack's PostgREST configuration with only the database name changed (never printed). */
export function startRest(s: Rest, dir: string) {
  const env = JSON.parse(
    docker(['inspect', 'supabase_rest_pif-studio', '--format', '{{json .Config.Env}}']),
  ) as string[];
  const lines = env
    .filter((e) => e.startsWith('PGRST_'))
    .map((e) => (e.startsWith('PGRST_DB_URI=') ? e.replace(/\/[A-Za-z0-9_]+$/, `/${s.db}`) : e));
  const envFile = path.join(dir, `${s.container}.env`);
  writeFileSync(envFile, lines.join('\n') + '\n', { mode: 0o600 });
  chmodSync(envFile, 0o600);
  try {
    docker(['rm', '-f', s.container]);
  } catch {
    /* none */
  }
  docker([
    'run',
    '-d',
    '--name',
    s.container,
    '--network',
    'supabase_network_pif-studio',
    '-p',
    `127.0.0.1:${s.port}:3000`,
    '--env-file',
    envFile,
    'postgrest/postgrest:v16.7',
  ]);
  rmSync(envFile);
}

export async function waitReady(port: number) {
  for (let i = 0; i < 100; i++) {
    const ok = await fetch(`http://127.0.0.1:${port}/`).then(
      (r) => r.status < 500,
      () => false,
    );
    if (ok) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`PostgREST on ${port} not ready`);
}

/** `/rest/v1/<path>` → PostgREST `/<path>`, as the local gateway does. */
export function startProxy(from: number, to: number) {
  const server = http.createServer((req, res) => {
    const target = (req.url ?? '/').replace(/^\/rest\/v1/, '') || '/';
    const up = http.request(
      { host: '127.0.0.1', port: to, path: target, method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  return new Promise<http.Server>((resolve) => server.listen(from, '127.0.0.1', () => resolve(server)));
}
