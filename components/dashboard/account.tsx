import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { selectedOrganisation } from '@/lib/pif/context';
import { signOut } from '@/app/(auth)/actions';
import { BuildingIcon, ChevronDownIcon } from '@/components/ui/icons';
import { initialsOf } from './initials';

/**
 * Top bar (references R4.1, R5): the explicitly selected organisation as a pill, the user's initials
 * and sign-out. Sign-out stays a visible button (not hidden in a menu). Reads the
 * session: always rendered inside a Suspense boundary. The profile is the user's own row (RLS).
 */
export async function AccountBadge() {
  const user = await requireUser();
  const [{ selected, memberships }, profile] = await Promise.all([
    selectedOrganisation(),
    (await userClient()).from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
  ]);
  const name = (profile.data?.full_name as string | null | undefined) ?? null;
  const orgName = selected?.organisationName ?? (memberships.length > 1 ? 'No organisation selected' : '');
  const pill = (
    <>
      <BuildingIcon className="h-4 w-4 shrink-0 text-plum-700" />
      <span data-testid="organisation-name" className="truncate font-medium text-plum-900">
        {orgName}
      </span>
    </>
  );
  const pillClass =
    'flex min-w-0 max-w-[11rem] items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 sm:max-w-xs';
  return (
    <div className="flex items-center justify-end gap-2 text-sm sm:gap-3">
      {/* The organisation pill opens the existing "Choose organisation" page when there is a choice. */}
      {memberships.length > 1 ? (
        <Link
          data-testid="switch-organisation"
          href="/dashboard/organisation"
          className={`${pillClass} hover:border-lavender hover:bg-plum-50`}
          title="Switch organisation"
        >
          {pill}
          <ChevronDownIcon className="h-4 w-4 shrink-0 text-muted" />
          <span className="sr-only">Switch organisation</span>
        </Link>
      ) : (
        orgName && <div className={pillClass}>{pill}</div>
      )}
      <Link
        href="/dashboard/settings/account"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-lavender text-xs font-semibold text-plum-900 hover:bg-plum-100"
        title={user.email ? `Account settings (${user.email})` : 'Account settings'}
      >
        <span aria-hidden="true">{initialsOf(name, user.email)}</span>
        <span className="sr-only">Account settings</span>
      </Link>
      <form action={signOut}>
        <button
          type="submit"
          className="rounded-md px-2 py-1.5 text-plum-800 underline-offset-2 hover:bg-plum-50 hover:underline"
        >
          Sign out
        </button>
      </form>
    </div>
  );
}
