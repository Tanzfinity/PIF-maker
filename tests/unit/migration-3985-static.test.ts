/** Static checks of migration 20270102003985 (off switch for uploads). Behaviour: integration/db/documents.test.ts. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const code = (f: string) => readFileSync(f, 'utf8').replace(/--[^\n]*/g, '');
const up = code('supabase/migrations/20270102003985_upload_switch.sql');
const down = code('supabase/rollback/20270102003985_upload_switch.down.sql');
const earlier = code('supabase/migrations/20261215001100_documents_lifecycle.sql');
const intent = (s: string) => s.match(/create or replace function public\.create_upload_intent\([\s\S]*?\n\$\$;/)![0];

it('3985 adds the switch OFF, and changes only the check at the start of an upload', () => {
  expect(up).toMatch(/insert into app\.feature_flags \(key, enabled, note\) values\s+\('uploads', false,/);
  expect(up).not.toMatch(/\b(alter|drop|truncate|delete)\b|update app\.feature_flags/);
  expect(intent(up).replace('  perform app.require_uploads_available();\n', '')).toBe(intent(earlier));
  expect([...up.matchAll(/\bgrant ([^;]+);/g)].map((m) => m[1])).toEqual([
    'execute on function public.uploads_switched_on() to service_role',
  ]);
});

it('the rollback restores the earlier function word for word', () => {
  expect(intent(down)).toBe(intent(earlier));
});
