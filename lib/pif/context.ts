/**
 * The organisation the signed-in user is working in (Milestone 6 Stage 1, SEC-H1, SEC-L9).
 * One selection rule for every page and action (lib/auth/selection.ts): the only membership, or
 * an explicit, still-valid selection; never an automatic first membership. Every action checks
 * the role again through requireOrgRole and every database function checks it once more.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getMemberships, hasRole, requireOrgRole, requireUser, type Membership, type Role } from '@/lib/auth/session';
import { ORG_COOKIE, ORG_COOKIE_MAX_AGE, resolveSelection } from '@/lib/auth/selection';
import { DocumentError } from '@/lib/documents/errors';

export { ORG_COOKIE };

/** The selected organisation (or null when the user must choose) and all memberships. */
export async function selectedOrganisation(): Promise<{ selected: Membership | null; memberships: Membership[] }> {
  const memberships = await getMemberships();
  const chosen = (await cookies()).get(ORG_COOKIE)?.value;
  return { selected: resolveSelection(memberships, chosen).selected, memberships };
}

/** For pages: the selected organisation. Without one, the user is sent to choose. */
export async function currentOrg() {
  const user = await requireUser();
  const { selected } = await selectedOrganisation();
  if (!selected) redirect('/dashboard/organisation');
  return { user, org: selected, canEdit: hasRole(selected.role, 'editor') };
}

/** For server actions: the selected organisation, if the user holds at least `role` in it. */
export async function actingAs(role: Role) {
  const { selected } = await selectedOrganisation();
  if (!selected) throw new DocumentError('ORGANISATION_SELECTION_REQUIRED');
  const { user, membership } = await requireOrgRole(selected.organisationId, role);
  return { user, org: membership, organisationId: membership.organisationId };
}

/**
 * Stores an explicit selection after checking the membership. Only callable from server actions
 * and route handlers (cookies are writable there).
 */
export async function setSelectedOrganisation(organisationId: string): Promise<Membership> {
  await requireUser();
  const m = (await getMemberships()).find((x) => x.organisationId === organisationId);
  if (!m) throw new DocumentError('FORBIDDEN');
  (await cookies()).set(ORG_COOKIE, organisationId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV !== 'development',
    path: '/',
    maxAge: ORG_COOKIE_MAX_AGE,
  });
  return m;
}

/**
 * Before a new membership is added (accepting an invitation), turns the current implicit
 * selection (a single membership) into an explicit one, so the user keeps working where they were.
 */
export async function pinCurrentSelection(): Promise<Membership | null> {
  const { selected } = await selectedOrganisation();
  if (selected) await setSelectedOrganisation(selected.organisationId);
  return selected;
}

/**
 * For AI server actions. `formOrganisationId` is the organisation the page was rendered for; the
 * action is refused if it is missing, if no organisation is explicitly selected, or if the
 * selection changed since (for example in another tab). The role is then checked again.
 */
export async function aiActor(formOrganisationId: string | null, role: Role) {
  const { selected } = await selectedOrganisation();
  if (!selected) throw new DocumentError('ORGANISATION_SELECTION_REQUIRED');
  if (!formOrganisationId || formOrganisationId !== selected.organisationId) {
    throw new DocumentError('ORGANISATION_MISMATCH');
  }
  const { user, membership } = await requireOrgRole(selected.organisationId, role);
  return { user, organisationId: membership.organisationId, membership };
}
