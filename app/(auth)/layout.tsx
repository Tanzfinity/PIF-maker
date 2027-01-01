import Link from 'next/link';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { Logo } from '@/components/ui/logo';
import { getT } from '@/lib/i18n/server';

/**
 * Sign-in, registration and password pages: the approved compact logo and the language choice on
 * top, then one plain column with the page. The same layout on every screen size.
 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getT();
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8 lg:px-11">
        <Link href="/" className="shrink-0 rounded-sm">
          <Logo variant="compact" className="h-10 w-auto" priority />
        </Link>
        <LanguageSwitcher compact />
      </header>
      <main id="main-content" className="flex flex-1 flex-col items-center px-5 pt-10 pb-16 sm:pt-[12vh]">
        <div className="flex w-full max-w-[26rem] flex-col gap-6">{children}</div>
        <p className="mt-10 w-full max-w-[26rem] border-t border-line pt-6 text-sm text-muted">
          {t(
            'PIF Studio organises your documents. It does not replace your Responsible Person or a qualified safety assessor.',
          )}
        </p>
      </main>
    </div>
  );
}
