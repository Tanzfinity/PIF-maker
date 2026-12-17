/**
 * Static checks on migration 3100 and its rollback script (Milestone 7 Stage 7.1, spec §5.2, §7).
 *
 * The Supabase CLI (3.6.0) runs a migration file and its history row as one implicit transaction
 * only if the file has no transaction-control statement, no `pg-delta: transaction=false` header
 * and no statement its isPipelineIncompatible test matches. Locks and timeouts must be taken
 * inside the leading DO block, never by a top-level LOCK TABLE or SET LOCAL. The production file
 * must not contain the dry-run failure-injection tag.
 */
import { readdirSync, readFileSync } from 'node:fs';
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

// Revision 3 §3.2 inventory (44 functions) plus app.credit_available, which Revision 2.3 replaced.
const INVENTORY = [
  'app.lock_balance',
  'app.write_ledger',
  'app.refresh_allowance_cache',
  'app.allocate_current_allowance',
  'app.expire_allowances',
  'app.ensure_allowance_locked',
  'app.hold_credit',
  'app.consume_reservation_locked',
  'app.release_reservation_locked',
  'app.dispute_hold',
  'app.dispute_release',
  'app.upsert_payment',
  'app.on_job_dead',
  'app.fail_job_internal',
  'app.reap_expired_leases_bounded',
  'app.request_generation_impl',
  'app.requeue_job_impl',
  'app.preview_generation_impl',
  'app.lock_job_ordered',
  'app.create_credit_balance',
  'app.credit_available',
  'public.grant_purchased_credits',
  'public.refund_purchase',
  'public.admin_adjust_credits',
  'public.void_allowance_for_refund',
  'public.record_charge_refund',
  'public.record_dispute',
  'public.record_invoice_paid',
  'public.sync_subscription',
  'public.ensure_current_allowance',
  'public.get_credit_summary',
  'public.preview_generation',
  'public.request_generation',
  'public.requeue_job',
  'public.commit_generation',
  'public.release_reservation',
  'public.fail_job',
  'public.cancel_job',
  'public.reap_expired_leases',
  'public.claim_jobs',
  'public.sweep_expired_reservations',
  'public.record_pack_payment_pending',
  'public.record_pack_payment_failed',
  'public.record_payment_failed',
  'public.link_payment_charge',
];

/** [start, end) of a function body: from its CREATE FUNCTION to the closing `$$;`. */
function functionSpan(sql: string, name: string): [number, number] {
  const start = sql.indexOf(`create function ${name}(`);
  if (start < 0 || sql.indexOf(`create function ${name}(`, start + 1) >= 0) throw new Error(`${name} not unique`);
  const end = sql.indexOf('$$;', sql.indexOf('as $$', start) + 5);
  return [start, end + 3];
}

describe('Revision 3 static checks (spec §7, S3)', () => {
  const migration = readFileSync(path.join(root, FILES.migration), 'utf8');
  const rollback = readFileSync(path.join(root, FILES.rollback), 'utf8');

  it('the inventory lists 45 distinct functions', () => {
    expect(new Set(INVENTORY).size).toBe(45);
  });

  it.each(Object.entries({ migration, rollback }))('%s creates or replaces no inventory function', (_k, sql) => {
    const created = [...sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([a-z_]+\.[a-z_]+)/gi)].map((m) =>
      m[1].toLowerCase(),
    );
    expect(created.filter((f) => INVENTORY.includes(f))).toEqual([]);
  });

  it('the rollback restores only the two reconciliation functions', () => {
    const replaced = [...rollback.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([a-z_]+\.[a-z_]+)/gi)].map((m) =>
      m[1].toLowerCase(),
    );
    expect(replaced).toEqual(['public.reconcile_balances', 'public.record_reconciliation']);
  });

  it('writes credit_grants only in steps 5-7 and in the trigger path (S3)', () => {
    const allowed = [
      [migration.indexOf('-- Step 5: subscription lots'), migration.indexOf('-- Step 8: ledger grant_id')],
      functionSpan(migration, 'app.pool_lot'),
      functionSpan(migration, 'app.lot_sync_allowance'),
      functionSpan(migration, 'app.lot_apply_ledger'),
    ];
    const writes = [...migration.matchAll(/(?:insert\s+into|update)\s+public\.credit_grants\b/gi)];
    expect(writes.length).toBeGreaterThanOrEqual(5);
    const outside = writes.filter((w) => !allowed.some(([a, b]) => w.index >= a && w.index < b));
    expect(outside.map((w) => w[0])).toEqual([]);
  });

  it('creates exactly the four lot triggers, after the backfill and before step 10', () => {
    const triggers = [...migration.matchAll(/create trigger (credit_lot_[a-z_]+)/g)];
    expect(triggers.map((t) => t[1])).toEqual([
      'credit_lot_sync_allowance',
      'credit_lot_stamp_ledger',
      'credit_lot_apply_ledger',
      'credit_lot_stamp_reservation',
    ]);
    expect(triggers[0].index).toBeGreaterThan(migration.indexOf('-- Step 8: ledger grant_id'));
    expect(triggers[3].index).toBeLessThan(migration.indexOf('-- Step 10: ledger-to-lot mapping'));
  });

  it('LOT_DRIFT uses SQLSTATE PL001 with the exact message and hint', () => {
    expect(migration).toContain("errcode = 'PL001'");
    expect(migration).toContain("message = 'LOT_DRIFT: purchased credit lot does not match the credit balance'");
    expect(migration).toContain(
      "hint    = 'Do not repair manually. Run public.reconcile_lots and report to the owner.'",
    );
    expect(migration.match(/'PL001'/g)).toHaveLength(1);
  });

  it('later migrations never write credit lots (S3), except the Stage 7.2 lot triggers T-A and T-S', () => {
    const dir = path.join(root, 'supabase/migrations');
    const later = readdirSync(dir).filter((f) => f.endsWith('.sql') && f.slice(0, 14) > '20261216003100');
    // Stage 7.2 spec §8: 3300 re-creates T-A (lot_sync_allowance, expiry from expires_at) and adds T-S
    // (lot_sync_signup). Only those two trigger bodies may write lots; everything else stays forbidden.
    const allowed: Record<string, string[]> = {
      '20261216003300_credit_rollover_signup.sql': ['app.lot_sync_allowance', 'app.lot_sync_signup'],
    };
    for (const f of later) {
      let sql = readFileSync(path.join(dir, f), 'utf8');
      for (const fn of allowed[f] ?? []) {
        const body = new RegExp(
          `create (?:or replace )?function ${fn.replace('.', '\\.')}\\(\\) returns trigger[\\s\\S]*?\\n\\$\\$;`,
        );
        expect(sql, `${f}: ${fn}`).toMatch(body);
        sql = sql.replace(body, '');
      }
      expect(sql, f).not.toMatch(/(?:insert\s+into|update)\s+public\.credit_grants\b/i);
    }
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
