import type { Metadata } from 'next';
import { PageIntro } from '@/components/marketing/site';

export const metadata: Metadata = { title: 'Features' };

// CLAUDE.md §2 and §5. Availability notes are deliberate: some capabilities are built but switched off.
const FEATURES: { title: string; text: string; note?: string }[] = [
  {
    title: 'Product records and formulations',
    text: 'Products, ingredients with INCI names, concentrations and functions, and versioned formulations.',
  },
  {
    title: 'Seven-step PIF wizard',
    text: 'Guided sections with autosave, save and resume, progress indicators and validation messages.',
  },
  {
    title: 'Secure document storage',
    text: 'Supplier documents and evidence in private storage. Originals, including your CPSR, are kept byte for byte with a SHA-256 checksum.',
  },
  {
    title: 'Completeness checks',
    text: 'Missing required documents are listed clearly, with separate statuses for draft, incomplete and documentation supplied.',
  },
  {
    title: 'Draft preview and PDF generation',
    text: 'Preview your PIF as a draft at any time. Generate the final PDF when your documentation is ready.',
    note: 'Final PDF generation is not yet switched on.',
  },
  {
    title: 'Versions and downloads',
    text: 'Earlier versions are never overwritten. Download previously generated documents at no extra charge.',
  },
  {
    title: 'AI-assisted preparation',
    text: 'Help extracting and organising information from your documents, always shown for your confirmation and never used to decide safety or legal questions.',
    note: 'Not yet switched on. It only runs with your organisation’s consent.',
  },
  {
    title: 'Teams',
    text: 'Owner, admin, editor and viewer roles for the people who work on your documentation.',
  },
];

export default function FeaturesPage() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-12 px-6 py-16 sm:py-20">
      <PageIntro
        eyebrow="Features"
        title="Everything for your PIF documentation, in one place"
        lead="PIF Studio prepares and organises documentation. It does not replace a Responsible Person, a safety assessor or an authority."
      />
      <ul className="grid gap-4 sm:grid-cols-2">
        {FEATURES.map((f) => (
          <li key={f.title} className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-6 sm:p-7">
            <h2 className="text-xl">{f.title}</h2>
            <p className="text-sm text-muted">{f.text}</p>
            {f.note && <p className="text-xs font-medium text-plum-800">{f.note}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
