import Link from 'next/link';
import { Logo } from '@/components/ui/logo';

/**
 * Sign-in, registration and password pages: "Centred Luxury" (owner decision, Option A). One
 * centred column on warm canvas: the approved compact logo, then a single white card holding the
 * page. The same layout on every screen size. Presentation only: the forms and actions are unchanged.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="main-content"
      className="flex min-h-full flex-1 flex-col items-center justify-center bg-canvas px-4 py-10 sm:px-6 sm:py-16"
    >
      <div className="flex w-full max-w-[460px] flex-col items-center gap-8">
        <Link href="/" className="rounded-sm focus-visible:outline-plum-600">
          <Logo variant="compact" className="h-11 w-auto sm:h-12" priority />
        </Link>
        <div className="flex w-full flex-col gap-6 rounded-2xl border border-line bg-surface px-6 py-8 shadow-[0_1px_2px_rgb(89_58_89/0.04),0_16px_40px_-20px_rgb(89_58_89/0.18)] sm:px-10 sm:py-10">
          {children}
        </div>
        <p className="max-w-sm text-center text-xs leading-relaxed text-muted">
          PIF Studio organises your documents. It does not replace your Responsible Person or a qualified safety
          assessor.
        </p>
      </div>
    </main>
  );
}
