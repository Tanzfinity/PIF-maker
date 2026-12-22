import Link from 'next/link';
import { buttonClass } from '@/components/ui/form';
import { CheckIcon } from '@/components/ui/icons';
import { Photo, ProductFrame } from '@/components/marketing/media';
import { PlanCards, TestPriceNotice } from '@/components/marketing/pricing';
import { Eyebrow, Section, SectionHeading } from '@/components/marketing/sections';
import { PRODUCT_SCREENS } from '@/lib/marketing/media';

const PROBLEMS = [
  {
    title: 'Documents in too many places',
    text: 'Formulas in spreadsheets, supplier documents in e-mail, the CPSR in a folder somewhere else.',
  },
  {
    title: 'Hard to see what is missing',
    text: 'Without one view of the file, a missing stability report or GMP statement is easy to overlook.',
  },
  {
    title: 'Each market has its own detail',
    text: 'Great Britain, Northern Ireland and the European Union have separate requirements and references.',
  },
];

const STEPS = [
  { title: 'Add your product', text: 'Name, category, intended purpose and description.' },
  { title: 'Record the formulation', text: 'Ingredients with INCI names and concentrations, as versions.' },
  { title: 'Upload your evidence', text: 'Your professional CPSR, stability, microbiology and packaging documents.' },
  { title: 'Review completeness', text: 'See which required items are present and which are missing.' },
  { title: 'Keep it organised', text: 'Store, revisit and download your documentation in one place.' },
];

const CAPABILITIES = [
  {
    screen: PRODUCT_SCREENS.wizard,
    eyebrow: 'Guided',
    title: 'A seven-step PIF, saved as you go',
    text: 'Product, business, formulation, manufacturing, safety documentation, claims and review. Leave at any point and continue where you stopped.',
  },
  {
    screen: PRODUCT_SCREENS.formulation,
    eyebrow: 'Formulation',
    title: 'Ingredients kept exactly as entered',
    text: 'Record INCI names, concentrations and functions as formula versions. Earlier versions are never overwritten.',
  },
  {
    screen: PRODUCT_SCREENS.completeness,
    eyebrow: 'Completeness',
    title: 'See what is present and what is missing',
    text: 'The review step lists required, recommended and optional items. It checks presence only and is not a determination about content.',
  },
];

const AUDIENCES = [
  { title: 'Independent brands', text: 'Small skincare and cosmetics brands preparing their own files.' },
  { title: 'Handmade producers', text: 'Makers of soaps, balms and creams selling in small batches.' },
  { title: 'Manufacturers', text: 'Contract and in-house manufacturers organising several products.' },
  { title: 'Private-label businesses', text: 'Businesses placing products made by others on the market.' },
];

// A subset of the FAQ page; answers repeat documented product rules only.
const FAQ_PREVIEW: [string, string][] = [
  [
    'Does PIF Studio write my safety assessment?',
    'No. The Cosmetic Product Safety Report must be completed and signed by a suitably qualified safety assessor. You upload the CPSR you received; PIF Studio stores it exactly as uploaded and never alters it.',
  ],
  [
    'Does a PIF from PIF Studio mean my product meets the law?',
    'No. PIF Studio prepares and organises documentation. It does not replace your Responsible Person, a safety assessor or an authority, and it never issues a certificate.',
  ],
  [
    'What uses a credit?',
    'Only generating the final PDF of a new major version of a PIF. Drafts, editing, uploads, completeness checks, draft previews and downloads are free. Final PDF generation is not yet switched on.',
  ],
  [
    'Which markets are supported?',
    'Great Britain, Northern Ireland and the European Union, each with its own regulatory profile. The profiles are drafts awaiting professional review.',
  ],
];

export default function Home() {
  return (
    <>
      {/* 1. Hero */}
      <section aria-labelledby="hero-title" className="overflow-hidden border-b border-line">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-6 py-16 sm:py-20 lg:grid-cols-[1.15fr_1fr] lg:gap-16 lg:py-24">
          <div className="motion-rise flex flex-col gap-7">
            <Eyebrow>Great Britain · Northern Ireland · European Union</Eyebrow>
            <h1 id="hero-title" className="text-[2.6rem] leading-[1.05] sm:text-6xl lg:text-[4.1rem]">
              Product Information Files, organised in one place.
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-muted">
              PIF Studio helps independent cosmetics businesses prepare and keep their PIF documentation: products,
              formulations, supporting documents and completeness, together. It does not replace your Responsible Person
              or a qualified safety assessor.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href="/register" className={buttonClass('primary', 'px-6 py-3')}>
                Create a free account
              </Link>
              <Link href="/how-it-works" className={buttonClass('secondary', 'px-6 py-3')}>
                See how it works
              </Link>
            </div>
          </div>
          {/* The stems run off the photograph's lower edge, so the cut-out sits on the section's lower border. */}
          <Photo
            slot="hero"
            priority
            animate
            className="-mb-16 w-full max-w-[19rem] self-end justify-self-center sm:-mb-20 sm:max-w-sm lg:-mb-24 lg:max-w-md"
            sizes="(min-width: 1024px) 28rem, (min-width: 640px) 24rem, 19rem"
          />
        </div>
      </section>

      {/* 2. Problem */}
      <Section labelledBy="problem-title" tone="surface">
        <SectionHeading id="problem-title" eyebrow="The problem" title="A PIF brings many documents together">
          <p>
            Every cosmetic product placed on the market needs a Product Information File. For a small business, the
            pieces are often scattered.
          </p>
        </SectionHeading>
        <ol className="mt-12 grid gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-3">
          {PROBLEMS.map((p, i) => (
            <li key={p.title} className="motion-scroll flex flex-col gap-3 bg-surface p-7 sm:p-8">
              <span className="font-serif text-3xl text-plum-600" aria-hidden="true">
                0{i + 1}
              </span>
              <h3 className="text-lg font-medium text-plum-900">{p.title}</h3>
              <p className="text-muted">{p.text}</p>
            </li>
          ))}
        </ol>
      </Section>

      {/* 3. Solution */}
      <Section labelledBy="solution-title">
        <div className="grid items-center gap-12 lg:grid-cols-[1fr_1.35fr] lg:gap-16">
          <SectionHeading id="solution-title" eyebrow="The product" title="One organised workspace for each PIF">
            <p>
              Keep product records, formula versions, uploaded evidence and a clear completeness view together, for each
              market you sell in.
            </p>
            <ul className="mt-6 flex flex-col gap-3 text-base text-ink">
              {[
                'Your uploaded documents are stored exactly as supplied',
                'Drafts, edits, checks and downloads are free',
                'Separate profiles for GB, NI and the EU',
              ].map((t) => (
                <li key={t} className="flex items-start gap-3">
                  <CheckIcon className="mt-1 h-4 w-4 shrink-0 text-sage-800" />
                  {t}
                </li>
              ))}
            </ul>
          </SectionHeading>
          <ProductFrame screen={PRODUCT_SCREENS.overview} className="motion-scroll" />
        </div>
      </Section>

      {/* 4. How it works */}
      <Section labelledBy="steps-title" tone="plum-50">
        <SectionHeading id="steps-title" eyebrow="How it works" title="From product record to organised file" center />
        <ol className="mt-14 grid gap-8 sm:grid-cols-2 lg:grid-cols-5 lg:gap-6">
          {STEPS.map((s, i) => (
            <li key={s.title} className="motion-scroll flex flex-col gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-plum-700/30 bg-surface font-serif text-lg text-plum-700">
                {i + 1}
              </span>
              <h3 className="font-medium text-plum-900">{s.title}</h3>
              <p className="text-sm leading-relaxed text-muted">{s.text}</p>
            </li>
          ))}
        </ol>
        <p className="mt-12 text-center">
          <Link href="/how-it-works" className="text-plum-700 underline underline-offset-4 hover:text-plum-900">
            Read the full walkthrough
          </Link>
        </p>
      </Section>

      {/* 5. Capabilities */}
      <Section labelledBy="capabilities-title">
        <SectionHeading id="capabilities-title" eyebrow="Capabilities" title="Built around how a PIF is assembled" />
        <div className="mt-14 flex flex-col gap-20 lg:gap-28">
          {CAPABILITIES.map((c, i) => (
            <div key={c.title} className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
              <div className={`flex flex-col gap-4 ${i % 2 === 1 ? 'lg:order-2' : ''}`}>
                <Eyebrow>{c.eyebrow}</Eyebrow>
                <h3 className="font-serif text-2xl leading-tight text-plum-900 sm:text-3xl">{c.title}</h3>
                <p className="max-w-lg text-lg leading-relaxed text-muted">{c.text}</p>
              </div>
              <ProductFrame screen={c.screen} className="motion-scroll" />
            </div>
          ))}
        </div>
        <p className="mt-16">
          <Link href="/features" className="text-plum-700 underline underline-offset-4 hover:text-plum-900">
            All features
          </Link>
        </p>
      </Section>

      {/* 6. Audience */}
      <Section labelledBy="audience-title">
        <div className="grid items-center gap-12 lg:grid-cols-[1fr_1.2fr] lg:gap-16">
          <Photo
            slot="secondary"
            className="w-full max-w-[16rem] justify-self-center motion-scroll sm:max-w-xs lg:max-w-sm"
            sizes="(min-width: 1024px) 24rem, (min-width: 640px) 20rem, 16rem"
          />
          <div className="flex flex-col gap-10">
            <SectionHeading id="audience-title" eyebrow="Who it is for" title="Made for smaller cosmetics businesses" />
            <ul className="grid gap-x-8 gap-y-7 sm:grid-cols-2">
              {AUDIENCES.map((a) => (
                <li key={a.title} className="flex flex-col gap-1.5 border-l-2 border-lavender pl-4">
                  <h3 className="font-medium text-plum-900">{a.title}</h3>
                  <p className="text-sm text-muted">{a.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      {/* 7. Pricing preview */}
      <Section labelledBy="pricing-title">
        <div className="flex flex-col gap-8">
          <SectionHeading id="pricing-title" eyebrow="Pricing" title="Monthly plans that differ only in credits">
            <p>
              Every plan has the same features. A credit is used only when the final PDF of a new major version is
              generated.
            </p>
          </SectionHeading>
          <TestPriceNotice />
          <PlanCards />
          <p>
            <Link href="/pricing" className="text-plum-700 underline underline-offset-4 hover:text-plum-900">
              Full pricing, the free account and credit packs
            </Link>
          </p>
        </div>
      </Section>

      {/* 8. FAQ preview */}
      <Section labelledBy="faq-title" tone="surface">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.6fr] lg:gap-16">
          <SectionHeading id="faq-title" eyebrow="Questions" title="What PIF Studio does, and does not do">
            <p>
              <Link href="/faq" className="text-plum-700 underline underline-offset-4 hover:text-plum-900">
                Read all questions
              </Link>
            </p>
          </SectionHeading>
          <div className="flex flex-col divide-y divide-line border-y border-line">
            {FAQ_PREVIEW.map(([q, a]) => (
              <details key={q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-6 text-lg font-medium text-plum-900 [&::-webkit-details-marker]:hidden">
                  {q}
                  <span
                    aria-hidden="true"
                    className="mt-1 text-xl leading-none text-plum-700 transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                <p className="mt-3 max-w-2xl leading-relaxed text-muted">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </Section>

      {/* 9. Final call to action */}
      <section aria-labelledby="cta-title" className="bg-plum-900 text-white">
        <div className="mx-auto flex max-w-4xl flex-col items-center gap-6 px-6 py-20 text-center sm:py-24">
          <h2 id="cta-title" className="text-3xl leading-tight text-white sm:text-[2.6rem]">
            Start organising your Product Information Files
          </h2>
          <p className="max-w-2xl text-lg text-white/85">
            Create a free account to add products, record formulations and upload your documents.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link
              href="/register"
              className="inline-flex items-center justify-center rounded-md bg-ivory px-6 py-3 text-sm font-medium text-plum-900 transition-colors hover:bg-lavender-100 focus-visible:outline-lavender"
            >
              Register for free
            </Link>
            <Link
              href="/sign-in"
              className="inline-flex items-center justify-center rounded-md border border-white/40 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-white/10 focus-visible:outline-lavender"
            >
              Sign in
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
