import Link from 'next/link';
import { STEPS } from '@/lib/pif/steps';

export function WizardNav({
  recordId,
  current,
  progress,
}: {
  recordId: string;
  current: number;
  progress: Record<number, { required: number; done: number }>;
}) {
  return (
    <nav aria-label="PIF steps">
      <ol className="flex flex-wrap gap-2 text-xs">
        {STEPS.map((s) => {
          const p = progress[s.step];
          const complete = p ? p.done === p.required : s.step !== 7;
          return (
            <li key={s.step}>
              <Link
                href={`/dashboard/pifs/${recordId}/${s.step}`}
                aria-current={s.step === current ? 'step' : undefined}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                  s.step === current
                    ? 'border-plum-700 bg-plum-700 text-white'
                    : 'border-line bg-white hover:bg-plum-50'
                }`}
              >
                <span>
                  {s.step}. {s.title}
                </span>
                {p && (
                  <span
                    className={s.step === current ? 'text-white/80' : complete ? 'text-sage-800' : 'text-amber-800'}
                  >
                    {p.done}/{p.required}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
