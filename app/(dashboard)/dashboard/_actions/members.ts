'use server';
/**
 * Member management (Batch 2). Only existing back-end capabilities are used: the RLS policies
 * members_update and members_delete on organisation_members (migration 0500: admins manage
 * members; only owners may grant, change or remove the owner role; migration 3975: only owners may
 * make someone an administrator) and the deferred last-owner
 * trigger (migrations 0200 and 2200, SEC-L4). Every write goes through the RLS-scoped user client
 * for the explicitly selected organisation; the role is checked here and again by the policies.
 * Invitations are not created here: create_invitation and revoke_invitation are service-role
 * functions (see docs/design/visual-identity.md and the Batch 2 report).
 */
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { userClient } from '@/lib/database/server';
import { DocumentError, toDocumentError } from '@/lib/documents/errors';
import { getT } from '@/lib/i18n/server';
import { runAction } from '@/lib/pif/action';
import { actingAs } from '@/lib/pif/context';

const ROLES = ['viewer', 'editor', 'admin', 'owner'] as const;

/** Loads the target membership in the selected organisation and refuses changes to oneself. */
async function target(organisationId: string, actorId: string, memberId: unknown) {
  const id = z.uuid().safeParse(memberId);
  if (!id.success) throw new DocumentError('INVALID_INPUT');
  const db = await userClient();
  const { data, error } = await db
    .from('organisation_members')
    .select('id, user_id, role')
    .eq('id', id.data)
    .eq('organisation_id', organisationId)
    .maybeSingle();
  if (error) throw toDocumentError(error.message);
  if (!data) throw new DocumentError('NOT_FOUND');
  // Your own role and membership are not changed from this screen (no accidental self-lockout).
  if (data.user_id === actorId) throw new DocumentError('FORBIDDEN');
  return { db, member: data as { id: string; user_id: string; role: (typeof ROLES)[number] } };
}

export async function changeMemberRole(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user, org } = await actingAs('admin');
    const role = z.enum(ROLES).safeParse(form.get('role'));
    if (!role.success) throw new DocumentError('INVALID_INPUT');
    const { db, member } = await target(organisationId, user.id, form.get('member_id'));
    // Mirrors the policy so the customer gets a clear answer; the policy decides regardless.
    const ownerOnly =
      member.role === 'owner' || role.data === 'owner' || (role.data === 'admin' && member.role !== 'admin');
    if (ownerOnly && org.role !== 'owner') throw new DocumentError('FORBIDDEN');
    if (member.role === role.data) return (await getT())('No change: the member already has this role.');
    const { data, error } = await db
      .from('organisation_members')
      .update({ role: role.data })
      .eq('id', member.id)
      .eq('organisation_id', organisationId)
      .select('id');
    if (error) throw toDocumentError(error.message);
    if (!data?.length) throw new DocumentError('FORBIDDEN');
    return (await getT())('Role changed.');
  });
}

export async function removeMember(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { organisationId, user, org } = await actingAs('admin');
    if (form.get('confirm') !== 'on') throw new DocumentError('CONFIRMATION_REQUIRED');
    const { db, member } = await target(organisationId, user.id, form.get('member_id'));
    if (member.role === 'owner' && org.role !== 'owner') throw new DocumentError('FORBIDDEN');
    const { data, error } = await db
      .from('organisation_members')
      .delete()
      .eq('id', member.id)
      .eq('organisation_id', organisationId)
      .select('id');
    if (error) throw toDocumentError(error.message);
    if (!data?.length) throw new DocumentError('FORBIDDEN');
    return (await getT())('Member removed from the organisation.');
  });
}
