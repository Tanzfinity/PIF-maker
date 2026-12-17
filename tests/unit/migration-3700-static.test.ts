/**
 * Static checks on Stage 7.4a migration 3700 (subscription change safety) and its rollback
 * (docs/reviews/milestone-7-stage-4a-specification.md §H.1, items 1-6).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const RAW = read('supabase/migrations/20261217003700_subscription_change_safety.sql');
const RB_RAW = read('supabase/rollback/20261217003700_subscription_change_safety.down.sql');
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const M = noComments(RAW);
const RB = noComments(RB_RAW);
/** Top level only: function bodies and DO blocks removed. */
const topLevel = (sql: string) => sql.replace(/\$\$[\s\S]*?\$\$/g, '$$ $$');
const WRITES = /\b(?:insert into|update|delete from|truncate)\s+([a-z_]+\.[a-z_]+)/gi;
const ws = (s: string) => s.replace(/\s+/g, ' ').trim();

const REPLACED: Record<string, string> = {
  'public.record_invoice_paid': '20261215001700_billing_stripe.sql',
  'public.void_allowance_for_refund': '20261215000600_credit_functions.sql',
  'app.dispute_hold': '20261215001800_disputes_and_billing_email.sql',
  'app.dispute_release': '20261215001800_disputes_and_billing_email.sql',
};
const NEW = [
  'app.subscription_change_pending',
  'app.subscription_terms',
  'public.observe_subscription',
  'public.record_invoice_non_standard',
  'public.resolve_subscription_change',
  'public.pending_subscription_changes',
  'public.subscriptions_for_stripe_check',
];

/** `create or replace function NAME(` ... `\n$$;` */
function body(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf('\n$$;', start);
  return sql.slice(start, end + 4);
}
function newBody(name: string): string {
  const start = M.indexOf(`create function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return M.slice(start, M.indexOf('\n$$;', start) + 4);
}
/** The last definition of a function before 3700, from the migration that defines it. */
const previous = (name: string) => body(read(`supabase/migrations/${REPLACED[name]}`), name);
const withoutBranch = (fn: string) => fn.replace(/\n\s*-- 7\.4a begin\n[\s\S]*?\n\s*-- 7\.4a end/g, '');

describe('migration 3700: objects', () => {
  it('replaces exactly the four named functions and leaves sync_subscription untouched (1)', () => {
    expect([...M.matchAll(/create or replace function ([a-z_.]+)\(/gi)].map((m) => m[1]).sort()).toEqual(
      Object.keys(REPLACED).sort(),
    );
    expect([...M.matchAll(/create function ([a-z_.]+)\(/gi)].map((m) => m[1]).sort()).toEqual([...NEW].sort());
    expect(M).not.toMatch(/function public\.sync_subscription\s*\(/);
    // No migration after the defining one redefines one of the four.
    const all = readdirSync(path.join(root, 'supabase/migrations'));
    for (const [name, file] of Object.entries(REPLACED)) {
      for (const f of all.filter((x) => x > file && x < '20261217003700')) {
        expect(read(`supabase/migrations/${f}`), `${f} ${name}`).not.toContain(`function ${name}(`);
      }
    }
  });

  it('each replaced body minus its one marked branch is the previous body (2)', () => {
    for (const name of Object.keys(REPLACED)) {
      const fn = body(RAW, name);
      expect(fn.match(/-- 7\.4a begin/g), name).toHaveLength(1);
      expect(fn.match(/-- 7\.4a end/g), name).toHaveLength(1);
      expect(ws(withoutBranch(fn)), name).toBe(ws(previous(name)));
    }
  });

  it('writes no data at top level and alters only payments (3)', () => {
    const top = topLevel(M);
    expect([...top.matchAll(WRITES)]).toEqual([]);
    expect([...top.matchAll(/alter table ([a-z_.]+)/gi)].map((m) => m[1])).toEqual(['public.payments']);
    expect(top).not.toMatch(/\bdrop\b/i);
    // Constant defaults: no table rewrite.
    expect(M).toMatch(/add column billing_class text not null default 'regular'/);
    expect(M).toMatch(/add column non_standard_reason text\n/);
  });

  it('observe_subscription never writes a protected subscription field (A.1)', () => {
    const fn = newBody('public.observe_subscription');
    const updates = [...fn.matchAll(/update public\.subscriptions\s+set([\s\S]*?)\swhere/g)].map((m) => m[1]);
    expect(updates).toHaveLength(1);
    for (const field of [
      'credit_product_id',
      'interval',
      'billing_cycle_anchor',
      'credits_per_period',
      'entitlement_start',
      'paid_through',
    ])
      expect(updates[0]).not.toMatch(new RegExp(`\\b${field}\\s*=`));
    // sync_subscription runs only on first sight or when nothing differs and nothing is pending.
    expect(fn.match(/perform public\.sync_subscription\(/g)).toHaveLength(2);
    expect(ws(fn)).toContain(
      'if jsonb_array_length(v_diffs) = 0 and not app.subscription_change_pending(s.id) then perform public.sync_subscription(',
    );
  });

  it('record_invoice_non_standard grants nothing and never moves paid_through', () => {
    const fn = newBody('public.record_invoice_non_standard');
    expect(fn).not.toMatch(/paid_through|credits_granted|write_ledger|subscription_allowances|allocate/);
  });

  it('new functions are definer, empty search_path, and executable by service_role only (4)', () => {
    for (const name of NEW) {
      const fn = newBody(name);
      if (name !== 'app.subscription_terms') expect(fn, name).toMatch(/security definer set search_path = ''/);
      else expect(fn).toMatch(/set search_path = ''/);
      const revoke = new RegExp(
        `revoke all on function ${name.replace('.', '\\.')}\\([^)]*\\)\\s+from public, anon, authenticated;`,
      );
      expect(M, name).toMatch(revoke);
      const grant = new RegExp(`grant execute on function ${name.replace('.', '\\.')}\\([^)]*\\)\\s+to service_role;`);
      if (name.startsWith('public.')) expect(M, name).toMatch(grant);
      else expect(M, name).not.toMatch(grant);
    }
  });

  it('both tables: RLS, admin-only select, no API writes, append-only and truncate-guarded (4)', () => {
    expect(M).toMatch(/foreach t in array array\['subscription_changes', 'subscription_change_resolutions'\]/);
    for (const stmt of [
      'before update or delete on public.%I for each row execute function app.reject_mutation()',
      'before truncate on public.%I for each statement execute function app.reject_truncate()',
      'alter table public.%I enable row level security',
      'revoke all on public.%I from public, anon, authenticated, service_role',
      'grant select on public.%I to authenticated, service_role',
      "for select to authenticated using (app.has_org_role(organisation_id, ''admin''))",
    ])
      expect(M).toContain(stmt);
    expect(M).not.toMatch(/grant (insert|update|delete|all)[^;]*subscription_change/i);
  });

  it('checks preconditions before any change and postconditions at the end', () => {
    const pre = M.indexOf('M7_4A_PRECONDITION');
    expect(pre).toBeGreaterThan(0);
    expect(pre).toBeLessThan(M.indexOf('alter table public.payments'));
    expect(M.lastIndexOf('M7_4A_POSTCONDITION')).toBeGreaterThan(M.lastIndexOf('create or replace function'));
    expect(M).toMatch(/key in \('credit_rollover', 'signup_credits'\) and enabled/);
  });
});

describe('rollback of 3700 (5)', () => {
  it('refuses before changing anything while history or non-standard payments exist', () => {
    const check = RB.indexOf('M7_4A_ROLLBACK_CHECK_FAILED');
    const firstChange = Math.min(RB.search(/\ndrop /), RB.indexOf('create or replace function'));
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstChange);
    const guard = RB.slice(0, firstChange);
    expect(guard).toMatch(
      /lock table public\.subscriptions, public\.payments, public\.subscription_changes,\s+public\.subscription_change_resolutions in share row exclusive mode/,
    );
    expect(guard).toContain('exists (select 1 from public.subscription_changes)');
    expect(guard).toContain('exists (select 1 from public.subscription_change_resolutions)');
    expect(guard).toMatch(/billing_class <> 'regular'/);
  });

  it('restores the four bodies exactly as 0600, 1700 and 1800 define them', () => {
    for (const name of Object.keys(REPLACED)) expect(body(RB_RAW, name), name).toBe(previous(name));
  });

  it('drops every new object, writes no data, and checks the result', () => {
    for (const name of NEW) expect(RB).toMatch(new RegExp(`drop function ${name.replace('.', '\\.')}\\(`));
    expect(RB).toContain('drop table public.subscription_change_resolutions;');
    expect(RB).toContain('drop table public.subscription_changes;');
    expect(RB).toMatch(/drop column non_standard_reason,\s+drop column billing_class;/);
    expect([...topLevel(RB).matchAll(WRITES)]).toEqual([]);
    expect(RB.lastIndexOf('M7_4A_ROLLBACK_POSTCONDITION')).toBeGreaterThan(RB.lastIndexOf('drop column'));
  });
});

describe('application (6)', () => {
  it('no application code calls sync_subscription; the webhook observes instead', () => {
    const files = ['lib/payments/webhook.ts', 'lib/payments/jobs.ts', 'lib/payments/checkout.ts'];
    for (const f of files) expect(read(f), f).not.toMatch(/['"]sync_subscription['"]/);
    expect(read('lib/payments/webhook.ts')).toMatch(/'observe_subscription'/);
  });
});
