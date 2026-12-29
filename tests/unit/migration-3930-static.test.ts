/**
 * Static checks of migration 20261225003930 (WP3 charging safeguards), its rollback and its data checks.
 * Behaviour: tests/integration/db/generation-charging*.test.ts and tests/integration/jobs/migration-3930.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REFERENCE, REFERENCE_SHA } from '@/tests/support/reference-3930';

const NAME = '20261225003930_generation_charging';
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
const CHANGED = [
  'app.classify_generation',
  'app.current_cpsr',
  'app.entitled_subscription',
  'app.generation_ineligibility',
  'app.preview_generation_impl',
  'app.refresh_allowance_cache',
  'app.request_generation_impl',
  'app.request_rerender_impl',
  'app.start_generation_job',
  'public.request_generation',
];
const NEW = [
  'app.check_generated_charge',
  'app.check_live_credit',
  'app.guard_attempt_identity',
  'app.next_credit_source',
  'public.generation_request_result',
];

describe('migration 3930 (static)', () => {
  it('defines exactly the ten changed and five new functions, all with a fixed search_path', () => {
    expect(functions(M)).toEqual([...CHANGED, ...NEW].sort());
    expect(code(M).match(/set search_path = ''/g)).toHaveLength(15);
    expect([...code(M).matchAll(/drop function ([\w.]+)/g)].map((m) => m[1])).toEqual(['app.start_generation_job']);
  });

  it('changes no price, plan, switch, policy, job or ledger row, and grants one function to the server only', () => {
    expect(code(M)).not.toMatch(/feature_flags\s+set|insert into app\.feature_flags|credit_products|create policy/i);
    expect([...code(M).matchAll(/\bgrant [^;]+/g)].map((m) => m[0])).toEqual([
      'grant execute on function public.generation_request_result(uuid, uuid, uuid, text) to service_role',
    ]);
    const written = [...code(M).matchAll(/(?:insert into|delete from|\bupdate) ((?:public|app)\.\w+)/g)].map(
      (m) => m[1],
    );
    expect([...new Set(written)].sort()).toEqual([
      'public.credit_balances', // refresh_allowance_cache: the query of migration 1800
      'public.generation_jobs',
      'public.pif_records',
      'public.pif_versions',
    ]);
  });

  it('checks the level and the data under the locks before it changes anything', () => {
    const c = code(M);
    const order = [
      "set_config('lock_timeout', '5s', true)",
      'lock table public.credit_balances',
      'lock table public.pif_versions',
      'lock table public.credit_reservations',
      'lock table public.generation_jobs',
      'M3930_LEVEL',
      'M3930_DATA_CHECK',
      'alter table',
      'create trigger',
    ].map((s) => c.indexOf(s));
    expect(order.every((n) => n > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(c).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im); // the tool runs the file as one transaction
  });

  it('the read-only data checks are those of the migration, word for word', () => {
    const inside = M.split('-- <data checks>\n')[1].split('-- </data checks>')[0].trim();
    const P = read('scripts/m3930-precheck.sql');
    expect(P).toContain(inside);
    expect(
      code(P)
        .replace(inside.replace(/--[^\n]*/g, ''), '')
        .trim(),
    ).toMatch(/^(?:order by [^;]+)?;$/);
    expect(code(P)).not.toMatch(/\b(?:update|insert|delete|alter|create|drop|lock)\b/i);
  });

  it('the rollback is guarded and restores the definitions of 600, 700, 1100, 1800 and 1900 word for word', () => {
    expect(R).toMatch(/pif\.allow_pre_3930_rollback', true\), ''\) <> 'development'/);
    const earlier = [
      '20261215000600_credit_functions',
      '20261215000700_jobs_generation',
      '20261215001100_documents_lifecycle',
      '20261215001800_disputes_and_billing_email', // the last definition of refresh_allowance_cache
      '20261215001900_pdf_engine',
    ].map((f) => read(`supabase/migrations/${f}.sql`));
    // Migration 800 moved these from `public` to `app` under a new name; their text stands in 700 under the old one.
    const before800 = (f: string) => f.replace(/^app\.(\w+)_impl$/, 'public.$1');
    const text = (s: string, f: string) => body(s, f).replace(`function ${f}(`, '');
    for (const f of CHANGED) {
      const last = earlier.filter((s) => functions(s).includes(f)).at(-1);
      const name = last ? f : before800(f);
      expect(text(R, f), f).toBe(text(last ?? earlier[1], name)); // fails when there is no earlier definition
    }
    expect(functions(R)).toEqual(CHANGED);
  });

  it('T-150 the request: role, early look-up, balance lock, look-up under the lock, then everything else', () => {
    const b = code(body(M, 'app.request_generation_impl'));
    const looksUp = [...b.matchAll(/from public\.generation_jobs where idempotency_key = p_key/g)].map((m) => m.index);
    expect(looksUp).toHaveLength(2);
    const order = [
      b.indexOf('app.require_role('),
      looksUp[0],
      b.indexOf('app.lock_balance('),
      looksUp[1],
      b.indexOf('for update'),
      b.indexOf('app.classify_generation('),
      b.indexOf('app.generation_ineligibility('),
      b.indexOf('app.hold_credit('),
    ];
    expect(order.every((n) => n > 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    // Before the lock: only the role check and reads. (D37 is checked by the public function, before this one.)
    expect(b.slice(0, order[2])).not.toMatch(/\b(?:insert|update|delete|for update|for share)\b/i);
  });

  it('T-174 the reference copy of revision 6 is unchanged and stands outside the migration and rollback folders', () => {
    const sums = read(`${REFERENCE}/SHA256SUMS`).trim().split('\n');
    expect(sums.sort()).toEqual(
      Object.entries(REFERENCE_SHA)
        .map(([f, sha]) => `${sha}  ${f}`)
        .sort(),
    );
    for (const [f, sha] of Object.entries(REFERENCE_SHA)) {
      expect(
        createHash('sha256')
          .update(readFileSync(`${REFERENCE}/${f}`))
          .digest('hex'),
        f,
      ).toBe(sha);
      for (const folder of ['supabase/migrations', 'supabase/rollback']) expect(readdirSync(folder)).not.toContain(f);
    }
  });

  it('the guard and the whole rollback are one statement, so a refusal leaves nothing to continue with', () => {
    expect(code(R).trim()).toMatch(/^do \$rollback\$\nbegin\n[\s\S]*\nend \$rollback\$;$/);
    expect(R.match(/\$rollback\$/g)).toHaveLength(2);
    expect(code(R)).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;|^\s*\\/im);
    expect(code(R).lastIndexOf('M3930_ROLLBACK_REFUSED')).toBeLessThan(code(R).search(/create or replace|\bdrop /));
  });

  it('number 3900 stays unused (reserved for OD-2b), and the R-1 specification is unchanged', () => {
    expect(readdirSync('supabase/migrations').filter((f) => f.slice(8, 14) === '003900')).toEqual([]);
    const bytes = readFileSync('docs/reviews/r1-job-isolation-specification.md');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      '42f571e4e8b27a914ec02286aacf346ec22b938729f0e6d4945896d0817996fe',
    );
  });
});
