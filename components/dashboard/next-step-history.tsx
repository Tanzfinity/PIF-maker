import Link from 'next/link';
import type { ReactNode } from 'react';
import { AlertIcon, CalendarIcon, CheckRingIcon, UploadIcon } from '@/components/ui/icons';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';
import { MARKET_LABEL, type Market } from '@/lib/pif/next-step';

/* prettier-ignore */
const ACTIVITY: Record<string, string> = { /* i18n */
  'document.upload_requested': 'Document upload started',
  'document.uploaded': 'Document uploaded',
  'document.awaiting_scanner': 'Document waiting for its security check',
  'document.promoted': 'Document checked and available',
  'document.rejected': 'Upload rejected',
  'document.integrity_failed': 'Document withheld after an integrity check',
  'document.downloaded': 'Document downloaded',
  'document.replacement_requested': 'Replacement started',
  'document.deletion_requested': 'Document deletion requested',
  'document.deletion_cancelled': 'Document deletion cancelled',
  'cpsr.declared': 'CPSR declaration confirmed',
  'cpsr.declaration_reset': 'CPSR declaration reset',
  'pif.generation_requested': 'PDF generation requested',
  'pif.generated': 'PDF generated',
  'data_export.requested': 'Data export requested',
  'data_export.completed': 'Data export completed',
  'data_export.failed': 'Data export failed',
  'data_export.downloaded': 'Data export downloaded',
  'account_closure.requested': 'Account closure requested',
  'account_closure.cancelled': 'Account closure cancelled',
  'invitation.created': 'Invitation created',
  'invitation.accepted': 'Invitation accepted',
  'invitation.revoked': 'Invitation withdrawn',
  'member.added': 'Member added',
  'member.removed': 'Member removed',
  'member.role_changed': 'Member role changed',
};

/* prettier-ignore */
const KIND: Record<string, string> = { /* i18n */
  credit: 'New major version',
  plan: 'New major version',
  free_minor_revision: 'Minor revision',
  free_correction: 'Correction',
};

export type VersionRow = {
  id: string;
  pif_record_id: string;
  major_no: number;
  minor_no: number;
  charge_type: string;
  generated_at: string | null;
};
export type VersionPif = { market: Market; products: { name: string } | null };

export async function GenerationHistory({ versions, pifs }: { versions: VersionRow[]; pifs: Map<string, VersionPif> }) {
  const t = await getT();
  const day = new Intl.DateTimeFormat(intlLocale(t.locale), { dateStyle: 'medium', timeZone: 'Europe/London' });
  return (
    <section aria-labelledby="generation-history-title" className="card flex min-w-0 flex-col gap-4">
      <h2 id="generation-history-title" className="text-lg">
        {t('Generation history')}
      </h2>
      {versions.length > 0 ? (
        <ul data-testid="generation-history" className="flex flex-col gap-5">
          {versions.map((v) => {
            const p = pifs.get(v.pif_record_id);
            return (
              <li key={v.id} className="relative flex flex-col gap-2">
                <span aria-hidden="true" className="absolute top-4 bottom-4 left-2 w-px bg-plum-100" />
                <Row mark={<span className="h-3.5 w-3.5 rounded-full border-2 border-plum-700 bg-surface" />}>
                  <Link
                    href={`/dashboard/pifs/${v.pif_record_id}/versions`}
                    className="font-medium wrap-anywhere text-plum-900 underline-offset-4 hover:underline"
                  >
                    {p?.products?.name ?? 'PIF'}
                    {p && (
                      <>
                        {' '}
                        <span aria-hidden="true">•</span> {t(MARKET_LABEL[p.market])}
                      </>
                    )}
                  </Link>
                </Row>
                <Row mark={<span className="h-2 w-2 rounded-full bg-lavender ring-4 ring-surface" />}>
                  {t('Version {number}', { number: `${v.major_no}.${v.minor_no}` })}
                  {KIND[v.charge_type] && ` (${t(KIND[v.charge_type])})`}
                </Row>
                <Row mark={<CalendarIcon className="h-4.5 w-4.5 bg-surface" />}>
                  {v.generated_at ? day.format(new Date(v.generated_at)) : t('Not generated')}
                </Row>
              </li>
            );
          })}
        </ul>
      ) : (
        <p data-testid="generation-history-empty" className="text-muted">
          {t('No PIF version has been generated yet.')}
        </p>
      )}
    </section>
  );
}

/** One line of the timeline: its mark, then the text. */
const Row = ({ mark, children }: { mark: ReactNode; children: ReactNode }) => (
  <span className="relative flex gap-3 text-sm text-muted">
    <span aria-hidden="true" className="flex h-5 w-4 shrink-0 items-center justify-center">
      {mark}
    </span>
    <span className="min-w-0">{children}</span>
  </span>
);

/** The mark of an activity repeats what its text says: done, a problem, an upload, or anything else. */
function ActivityIcon({ action }: { action: string }) {
  const size = 'h-4.5 w-4.5 shrink-0';
  if (/rejected|failed/.test(action)) return <AlertIcon className={`${size} text-red-700`} />;
  if (/promoted|generated|completed|accepted|declared/.test(action))
    return <CheckRingIcon className={`${size} text-sage-800`} />;
  if (/uploaded|downloaded/.test(action))
    return <UploadIcon className={`${size} text-muted ${/down/.test(action) ? 'rotate-180' : ''}`} />;
  return (
    <span aria-hidden="true" className={`${size} flex items-center justify-center`}>
      <span className="h-2 w-2 rounded-full bg-blue-600" />
    </span>
  );
}

export async function RecentActivity({ rows }: { rows: { id: string; action: string; created_at: string }[] }) {
  const t = await getT();
  if (!rows.length) return null;
  const time = new Intl.DateTimeFormat(intlLocale(t.locale), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
  });
  return (
    <section aria-labelledby="recent-activity-title" className="card flex min-w-0 flex-col gap-2">
      <h2 id="recent-activity-title" className="text-lg">
        {t('Recent activity')}
      </h2>
      <ul className="divide-y divide-line" data-testid="recent-activity">
        {rows.map((a) => (
          <li key={a.id} className="flex items-center gap-3 py-2.5 last:pb-0">
            <ActivityIcon action={a.action} />
            <span className="min-w-0 flex-1">
              {ACTIVITY[a.action] ? t(ACTIVITY[a.action]) : a.action.replace(/[._]/g, ' ')}
            </span>
            <time
              dateTime={a.created_at}
              className="shrink-0 rounded-full border border-line bg-canvas px-2.5 py-0.5 text-[0.8125rem] text-muted"
            >
              {time.format(new Date(a.created_at))}
            </time>
          </li>
        ))}
      </ul>
    </section>
  );
}
