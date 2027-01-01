'use client';

import { useT } from '@/lib/i18n/client';
import type { Note } from './step-notes';

/** What is still missing, beside the field or document it belongs to. Messages are already translated. */
export function NoteList({ notes, id }: { notes: Note[]; id?: string }) {
  const t = useT();
  if (!notes.length) return null;
  return (
    <ul id={id} className="flex flex-col gap-1 text-[0.8125rem]">
      {notes.map((n) => (
        <li key={n.message} className={n.required ? 'text-amber-900' : 'text-muted'}>
          <span className="font-semibold">{n.required ? t('Required:') : t('Recommended:')}</span> {n.message}
        </li>
      ))}
    </ul>
  );
}
