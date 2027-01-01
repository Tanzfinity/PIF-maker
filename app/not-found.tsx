import type { Metadata } from 'next';
import Link from 'next/link';
import { buttonClass } from '@/components/ui/form';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 px-6 py-24">
      <p className="font-semibold tracking-tight text-xl text-plum-700">PIF Studio</p>
      <h1 className="text-3xl sm:text-4xl">Page not found</h1>
      <p className="text-muted">
        We could not find this page. The link may be out of date, or the item may belong to another organisation.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/dashboard" className={buttonClass('primary')}>
          Go to the dashboard
        </Link>
        <Link href="/" className={buttonClass('secondary')}>
          Home page
        </Link>
      </div>
    </main>
  );
}
