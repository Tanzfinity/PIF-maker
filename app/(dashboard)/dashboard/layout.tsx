import { Suspense } from 'react';
import Link from 'next/link';
import { DashboardNav } from '@/components/dashboard/nav';
import { AccountBadge } from '@/components/dashboard/account';

export default function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-ink/10 bg-white px-6 py-3">
        <Link href="/dashboard" className="font-semibold">
          PIF Studio
        </Link>
        <Suspense fallback={<span className="text-sm text-ink/50">Loading account…</span>}>
          <AccountBadge />
        </Suspense>
      </header>
      <div className="flex flex-1">
        <aside className="w-60 border-r border-ink/10 p-4">
          <DashboardNav />
        </aside>
        <main className="flex-1 p-8">
          {/* Pages read the session and organisation data at request time. */}
          <Suspense fallback={<p className="text-sm text-ink/60">Loading…</p>}>{children}</Suspense>
        </main>
      </div>
    </div>
  );
}
