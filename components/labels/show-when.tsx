'use client';

/** Shows its fields only for one choice in the same form. Hidden fields are switched off: not checked, not sent. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export function ShowWhen({ name, is, now, children }: { name: string; is: string; now: string; children: ReactNode }) {
  const ref = useRef<HTMLFieldSetElement>(null);
  const [on, setOn] = useState(now === is);
  useLayoutEffect(() => {
    const form = ref.current!.form!;
    const read = () => setOn((form.elements.namedItem(name) as HTMLSelectElement).value === is);
    const later = () => setTimeout(read);
    read();
    form.addEventListener('change', read);
    form.addEventListener('reset', later);
    return () => {
      form.removeEventListener('change', read);
      form.removeEventListener('reset', later);
    };
  });
  return (
    <fieldset ref={ref} disabled={!on} hidden={!on} className="min-w-0">
      {children}
    </fieldset>
  );
}
