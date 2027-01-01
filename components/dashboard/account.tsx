import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { selectedOrganisation } from '@/lib/pif/context';
import { signOut } from '@/app/(auth)/actions';
import { AutosaveIdentity, SignOutForm } from '@/components/pif/unsaved-changes';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { ChevronDownIcon } from '@/components/ui/icons';

/**
 * The account block at the foot of the sidebar: the explicitly selected organisation, the signed-in
 * person, language and sign-out. Reads the session: always rendered inside a Suspense boundary. The
 * profile is the user's own row (RLS).
 */
export async function AccountBlock() {
  const user = await requireUser();
  const [{ selected, memberships }, profile, t] = await Promise.all([
    selectedOrganisation(),
    (await userClient()).from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    getT(),
  ]);
  const person = (profile.data?.full_name as string | null | undefined)?.trim() || user.email || t('Your account');
  const canSwitch = memberships.length > 1;
  const orgName = selected?.organisationName ?? (canSwitch ? t('No organisation selected') : '');
  const organisation = (
    <span data-testid="organisation-name" className="min-w-0 font-semibold break-words text-plum-900">
      {orgName}
    </span>
  );
  const rowClass = 'rounded-md py-1';
  return (
    <div className="flex flex-col text-sm">
      {/* With a choice, the name opens the "Choose organisation" page. */}
      {canSwitch ? (
        <Link
          data-testid="switch-organisation"
          href="/dashboard/organisation"
          aria-label={t('{name}, switch organisation', { name: orgName })}
          title={t('Switch organisation')}
          className={`${rowClass} flex items-center justify-between gap-2 hover:underline`}
        >
          {organisation}
          <ChevronDownIcon className="h-4 w-4 shrink-0 text-muted" />
        </Link>
      ) : (
        orgName && <p className={`${rowClass} flex`}>{organisation}</p>
      )}
      <Link
        href="/dashboard/settings/account"
        aria-label={t('{name}, account settings', { name: person })}
        title={t('Account settings')}
        className={`${rowClass} break-words text-muted hover:text-plum-900 hover:underline`}
      >
        {person}
      </Link>
      <div className="mt-2 -ml-2 flex flex-col items-start gap-1">
        <LanguageSwitcher compact />
        <SignOutForm action={signOut} />
      </div>
      <AutosaveIdentity userId={user.id} organisationId={selected?.organisationId ?? null} />
    </div>
  );
}
