import { Suspense } from 'react';
import { AccountBlock, OrganisationBlock } from '@/components/dashboard/account';
import { DashboardShell } from '@/components/dashboard/shell';
import { UnsavedChangesNotice } from '@/components/pif/unsaved-changes';
import { getT } from '@/lib/i18n/server';
import { STEPS } from '@/lib/pif/steps';

export default async function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  const t = await getT();
  return (
    <DashboardShell
      organisation={
        <Suspense fallback={<div className="h-14 rounded-lg bg-night-raised" />}>
          <OrganisationBlock />
        </Suspense>
      }
      account={
        <Suspense fallback={<p className="px-2 text-sm text-night-muted">{t('Loading account…')}</p>}>
          <AccountBlock />
        </Suspense>
      }
    >
      {/* WP1: text of a wizard step that was left before it was saved. */}
      <UnsavedChangesNotice titles={Object.fromEntries(STEPS.map((s) => [s.step, t(s.title)]))} />
      {/* Pages read the session and organisation data at request time. */}
      <Suspense fallback={<p className="pt-6 text-sm text-muted">{t('Loading…')}</p>}>{children}</Suspense>
    </DashboardShell>
  );
}
