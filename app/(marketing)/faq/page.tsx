import type { Metadata } from 'next';
import { PageIntro } from '@/components/marketing/site';

export const metadata: Metadata = { title: 'FAQ' };

// Answers repeat documented product rules only (CLAUDE.md §2–§6, ADR 0003).
const FAQ: [string, string][] = [
  [
    'Does PIF Studio write my safety assessment?',
    'No. The Cosmetic Product Safety Report must be completed and signed by a suitably qualified safety assessor. You upload the CPSR you received; PIF Studio stores it exactly as uploaded and never alters it.',
  ],
  [
    'Does a PIF from PIF Studio mean my product meets the law?',
    'No. PIF Studio prepares and organises documentation. It does not replace your Responsible Person, a safety assessor or an authority, and it never issues a certificate. “All required documentation supplied” means the required items are present; it is not a determination about their content.',
  ],
  [
    'What uses a credit?',
    'Only generating the final PDF of a new major version of a PIF. Drafts, saving incomplete records, editing, uploads, completeness checks, draft previews, downloads and corrections of mistakes are free. Final PDF generation is not yet switched on.',
  ],
  [
    'Can I use PIF Studio without a subscription?',
    'Yes. A free account can create product records and drafts, upload and store documents, run completeness checks and download what you have saved. Free accounts do not receive monthly credits. Subscriptions and credit packs cannot be bought yet, and final PDF generation is not yet switched on.',
  ],
  [
    'What happens to my documents if I cancel?',
    'Subscriptions cannot be bought yet. Once they can, your documents stay accessible after a subscription ends, previously generated documents can be downloaded without charge, and purchased credits remain available.',
  ],
  [
    'Which markets are supported?',
    'Great Britain, Northern Ireland and the European Union, each with its own regulatory profile. The profiles are drafts awaiting professional review.',
  ],
  [
    'Is my data sent to an AI service?',
    'Not today: the assistant is not switched on for real documents. When it is, it will only process documents for organisations that have given consent, and you can exclude individual documents.',
  ],
];

export default function FaqPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-16">
      <PageIntro eyebrow="FAQ" title="Frequently asked questions" />
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
        {FAQ.map(([q, a]) => (
          <details key={q} className="group px-6 py-4">
            <summary className="cursor-pointer list-none font-medium text-plum-900 [&::-webkit-details-marker]:hidden">
              <span
                className="mr-2 inline-block text-plum-700 transition-transform group-open:rotate-90"
                aria-hidden="true"
              >
                ›
              </span>
              {q}
            </summary>
            <p className="mt-3 text-sm text-muted">{a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}
