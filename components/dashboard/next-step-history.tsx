import Link from 'next/link';
import { Table, Td, Th } from '@/components/ui/table';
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

// Same wording as the versions page (ADR 0003 charging rules).
/* prettier-ignore */
const CHARGE: Record<string, string> = { /* i18n */
  credit: 'New major version (1 credit)',
  free_minor_revision: 'Minor revision (free)',
  free_correction: 'Correction (free)',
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
  const name = (id: string) => {
    const p = pifs.get(id);
    return p
      ? t('{product}, {market}', { product: p.products?.name ?? 'PIF', market: t(MARKET_LABEL[p.market]) })
      : 'PIF';
  };
  return (
    <section aria-labelledby="generation-history-title" className="flex min-w-0 flex-col gap-3">
      <h2 id="generation-history-title" className="text-xl">
        {t('Generation history')}
      </h2>
      {versions.length > 0 ? (
        <Table data-testid="generation-history" label={t('Generation history')}>
          <thead>
            <tr>
              <Th>PIF</Th>
              <Th>{t('Version')}</Th>
              <Th>{t('Type')}</Th>
              <Th>{t('Generated')}</Th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <Td>
                  <Link
                    href={`/dashboard/pifs/${v.pif_record_id}/versions`}
                    className="font-medium text-plum-900 underline-offset-4 hover:underline"
                  >
                    {name(v.pif_record_id)}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap">
                  {v.major_no}.{v.minor_no}
                </Td>
                <Td>{CHARGE[v.charge_type] ? t(CHARGE[v.charge_type]) : v.charge_type}</Td>
                <Td className="whitespace-nowrap text-muted">
                  {v.generated_at ? day.format(new Date(v.generated_at)) : t('Not generated')}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p data-testid="generation-history-empty" className="text-muted">
          {t('No PIF version has been generated yet.')}
        </p>
      )}
    </section>
  );
}

export async function RecentActivity({ rows }: { rows: { id: string; action: string; created_at: string }[] }) {
  const t = await getT();
  if (!rows.length) return null;
  const time = new Intl.DateTimeFormat(intlLocale(t.locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/London',
  });
  return (
    <section aria-labelledby="recent-activity-title" className="flex min-w-0 flex-col gap-3">
      <h2 id="recent-activity-title" className="text-xl">
        {t('Recent activity')}
      </h2>
      <ul className="border-t border-line-strong" data-testid="recent-activity">
        {rows.map((a) => (
          <li key={a.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b border-line py-2.5">
            <span>{ACTIVITY[a.action] ? t(ACTIVITY[a.action]) : a.action.replace(/[._]/g, ' ')}</span>
            <span className="text-muted">{time.format(new Date(a.created_at))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
