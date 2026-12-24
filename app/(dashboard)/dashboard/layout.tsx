import { Suspense } from 'react';
import { AccountBadge } from '@/components/dashboard/account';
import { DashboardShell } from '@/components/dashboard/shell';
import { UnsavedChangesNotice } from '@/components/pif/unsaved-changes';
import { STEPS } from '@/lib/pif/steps';
import { PrototypeNotice } from '@/components/ui/prototype-image';

export default function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  return (
    <DashboardShell
      topBar={
        <Suspense fallback={<span className="text-sm text-muted">Loading account…</span>}>
          <AccountBadge />
        </Suspense>
      }
    >
      {/* Visible label for the prototype reference imagery; nothing renders unless the flag is "1". */}
      <PrototypeNotice />
      {/* WP1: text of a wizard step that was left before it was saved. */}
      <UnsavedChangesNotice titles={Object.fromEntries(STEPS.map((s) => [s.step, s.title]))} />
      {/* Pages read the session and organisation data at request time. */}
      <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>{children}</Suspense>
    </DashboardShell>
  );
}
