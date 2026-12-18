#!/usr/bin/env node
/**
 * Stage 7.4b Option O-1, step 9: one local PostgREST container per twin database (the same method
 * as tests/migration/o1-twins.ts startRest). The configuration is the local stack's own PostgREST
 * environment with only the database name changed. It is written to a mode-600 file in a private
 * temporary directory, used by `docker run --env-file`, and deleted at once; it is never printed.
 *
 *   node scripts/o1-step9/rest.mjs start <name> <port> <database>
 *   node scripts/o1-step9/rest.mjs stop <name>
 * Container name: pif-o1s9-<name>-rest. Image: the stack's postgrest/postgrest:v16.7.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [cmd, name, port, db] = process.argv.slice(2);
const container = `pif-o1s9-${name}-rest`;
const docker = (a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (!/^[a-z0-9]+$/.test(name ?? '')) throw new Error('name: lower-case letters and digits');

if (cmd === 'stop') {
  try {
    docker(['rm', '-f', container]);
  } catch {
    /* not running */
  }
  console.log(`stopped ${container}`);
} else if (cmd === 'start') {
  if (!/^m7_e2e_[a-z0-9_]+$/.test(db ?? '') || !/^\d+$/.test(port ?? ''))
    throw new Error('usage: start <name> <port> <m7_e2e_db>');
  const env = JSON.parse(docker(['inspect', 'supabase_rest_pif-studio', '--format', '{{json .Config.Env}}']));
  const lines = env
    .filter((e) => e.startsWith('PGRST_'))
    .map((e) => (e.startsWith('PGRST_DB_URI=') ? e.replace(/\/[A-Za-z0-9_]+$/, `/${db}`) : e));
  const image = docker(['inspect', 'supabase_rest_pif-studio', '--format', '{{.Config.Image}}']).trim();
  const tmp = mkdtempSync(path.join(tmpdir(), 'o1s9-'));
  const file = path.join(tmp, 'rest.env');
  try {
    writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
    try {
      docker(['rm', '-f', container]);
    } catch {
      /* none */
    }
    docker([
      'run',
      '-d',
      '--name',
      container,
      '--network',
      'supabase_network_pif-studio',
      '-p',
      `127.0.0.1:${port}:3000`,
      '--env-file',
      file,
      image,
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (let i = 0; i < 100; i++) {
    const ok = await fetch(`http://127.0.0.1:${port}/`).then(
      (r) => r.status < 500,
      () => false,
    );
    if (ok) {
      console.log(`started ${container} on 127.0.0.1:${port} for ${db} (${image})`);
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${container} not ready`);
} else {
  throw new Error('usage: start|stop');
}
