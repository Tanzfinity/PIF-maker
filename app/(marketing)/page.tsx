import Link from 'next/link';
import { buttonClass } from '@/components/ui/form';
import { BotanicalSprig } from '@/components/ui/botanical';
import { CheckIcon, DocumentIcon, BoxIcon, CoinsIcon } from '@/components/ui/icons';

const POINTS = [
  {
    icon: <BoxIcon />,
    title: 'Products and formulations',
    text: 'Keep product details, ingredients with INCI names and concentrations, and formula versions in one place.',
  },
  {
    icon: <DocumentIcon />,
    title: 'A guided seven-step PIF',
    text: 'Work through product, business, formulation, manufacturing, safety documentation and claims, with save and resume.',
  },
  {
    icon: <CheckIcon />,
    title: 'Clear completeness checks',
    text: 'See which required documents are missing. Your professional CPSR is uploaded and kept exactly as you supplied it.',
  },
  {
    icon: <CoinsIcon />,
    title: 'Pay only for final PDFs',
    text: 'Drafts, edits, uploads, checks, previews and downloads are free. Generating the final PDF of a new major version uses one credit.',
  },
];

export default function Home() {
  return (
    <>
      <section className="border-b border-line">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-6 py-16 sm:py-24 lg:grid-cols-[1.4fr_1fr]">
          <div className="flex flex-col gap-6">
            <p className="text-xs font-medium tracking-[0.14em] text-plum-700 uppercase">
              Great Britain · Northern Ireland · European Union
            </p>
            <h1 className="text-4xl leading-[1.1] sm:text-6xl">Product Information File documentation, organised.</h1>
            <p className="max-w-xl text-lg text-muted">
              Prepare and store cosmetic PIF documentation for Great Britain, Northern Ireland and the European Union.
              PIF Studio organises your documents; it does not replace your Responsible Person or a qualified safety
              assessor.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href="/register" className={buttonClass('primary', 'px-5 py-2.5')}>
                Create a free account
              </Link>
              <Link href="/sign-in" className={buttonClass('secondary', 'px-5 py-2.5')}>
                Sign in
              </Link>
            </div>
          </div>
          <div className="hidden justify-center lg:flex">
            <div className="relative flex h-80 w-72 items-end justify-center overflow-hidden rounded-t-full border border-line bg-plum-50">
              <BotanicalSprig className="h-72 w-60" />
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <h2 className="mb-8 text-3xl">What PIF Studio helps with</h2>
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {POINTS.map((p) => (
            <li key={p.title} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
              <span className="text-plum-700">{p.icon}</span>
              <h3 className="font-medium text-plum-900">{p.title}</h3>
              <p className="text-sm text-muted">{p.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Link href="/how-it-works" className="text-plum-700 underline underline-offset-4">
            How it works
          </Link>
          <Link href="/pricing" className="text-plum-700 underline underline-offset-4">
            See pricing
          </Link>
        </p>
      </section>
    </>
  );
}
