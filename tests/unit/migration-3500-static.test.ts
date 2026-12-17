/**
 * Static checks on Stage 7.3b migration 3500 and its rollback
 * (docs/reviews/milestone-7-stage-3b-implementation-report.md §4).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const M3500 = noComments(read('supabase/migrations/20261217003500_catalogue_tiers.sql'));
const RB = noComments(read('supabase/rollback/20261217003500_catalogue_tiers.down.sql'));

describe('migration 3500', () => {
  it('replaces no existing function and creates only the two catalogue trigger functions', () => {
    expect(M3500).not.toMatch(/create or replace function/i);
    expect([...M3500.matchAll(/create function ([a-z_.]+)\(/gi)].map((m) => m[1]).sort()).toEqual([
      'app.credit_products_audit',
      'app.credit_products_terms_guard',
    ]);
  });

  it('writes only the catalogue: no credit, billing, subscription, ledger or switch row', () => {
    expect([...M3500.matchAll(/\b(insert into|update|delete from)\s+([a-z_.]+)/gi)].map((m) => m[2])).toEqual(
      expect.arrayContaining(['public.credit_products']),
    );
    for (const m of M3500.matchAll(/\b(?:insert into|update|delete from)\s+([a-z_]+\.[a-z_]+)/gi)) {
      expect(m[1]).toBe('public.credit_products');
    }
    expect(M3500).not.toMatch(/delete from/i);
    expect(M3500).not.toMatch(/set\s+active\s*=\s*false/i);
    expect(M3500).not.toMatch(/feature_flags\s+set|update\s+app\.feature_flags/i);
    expect(M3500).toMatch(/set sellable = false where key in \('plan_monthly', 'plan_annual'\)/);
  });

  it('adds no annual product and enforces that none is offered', () => {
    expect(M3500).toMatch(/check \(not sellable or interval is distinct from 'year'\)/);
    const inserted = M3500.slice(M3500.indexOf('insert into public.credit_products'));
    expect(inserted.slice(0, inserted.indexOf(';'))).not.toMatch(/'year'/);
  });

  it('keeps the catalogue trigger functions away from customer roles', () => {
    expect(M3500).toMatch(/revoke all on function app\.credit_products_audit\(\) from public, anon, authenticated/);
    expect(M3500).toMatch(
      /revoke all on function app\.credit_products_terms_guard\(\) from public, anon, authenticated/,
    );
  });
});

describe('rollback of 3500', () => {
  it('checks references and the Stripe link before changing anything, and deletes only tier rows', () => {
    const guard = RB.indexOf('M7_3B_ROLLBACK_CHECK_FAILED');
    const firstChange = RB.search(/\n(delete from|alter table|update|drop)/);
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(firstChange);
    for (const ref of [
      'stripe_price_id is not null',
      'public.checkout_sessions',
      'public.subscriptions',
      'public.payments',
    ]) {
      expect(RB).toContain(ref);
    }
    const deletes = [...RB.matchAll(/delete from ([a-z_.]+)\s+where key in \(([^)]*)\)/gi)];
    expect(deletes).toHaveLength(1);
    expect(deletes[0][1]).toBe('public.credit_products');
    expect(deletes[0][2]).toBe(`'plan_starter', 'plan_basic', 'plan_professional', 'plan_business'`);
    expect(RB).not.toMatch(
      /(delete from|truncate)\s+public\.(subscriptions|payments|checkout_sessions|credit_transactions|audit_logs)/i,
    );
  });
});
