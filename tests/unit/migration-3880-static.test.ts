/**
 * Static checks of migration 20261219003880 (N10-1) and its rollback. The database tests
 * (tests/integration/db/n10-*.test.ts) check the effective result; these keep the text honest.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const M = readFileSync('supabase/migrations/20261219003880_platform_admin_identity.sql', 'utf8');
const R = readFileSync('supabase/rollback/20261219003880_platform_admin_identity.down.sql', 'utf8');
const R2700 = readFileSync('supabase/rollback/20261216002700_lock_order.down.sql', 'utf8');
const code = (s: string) => s.replace(/--[^\n]*/g, '');

const functions = [...code(M).matchAll(/create function ([\w.]+)\(([^)]*)\)[\s\S]*?\$\$;/g)].map((m) => ({
  name: m[1],
  args: m[2],
  body: m[0],
}));

describe('migration 3880 (static)', () => {
  it("creates the five wrappers without a p_admin argument and every new function with search_path ''", () => {
    const wrappers = functions.filter((f) => f.name.startsWith('public.'));
    expect(wrappers.map((f) => f.name).sort()).toEqual([
      'public.admin_adjust_credits',
      'public.cancel_job',
      'public.requeue_job',
      'public.resolve_stalled_plan_change',
      'public.resolve_subscription_change',
    ]);
    for (const f of wrappers) {
      expect(f.args, f.name).not.toMatch(/p_admin/);
      expect(f.body, f.name).toMatch(/security definer set search_path = ''/);
      expect(f.body, f.name).toMatch(/app\.require_platform_admin_session\(/);
      expect(f.body, f.name).toMatch(/app\.record_privileged_call\(/);
    }
    for (const f of functions) expect(f.body, f.name).toMatch(/set search_path = ''/);
  });

  it('S0-1: revokes from PUBLIC, anon, authenticated and service_role explicitly, and grants the wrappers to authenticated only', () => {
    const c = code(M);
    expect(c).toMatch(/revoke all on function %s from public, anon, authenticated, service_role/);
    expect(c).toMatch(/revoke all on table public\.platform_admins from public, anon, authenticated, service_role/);
    expect(c).toMatch(
      /revoke all on table public\.platform_admin_changes from public, anon, authenticated, service_role/,
    );
    const grants = [...c.matchAll(/grant ([\w ,]+?) on ([^;]+?) to (\w+)/g)].map((m) => `${m[1]} -> ${m[3]}`);
    expect(new Set(grants)).toEqual(new Set(['execute -> authenticated', 'select -> service_role']));
    expect(c).toMatch(/has_function_privilege/);
    expect(c).toMatch(/has_table_privilege/);
  });

  it('S0-2 / S0-3 / S0-8 / S0-9: the helper reads the live session, locks with FOR SHARE, never uses current_user or app.now()', () => {
    const h = functions.find((f) => f.name === 'app.require_platform_admin_session')!.body;
    const c = code(h);
    expect(c).toMatch(/from auth\.sessions s/);
    expect(c).toMatch(/s\.factor_id = v_pin/);
    expect(c).toMatch(/s\.aal = 'aal2'/);
    expect(c).toMatch(/current_setting\('role', true\)/);
    expect((c.match(/for share/g) ?? []).length).toBe(2);
    expect(c).not.toMatch(/key share|current_user|app\.now\(\)/i);
    expect(c).toMatch(/mfa_amr_claims/);
    expect(c).toMatch(/errcode = '42501'/);
  });

  it('OQ-7: the privileged-call audit hashes the session and factor ids', () => {
    const a = functions.find((f) => f.name === 'app.record_privileged_call')!.body;
    expect(a).toMatch(/'session_sha256', app\.sha256_hex\(v_sid\)/);
    expect(a).toMatch(/'factor_sha256', app\.sha256_hex\(v_factor\)/);
    // Only hashes are stored: no raw id is a key of the audit details.
    expect(a).not.toMatch(/'(session_id|factor_id|totp_factor_id)',/);
  });
});

describe('rollbacks (static)', () => {
  it('the 3880 rollback is guarded and restores neither p_admin signatures nor service_role grants', () => {
    const c = code(R);
    expect(c).toMatch(/pif\.n10_rollback_ack/);
    expect(c).not.toMatch(/create (or replace )?function public\./i);
    expect(c).not.toMatch(/\bgrant\b/i);
    expect(c).not.toMatch(/p_admin/);
  });

  it('the 2700 rollback refuses on an N10 database unless told it is a development database', () => {
    const guard = R2700.indexOf('N10_GUARD');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(R2700.indexOf('CREATE OR REPLACE FUNCTION'));
    expect(R2700).toMatch(/pif\.allow_pre_n10_rollback/);
  });
});
