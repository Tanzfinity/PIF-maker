/**
 * What the server may read directly must be stated in a migration. Newer Supabase projects give service_role no
 * automatic SELECT on new tables, so a table that is read without a stated grant works locally and fails when hosted;
 * that is how the export package was affected before migration 20261224003925.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLOSED, EXPORTS } from '../support/service-role-reads';

const DIR = 'supabase/migrations';
const code = (s: string) => s.replace(/--[^\n]*/g, '');
const migrations = readdirSync(DIR)
  .sort()
  .map((file) => ({ file, sql: code(readFileSync(join(DIR, file), 'utf8')) }));

const NOT_TABLES = /^(?:functions?|sequences?|schema|all (?:functions|sequences|routines))\b/i;

/** Tables whose service_role access a migration states, directly, in the list of a loop, or for all tables so far. */
function stated() {
  const seen = new Set<string>();
  const out = new Map<string, 'read' | 'closed'>();
  for (const { sql } of migrations) {
    const events = [
      ...[...sql.matchAll(/create table (?:if not exists )?public\.(\w+)/gi)].map((m) => ({
        at: m.index,
        run: () => void seen.add(m[1]),
      })),
      ...[...sql.matchAll(/drop table (?:if exists )?public\.(\w+)/gi)].map((m) => ({
        at: m.index,
        run: () => void seen.delete(m[1]),
      })),
      ...[...sql.matchAll(/grant (?:all|select)\b[^;]*? on ([^;]*?) to ([^;]*?);/gi)]
        .filter((m) => /\bservice_role\b/.test(m[2]) && !NOT_TABLES.test(m[1]))
        .map((m) => ({
          at: m.index,
          run: () => {
            if (/all tables in schema public/i.test(m[1])) for (const t of seen) out.set(t, 'read');
            for (const t of m[1].matchAll(/public\.(\w+)/g)) out.set(t[1], 'read');
            if (/public\.%I/.test(m[1])) {
              const loop = [...sql.slice(0, m.index).matchAll(/in array array\[([^\]]+)\] loop/gi)].at(-1);
              for (const t of (loop?.[1] ?? '').matchAll(/'(?:public\.)?(\w+)'/g)) out.set(t[1], 'read');
            }
          },
        })),
      ...[...sql.matchAll(/revoke all on ([^;]*?) from ([^;]*?);/gi)]
        .filter((m) => /\bservice_role\b/.test(m[2]) && !NOT_TABLES.test(m[1]))
        .map((m) => ({
          at: m.index,
          run: () => {
            for (const t of m[1].matchAll(/public\.(\w+)/g)) out.set(t[1], 'closed');
          },
        })),
    ].sort((a, b) => a.at - b.at);
    for (const e of events) e.run();
  }
  return { tables: seen, access: out };
}

const sources = ['app', 'lib', 'components', 'scripts', 'proxy.ts'].flatMap((p) =>
  p.includes('.')
    ? [p]
    : readdirSync(p, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(ts|tsx|mts|mjs)$/.test(f))
        .map((f) => join(p, f)),
);
/** Every `.from(...)` that is not a storage bucket or a plain JavaScript call. */
const reads = sources.flatMap((file) =>
  [
    ...readFileSync(file, 'utf8').matchAll(
      /(\.storage\s*|\b(?:Array|Buffer|Float64Array)\s*)?\.from\(\s*(?:'([^']*)'|(\w+))/g,
    ),
  ]
    .filter((m) => !m[1])
    .map((m) => ({ file, table: m[2], variable: m[3] })),
);

describe('direct table reads by the server', () => {
  const { tables, access } = stated();

  it('the scan sees the tables and the code', () => {
    expect(tables.size).toBe(45);
    expect(new Set(reads.map((r) => r.table)).size).toBeGreaterThan(20);
    expect(reads.filter((r) => r.table === EXPORTS).map((r) => r.file)).toEqual([
      'lib/pdf/package.ts',
      'lib/pif/generated-files.ts',
      'lib/pif/package-check.ts',
    ]);
  });

  it('every table read by application code has its service_role read stated in a migration', () => {
    const missing = reads.filter((r) => r.table && r.table !== 'quarantine' && access.get(r.table) !== 'read');
    expect(missing).toEqual([]);
  });

  it('a table name in a variable occurs only in the data export, whose list is checked here', () => {
    expect(reads.filter((r) => r.variable)).toEqual([
      { file: 'lib/documents/export.ts', table: undefined, variable: 'table' },
    ]);
    const list = readFileSync('lib/documents/export.ts', 'utf8').match(/const TABLES = \[([\s\S]*?)\] as const/)![1];
    const names = [...list.matchAll(/'(\w+)'/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(15);
    expect(names.filter((t) => access.get(t) !== 'read')).toEqual([]);
  });

  it('the closed tables are named nowhere in application code', () => {
    const named = sources.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return CLOSED.filter((t) => new RegExp(`\\b${t}\\b`).test(text)).map((t) => `${file}: ${t}`);
    });
    expect(named).toEqual([]);
    for (const t of CLOSED) expect(access.get(t), t).toBe('closed');
  });

  it('every public table has a stated service_role access, so a new one cannot rely on automatic grants', () => {
    // platform_admin_changes was closed by migration 3880 with a REVOKE that covers all API roles.
    expect([...tables].filter((t) => !access.has(t))).toEqual([]);
    expect([...tables].filter((t) => access.get(t) === 'closed').sort()).toEqual(
      [...CLOSED, 'platform_admin_changes'].sort(),
    );
  });
});
