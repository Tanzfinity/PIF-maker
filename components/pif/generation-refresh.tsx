'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { buttonClass } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';
import { initialRefresh, onActive, onCheckAgain, onStopped, refreshText } from '@/lib/pif/refresh-state';
import { message } from './messages';

const EVERY_MS = 5_000;
const FOR_MS = 2 * 60_000;

/**
 * While an attempt is active (WP2 §4.6): refreshes the page every 5 seconds for 2 minutes, then
 * stops and offers "Check again". It never starts or repeats a generation. It stays
 * on the page, so that a result which arrives by itself is announced to screen readers.
 * `active`: keys of the attempts in progress, or null when they could not be read; `results`: the
 * text for each key once it has ended.
 */
export function GenerationRefresh({ active, results }: { active: string[] | null; results: Record<string, string> }) {
  const t = useT();
  const router = useRouter();
  const [state, setState] = useState(() => initialRefresh(active));
  const next = onActive(state, active);
  if (next !== state) setState(next);
  const waiting = next.active.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => router.refresh(), EVERY_MS);
    const end = setTimeout(() => {
      clearInterval(tick);
      setState(onStopped);
    }, FOR_MS);
    return () => {
      clearInterval(tick);
      clearTimeout(end);
    };
  }, [waiting, next.round, router]);
  return (
    <div className={waiting ? '' : 'sr-only'}>
      <p role="status" className="text-sm text-muted" data-testid="generation-refresh">
        {message(t, refreshText(next, results))}
      </p>
      {waiting && (next.stopped || next.asked) && (
        <button
          type="button"
          className={`${buttonClass('secondary')} mt-3`}
          onClick={() => {
            setState(onCheckAgain);
            router.refresh();
          }}
        >
          {t('Check again')}
        </button>
      )}
    </div>
  );
}
