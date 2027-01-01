/**
 * The home page tick list (lib/marketing/checklist.ts) must name exactly the items the completeness
 * checker requires of every PIF: the `blocking` rules of the seeded regulatory profiles. Proof of
 * claimed effects is a warning since a later migration, so it is not one of the ten.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHECKLIST } from '@/lib/marketing/checklist';

const dir = path.resolve(import.meta.dirname, '../../supabase/migrations');
const sql = readdirSync(dir)
  .sort()
  .map((f) => readFileSync(path.join(dir, f), 'utf8'))
  .join('\n');

describe('home page tick list', () => {
  const items = CHECKLIST.flatMap((g) => g.items);

  it('has the ten required items of the completeness checker', () => {
    const blocking = new Set([...sql.matchAll(/\('([A-Z_.]+)', '[a-z]+', 'blocking',/g)].map((m) => m[1]));
    expect(sql).toMatch(/update public\.regulatory_rules[^;]*'warning'[^;]*'CLAIMS\.EVIDENCE'/);
    blocking.delete('CLAIMS.EVIDENCE');
    expect(items.map((i) => i.code).sort()).toEqual([...blocking].sort());
    expect(items).toHaveLength(10);
  });

  it('leaves only the CPSR to the safety assessor', () => {
    expect(items.filter((i) => i.assessor).map((i) => i.code)).toEqual(['SAFETY.CPSR']);
  });
});
