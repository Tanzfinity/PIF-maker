'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { buttonClass } from '@/components/ui/form';

const EVERY_MS = 5_000;
const FOR_MS = 2 * 60_000;

/**
 * While an attempt is active (WP2 §4.6): refreshes the page every 5 seconds for 2 minutes, then
 * stops and offers "Check again". It only reads; it never starts or repeats a generation. It stays
 * on the page, so that a result which arrives by itself is announced to screen readers.
 */
export function GenerationRefresh({ active, result }: { active: boolean; result: string }) {
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [seenActive, setSeenActive] = useState(active);
  if (active && !seenActive) setSeenActive(true);
  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => router.refresh(), EVERY_MS);
    const end = setTimeout(() => {
      clearInterval(tick);
      setStopped(true);
    }, FOR_MS);
    return () => {
      clearInterval(tick);
      clearTimeout(end);
    };
  }, [active, round, router]);
  const text = stopped ? 'This page has stopped updating by itself.' : 'This page updates by itself.';
  return (
    <div className={active ? '' : 'sr-only'}>
      <p role="status" className="text-sm text-muted" data-testid="generation-refresh">
        {active ? text : seenActive ? result : ''}
      </p>
      {/* The button stays while the page updates, so that keyboard focus is not lost. */}
      {active && (stopped || round > 0) && (
        <button
          type="button"
          className={`${buttonClass('secondary')} mt-3`}
          onClick={() => {
            setStopped(false);
            setRound(round + 1);
            router.refresh();
          }}
        >
          Check again
        </button>
      )}
    </div>
  );
}
