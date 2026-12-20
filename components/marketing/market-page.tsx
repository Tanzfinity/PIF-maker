import Link from 'next/link';
import { PageIntro, ReviewNote } from './site';

/**
 * Shared body of the UK and EU information pages. Every statement repeats what the project already
 * documents (CLAUDE.md §6, docs/compliance/market-specific-data.md); nothing here is legal advice,
 * and the page says that the content awaits professional review.
 */
export function MarketPage({
  eyebrow,
  title,
  lead,
  law,
  notification,
}: {
  eyebrow: string;
  title: string;
  lead: string;
  law: string;
  notification: string;
}) {
  const contents = [
    'A description of the cosmetic product',
    'The Cosmetic Product Safety Report (CPSR), Part A (safety information) and Part B (safety assessment)',
    'The method of manufacture and a statement of compliance with good manufacturing practice (GMP)',
    'Proof of the effects claimed for the product',
    'Information on any animal testing',
  ];
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-16">
      <PageIntro eyebrow={eyebrow} title={title} lead={lead} />
      <ReviewNote>
        This page is general information prepared for the preview. It awaits review by a qualified regulatory
        professional and is not legal advice. PIF Studio does not make any product compliant and does not decide whether
        a product is safe or meets the law.
      </ReviewNote>
      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">The legal basis</h2>
        <p className="text-muted">{law}</p>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">What a PIF contains</h2>
        <p className="text-muted">
          PIF Studio helps you organise the parts a Product Information File brings together:
        </p>
        <ul className="ml-5 list-disc space-y-1 text-ink">
          {contents.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">The CPSR</h2>
        <p className="text-muted">
          The safety assessment must be completed and signed by a suitably qualified safety assessor. PIF Studio never
          writes or alters a CPSR: you upload the report you received, and it is kept exactly as uploaded.
        </p>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">Keeping the PIF</h2>
        <p className="text-muted">
          The Responsible Person keeps the PIF readily accessible at the Responsible Person’s address. A PIF is kept for
          ten years after the last batch of the product is placed on the market.
        </p>
        <p className="text-muted">{notification}</p>
      </section>
      <p className="text-sm">
        <Link href="/how-it-works" className="text-plum-700 underline underline-offset-4">
          How PIF Studio organises this, step by step
        </Link>
      </p>
    </div>
  );
}
