'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * After returning from Checkout the page re-reads the balance from the server a few times while
 * the webhook confirms the payment. It never adds credits itself.
 */
export function RefreshWhilePending({ everyMs = 2000, times = 15 }: { everyMs?: number; times?: number }) {
  const router = useRouter();
  useEffect(() => {
    let n = 0;
    const t = setInterval(() => {
      n += 1;
      router.refresh();
      if (n >= times) clearInterval(t);
    }, everyMs);
    return () => clearInterval(t);
  }, [router, everyMs, times]);
  return null;
}
