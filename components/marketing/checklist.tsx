'use client';

import { useRef, useState } from 'react';
import { CheckIcon } from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { CHECKLIST, type ChecklistItem } from '@/lib/marketing/checklist';

const ITEMS = CHECKLIST.flatMap((g) => g.items);

/** The home page tick list. Ticks live only in this component: nothing is stored or sent. */
export function Checklist() {
  const t = useT();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLDivElement>(null);

  const toggle = (code: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  const clear = () => {
    setTicked(new Set());
    list.current?.querySelector('input')?.focus(); // the button that had the focus disappears
  };

  return (
    <section
      aria-labelledby="checklist-title"
      className="rounded-2xl border border-line bg-surface p-5 sm:p-8 xl:px-10"
    >
      <h2 id="checklist-title" className="text-xl sm:text-2xl">
        {t('Ten items PIF Studio looks for')}
      </h2>
      <p className="mt-1.5 text-muted">{t('Nothing you tick here is saved or sent.')}</p>

      <div ref={list} className="mt-5">
        {CHECKLIST.map((group, i) => (
          <div
            key={group.title}
            role="group"
            aria-labelledby={`checklist-group-${i}`}
            className="grid border-t border-line py-2.5 md:grid-cols-[9.5rem_minmax(0,1fr)] md:gap-x-4"
          >
            <h3 id={`checklist-group-${i}`} className="pt-2.5 text-[0.9375rem] tracking-normal">
              {t(group.title)}
            </h3>
            <div className="@container">
              {group.items.map((item) => (
                <Item key={item.code} item={item} checked={ticked.has(item.code)} onChange={() => toggle(item.code)} />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Stays in view while the list is on screen. */}
      <div
        role="status"
        className="sticky bottom-3 mt-3 flex min-h-24 items-center gap-x-5 gap-y-1 rounded-[1.25rem] bg-plum-700 px-5 py-4 text-white sm:gap-x-7 sm:px-7"
      >
        <p className="shrink-0 text-2xl font-semibold tracking-tight whitespace-nowrap sm:text-4xl">
          {t('{count} of {total}', { count: ticked.size, total: ITEMS.length })}
        </p>
        <p className="leading-snug">{resultText(t, ticked)}</p>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p className="text-sm text-muted">{t('This is a guide to what PIF Studio looks for, not legal advice.')}</p>
        {ticked.size > 0 && (
          <button
            type="button"
            onClick={clear}
            className="py-1.5 font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:decoration-plum-700"
          >
            {t('Clear all ticks')}
          </button>
        )}
      </div>
    </section>
  );
}

function Item({ item, checked, onChange }: { item: ChecklistItem; checked: boolean; onChange: () => void }) {
  const t = useT();
  return (
    <label className="grid min-h-11 cursor-pointer grid-cols-[1.5rem_minmax(0,1fr)] items-center gap-x-3 rounded-lg px-2 py-1.5 hover:bg-plum-50 @md:grid-cols-[1.5rem_minmax(0,1fr)_auto]">
      <span className="relative row-span-2 flex h-6 w-6 @md:row-span-1">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          autoComplete="off"
          className="h-6 w-6 scroll-mb-36 cursor-pointer appearance-none rounded-md border-[1.5px] border-line-strong bg-surface checked:border-sage-800 checked:bg-sage-100"
        />
        {checked && <CheckIcon className="pointer-events-none absolute inset-0 m-auto h-5 w-5 text-sage-800" />}
      </span>
      <span>{t(item.label)}</span>
      <span
        className={`text-sm @max-md:col-start-2 @md:max-w-52 @md:text-right ${
          item.assessor
            ? 'justify-self-start rounded-md bg-lavender-100 px-2 py-0.5 font-semibold text-plum-800'
            : 'text-muted'
        }`}
      >
        <span className="sr-only">{t('Usually from:')} </span>
        {t(item.from)}
      </span>
    </label>
  );
}

function resultText(t: Translate, ticked: ReadonlySet<string>): string {
  const missing = ITEMS.filter((i) => !ticked.has(i.code));
  const own = missing.filter((i) => !i.assessor).length;
  if (ticked.size === 0) return t('Tick what you have to see what is missing.');
  if (missing.length === 0) return t('All ten ticked. This does not mean that the product is safe or meets the law.');
  if (own === 0) return t('Only the CPSR is missing. A qualified safety assessor must complete and sign it.');
  return own < missing.length
    ? t.n(
        own,
        '{count} for you to gather, and 1 that only a qualified safety assessor can complete.',
        '{count} for you to gather, and 1 that only a qualified safety assessor can complete.',
      )
    : t.n(own, '{count} for you to gather.', '{count} for you to gather.');
}
