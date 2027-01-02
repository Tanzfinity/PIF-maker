import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { selectedOrganisation } from '@/lib/pif/context';
import { signOut } from '@/app/(auth)/actions';
import { AutosaveIdentity, SignOutForm } from '@/components/pif/unsaved-changes';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { ChevronRightIcon, ChevronsIcon } from '@/components/ui/icons';
import { ROLE_LABEL } from './roles';

/** The first letters of a name, in place of a picture. */
const initials = (name: string) =>
  name
    .split(/[\s@.&-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0].toUpperCase())
    .join('');

const Initials = ({ name, className }: { name: string; className: string }) => (
  <span
    aria-hidden="true"
    className={`flex h-9 w-9 shrink-0 items-center justify-center text-[0.8125rem] font-semibold ${className}`}
  >
    {initials(name)}
  </span>
);

/**
 * The organisation at the top of the sidebar, with the person's role in it. With a choice, it opens the
 * "Choose organisation" page. Reads the session: always rendered inside a Suspense boundary.
 */
export async function OrganisationBlock() {
  const [{ selected, memberships }, t] = await Promise.all([selectedOrganisation(), getT()]);
  const canSwitch = memberships.length > 1;
  const name = selected?.organisationName ?? (canSwitch ? t('No organisation selected') : '');
  if (!name) return null;
  const box = 'flex items-center gap-2.5 rounded-lg border border-night-line bg-night-raised p-2.5';
  const content = (
    <>
      <Initials name={name} className="rounded-md bg-lavender-100 text-plum-800" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span data-testid="organisation-name" className="text-sm leading-snug font-medium break-words text-white">
          {name}
        </span>
        {selected && <span className="text-xs text-night-muted">{t(ROLE_LABEL[selected.role])}</span>}
      </span>
    </>
  );
  return canSwitch ? (
    <Link
      data-testid="switch-organisation"
      href="/dashboard/organisation"
      aria-label={t('{name}, switch organisation', { name })}
      title={t('Switch organisation')}
      className={`${box} hover:border-night-muted`}
    >
      {content}
      <ChevronsIcon className="h-4.5 w-4.5 shrink-0 text-night-muted" />
    </Link>
  ) : (
    <div className={box}>{content}</div>
  );
}

/**
 * The foot of the sidebar: the signed-in person, language and sign-out. Reads the session: always
 * rendered inside a Suspense boundary. The profile is the user's own row (RLS).
 */
export async function AccountBlock() {
  const user = await requireUser();
  const [{ selected }, profile, t] = await Promise.all([
    selectedOrganisation(),
    (await userClient()).from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    getT(),
  ]);
  const person = (profile.data?.full_name as string | null | undefined)?.trim() || user.email || t('Your account');
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <Link
        href="/dashboard/settings/account"
        aria-label={t('{name}, account settings', { name: person })}
        title={t('Account settings')}
        className="flex items-center gap-2.5 rounded-lg px-1.5 py-2 hover:bg-night-raised"
      >
        <Initials name={person} className="rounded-full bg-plum-700 text-white" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium break-words text-white">{person}</span>
          <span className="text-xs text-night-muted">{t('Account settings')}</span>
        </span>
        <ChevronRightIcon className="h-4.5 w-4.5 shrink-0 text-night-muted" />
      </Link>
      <LanguageSwitcher look="sidebar" />
      <SignOutForm action={signOut} />
      <AutosaveIdentity userId={user.id} organisationId={selected?.organisationId ?? null} />
    </div>
  );
}
