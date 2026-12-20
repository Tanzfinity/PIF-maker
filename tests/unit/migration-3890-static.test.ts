/**
 * Static checks of migration 20261220003890 (Batch 1: M-1, M-2, M-3, L-1) and its rollback, and the
 * static half of the M-3 regression guard. The database half is the migration's postcondition
 * (re-run in tests/integration/db/migration-3890.test.ts); these keep the text honest and make any
 * new administrator-identity function in a later migration fail here until it is reviewed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
const M = readFileSync(`${DIR}/20261220003890_service_role_least_privilege.sql`, 'utf8');
const R = readFileSync('supabase/rollback/20261220003890_service_role_least_privilege.down.sql', 'utf8');
const R3880 = readFileSync('supabase/rollback/20261219003880_platform_admin_identity.down.sql', 'utf8');
const code = (s: string) => s.replace(/--[^\n]*/g, '');

/** The argument-name pattern of the database guard, read from the migration itself. */
const GUARD = (() => {
  const m = code(M).match(/n ~\* '([^']+)'/);
  if (!m) throw new Error('guard pattern not found');
  return new RegExp(m[1], 'i');
})();

/** Every function definition in every migration: name, argument names, body. */
function definitions() {
  const out: { file: string; name: string; args: string[]; body: string }[] = [];
  for (const file of readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const s = code(readFileSync(`${DIR}/${file}`, 'utf8'));
    for (const m of s.matchAll(
      /create\s+(?:or\s+replace\s+)?function\s+([\w.]+)\s*\(([\s\S]*?)\)\s*returns[\s\S]*?as\s+(\$\w*\$)([\s\S]*?)\3/gi,
    )) {
      const args = m[2]
        .split(',')
        .map((a) => a.trim().split(/\s+/)[0])
        .filter(Boolean);
      out.push({ file, name: m[1].toLowerCase(), args, body: m[4] });
    }
  }
  return out;
}

describe('migration 3890 (static)', () => {
  it('migration 3880 is unchanged (frozen N10-1 file)', () => {
    const h = createHash('sha256')
      .update(readFileSync(`${DIR}/20261219003880_platform_admin_identity.sql`))
      .digest('hex');
    expect(h).toBe('4a91d3ec634413553101e9141a66eaf7a2e57685f9bf96dccc7e2a37076138bf');
  });

  it('M-1: revokes service_role writes on every public relation and in the default privileges; grants service_role nothing', () => {
    const c = code(M);
    expect(c).toMatch(/revoke insert, update, delete on public\.%I from service_role/);
    expect(c).toMatch(
      /alter default privileges for role postgres in schema public revoke insert, update, delete on tables from service_role/,
    );
    expect(c).toMatch(
      /alter default privileges for role postgres revoke insert, update, delete on tables from service_role/,
    );
    const grants = [...c.matchAll(/\bgrant ([\w ,]+?) on ([^;]+?) to (\w+)/g)].map((m) => `${m[1]} ${m[2]} -> ${m[3]}`);
    expect(grants).toEqual(['execute function public.platform_admin_session_status() -> authenticated']);
    expect(c).not.toMatch(/\bgrant\s[^;]*\bto\s+service_role/);
  });

  it('M-2 / M-3: audit delete trigger and the is_platform_admin revoke', () => {
    const c = code(M);
    expect(c).toMatch(
      /create trigger audit_logs_no_delete before delete on public\.audit_logs\s+for each row execute function app\.reject_mutation\(\)/,
    );
    expect(c).toMatch(/revoke execute on function app\.is_platform_admin\(uuid\) from service_role/);
  });

  it('L-1: the session check is definer, argument-free, read-only and writes no audit row', () => {
    const f = code(M).match(/create function public\.platform_admin_session_status\(\)[\s\S]*?end \$\$;/)![0];
    expect(f).toMatch(/security definer set search_path = ''/);
    expect(f).toMatch(/perform app\.require_platform_admin_session\(\);/);
    expect(f).toMatch(/when insufficient_privilege then\s+return false;/);
    expect(f).not.toMatch(/insert|update|delete|app\.audit|record_privileged_call|p_admin/i);
    expect(code(M)).toMatch(
      /revoke all on function public\.platform_admin_session_status\(\) from public, anon, service_role;/,
    );
  });

  it('the postcondition re-checks the 3880 allow-list with the one new function, and carries the M-3 guard', () => {
    const c = code(M);
    expect(c).toMatch(/'public\.platform_admin_session_status\(\)'::regprocedure/);
    expect(c).toMatch(/has_function_privilege\('service_role', p\.oid, 'execute'\)/);
    expect(c).toMatch(/is_platform_admin\\s\*\\\(/);
    expect(c).toMatch(/create table public\.m3890_probe/);
  });

  it('the guard pattern flags administrator-identity arguments and not customer actors', () => {
    for (const n of ['p_admin', 'P_ADMIN', 'p_admin_id', 'p_admin_user', 'p_admin_user_id', 'p_platform_admin'])
      expect(GUARD.test(n), n).toBe(true);
    for (const n of ['p_actor', 'p_actor_type', 'p_administrator', 'p_admin_note', 'v_admin', 'p_org', 'admin'])
      expect(GUARD.test(n), n).toBe(false);
  });

  it('M-3 inventory: only the known definitions take an administrator id or call is_platform_admin', () => {
    // All of these are revoked from every API role by 3880 (moved to app.*_impl or owner-only);
    // the migration's postcondition proves it on the database. A new entry needs a review.
    const found = definitions()
      .filter(
        (d) =>
          (d.args.some((a) => GUARD.test(a)) || /is_platform_admin\s*\(/i.test(d.body)) &&
          d.name !== 'app.is_platform_admin',
      )
      .map((d) => `${d.file.slice(0, 14)} ${d.name}`);
    expect([...new Set(found)].sort()).toMatchInlineSnapshot(`
      [
        "20261215000600 public.admin_adjust_credits",
        "20261215000700 public.cancel_job",
        "20261215000700 public.requeue_job",
        "20261215000800 public.requeue_job",
        "20261216002700 app.requeue_job_impl",
        "20261216002700 public.cancel_job",
        "20261217003700 public.resolve_subscription_change",
        "20261217003800 public.resolve_stalled_plan_change",
        "20261219003880 app.record_privileged_call",
      ]
    `);
  });

  it('rollback: guarded, development only, restores from the snapshot, and the 3880 rollback refuses while 3890 is applied', () => {
    const c = code(R);
    expect(c).toMatch(/current_setting\('pif\.allow_pre_3890_rollback', true\)/);
    expect(c).toMatch(/M3890_ROLLBACK_REFUSED/);
    expect(c).toMatch(/from app\.m3890_service_role_grants/);
    expect(c).toMatch(/drop function public\.platform_admin_session_status\(\)/);
    expect(c).toMatch(/drop trigger audit_logs_no_delete on public\.audit_logs/);
    const guard = code(R3880).indexOf('migration 20261220003890 is applied');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(code(R3880).indexOf('drop function'));
  });
});
