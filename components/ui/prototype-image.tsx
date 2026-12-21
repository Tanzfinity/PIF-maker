/**
 * Prototype reference imagery (Batch 2B). Crops of the owner-supplied reference composites, kept
 * in public/prototype-reference/ (git-ignored, never published). They render only when
 * NEXT_PUBLIC_PROTOTYPE_REFERENCE_IMAGERY is exactly "1"; any other value, or none, renders
 * nothing. There is no default that turns them on. Every image carries a visible label.
 * Records: docs/design/image-credits.md.
 */
import Image from 'next/image';

export const PROTOTYPE_IMAGES = {
  banner: { src: '/prototype-reference/welcome-banner.jpg', width: 548, height: 246 },
  product: { src: '/prototype-reference/product-detail.jpg', width: 322, height: 362 },
  botanical: { src: '/prototype-reference/pif-workspace-botanical.jpg', width: 524, height: 546 },
  thumbnail: { src: '/prototype-reference/product-thumbnail.jpg', width: 99, height: 99 },
} as const;

export type PrototypeImageName = keyof typeof PROTOTYPE_IMAGES;

/**
 * True only for the exact value "1". Read where the component renders (server components read it
 * per request; it is not set anywhere in the repository).
 */
export function prototypeImageryEnabled(value = process.env.NEXT_PUBLIC_PROTOTYPE_REFERENCE_IMAGERY): boolean {
  return value === '1';
}

export const PROTOTYPE_LABEL = 'Prototype reference image';

/**
 * A labelled prototype photograph filling its box (the parent sets the size). Decorative: alt="".
 * The small label is visible text so no reviewer mistakes it for licensed or product imagery.
 */
export function PrototypeImage({
  name,
  className = '',
  imageClassName = 'object-cover',
  label = true,
  sizes,
}: {
  name: PrototypeImageName;
  className?: string;
  imageClassName?: string;
  label?: boolean;
  sizes?: string;
}) {
  if (!prototypeImageryEnabled()) return null;
  const img = PROTOTYPE_IMAGES[name];
  return (
    <div className={`relative overflow-hidden ${className}`} data-prototype-image={name}>
      <Image src={img.src} alt="" fill unoptimized sizes={sizes} className={imageClassName} />
      {label && (
        <span className="absolute bottom-1.5 left-1.5 rounded-sm bg-ink/75 px-1.5 py-0.5 text-[0.625rem] leading-tight font-medium text-white">
          {PROTOTYPE_LABEL}
        </span>
      )}
    </div>
  );
}

/**
 * A visible page-level label shown above every dashboard page while the flag is on. Thumbnails are
 * too small to carry the visible label legibly, so this notice labels them (and they keep the label
 * as screen-reader text). Renders nothing when the flag is off.
 */
export function PrototypeNotice() {
  if (!prototypeImageryEnabled()) return null;
  return (
    <p
      data-testid="prototype-notice"
      className="mb-6 rounded-md border border-line-strong bg-surface px-3 py-2 text-xs text-ink"
    >
      <span className="font-medium">{PROTOTYPE_LABEL}s are shown on this page</span> (photographs and product
      thumbnails). They are crops of the design references for internal review only, are not licensed and are not
      product images.
    </p>
  );
}

/**
 * The shared decorative product thumbnail (the same crop for every product; there is no product
 * image field). Without the flag it is a plain plum tile with the box icon's outline.
 */
export function ProductThumbnail({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const box = size === 'md' ? 'h-14 w-14' : 'h-10 w-10';
  if (!prototypeImageryEnabled()) {
    return (
      <span aria-hidden="true" className={`${box} flex shrink-0 items-center justify-center rounded-md bg-plum-50`}>
        <svg
          viewBox="0 0 24 24"
          className="h-1/2 w-1/2 text-plum-600"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
          <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
        </svg>
      </span>
    );
  }
  return (
    <span className={`${box} relative block shrink-0 overflow-hidden rounded-md border border-line`}>
      <Image src={PROTOTYPE_IMAGES.thumbnail.src} alt="" fill unoptimized sizes="56px" className="object-cover" />
      <span className="sr-only">{PROTOTYPE_LABEL}</span>
    </span>
  );
}
