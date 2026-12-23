/**
 * Static checks of migration 20261223003920 (R-1 job recovery isolation), its rollback, and the approved
 * specification it implements. Behaviour: tests/integration/jobs/recovery-isolation.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const NAME = '20261223003920_job_recovery_isolation';
const read = (p: string) => readFileSync(p, 'utf8');
const M = read(`supabase/migrations/${NAME}.sql`);
const R = read(`supabase/rollback/${NAME}.down.sql`);
const code = (s: string) => s.replace(/--[^\n]*/g, '');
const functions = (s: string) =>
  [...code(s).matchAll(/create (?:or replace )?function ([\w.]+)\(/g)].map((m) => m[1]).sort();
const body = (s: string, name: string) => {
  const m = s.match(
    new RegExp(`(?<=create (?:or replace )?)function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\n\\$\\$;`),
  );
  if (!m) throw new Error(`${name} not found`);
  return m[0];
};
const REPLACED = [
  'app.reap_expired_leases_bounded',
  'public.job_queue_health',
  'public.reap_expired_leases',
  'public.sweep_expired_reservations',
];

describe('migration 3920 (static)', () => {
  it('the approved specification is preserved byte for byte', () => {
    const bytes = readFileSync('docs/reviews/r1-job-isolation-specification.md');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      '42f571e4e8b27a914ec02286aacf346ec22b938729f0e6d4945896d0817996fe',
    );
  });

  it('defines exactly the approved functions, all with a fixed search_path, and changes nothing else', () => {
    expect(functions(M)).toEqual(
      [
        ...REPLACED,
        'app.dead_letter_unrecoverable',
        'app.recover_expired_job',
        'app.recovery_error_action',
        'app.recovery_target_owned',
      ].sort(),
    );
    expect(code(M).match(/set search_path = ''/g)).toHaveLength(8);
    expect(code(M)).not.toMatch(/\bgrant\b|create policy|create trigger|drop |feature_flags/i);
    expect(code(M).match(/alter table/g)).toEqual(['alter table']); // row level security on the new table
  });

  it('writes no balance, reservation, allowance, lot or ledger row', () => {
    const written = [...code(M).matchAll(/(?:insert into|delete from|\bupdate) ((?:public|app)\.\w+)/g)].map(
      (m) => m[1],
    );
    expect([...new Set(written)].sort()).toEqual([
      'app.job_recovery_failures',
      'public.generation_jobs',
      'public.jobs',
      'public.pif_exports',
    ]);
  });

  it('never uses a database error message, and reads the payload only in the ownership check', () => {
    expect(code(M)).not.toMatch(/sqlerrm|message_text|pg_exception/i);
    expect(code(M).match(/payload ->>/g)).toHaveLength(1);
    expect(body(M, 'app.recovery_target_owned')).toContain('payload ->>');
  });

  it('the rollback is guarded and restores the 2700 and 2800 definitions word for word', () => {
    expect(R).toMatch(/pif\.allow_pre_3920_rollback', true\), ''\) <> 'development'/);
    const m2700 = read('supabase/migrations/20261216002700_lock_order.sql');
    const m2800 = read('supabase/migrations/20261216002800_job_kinds_recovery.sql');
    for (const f of REPLACED) expect(body(R, f), f).toBe(body(f === 'public.job_queue_health' ? m2800 : m2700, f));
    expect(functions(R)).toEqual(REPLACED);
  });

  it('the guard and the whole rollback are one statement, so a refusal leaves nothing to continue with', () => {
    // One DO block and nothing else outside a comment; the guard comes before every change.
    expect(code(R).trim()).toMatch(/^do \$rollback\$\nbegin\n[\s\S]*\nend \$rollback\$;$/);
    expect(R.match(/\$rollback\$/g)).toHaveLength(2);
    expect(code(R)).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;|^\s*\\/im); // no transaction control, no psql command
    expect(code(R).indexOf('M3920_ROLLBACK_REFUSED')).toBeLessThan(code(R).search(/create or replace|\bdrop /));
  });

  it('migration number 3900 stays unused (reserved for OD-2b)', () => {
    expect(readdirSync('supabase/migrations').filter((f) => f.slice(8, 14) === '003900')).toEqual([]);
  });
});
