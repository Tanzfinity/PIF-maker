/**
 * PIF Studio logo, from the owner-approved master artwork (docs/design/visual-identity.md §11).
 * The SVG files in public/brand/ are the only source: never redraw, recolour or re-letter the mark here.
 */
import Image from 'next/image';

type Tone = 'colour' | 'reverse';

const LOCKUP = {
  // viewBox 486 x 136: emblem, divider, wordmark and tagline
  full: {
    colour: '/brand/pif-studio-logo-horizontal.svg',
    reverse: '/brand/pif-studio-logo-horizontal-reverse.svg',
    w: 486,
    h: 136,
  },
  // viewBox 452 x 136: the same lockup without the tagline, for sizes where the tagline would be unreadable
  compact: {
    colour: '/brand/pif-studio-logo-compact.svg',
    reverse: '/brand/pif-studio-logo-compact-reverse.svg',
    w: 452,
    h: 136,
  },
} as const;

const EMBLEM = { colour: '/brand/pif-studio-emblem.svg', reverse: '/brand/pif-studio-emblem-reverse.svg' } as const;

/** Horizontal lockup. Height is set by `className` (for example `h-11 w-auto`). */
export function Logo({
  tone = 'colour',
  variant = 'compact',
  className,
  priority,
}: {
  tone?: Tone;
  variant?: keyof typeof LOCKUP;
  className?: string;
  priority?: boolean;
}) {
  const l = LOCKUP[variant];
  return (
    <Image
      src={l[tone]}
      alt={variant === 'full' ? 'PIF Studio — Product Information File Management' : 'PIF Studio'}
      width={l.w}
      height={l.h}
      unoptimized
      priority={priority}
      className={className}
    />
  );
}

/** The botanical P emblem alone, for compact and mobile layouts. */
export function Emblem({
  tone = 'colour',
  className,
  label = 'PIF Studio',
}: {
  tone?: Tone;
  className?: string;
  label?: string;
}) {
  return <Image src={EMBLEM[tone]} alt={label} width={81} height={100} unoptimized className={className} />;
}
