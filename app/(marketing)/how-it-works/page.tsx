import type { Metadata } from 'next';
import Link from 'next/link';
import { PageIntro } from '@/components/marketing/site';

export const metadata: Metadata = { title: 'How it works' };

// The seven wizard steps (CLAUDE.md §5; lib/pif/steps.ts).
const STEPS = [
  ['Product information', 'Name, category, intended purpose, product type and description.'],
  ['Business information', 'Manufacturer, brand, Responsible Person, address, country and market.'],
  ['Formulation', 'Ingredient names, INCI names, concentrations, functions, formula version and suppliers.'],
  ['Manufacturing', 'Method, location, GMP information and supporting evidence.'],
  [
    'Safety documentation',
    'Upload your professional CPSR and other evidence, such as stability, microbiological and packaging compatibility reports.',
  ],
  ['Claims and declarations', 'Your product claims and their evidence, animal testing information and declarations.'],
  [
    'Review and generate',
    'See what is still missing, review a draft preview, then generate the final PDF when you are ready.',
  ],
] as const;

export default function HowItWorksPage() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-12 px-6 py-16">
      <PageIntro
        eyebrow="How it works"
        title="Seven steps from product to PIF"
        lead="Start a PIF for a product and one market. Save at any point and come back later; your work is kept as a draft."
      />
      <ol className="grid gap-4 lg:grid-cols-2">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="flex gap-4 rounded-lg border border-line bg-surface p-6">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-lavender-100 font-semibold tracking-tight text-lg text-plum-800">
              {i + 1}
            </span>
            <div className="flex flex-col gap-1">
              <h2 className="text-xl">{title}</h2>
              <p className="text-sm text-muted">{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <section className="flex max-w-3xl flex-col gap-3">
        <h2 className="text-2xl">Your professional CPSR stays yours</h2>
        <p className="text-muted">
          The Cosmetic Product Safety Report must be completed and signed by a suitably qualified safety assessor. PIF
          Studio never writes a CPSR or a safety assessment. You upload the report you received, and it is stored and
          exported exactly as uploaded.
        </p>
        <p>
          <Link href="/register" className="text-plum-700 underline underline-offset-4">
            Register to start your first PIF
          </Link>
        </p>
      </section>
    </div>
  );
}
