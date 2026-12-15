/**
 * Data access layer for identity and authorisation. Every server action and route handler
 * calls one of these before touching data. Identity comes from Supabase Auth (verified on the
 * server with getUser), never from client input.
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';

export type Role = 'viewer' | 'editor' | 'admin' | 'owner';
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

export type CurrentUser = { id: string; email: string | null };

export async function getUser(): Promise<CurrentUser | null> {
  const db = await userClient();
  const { data, error } = await db.auth.getUser();
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

export async function requireUser(): Promise<CurrentUser> {
  const user = await getUser();
  if (!user) redirect('/sign-in');
  return user;
}

export type Membership = { organisationId: string; organisationName: string; role: Role };

/** Memberships visible to the user through RLS. */
export async function getMemberships(): Promise<Membership[]> {
  await requireUser();
  const db = await userClient();
  const { data, error } = await db
    .from('organisation_members')
    .select('organisation_id, role, organisations(name)')
    .order('created_at');
  if (error) throw new Error('Could not load memberships');
  return (data ?? []).map((m) => ({
    organisationId: m.organisation_id as string,
    role: m.role as Role,
    organisationName: (m.organisations as unknown as { name: string } | null)?.name ?? '',
  }));
}

export function hasRole(actual: Role, required: Role): boolean {
  return RANK[actual] >= RANK[required];
}

/** Ensures the current user has at least `role` in the organisation. Throws FORBIDDEN otherwise. */
export async function requireOrgRole(organisationId: string, role: Role) {
  const user = await requireUser();
  const membership = (await getMemberships()).find((m) => m.organisationId === organisationId);
  if (!membership || !hasRole(membership.role, role)) throw new Error('FORBIDDEN');
  return { user, membership };
}

export async function requirePlatformAdmin() {
  const user = await requireUser();
  const { data, error } = await serviceClient()
    .from('platform_admins')
    .select('user_id')
    .eq('user_id', user.id)
    .maybeSingle();
  if (error || !data) throw new Error('FORBIDDEN');
  return user;
}
