/**
 * Static checks of migrations 20270101003975 and 20270101003980 and their rollbacks. Behaviour:
 * tests/integration/db/release-blockers.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const code = (s: string) => s.replace(/--[^\n]*/g, '');
const read = (dir: string, name: string) => code(readFileSync(`supabase/${dir}/${name}.sql`, 'utf8'));
const body = (s: string, fn: string) =>
  s.match(new RegExp(`function ${fn.replace('.', '\\.')}\\([\\s\\S]*?\\n\\$\\$;`))![0];
const A = '20270101003975_owner_only_admins_and_history_actor';
const B = '20270101003980_cpsr_selection_and_generation_limits';

describe('migrations 3975 and 3980 (static)', () => {
  it('change no table, price, credit, ledger or job function, and no switch', () => {
    for (const s of [read('migrations', A), read('migrations', B)]) {
      expect(s).not.toMatch(/\b(alter|drop|truncate) table (?!app\.cpsr_formula_declarations)/);
      expect(s).not.toMatch(/(update|insert into) app\.feature_flags/);
      expect(s).not.toMatch(
        /function (app|public)\.\w*(credit|ledger|lot|job_internal|reserv|claim_jobs|refund|subscription)\w*\(/,
      );
      const definers = s.match(/security definer/g)!.length;
      expect(s.match(/security definer set search_path = ''/g)).toHaveLength(definers);
    }
  });

  it('3975 can be applied without 3930; 3980 refuses to', () => {
    expect(read('migrations', A)).not.toMatch(/next_credit_source|3930/);
    expect(read('migrations', B)).toMatch(
      /next_credit_source\(uuid\)'\) is null then\s+raise exception 'M3980_PRECONDITION/,
    );
  });

  it('the server is given one new function, which only reads', () => {
    expect([...read('migrations', B).matchAll(/\bgrant ([^;]+);/g)].map((m) => m[1])).toEqual([
      'execute on function public.generation_switched_on() to service_role',
    ]);
    expect(read('migrations', A)).not.toMatch(/\bgrant\b/);
  });

  it('the rollbacks are guarded and restore the earlier functions word for word', () => {
    for (const [name, n] of [
      [A, '3975'],
      [B, '3980'],
    ]) {
      const r = read('rollback', `${name}.down`);
      expect(readFileSync(`supabase/rollback/${name}.down.sql`, 'utf8').split('\n')[0]).toContain('DEVELOPMENT ONLY');
      expect(r).toContain(`current_setting('pif.allow_pre_${n}_rollback', true)`);
      expect(r.indexOf(`M${n}_ROLLBACK_REFUSED`)).toBeLessThan(r.search(/\n(drop|alter|create) /));
    }
    const down = read('rollback', `${A}.down`);
    expect(body(down, 'app.require_role')).toBe(body(read('migrations', '20261215000200_tenancy'), 'app.require_role'));
    expect(body(down, 'app.record_change')).toBe(
      body(read('migrations', '20261215001000_records_concurrency_audit'), 'app.record_change'),
    );
    const m3930 = read('migrations', '20261225003930_generation_charging');
    for (const fn of ['app.current_cpsr', 'app.generation_ineligibility']) {
      expect(body(read('rollback', `${B}.down`), fn)).toBe(body(m3930, fn));
    }
  });
});
