/**
 * Data access layer for identity and authorisation. Every server action and route handler
 * calls one of these before touching data. Identity comes from Supabase Auth (verified on the
 * server with getUser), never from client input.
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { platformAdminDecision } from '@/lib/auth/admin';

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

/**
 * The signed-in user's OWN memberships. RLS also shows members the other members of their
 * organisations, so the query must filter by user id: without it, a member of a shared
 * organisation would receive a colleague's row (and role) as well (Milestone 6 Stage 1, SEC-H1b).
 */
export async function getMemberships(): Promise<Membership[]> {
  const user = await requireUser();
  const db = await userClient();
  const { data, error } = await db
    .from('organisation_members')
    .select('organisation_id, role, organisations(name)')
    .eq('user_id', user.id)
    .order('created_at')
    .order('organisation_id');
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

/**
 * Platform administrators: listed in platform_admins and signed in with a second factor in this
 * session (aal2). Anything else is refused (lib/auth/admin.ts).
 */
export async function requirePlatformAdmin() {
  const user = await requireUser();
  const decision = await platformAdminDecision(await userClient(), serviceClient());
  if (!decision.allowed || decision.userId !== user.id) {
    throw new Error(decision.allowed ? 'FORBIDDEN' : decision.reason === 'mfa_required' ? 'MFA_REQUIRED' : 'FORBIDDEN');
  }
  return user;
}
