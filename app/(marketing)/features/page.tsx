import type { Metadata } from 'next';
import { MarketingPage, Section } from '@/components/marketing/site';
import { RowList } from '@/components/marketing/row-list';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Features') };
}

// CLAUDE.md §2 and §5. Availability notes are deliberate: some capabilities are built but switched off.
// prettier-ignore
const GROUPS: { title: string; features: { title: string; text: string; note?: string }[] }[] = [ /* i18n */
  {
    title: 'Prepare your PIF',
    features: [
      {
        title: 'Product records and formulations',
        text: 'Products, ingredients with INCI names, concentrations and functions, and versioned formulations.',
      },
      {
        title: 'Seven guided steps',
        text: 'Autosave, save and resume, progress indicators and validation messages.',
      },
      {
        title: 'Completeness checks',
        text: 'Missing required documents are listed clearly, with separate statuses for draft, incomplete and documentation supplied.',
      },
      {
        title: 'Labels for Great Britain',
        text: 'Make a product label from the same details and formula. A checklist shows what is still to do. It does not decide whether the label meets the law.',
      },
      {
        title: 'Scents',
        text: 'Each scent has its own formula, PIF and label. All scents of a product count as one product in your plan.',
      },
    ],
  },
  {
    title: 'Keep your documents',
    features: [
      {
        title: 'Secure document storage',
        text: 'Supplier documents and evidence in private storage. Originals, including your CPSR, are kept byte for byte with a SHA-256 checksum.',
        note: 'Document upload is not open to customers yet.',
      },
      {
        title: 'Draft preview and PDF generation',
        text: 'Preview your PIF as a draft at any time. Generate the final PDF when your documentation is ready.',
        note: 'Final PDF generation is not yet switched on.',
      },
      {
        title: 'Versions and downloads',
        text: 'Earlier versions are never overwritten. Previously generated documents can be downloaded at no extra charge.',
        note: 'This starts when final PDF generation is switched on.',
      },
    ],
  },
  {
    title: 'Work as a team',
    features: [
      {
        title: 'Four roles',
        text: 'Owner, admin, editor and viewer roles for the people who work on your documentation.',
      },
    ],
  },
];

export default async function FeaturesPage() {
  const t = await getT();
  return (
    <MarketingPage
      title={t('Everything for your PIF documentation, in one place')}
      lead={t(
        'PIF Studio prepares and organises documentation. It does not replace a Responsible Person, a safety assessor or an authority.',
      )}
    >
      {GROUPS.map((g) => (
        <Section key={g.title} title={t(g.title)}>
          <RowList
            items={g.features.map((f) => (
              <div key={f.title} className="grid gap-x-8 gap-y-1 md:grid-cols-[1fr_2fr]">
                <h3 className="text-base">{t(f.title)}</h3>
                <div>
                  <p className="max-w-[70ch]">{t(f.text)}</p>
                  {f.note && <p className="mt-1.5 text-sm font-medium text-amber-900">{t(f.note)}</p>}
                </div>
              </div>
            ))}
          />
        </Section>
      ))}
    </MarketingPage>
  );
}
