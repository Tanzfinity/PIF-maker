import { PlusIcon } from '@/components/ui/icons';
import type { Translate } from '@/lib/i18n/translate';
import { planOf, SCENTS_PER_PRODUCT } from '@/lib/plans/catalogue';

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
            'Your documents stay accessible after a subscription ends, and previously generated documents can be downloaded without charge. The customer terms will give the details before paid plans open.',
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
      title: t('Plans and products'),
      items: [
        {
          q: t('What counts as a product?'),
          a: t(
            'A product counts when you finish its first PIF or its first label. After that, its other document, new versions, later changes and downloads do not count again. Preparing and saving drafts never counts.',
          ),
        },
        {
          q: t('Does each scent count as a product?'),
          a: t(
            'No. One product includes all its scents, up to {count}. Each scent can have its own PIF and its own label. The scents must belong to the same product: a cream cannot be a scent of a soap.',
            { count: SCENTS_PER_PRODUCT },
          ),
        },
        {
          q: t('What is different between the plans?'),
          a: t(
            'Only the number of products. All plans have the same features. {maker} has {makerCount} products, {studio} has {studioCount} and {brand} has {brandCount}, all at one time. If you archive a product on one of these plans, its place is free again after 30 days.',
            {
              maker: planOf('maker').name,
              makerCount: planOf('maker').products,
              studio: planOf('studio').name,
              studioCount: planOf('studio').products,
              brand: planOf('brand').name,
              brandCount: planOf('brand').products,
            },
          ),
        },
        {
          q: t('What can I do with a free account?'),
          a: t(
            'You can use all features and finish {count} PIFs and {count} labels in total. Final PDF generation is not yet switched on.',
            { count: planOf('free').products },
          ),
        },
        {
          q: t('Can I pay for a whole year?'),
          a: t(
            'Yes, when payments open. A year costs the same as 10 months. Nobody can buy a plan yet: this is a test preview.',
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
        <details key={q} className="group border-b border-line last:border-b-0 first:[&>summary]:pt-0">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-4.5 text-[1.0625rem] font-medium text-plum-900 hover:text-plum-700 [&::-webkit-details-marker]:hidden">
            {q}
            <PlusIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted transition-transform group-open:rotate-45" />
          </summary>
          <p className="max-w-[70ch] pb-5 text-muted">{a}</p>
        </details>
      ))}
    </div>
  );
}
