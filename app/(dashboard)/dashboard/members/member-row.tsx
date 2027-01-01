import { formatDate } from '@/components/dashboard/format';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Select } from '@/components/ui/form';
import type { Role } from '@/lib/auth/session';
import { getT } from '@/lib/i18n/server';
import { changeMemberRole, removeMember } from '../_actions/members';

export type Member = { id: string; user_id: string; role: Role; created_at: string };

/**
 * One person in the member list. Same rule as the RLS policies: admins manage non-owners, only
 * owners manage owners and make someone an administrator, and nobody changes their own membership here.
 */
export async function MemberRow({
  member: m,
  name,
  self,
  viewerRole,
  organisationName,
}: {
  member: Member;
  name: string | undefined;
  self: boolean;
  viewerRole: Role;
  organisationName: string;
}) {
  const t = await getT();
  const isOwner = viewerRole === 'owner';
  const isAdmin = isOwner || viewerRole === 'admin';
  const manageable = isAdmin && !self && (m.role !== 'owner' || isOwner);
  const roles: Role[] = isOwner
    ? ['viewer', 'editor', 'admin', 'owner']
    : m.role === 'admin'
      ? ['viewer', 'editor', 'admin'] // the role they have now, so that it can be shown
      : ['viewer', 'editor'];
  return (
    <li
      data-testid="member"
      className="grid gap-x-8 gap-y-3 border-b border-line py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 font-semibold break-words text-plum-900">{name || t('Member')}</span>
          {/* Otherwise the role is the value of the control beside the name. */}
          {!manageable && <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{t(ROLE_LABEL[m.role])}</Badge>}
        </p>
        <p className="text-muted">{t('Member since {date}', { date: formatDate(t.locale, m.created_at) })}</p>
      </div>
      {manageable ? (
        <div className="flex flex-col items-start gap-2">
          <ActionForm
            action={changeMemberRole}
            className="flex w-full flex-wrap items-center gap-x-3 gap-y-2"
            testId="change-role"
          >
            <input type="hidden" name="member_id" value={m.id} />
            {/* The key gives a changed role a new control: React does not update a select's defaultValue. */}
            <Select
              key={m.role}
              name="role"
              defaultValue={m.role}
              aria-label={name ? t('Role for {name}', { name }) : t('Role for this member')}
              className="min-w-0 flex-1 basis-32"
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {t(ROLE_LABEL[r])}
                </option>
              ))}
            </Select>
            <Button variant="secondary">{t('Change role')}</Button>
          </ActionForm>
          <details className="w-full">
            <summary className="w-fit cursor-pointer text-red-800 underline underline-offset-2">
              {t('Remove from organisation')}
            </summary>
            <ActionForm action={removeMember} className="mt-3 flex flex-col items-start gap-3" testId="remove-member">
              <input type="hidden" name="member_id" value={m.id} />
              <label className="flex items-start gap-2">
                <input type="checkbox" name="confirm" required className="mt-1 accent-plum-700" />
                <span>{t('Remove this person from {organisation}.', { organisation: organisationName })}</span>
              </label>
              <Button variant="danger">{t('Remove member')}</Button>
            </ActionForm>
          </details>
        </div>
      ) : (
        isAdmin && (
          <p className="self-center text-muted">{self ? t('This is you.') : t('Only an owner can change an owner.')}</p>
        )
      )}
      {self && !isAdmin && <p className="self-center text-muted">{t('This is you.')}</p>}
    </li>
  );
}
