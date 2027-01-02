import Link from 'next/link';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { Logo } from '@/components/ui/logo';
import { getT } from '@/lib/i18n/server';

/**
 * Sign-in, registration and password pages: the approved compact logo and the language choice on
 * top, then the page in one white card. The same layout on every screen size.
 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getT();
  return (
    <div className="flex min-h-full flex-1 flex-col bg-sand">
      <header className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8 lg:px-11">
        <Link href="/" className="shrink-0 rounded-sm">
          <Logo variant="compact" className="h-10 w-auto" priority />
        </Link>
        <LanguageSwitcher />
      </header>
      <main id="main-content" className="flex flex-1 flex-col items-center px-4 pt-6 pb-16 sm:pt-[9vh]">
        <div className="card flex w-full max-w-[29rem] flex-col gap-6 rounded-2xl p-6 shadow-float sm:p-9">
          {children}
        </div>
        <p className="mt-7 w-full max-w-[29rem] px-2 text-center text-sm text-muted">
          {t(
            'PIF Studio organises your documents. It does not replace your Responsible Person or a qualified safety assessor.',
          )}
        </p>
      </main>
    </div>
  );
}
