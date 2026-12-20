import { PageIntro, ReviewNote } from './site';

/**
 * Legal page placeholder (decision D30: legal texts await a lawyer). No legal text is invented
 * here, and the pages are excluded from search indexing.
 */
export function LegalPlaceholder({ title }: { title: string }) {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-16">
      <PageIntro eyebrow="Draft — not published" title={title} />
      <ReviewNote>
        Draft — not published, awaiting legal review. The text of this page has not been written yet and will be
        provided after legal review. Nothing on this page forms part of any agreement.
      </ReviewNote>
    </div>
  );
}
