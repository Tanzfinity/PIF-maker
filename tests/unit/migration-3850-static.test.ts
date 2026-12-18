/**
 * Static checks on Stage 7.4b performance-correction migration 3850 (invoice read context), its
 * rollback and the U-2 refusal added to the 3800 rollback
 * (docs/reviews/milestone-7-stage-4b-performance-correction-specification.md §C, §E.3, §F; T-15).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const RAW = read('supabase/migrations/20261218003850_invoice_read_context.sql');
const RB = read('supabase/rollback/20261218003850_invoice_read_context.down.sql');
const RB3800 = read('supabase/rollback/20261217003800_plan_changes.down.sql');
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

function def(sql: string, name: string): string {
  const start = sql.indexOf(`create function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4);
}
const C1 = noComments(def(RAW, 'public.subscription_observation_context'));
const C2 = noComments(def(RAW, 'public.invoice_classification_context'));
const OPEN_READ = /select count\(\*\)::int,[\s\S]*?r\.status = 'open';/;

describe('migration 3850 functions (T-15 static)', () => {
  it('exact signatures; stable security invoker with an empty search_path; plain create', () => {
    expect(C1).toContain(
      "create function public.subscription_observation_context(\n  p_org uuid, p_stripe_subscription_id text, p_price text\n) returns jsonb\nlanguage plpgsql stable security invoker set search_path = ''",
    );
    expect(C2).toContain(
      "create function public.invoice_classification_context(\n  p_org uuid, p_stripe_subscription_id text,\n  p_line_prices text[], p_line_starts timestamptz[], p_fallback_start timestamptz\n) returns jsonb\nlanguage plpgsql stable security invoker set search_path = ''",
    );
    expect(noComments(RAW)).not.toMatch(/create or replace|security definer|cascade/i);
  });

  it('combine the existing functions instead of restating their rules', () => {
    expect(C1).toContain('public.product_for_stripe_price(p_price)');
    expect(C1).toContain('public.live_subscription_conflict(p_org, p_stripe_subscription_id)');
    expect(C2).toContain('public.product_for_stripe_price(p_line_prices[i])');
    expect(C2).toContain('public.subscription_terms_for_invoice(p_org, p_stripe_subscription_id, v_start)');
    // Recognition stays keyed on active only, inside product_for_stripe_price (3400, 3600).
    for (const f of [C1, C2])
      expect(f).not.toMatch(/sellable|credit_products|subscription_terms_at|subscription_terms\b/);
    // invoicePeriodStart's rule: starts_with, never LIKE ('_' is a wildcard); stops at the first plan line.
    expect(C2).toContain("starts_with(v_key, 'plan_')");
    expect(C2).not.toMatch(/\blike\b/i);
    expect(C2).toMatch(/v_line := i;\s+exit;/);
  });

  it('the open-request read is identical in both and is the read of openPlanChange', () => {
    const a = OPEN_READ.exec(C1)?.[0];
    const b = OPEN_READ.exec(C2)?.[0];
    expect(a).toBeDefined();
    expect(a).toBe(b);
    expect(a).toContain("'id', r.id, 'organisation_id', r.organisation_id");
    expect(a).toContain("'stripe_schedule_id', r.stripe_schedule_id, 'to_stripe_price_id', r.to_stripe_price_id");
    expect(a).toContain("'effective_at', r.effective_at");
    expect(a).toContain('from public.plan_change_requests r');
    expect(a).toContain("where r.stripe_subscription_id = p_stripe_subscription_id and r.status = 'open';");
  });

  it('read-only: no write, lock, DDL or time function in either body', () => {
    for (const f of [C1, C2]) {
      const body = f.slice(f.indexOf('\nas $$'));
      expect(body).not.toMatch(
        /\b(insert|update|delete|truncate|perform|execute|for update|for share|lock|now\(\)|clock|alter|drop)\b/i,
      );
    }
  });

  it('service_role only; postconditions check attributes, ACL, unchanged functions and switches', () => {
    const top = noComments(RAW);
    for (const sig of [
      'public.subscription_observation_context(uuid, text, text)',
      'public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)',
    ]) {
      expect(top).toContain(`revoke all on function ${sig}`);
      expect(top).toContain(`grant execute on function ${sig}`);
    }
    expect(top.match(/from public, anon, authenticated;/g)).toHaveLength(2);
    expect(top.match(/to service_role;/g)).toHaveLength(2);
    expect(top).toContain("aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))");
    expect(top).toContain("p.prosecdef or p.provolatile <> 's'");
    expect(top).toContain('M7_4B_PERF_POSTCONDITION: an existing function changed');
    expect(top).toContain("key in ('plan_changes', 'credit_rollover', 'signup_credits') and enabled");
    // Nothing else: no table, column, index, trigger, policy or data statement.
    expect(top).not.toMatch(
      /create (table|index|unique index|trigger|policy)|alter table|insert into|update public|delete from/i,
    );
  });
});

describe('rollback 3850 (§F.2)', () => {
  const rb = noComments(RB);
  it('checks before dropping; drops only the exact signatures; no IF EXISTS or CASCADE', () => {
    const guard = rb.indexOf('M7_4B_PERF_ROLLBACK_CHECK_FAILED');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(rb.indexOf('drop function'));
    expect(rb.match(/drop function/g)).toHaveLength(2);
    expect(rb).toContain('drop function public.subscription_observation_context(uuid, text, text);');
    expect(rb).toContain(
      'drop function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz);',
    );
    expect(rb).not.toMatch(/drop function if exists|cascade/i);
    expect(rb).toContain('M7_4B_PERF_ROLLBACK_POSTCONDITION: an existing function changed');
  });
});

describe('U-2: the 3800 rollback refuses while a 3850 function exists', () => {
  const rb = noComments(RB3800);
  it('the refusal is the first statement of the first block, before any lock, drop or create', () => {
    const guard = rb.indexOf('roll back 20261218003850 first');
    expect(guard).toBeGreaterThan(0);
    expect(rb).toContain("to_regprocedure('public.subscription_observation_context(uuid, text, text)') is not null");
    expect(rb).toContain(
      "to_regprocedure('public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)') is not null",
    );
    for (const k of ['lock table', 'drop ', 'create function', 'create or replace', 'delete from', 'set_config']) {
      const i = rb.indexOf(k);
      expect(i, k).toBeGreaterThan(guard);
    }
  });
});
