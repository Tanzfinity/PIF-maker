/**
 * Static checks on migration 3100 and its rollback script (Milestone 7 Stage 7.1, spec §5.2, §7).
 *
 * The Supabase CLI (3.6.0) runs a migration file and its history row as one implicit transaction
 * only if the file has no transaction-control statement, no `pg-delta: transaction=false` header
 * and no statement its isPipelineIncompatible test matches. Locks and timeouts must be taken
 * inside the leading DO block, never by a top-level LOCK TABLE or SET LOCAL. The production file
 * must not contain the dry-run failure-injection tag.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const FILES = {
  migration: 'supabase/migrations/20261216003100_credit_lots.sql',
  rollback: 'supabase/rollback/20261216003100_credit_lots.down.sql',
};

/** Top-level SQL statements: comments, quoted strings and dollar-quoted bodies removed. */
export function topLevelStatements(sql: string): string[] {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (rest.startsWith('--')) {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl;
      continue;
    }
    if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    const dollar = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      if (end < 0) throw new Error(`unterminated ${dollar[0]} quote`);
      i = end + dollar[0].length;
      out += ' $body$ ';
      continue;
    }
    if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      i = j + 1;
      out += " 'str' ";
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// The CLI's own patterns (apps/cli/src/command-internal/migration-apply.ts at v3.6.0).
const TRANSACTION_CONTROL = /^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ABORT|PREPARE\s+TRANSACTION)(?:\s|$)/i;
const ROLLBACK = /^ROLLBACK(?!\s+(?:WORK\s+|TRANSACTION\s+)?TO\b)/i;
const PIPELINE_INCOMPATIBLE = [
  /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i,
  /^DROP\s+INDEX\s+CONCURRENTLY\b/i,
  /^REINDEX\b.*\bCONCURRENTLY\b/i,
  /^VACUUM\b/i,
  /^ALTER\s+SYSTEM\b/i,
  /^CLUSTER\b/i,
];

describe.each(Object.entries(FILES))('static checks: %s', (_kind, rel) => {
  const sql = readFileSync(path.join(root, rel), 'utf8');
  const statements = topLevelStatements(sql);

  it('parses into top-level statements', () => {
    expect(statements.length).toBeGreaterThan(10);
  });

  it('has no transaction-control statement', () => {
    expect(statements.filter((s) => TRANSACTION_CONTROL.test(s) || ROLLBACK.test(s))).toEqual([]);
  });

  it('has no pg-delta transaction header', () => {
    expect(sql).not.toMatch(/pg-delta/i);
  });

  it('has no pipeline-incompatible statement', () => {
    expect(statements.filter((s) => PIPELINE_INCOMPATIBLE.some((p) => p.test(s)))).toEqual([]);
  });

  it('has no top-level LOCK TABLE or SET LOCAL', () => {
    expect(statements.filter((s) => /^(LOCK(\s+TABLE)?|SET\s+LOCAL)\b/i.test(s))).toEqual([]);
  });

  it('takes its locks and timeouts in the leading DO block', () => {
    expect(statements[0]).toMatch(/^do \$body\$$/i);
    const body = /do \$\$([\s\S]*?)\$\$;/.exec(sql)?.[1] ?? '';
    expect(body).toMatch(/set_config\('lock_timeout', '5s', true\)/);
    expect(body).toMatch(/set_config\('statement_timeout', '120s', true\)/);
    expect(body).toMatch(
      /lock table public\.credit_balances, public\.payments, public\.subscription_allowances,\s+public\.credit_reservations, public\.credit_transactions/,
    );
  });

  it('contains no failure-injection hook', () => {
    expect(sql).not.toContain('M7_INJECTED');
  });
});

describe('static check parser', () => {
  it('detects what it must detect', () => {
    const s = topLevelStatements(`begin; create index concurrently i on t(x); lock table t; set local a = 1;
      do $$ begin lock table t; end $$; select 'commit;'; -- commit;
      rollback to savepoint x; rollback;`);
    expect(s.filter((x) => TRANSACTION_CONTROL.test(x))).toEqual(['begin']);
    expect(s.filter((x) => ROLLBACK.test(x))).toEqual(['rollback']);
    expect(s.filter((x) => PIPELINE_INCOMPATIBLE.some((p) => p.test(x)))).toHaveLength(1);
    expect(s.filter((x) => /^(LOCK(\s+TABLE)?|SET\s+LOCAL)\b/i.test(x))).toHaveLength(2);
  });
});
