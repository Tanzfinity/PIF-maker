/**
 * Static checks of migration 20270101003970 (D79) and its rollback, and of the application code that
 * uses it. The database half is tests/integration/db/invitation-wrappers.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const NAME = '20270101003970_invitation_session_wrappers';
const code = (s: string) => s.replace(/--[^\n]*/g, '');
const M = code(readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8'));
const R = code(readFileSync(`supabase/rollback/${NAME}.down.sql`, 'utf8'));

describe('migration 3970 (static)', () => {
  it('creates only the helper and four functions, each with an empty search_path', () => {
    const created = [...M.matchAll(/create (?:or replace )?function ([\w.]+)\(/g)].map((m) => m[1]);
    expect(created).toEqual([
      'app.session_user_id',
      'public.invite_member',
      'public.withdraw_invitation',
      'public.join_organisation',
      'public.invitation_state',
    ]);
    expect(M.match(/security definer set search_path = ''/g)).toHaveLength(5);
    expect(M).not.toMatch(/\b(create|alter|drop) (table|policy|trigger)\b|create or replace/);
  });

  it('every wrapper takes the person acting from the session helper', () => {
    for (const body of M.matchAll(/create function public\.\w+\(([\s\S]*?)\) returns[\s\S]*?\$\$([\s\S]*?)\$\$/g)) {
      expect(body[1]).not.toMatch(/actor|user/);
      expect(body[2]).toMatch(/app\.session_user_id\(\)/);
    }
  });

  it('grants EXECUTE to authenticated only, after revoking from every API role and PUBLIC', () => {
    expect(M.match(/revoke all on function [^;]+ from public, anon, authenticated, service_role;/g)).toHaveLength(5);
    const grants = [...M.matchAll(/\bgrant [^;]+ to (\w+);/g)].map((m) => m[1]);
    expect(grants).toEqual(['authenticated', 'authenticated', 'authenticated', 'authenticated']);
  });

  it('the rollback is guarded and only drops what the migration created', () => {
    expect(R).toMatch(/current_setting\('pif\.allow_pre_3970_rollback', true\)/);
    expect(R.indexOf('M3970_ROLLBACK_REFUSED')).toBeLessThan(R.indexOf('drop function'));
    expect(R.match(/drop function/g)).toHaveLength(5);
    expect(R).not.toMatch(/\b(delete from|update |truncate|drop table)/);
  });
});

describe('the application uses the session, not the service role', () => {
  it.each([
    'app/(dashboard)/dashboard/_actions/invitations.ts',
    'app/(dashboard)/dashboard/invitations/accept/page.tsx',
    'app/(dashboard)/dashboard/members/invitations-section.tsx',
  ])('%s has no service client', (file) => {
    expect(readFileSync(file, 'utf8')).not.toMatch(/serviceClient|database\/service/);
  });
});
