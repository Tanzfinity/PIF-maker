import Image from 'next/image';
import { PHOTOS, type ProductScreen } from '@/lib/marketing/media';

/**
 * A genuine product screen in a quiet browser-style frame. The "Example data" label is real text
 * (visible and read by screen readers), never part of the image (owner decision Q1).
 */
export function ProductFrame({
  screen,
  priority = false,
  className = '',
  sizes = '(min-width: 1024px) 50vw, 100vw',
}: {
  screen: ProductScreen;
  priority?: boolean;
  className?: string;
  sizes?: string;
}) {
  return (
    <figure className={`flex flex-col gap-3 ${className}`}>
      <div className="relative overflow-hidden rounded-xl border border-line bg-surface shadow-[0_24px_48px_-28px_rgba(58,38,57,0.35)]">
        <div className="flex items-center gap-1.5 border-b border-line bg-plum-50 px-4 py-2.5" aria-hidden="true">
          <span className="h-2 w-2 rounded-full bg-plum-100" />
          <span className="h-2 w-2 rounded-full bg-plum-100" />
          <span className="h-2 w-2 rounded-full bg-plum-100" />
        </div>
        <Image
          src={screen.src}
          alt={`${screen.alt} Example data.`}
          width={screen.width}
          height={screen.height}
          sizes={sizes}
          priority={priority}
          className="block h-auto w-full"
        />
        <span className="absolute top-12 right-3 rounded-full bg-plum-900 px-3 py-1 text-xs font-medium tracking-wide text-white">
          Example data
        </span>
      </div>
      <figcaption className="text-sm text-muted">{screen.caption}</figcaption>
    </figure>
  );
}

/**
 * A licensed photograph as a transparent cut-out placed directly on the page background: no frame,
 * panel or crop, with a soft natural shadow. Decorative motion is opt-in and respects reduced motion.
 */
export function Photo({
  slot,
  className = '',
  sizes = '(min-width: 1024px) 40vw, 90vw',
  priority = false,
  animate = false,
}: {
  slot: keyof typeof PHOTOS;
  className?: string;
  sizes?: string;
  priority?: boolean;
  animate?: boolean;
}) {
  const photo = PHOTOS[slot];
  return (
    <Image
      src={photo.src}
      alt={photo.alt}
      width={photo.width}
      height={photo.height}
      sizes={sizes}
      priority={priority}
      className={`cutout-shadow h-auto ${animate ? 'motion-rise motion-delay-1' : ''} ${className}`}
    />
  );
}
