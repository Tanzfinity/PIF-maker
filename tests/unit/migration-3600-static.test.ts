/**
 * Static checks on Stage 7.3c migration 3600 (Stripe price-link guard, audit finding F2) and its
 * rollback (docs/reviews/milestone-7-stage-3c-implementation-report.md §4).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const M3600 = noComments(read('supabase/migrations/20261217003600_price_link_guard.sql'));
const RB = noComments(read('supabase/rollback/20261217003600_price_link_guard.down.sql'));
const WRITES = /\b(?:insert into|update|delete from|truncate)\s+([a-z_]+\.[a-z_]+)/gi;

describe('migration 3600', () => {
  it('replaces no existing function and creates only the price-link guard', () => {
    expect(M3600).not.toMatch(/create or replace/i);
    expect([...M3600.matchAll(/create function ([a-z_.]+)\(/gi)].map((m) => m[1])).toEqual([
      'app.credit_products_price_guard',
    ]);
    expect([...M3600.matchAll(/create trigger ([a-z_]+)/gi)].map((m) => m[1])).toEqual(['credit_products_price_guard']);
    expect(M3600).toMatch(
      /before update of stripe_price_id, stripe_livemode on public\.credit_products\s+for each row execute function app\.credit_products_price_guard\(\)/,
    );
    expect(M3600).not.toMatch(/\b(alter table|drop)\b/i);
  });

  it('writes no data', () => {
    expect([...M3600.matchAll(WRITES)]).toEqual([]);
  });

  it('refuses only a change of an existing link on a product that billing records reference', () => {
    expect(M3600).toMatch(/old\.stripe_price_id is not null/);
    expect(M3600).toMatch(/new\.stripe_price_id is distinct from old\.stripe_price_id/);
    expect(M3600).toMatch(/new\.stripe_livemode is distinct from old\.stripe_livemode/);
    for (const ref of ['public.checkout_sessions', 'public.subscriptions', 'public.payments'])
      expect(M3600).toContain(ref);
    expect(M3600).toMatch(/raise exception 'PRICE_LINKED: /);
  });

  it('keeps the guard away from customer roles', () => {
    expect(M3600).toMatch(
      /revoke all on function app\.credit_products_price_guard\(\) from public, anon, authenticated/,
    );
  });
});

describe('rollback of 3600', () => {
  it('refuses before dropping anything while a linked product is referenced by billing records', () => {
    const check = RB.indexOf('M7_3C_ROLLBACK_CHECK_FAILED');
    const firstDrop = RB.search(/\ndrop /);
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstDrop);
    const guard = RB.slice(0, firstDrop);
    expect(guard).toMatch(/p\.stripe_price_id is not null/);
    for (const ref of [
      'public.checkout_sessions c where c.product_key = p.key',
      'public.subscriptions s where s.credit_product_id = p.id',
      'public.payments y where y.credit_product_id = p.id',
    ]) {
      expect(guard).toContain(ref);
    }
  });

  it('drops only the trigger and its function and writes no data', () => {
    expect([...RB.matchAll(/drop (trigger|function) ([a-z_.]+)/gi)].map((m) => `${m[1]} ${m[2]}`)).toEqual([
      'trigger credit_products_price_guard',
      'function app.credit_products_price_guard',
    ]);
    expect([...RB.matchAll(WRITES)]).toEqual([]);
  });
});
