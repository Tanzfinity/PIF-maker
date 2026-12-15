import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { selectedOrganisation } from '@/lib/pif/context';
import { signOut } from '@/app/(auth)/actions';

/** Reads the session: always rendered inside a Suspense boundary. Shows the explicitly selected organisation. */
export async function AccountBadge() {
  const user = await requireUser();
  const { selected, memberships } = await selectedOrganisation();
  return (
    <div className="flex items-center gap-4 text-sm">
      <span data-testid="organisation-name" className="font-medium">
        {selected?.organisationName ?? (memberships.length > 1 ? 'No organisation selected' : '')}
      </span>
      {memberships.length > 1 && (
        <Link data-testid="switch-organisation" href="/dashboard/organisation" className="text-ink/70 underline">
          Switch organisation
        </Link>
      )}
      <span className="text-ink/60">{user.email}</span>
      <form action={signOut}>
        <button type="submit" className="rounded-md border border-ink/20 px-3 py-1 hover:bg-sage">
          Sign out
        </button>
      </form>
    </div>
  );
}
