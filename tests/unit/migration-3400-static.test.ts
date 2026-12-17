/**
 * Static checks on Stage 7.3a migration 3400 and its rollback
 * (docs/reviews/milestone-7-stage-3a-implementation-report.md §3).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const M1700 = read('supabase/migrations/20261215001700_billing_stripe.sql');
const M3400 = read('supabase/migrations/20261217003400_catalogue_offered.sql');
const RB = read('supabase/rollback/20261217003400_catalogue_offered.down.sql');

const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const fn = (sql: string, name: string) => {
  const m = sql.match(new RegExp(`create or replace function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\n\\$\\$;`));
  if (!m) throw new Error(`${name} not found`);
  return m[0];
};
const STAGE_BLOCK =
  /  -- Stage 7\.3a: only an active and sellable product may start a new checkout\.\n[\s\S]*?\n  end if;\n/;

describe('migration 3400', () => {
  const code = noComments(M3400);

  it('defines only product_offered and replaces only record_checkout_session', () => {
    expect([...code.matchAll(/create (or replace )?function ((?:app|public)\.[a-z_0-9]+)/g)].map((m) => m[2])).toEqual([
      'public.product_offered',
      'public.record_checkout_session',
    ]);
  });

  it('touches no credit-lot, ledger, reservation, allowance, trigger or recognition object', () => {
    for (const forbidden of [
      /credit_grants/,
      /credit_transactions/,
      /credit_reservations/,
      /subscription_allowances/,
      /credit_balances/,
      /create trigger/i,
      /drop /i,
      /feature_flags/,
      /function public\.product_for_stripe_price/,
      /update public\./,
      /insert into public\.(?!checkout_sessions)/,
    ]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it('record_checkout_session is the 1700 body plus the Stage 7.3a block only', () => {
    const now = fn(M3400, 'public.record_checkout_session');
    expect(now).toMatch(STAGE_BLOCK);
    expect(now.replace(STAGE_BLOCK, '')).toBe(fn(M1700, 'public.record_checkout_session'));
    expect(now).toMatch(/where key = p_product_key and active and sellable for share/);
  });

  it('adds the flag with default true and the sellable-implies-active constraint', () => {
    expect(code).toMatch(/add column sellable boolean not null default true;/);
    expect(code).toMatch(/add constraint credit_products_sellable_requires_active check \(not sellable or active\);/);
  });

  it('product_offered checks active and sellable and is service-role only', () => {
    expect(code).toMatch(/where key = p_key and active and sellable/);
    expect(code).toMatch(/revoke all on function public\.product_offered\(text\) from public, anon, authenticated;/);
    expect(code).toMatch(/grant execute on function public\.product_offered\(text\) to service_role;/);
  });
});

describe('rollback of 3400', () => {
  it('refuses while any product is retired, then restores the exact 1700 function and drops the 3400 objects', () => {
    const code = noComments(RB);
    expect(code).toMatch(
      /if exists \(select 1 from public\.credit_products where not sellable\) then\s+raise exception 'M7_3A_ROLLBACK_CHECK_FAILED/,
    );
    expect(fn(RB, 'public.record_checkout_session')).toBe(fn(M1700, 'public.record_checkout_session'));
    expect(code).toMatch(/drop function public\.product_offered\(text\);/);
    expect(code).toMatch(/drop constraint credit_products_sellable_requires_active;/);
    expect(code).toMatch(/drop column sellable;/);
    for (const forbidden of [/credit_transactions/, /credit_grants/, /delete from/i, /update public\./]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
  });
});
