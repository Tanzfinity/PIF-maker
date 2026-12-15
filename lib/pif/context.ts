/**
 * The organisation the signed-in user is working in. Each account has one organisation for now
 * (the invitation UI comes later), so this is the first membership. Every action checks the role
 * again through requireOrgRole and every database function checks it once more.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { getMemberships, hasRole, requireOrgRole, requireUser, type Membership, type Role } from '@/lib/auth/session';
import { DocumentError } from '@/lib/documents/errors';

export async function currentOrg() {
  const user = await requireUser();
  const [membership] = await getMemberships();
  if (!membership) throw new DocumentError('FORBIDDEN');
  return { user, org: membership, canEdit: hasRole(membership.role, 'editor') };
}

/** For server actions: the current organisation, if the user holds at least `role` in it. */
export async function actingAs(role: Role) {
  const { org } = await currentOrg();
  const { user, membership } = await requireOrgRole(org.organisationId, role);
  return { user, org: membership, organisationId: membership.organisationId };
}

// ---------------------------------------------------------------------------
// Explicit organisation selection for AI operations (D23, docs/reviews/milestone-3-decision-assessment.md §2)
// ---------------------------------------------------------------------------
export const ORG_COOKIE = 'pif_org';

/**
 * The organisation AI operations act for. With one membership it is that organisation. With
 * several, only an explicit, still-valid selection counts: never the first membership.
 */
export async function selectedOrganisation(): Promise<{ selected: Membership | null; memberships: Membership[] }> {
  const memberships = await getMemberships();
  if (memberships.length === 1) return { selected: memberships[0], memberships };
  const chosen = (await cookies()).get(ORG_COOKIE)?.value;
  return { selected: memberships.find((m) => m.organisationId === chosen) ?? null, memberships };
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
