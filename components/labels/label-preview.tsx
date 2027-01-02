'use client';

/** The saved label at its real proportions, fitted with the same function as the PDF (lib/labels/fit.ts). */
import { useLayoutEffect, useRef, useState } from 'react';
import { FIT, fitLabel } from '@/lib/labels/fit';
import { useT } from '@/lib/i18n/client';

const PX_PER_MM = 96 / 25.4;

export function LabelPreview({
  html,
  width,
  height,
  round,
  fontClass,
  name,
}: {
  /** Built by renderLabel(), which escapes every customer value. */
  html: string;
  width: number;
  height: number;
  round: boolean;
  fontClass: string;
  name: string;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState<number | null | undefined>();

  useLayoutEffect(() => {
    const el = box.current!;
    let live = true;
    const fit = () => live && setSize(fitLabel(el.querySelector<HTMLElement>('.lb')!, FIT.max, FIT.min));
    const room = () =>
      setZoom(Math.min(2.5, el.parentElement!.clientWidth / (width * PX_PER_MM), 620 / (height * PX_PER_MM)));
    room();
    fit();
    void document.fonts.ready.then(fit);
    const watch = new ResizeObserver(room);
    watch.observe(el.parentElement!);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, [html, width, height]);

  return (
    <div className="flex flex-col gap-3">
      <div className="min-w-0">
        <div
          ref={box}
          role="group"
          aria-label={t('Preview of {name}', { name })}
          data-testid="label-preview"
          data-size={size ?? ''}
          className={`w-fit overflow-hidden outline outline-line-strong ${round ? 'rounded-full' : ''} ${fontClass}`}
          style={{ zoom }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
      <p className="text-sm text-muted">
        {t('{width} × {height} mm. The preview can be larger or smaller than the real label.', { width, height })}
      </p>
      <div aria-live="polite">
        {size === null && (
          <p className="text-sm text-red-700" data-testid="label-too-small">
            {t('The text does not fit. Make the label larger or shorten the text.')}
          </p>
        )}
        {typeof size === 'number' && size < FIT.small && (
          <p className="text-sm text-amber-900">
            {t('The text is very small. Print one label and check that it is easy to read.')}
          </p>
        )}
      </div>
    </div>
  );
}
