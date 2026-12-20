import Link from 'next/link';
import { BotanicalSprig } from '@/components/ui/botanical';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1">
      <aside className="relative hidden w-[26rem] shrink-0 flex-col justify-between overflow-hidden bg-plum-700 p-10 text-white lg:flex">
        <Link href="/" className="font-serif text-3xl tracking-tight focus-visible:outline-lavender">
          PIF Studio
        </Link>
        <p className="relative z-10 max-w-xs font-serif text-2xl leading-snug text-white">
          Product Information File documentation, organised.
        </p>
        <div className="pointer-events-none absolute -right-6 bottom-24 opacity-60">
          <BotanicalSprig onDark className="h-64 w-52" />
        </div>
        <p className="relative z-10 text-xs text-white/80">
          PIF Studio organises your documents. It does not replace your Responsible Person or a qualified safety
          assessor.
        </p>
      </aside>
      <main id="main-content" className="flex flex-1 items-center justify-center px-6 py-16">
        <div className="flex w-full max-w-sm flex-col gap-6">
          <Link href="/" className="font-serif text-2xl text-plum-900 lg:hidden">
            PIF Studio
          </Link>
          {children}
        </div>
      </main>
    </div>
  );
}
