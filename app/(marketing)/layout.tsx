import type { Metadata } from 'next';
import { DraftBanner, SiteFooter, SiteHeader } from '@/components/marketing/site';

/**
 * The public site is a preview (owner decision Q2, Batch 2A): no marketing route is indexed while
 * the draft banner is shown. Pages that set their own `robots` (the legal placeholders) keep
 * theirs. Routes outside this group (sign-in, registration, dashboard) are not affected.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <DraftBanner />
      <SiteHeader />
      <main id="main-content" className="flex-1">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
