import { PlusIcon } from '@/components/ui/icons';
import type { Translate } from '@/lib/i18n/translate';

export type Question = { q: string; a: string };

/** Answers repeat documented product rules only (CLAUDE.md §2 to §6, ADR 0003). */
export function questionGroups(t: Translate): { title: string; items: Question[] }[] {
  return [
    {
      title: t('About the documentation'),
      items: [
        {
          q: t('Does PIF Studio write my safety assessment?'),
          a: t(
            'No. The Cosmetic Product Safety Report (CPSR) must be completed and signed by a suitably qualified safety assessor. PIF Studio never writes or alters one. It is built to keep the CPSR you received exactly as you supply it.',
          ),
        },
        {
          q: t('If all ten items are present, does my product meet the law?'),
          a: t(
            'No. PIF Studio prepares and organises documentation. It checks that the required items are there, not whether they are correct. “All required documentation supplied” is not a determination about their content. PIF Studio does not replace your Responsible Person, a safety assessor or an authority, and it never issues a certificate.',
          ),
        },
        {
          q: t('Do I need every item before I start?'),
          a: t(
            'No. Start with the product name and add the rest in any order. Your list keeps showing what is missing.',
          ),
        },
        {
          q: t('Which markets are supported?'),
          a: t(
            'Great Britain, Northern Ireland and the European Union. Each has its own regulatory profile, and PIF Studio keeps one file for each product and market. The profiles are drafts awaiting professional review.',
          ),
        },
      ],
    },
    {
      title: t('Your documents and data'),
      items: [
        {
          q: t('Can I upload my documents now?'),
          a: t(
            'Not yet. Document upload and download are not open to customers. They will open only after the required security and operational checks are complete.',
          ),
        },
        {
          q: t('What happens to my documents if I cancel?'),
          a: t(
            'Your documents stay accessible after a subscription ends, and previously generated documents can be downloaded without charge. Purchased credits remain available. The customer terms will give the details before paid plans open.',
          ),
        },
        {
          q: t('Is my data sent to an AI service?'),
          a: t(
            'No. PIF Studio has no AI features at present. Your documents and formulation information are not sent to any AI service.',
          ),
        },
      ],
    },
    {
      title: t('Credits and plans'),
      items: [
        {
          q: t('What uses a credit?'),
          a: t(
            'Only generating the final PDF of a new major version of a PIF. Drafts, saving incomplete records, editing, uploads, completeness checks, draft previews, downloads and corrections of mistakes are free. Final PDF generation is not yet switched on.',
          ),
        },
        {
          q: t('Can I use PIF Studio without a subscription?'),
          a: t(
            'Yes. A free account can create product drafts and come back to saved work. When credit packs open, a free account can buy them to generate PIFs without subscribing.',
          ),
        },
      ],
    },
  ];
}

/** Questions as native disclosures, so they work without JavaScript. */
export function QuestionList({ items }: { items: Question[] }) {
  return (
    <div>
      {items.map(({ q, a }) => (
        <details key={q} className="group border-b border-line first:[&>summary]:pt-0">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-4 text-base font-semibold text-plum-900 hover:text-plum-700 [&::-webkit-details-marker]:hidden">
            {q}
            <PlusIcon className="mt-0.5 h-5 w-5 shrink-0 text-plum-700 group-open:rotate-45" />
          </summary>
          <p className="max-w-[70ch] pb-5 text-muted">{a}</p>
        </details>
      ))}
    </div>
  );
}
