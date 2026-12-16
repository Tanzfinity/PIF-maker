#!/usr/bin/env node
/**
 * Stage 4.0: proves the production build cannot activate job fault injection. `next build` inlines
 * NODE_ENV as 'production', so the body of lib/jobs/faults.ts is dead code and is removed; nothing
 * in the built server may read JOB_FAULTS or contain the injected-fault messages.
 * Run after `npm run build`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = '.next/server';
const needles = ['JOB_FAULTS', 'injected fault at', 'storage unavailable (injected)'];
let files = 0;
const hits = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|cjs)$/.test(name)) {
      files++;
      const text = readFileSync(p, 'utf8');
      for (const n of needles) if (text.includes(n)) hits.push(`${p}: ${n}`);
    }
  }
}
walk(root);
if (!files) {
  console.error('no built server files found; run `npm run build` first');
  process.exit(2);
}
if (hits.length) {
  console.error('fault injection code found in the production build:\n' + hits.join('\n'));
  process.exit(1);
}
console.log(`ok: ${files} built server files, no fault injection code`);
