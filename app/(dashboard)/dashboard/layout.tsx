import { Suspense } from 'react';
import { AccountBadge } from '@/components/dashboard/account';
import { DashboardShell } from '@/components/dashboard/shell';

export default function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  return (
    <DashboardShell
      topBar={
        <Suspense fallback={<span className="text-sm text-muted">Loading account…</span>}>
          <AccountBadge />
        </Suspense>
      }
    >
      {/* Pages read the session and organisation data at request time. */}
      <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>{children}</Suspense>
    </DashboardShell>
  );
}
