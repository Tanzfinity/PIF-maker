/**
 * The organisation the signed-in user is working in. Each account has one organisation for now
 * (the invitation UI comes later), so this is the first membership. Every action checks the role
 * again through requireOrgRole and every database function checks it once more.
 */
import 'server-only';
import { getMemberships, hasRole, requireOrgRole, requireUser, type Role } from '@/lib/auth/session';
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
