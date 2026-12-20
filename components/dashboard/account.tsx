import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { selectedOrganisation } from '@/lib/pif/context';
import { signOut } from '@/app/(auth)/actions';
import { BuildingIcon } from '@/components/ui/icons';
import { initialsOf } from './initials';

/**
 * Top bar: the explicitly selected organisation, the user's initials and sign-out. Reads the
 * session: always rendered inside a Suspense boundary. The profile is the user's own row (RLS).
 */
export async function AccountBadge() {
  const user = await requireUser();
  const [{ selected, memberships }, profile] = await Promise.all([
    selectedOrganisation(),
    (await userClient()).from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
  ]);
  const name = (profile.data?.full_name as string | null | undefined) ?? null;
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <BuildingIcon className="hidden h-4 w-4 shrink-0 text-muted sm:block" />
        <span data-testid="organisation-name" className="truncate font-medium text-plum-900">
          {selected?.organisationName ?? (memberships.length > 1 ? 'No organisation selected' : '')}
        </span>
        {memberships.length > 1 && (
          <Link
            data-testid="switch-organisation"
            href="/dashboard/organisation"
            className="shrink-0 text-xs text-plum-700 underline underline-offset-2 hover:text-plum-900"
          >
            Switch organisation
          </Link>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span className="hidden text-muted md:inline">{user.email}</span>
        <Link
          href="/dashboard/settings/account"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-plum-100 text-xs font-semibold text-plum-800 hover:bg-lavender"
          title="Account settings"
        >
          <span aria-hidden="true">{initialsOf(name, user.email)}</span>
          <span className="sr-only">Account settings</span>
        </Link>
        <form action={signOut}>
          <button
            type="submit"
            className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-plum-900 hover:bg-plum-50"
          >
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
