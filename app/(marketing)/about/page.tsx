import type { Metadata } from 'next';
import { PageIntro, ReviewNote } from '@/components/marketing/site';

export const metadata: Metadata = { title: 'About' };

export default function AboutPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-16">
      <PageIntro
        eyebrow="About"
        title="Documentation tools for independent cosmetics businesses"
        lead="PIF Studio is being built for independent brands, handmade producers, skincare businesses, manufacturers and private-label businesses that prepare Product Information Files for Great Britain, Northern Ireland and the European Union."
      />
      <p className="text-muted">
        The aim is simple, affordable software that keeps product records, formulations, supporting documents and PIF
        versions organised in one place, with clear sight of what is still missing.
      </p>
      <ReviewNote>Company details, team and contact information are to be confirmed before publication.</ReviewNote>
    </div>
  );
}
