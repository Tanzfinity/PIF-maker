import { requireUser, getMemberships } from '@/lib/auth/session';
import { signOut } from '@/app/(auth)/actions';

/** Reads the session: always rendered inside a Suspense boundary. */
export async function AccountBadge() {
  const user = await requireUser();
  const [org] = await getMemberships();
  return (
    <div className="flex items-center gap-4 text-sm">
      <span data-testid="organisation-name" className="font-medium">
        {org?.organisationName}
      </span>
      <span className="text-ink/60">{user.email}</span>
      <form action={signOut}>
        <button type="submit" className="rounded-md border border-ink/20 px-3 py-1 hover:bg-sage">
          Sign out
        </button>
      </form>
    </div>
  );
}
