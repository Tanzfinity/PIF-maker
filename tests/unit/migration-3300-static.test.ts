/**
 * Static checks on Stage 7.2 migrations 3200 and 3300 and the 3300 rollback script
 * (docs/reviews/milestone-7-stage-2-specification.md §3, §4, §5, §6, §7, §8).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const M3200 = read('supabase/migrations/20261216003200_credit_rollover_signup_enums.sql');
const M3300 = read('supabase/migrations/20261216003300_credit_rollover_signup.sql');
const RB = read('supabase/rollback/20261216003300_rollover_signup.down.sql');

/** Top-level SQL: comments, string literals and dollar-quoted bodies removed. */
function topLevel(sql: string): string[] {
  const out = sql
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
  return out
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

const defined = (sql: string, replace: boolean) =>
  [...sql.matchAll(new RegExp(`^create ${replace ? 'or replace ' : ''}function ((?:app|public)\\.[a-z_0-9]+)`, 'gm'))]
    .map((m) => m[1])
    .sort();

describe('migration 3200 (enum values only)', () => {
  it('adds exactly the four enum values and nothing else', () => {
    expect(topLevel(M3200)).toEqual([
      "alter type public.credit_source add value if not exists ''",
      "alter type public.credit_grant_source add value if not exists ''",
      "alter type public.ledger_type add value if not exists ''",
      "alter type public.ledger_type add value if not exists ''",
    ]);
    for (const v of [
      "credit_source add value if not exists 'signup'",
      "credit_grant_source add value if not exists 'signup'",
      "ledger_type add value if not exists 'signup_grant'",
      "ledger_type add value if not exists 'grant_expiry'",
    ]) {
      expect(M3200).toContain(v);
    }
  });
});

describe('migration 3300', () => {
  it('replaces exactly the functions of spec §4.1, §4.3 and the tenancy function', () => {
    expect(defined(M3300, true)).toEqual(
      [
        // §4.1 inventory functions
        'app.allocate_current_allowance',
        'app.consume_reservation_locked',
        'app.credit_available',
        'app.ensure_allowance_locked',
        'app.expire_allowances',
        'app.hold_credit',
        'app.release_reservation_locked',
        'public.ensure_current_allowance',
        'public.get_credit_summary',
        // §4.3 lot functions from 7.1 (T-A, T-L1, T-R, guards, mapping)
        'app.credit_grants_guard',
        'app.credit_grants_ownership',
        'app.ledger_grant_id',
        'app.lot_check_supplied',
        'app.lot_stamp_ledger',
        'app.lot_stamp_reservation',
        'app.lot_sync_allowance',
        // §5.4 reconciliation
        'public.reconcile_balances',
        'public.reconcile_lots',
        // §3.3 created_by on organisation creation
        'app.create_organisation_with_owner',
      ].sort(),
    );
    expect(defined(M3300, false)).toEqual(
      [
        'app.allowance_period_guard',
        'app.expire_signup_grants',
        'app.feature_flag_audit',
        'app.grant_signup_credits_locked',
        'app.lot_sync_signup',
        'app.organisations_creator_guard',
        'app.signup_available',
        'app.signup_credit_grants_guard',
        'app.signup_eligible',
        'app.signup_lot',
      ].sort(),
    );
  });

  it('leaves T-L2, LOT_DRIFT and the pool lot untouched', () => {
    for (const fn of ['lot_apply_ledger', 'lot_drift', 'pool_lot', 'lot_remaining']) {
      expect(M3300).not.toMatch(new RegExp(`function app\\.${fn}\\b`));
    }
    expect(M3300).not.toMatch(/(?:drop|create)\s+trigger\s+credit_lot_apply_ledger\b/i);
    // LOT_DRIFT (PL001) is raised only by T-L2 and lot_drift, neither of which 3300 defines (prose aside).
    expect(M3300.replace(/--[^\n]*/g, '')).not.toMatch(/PL001/);
  });

  it('writes credit_grants only in the T-A and T-S trigger bodies', () => {
    const body = (fn: string) =>
      new RegExp(`create (?:or replace )?function app\\.${fn}\\(\\) returns trigger[\\s\\S]*?\\n\\$\\$;`);
    const rest = M3300.replace(body('lot_sync_allowance'), '').replace(body('lot_sync_signup'), '');
    expect(M3300.length - rest.length).toBeGreaterThan(0);
    expect(rest).not.toMatch(/(?:insert\s+into|update|delete\s+from)\s+public\.credit_grants\b/i);
  });

  it('inserts both switches false, never sets them, and refuses to run with either on', () => {
    expect(M3300).toMatch(
      /insert into app\.feature_flags \(key, enabled, note\) values\s+\('credit_rollover', false,[\s\S]*?\('signup_credits', false,[\s\S]*?on conflict \(key\) do nothing;/,
    );
    expect(M3300).not.toMatch(/update\s+app\.feature_flags/i);
    expect(M3300).not.toMatch(/'(?:credit_rollover|signup_credits)',\s*true/);
    expect(M3300).toMatch(/M7_2_PRECONDITION/);
  });

  it('runs as one implicit CLI transaction: no transaction control, no top-level LOCK or SET', () => {
    for (const sql of [M3200, M3300, RB]) {
      const s = topLevel(sql);
      expect(s.filter((x) => /^(?:begin|start\s+transaction|commit|end|abort|rollback|savepoint)\b/i.test(x))).toEqual(
        [],
      );
      expect(s.filter((x) => /^(?:lock|set)\b/i.test(x))).toEqual([]);
      expect(s.filter((x) => /concurrently/i.test(x))).toEqual([]);
    }
  });

  it('grants the new table to client roles for reading only, behind RLS', () => {
    expect(M3300).toMatch(/alter table public\.signup_credit_grants enable row level security;/);
    expect(M3300).toMatch(/revoke all on public\.signup_credit_grants from anon, authenticated;/);
    expect(M3300).toMatch(/grant select on public\.signup_credit_grants to authenticated;/);
    expect(M3300).not.toMatch(/grant (?:insert|update|delete|all)[^;]*signup_credit_grants/i);
    for (const fn of defined(M3300, false)) {
      expect(M3300, fn).toMatch(new RegExp(`revoke all on function ${fn.replace('.', '\\.')}\\(`));
    }
  });
});

describe('rollback of 3300', () => {
  it('refuses unless clean and removes every 3300 object, keeping data and enum values', () => {
    expect(RB).toMatch(/M7_2_ROLLBACK_CHECK_FAILED precondition/);
    for (const what of [
      'signup grant',
      'signup ledger',
      'signup reservation',
      'signup lot',
      'rolled-over allowance',
      'switch on',
    ]) {
      expect(RB).toContain(`'${what}'`);
    }
    for (const fn of defined(M3300, false).filter((f) => f !== 'app.feature_flag_audit')) {
      expect(RB, fn).toMatch(new RegExp(`drop function ${fn.replace('.', '\\.')}\\(`));
    }
    expect(RB).toMatch(/drop function app\.feature_flag_audit\(\)/);
    expect(defined(RB, true).sort()).toEqual(defined(M3300, true));
    expect(RB).not.toMatch(/drop column created_by/);
    expect(RB).not.toMatch(/drop type|alter type/i);
    expect(RB).not.toMatch(/delete from public\./i);
  });
});
