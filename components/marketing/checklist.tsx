'use client';

import { useRef, useState, type ReactElement } from 'react';
import { BoxIcon, BuildingIcon, CheckIcon, FlaskIcon, ShieldIcon } from '@/components/ui/icons';
import { ProgressBar, ProgressRing } from '@/components/ui/progress';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { CHECKLIST, type ChecklistItem } from '@/lib/marketing/checklist';

const ITEMS = CHECKLIST.flatMap((g) => g.items);
/** In the order of CHECKLIST: the product, the business, how it is made, safety and testing. */
const ICONS: ((p: { className?: string }) => ReactElement)[] = [BoxIcon, BuildingIcon, FlaskIcon, ShieldIcon];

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
  const groups = CHECKLIST.map((group, i) => {
    const Icon = ICONS[i];
    return (
      <div
        key={group.title}
        role="group"
        aria-labelledby={`checklist-group-${i}`}
        className="rounded-xl border border-line bg-surface px-3 py-4 shadow-card sm:px-4"
      >
        <h3 id={`checklist-group-${i}`} className="mb-1.5 flex items-center gap-2.5 px-1.5 text-base tracking-normal">
          <Icon className="h-5.5 w-5.5 shrink-0 text-plum-700" />
          {t(group.title)}
        </h3>
        {group.items.map((item) => (
          <Item key={item.code} item={item} checked={ticked.has(item.code)} onChange={() => toggle(item.code)} />
        ))}
      </div>
    );
  });

  return (
    <section
      aria-labelledby="checklist-title"
      className="overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
    >
      <div className="border-b border-line px-5 py-5 sm:px-7">
        <h2 id="checklist-title" className="text-xl">
          {t('Ten items PIF Studio looks for')}
        </h2>
        <p className="mt-1 text-[0.9375rem] text-muted">{t('Nothing you tick here is saved or sent.')}</p>
      </div>

      <div className="flex flex-col gap-4 bg-canvas p-4 sm:p-6">
        <div ref={list} className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-line bg-surface p-5 shadow-card sm:row-span-2">
            <ProgressRing
              value={ticked.size}
              max={ITEMS.length}
              stroke={7}
              className="h-40 w-40 sm:h-48 sm:w-48"
              label={
                <span className="text-[2.5rem] font-semibold tracking-tight text-plum-900 tabular-nums">
                  {ticked.size}/{ITEMS.length}
                </span>
              }
            />
            <p className="text-center font-medium text-plum-900" aria-hidden="true">
              {t('Required items')}
            </p>
          </div>
          {groups}
        </div>

        <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface px-5 py-4 shadow-card">
          <div role="status" className="flex flex-col gap-2.5">
            <p className="font-semibold text-plum-900">
              {t('{count} of {total} items ticked', { count: ticked.size, total: ITEMS.length })}
            </p>
            <ProgressBar value={ticked.size} max={ITEMS.length} />
            <p className="text-[0.9375rem]">{resultText(t, ticked)}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
            <p className="text-sm text-muted">{t('This is a guide to what PIF Studio looks for, not legal advice.')}</p>
            {ticked.size > 0 && (
              <button
                type="button"
                onClick={clear}
                className="py-1 text-sm font-medium text-plum-700 underline-offset-4 hover:underline"
              >
                {t('Clear all ticks')}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function Item({ item, checked, onChange }: { item: ChecklistItem; checked: boolean; onChange: () => void }) {
  const t = useT();
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-1.5 text-[0.9375rem] leading-snug hover:bg-plum-50">
      <span className="relative flex h-5 w-5 shrink-0">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          autoComplete="off"
          className="h-5 w-5 cursor-pointer appearance-none rounded-[0.3125rem] border border-line-strong bg-surface checked:border-plum-700 checked:bg-plum-700"
        />
        {checked && (
          <CheckIcon className="pointer-events-none absolute inset-0 m-auto h-4 w-4 stroke-[2.5] text-white" />
        )}
      </span>
      <span className="min-w-0">
        {t(item.label)}
        {item.assessor && (
          <span className="mt-1 block w-fit rounded-md bg-amber-100 px-2 py-0.5 text-[0.8125rem] font-medium text-amber-900">
            {t('From your safety assessor')}
          </span>
        )}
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
