import type { ReactNode } from 'react';

/** Small uppercase label above a heading. */
export function Eyebrow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`text-xs font-medium tracking-[0.16em] text-plum-700 uppercase ${className}`}>{children}</p>;
}

const TONES = {
  ivory: '',
  surface: 'bg-surface',
  'plum-50': 'bg-plum-50',
} as const;

/** A full-width page section with consistent spacing; `labelledBy` names its heading. */
export function Section({
  children,
  tone = 'ivory',
  labelledBy,
  className = '',
}: {
  children: ReactNode;
  tone?: keyof typeof TONES;
  labelledBy?: string;
  className?: string;
}) {
  return (
    <section aria-labelledby={labelledBy} className={`border-b border-line ${TONES[tone]} ${className}`}>
      <div className="mx-auto max-w-7xl px-6 py-20 sm:py-24 lg:py-28">{children}</div>
    </section>
  );
}

/** Section heading with eyebrow and optional lead text. */
export function SectionHeading({
  id,
  eyebrow,
  title,
  children,
  center = false,
}: {
  id: string;
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  center?: boolean;
}) {
  return (
    <div className={`flex max-w-3xl flex-col gap-4 ${center ? 'mx-auto items-center text-center' : ''}`}>
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <h2 id={id} className="text-3xl leading-tight sm:text-[2.6rem]">
        {title}
      </h2>
      {children && <div className="text-lg leading-relaxed text-muted">{children}</div>}
    </div>
  );
}
