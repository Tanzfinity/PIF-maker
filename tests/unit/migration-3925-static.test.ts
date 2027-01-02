/**
 * Static checks of migration 20261224003925 (explicit service_role reads) and its rollback: its place in the order, what
 * it changes, and that no other migration was edited. Behaviour: tests/integration/db/migration-3925.test.ts and
 * tests/migration/clean-install-3925.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLOSED, EXPORTS, FIVE, MIGRATION, NAME, ROLLBACK } from '../support/service-role-reads';

const DIR = 'supabase/migrations';
const code = (s: string) =>
  s
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/** Byte order, as the Supabase tool sorts the files. */
const files = readdirSync(DIR).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
const at = files.indexOf(`${NAME}.sql`);
const M3930 = '20261225003930_generation_charging.sql';
/** Later migrations, which the protocol does not cover. */
const LATER = [
  '20270101003970_invitation_session_wrappers.sql',
  '20270101003975_owner_only_admins_and_history_actor.sql',
  '20270101003980_cpsr_selection_and_generation_limits.sql',
  '20270102003985_upload_switch.sql',
  '20270102003990_product_labels.sql',
  '20270102004000_product_places.sql',
  '20270102004010_product_plans.sql',
  '20270102004020_plan_generation.sql',
];
const FROM_PUBLIC_TABLES = `public.${CLOSED.join(', public.')}, public.${EXPORTS}`;

describe('migration 3925 (static)', () => {
  it('stands between the full 3920 and 3930 filenames; the 44 before it end at 3920 and only the known later ones follow', () => {
    expect(files.slice(at - 1)).toEqual(['20261223003920_job_recovery_isolation.sql', `${NAME}.sql`, M3930, ...LATER]);
    expect(at).toBe(44);
    for (const f of files) expect(f).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
    expect(new Set(files.map((f) => f.slice(0, 14))).size).toBe(files.length);
  });

  it('every other migration up to 3930 has the checksum recorded in the performance protocol', () => {
    const recorded = new Map(
      [
        ...readFileSync('docs/reviews/wp3-performance-protocol-2.md', 'utf8').matchAll(
          /^\| `supabase\/migrations\/([^`]+)` \| `([0-9a-f]{64})` \|$/gm,
        ),
      ].map((m) => [m[1], m[2]]),
    );
    expect(recorded.size).toBe(45);
    const sums = files
      .filter((f) => f !== `${NAME}.sql` && !LATER.includes(f))
      .map((f) => [
        f,
        createHash('sha256')
          .update(readFileSync(`${DIR}/${f}`))
          .digest('hex'),
      ]);
    expect(Object.fromEntries(sums)).toEqual(Object.fromEntries(recorded));
  });

  it('is one block with exactly one REVOKE and one GRANT', () => {
    const c = code(MIGRATION);
    expect(c.startsWith('do $m3925$ declare')).toBe(true);
    expect(c.endsWith('end $m3925$;')).toBe(true);
    expect(c.match(/\$m3925\$/g)).toHaveLength(2);
    expect(c.match(/\brevoke [^;]+;/gi)).toEqual([`revoke all on ${FROM_PUBLIC_TABLES} from service_role;`]);
    // Messages and "GRANT OPTION" in the checks are not statements.
    expect(c.match(/\bgrant [^;']+ to [^;]+;/gi)).toEqual([`grant select on public.${EXPORTS} to service_role;`]);
    expect(c).not.toMatch(
      /\b(alter|create|drop|insert into|update public|delete from|truncate table|comment on|security definer|reassign|set role)\b/i,
    );
  });

  it('the rollback is for development only, is guarded first, and gives back four rights on the five tables', () => {
    expect(ROLLBACK.split('\n')[0]).toContain('DEVELOPMENT ONLY');
    const c = code(ROLLBACK);
    expect(c).toMatch(
      /begin if coalesce\(current_setting\('pif\.allow_pre_3925_rollback', true\), ''\) <> 'development' then raise/,
    );
    expect(c.match(/\brevoke\b/gi)).toBeNull();
    expect(c.match(/\bgrant [^;']+ to [^;]+;/gi)).toEqual([
      `grant select, references, trigger, maintain on ${FROM_PUBLIC_TABLES} to service_role;`,
    ]);
    expect(c.match(/\$rollback\$/g)).toHaveLength(2);
    for (const t of FIVE) expect(c).toContain(`'public.${t}'`);
  });
});
