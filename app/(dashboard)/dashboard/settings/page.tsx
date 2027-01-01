import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { formatDateTime } from '@/components/dashboard/format';
import { Section } from '@/components/dashboard/section';
import { Badge, Button, Field, PageTitle, Textarea } from '@/components/ui/form';
import { Table, Td, Th } from '@/components/ui/table';
import { hasRole } from '@/lib/auth/session';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { intlLocale } from '@/lib/i18n/locales';
import { currentOrg, selectedOrganisation } from '@/lib/pif/context';
import { EarlierAiConsents, type ConsentRow } from '@/components/ai/consent-panel';
import { OrgSelector } from '@/components/ai/org-selector';
import { cancelAccountClosure, downloadExport, requestAccountClosure, requestDataExport } from '../_actions/settings';
import { RETENTION_NAME } from './retention-texts';
import { SettingsTabs } from './settings-tabs';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Settings') };
}

const REQUEST_STATUS: Record<string, string> = {
  /* i18n */
  received: 'Received',
  processing: 'Being prepared',
  completed: 'Ready',
  failed: 'Failed',
  cancelled: 'Cancelled',
  awaiting_legal_review: 'Recorded: awaiting the retention policy decision',
};

export default async function SettingsPage() {
  const [{ org }, t] = await Promise.all([currentOrg(), getT()]);
  const when = (iso: string) => formatDateTime(t.locale, iso);
  const megabytes = new Intl.NumberFormat(intlLocale(t.locale), { maximumFractionDigits: 1 });
  const mb = (n: number) => `${megabytes.format(n / 1_048_576)} MB`;
  const isAdmin = hasRole(org.role, 'admin');
  const isOwner = org.role === 'owner';
  const db = await userClient();
  const [{ data: requests }, { data: policies }, { data: orgRow }, { data: docs }] = await Promise.all([
    db
      .from('data_requests')
      .select('*')
      .eq('organisation_id', org.organisationId)
      .order('created_at', { ascending: false })
      .limit(20),
    db.from('retention_policies').select('key, description, proposed_minimum, legal_basis, status').order('key'),
    db.from('organisations').select('storage_quota_bytes').eq('id', org.organisationId).single(),
    // Same rule as app.storage_used_bytes: every stored upload except generated PIFs.
    db
      .from('pif_documents')
      .select('size_bytes')
      .eq('organisation_id', org.organisationId)
      .neq('kind', 'generated_pif'),
  ]);
  // Earlier AI consents belong to the explicitly selected organisation (D23), never a default.
  const { selected, memberships } = await selectedOrganisation();
  let aiConsents: ConsentRow[] = [];
  if (selected) {
    const { data } = await db
      .from('organisation_ai_consents')
      .select('scope, accepted_at')
      .eq('organisation_id', selected.organisationId)
      .is('withdrawn_at', null);
    aiConsents = (data ?? []) as ConsentRow[];
  }
  const used = (docs ?? []).reduce((n, d) => n + Number(d.size_bytes ?? 0), 0);
  const quota = (orgRow?.storage_quota_bytes as number | null) ?? serverEnv().STORAGE_QUOTA_DEFAULT_BYTES;
  const reqs = (requests ?? []) as {
    id: string;
    kind: 'data_export' | 'account_closure';
    status: string;
    created_at: string;
    export_expires_at: string | null;
    export_size_bytes: number | null;
  }[];
  const exports = reqs.filter((r) => r.kind === 'data_export');
  const closure = reqs.find((r) => r.kind === 'account_closure' && r.status === 'awaiting_legal_review');

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        description={t('Storage, data export and account closure for {organisation}.', {
          organisation: org.organisationName,
        })}
      >
        {t('Settings')}
      </PageTitle>
      <SettingsTabs current="organisation" />

      <OrgSelector memberships={memberships} selected={selected} />
      {selected && (
        <EarlierAiConsents
          organisationId={selected.organisationId}
          consents={aiConsents}
          isAdmin={hasRole(selected.role, 'admin')}
        />
      )}

      <Section
        title={t('Storage')}
        description={t(
          'The storage allowance is provisional and may change before launch. Generated PIFs do not count towards it.',
        )}
        split
        className="border-t-0 pt-0!"
      >
        <p className="text-lg font-semibold text-plum-900" data-testid="storage-usage">
          {t('{used} used of {quota} included storage.', { used: mb(used), quota: mb(quota) })}
        </p>
      </Section>

      <Section
        title={t('Export your data')}
        description={t.n(
          serverEnv().EXPORT_LINK_DAYS,
          'A ZIP file with your business, product, formulation and PIF data (as JSON) and every original document exactly as uploaded, with its SHA-256 checksum. The download link works for {count} day.',
          'A ZIP file with your business, product, formulation and PIF data (as JSON) and every original document exactly as uploaded, with its SHA-256 checksum. The download link works for {count} days.',
        )}
        split
      >
        {isAdmin ? (
          <div className="flex flex-col gap-4">
            <ActionForm action={requestDataExport}>
              <div>
                <Button>{t('Request a data export')}</Button>
              </div>
            </ActionForm>
            {exports.length > 0 && (
              <ul className="border-t border-line-strong" data-testid="exports">
                {exports.map((r) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line py-3"
                  >
                    <div>
                      <p className="font-semibold text-plum-900">{t(REQUEST_STATUS[r.status] ?? r.status)}</p>
                      <p className="text-muted">
                        {r.export_size_bytes
                          ? t('Requested {date}, {size}', { date: when(r.created_at), size: mb(r.export_size_bytes) })
                          : t('Requested {date}', { date: when(r.created_at) })}
                      </p>
                    </div>
                    {r.status === 'completed' && r.export_expires_at && new Date(r.export_expires_at) > new Date() && (
                      <ActionForm action={downloadExport}>
                        <input type="hidden" name="request_id" value={r.id} />
                        <Button variant="secondary">{t('Download')}</Button>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p>{t('Ask an owner or admin of your organisation to request an export.')}</p>
        )}
      </Section>

      <Section
        title={t('How long information is kept')}
        description={t('These policies are proposals pending legal review. Nothing is deleted automatically.')}
        split
      >
        <Table
          flush
          data-testid="retention-policies"
          label={t('How long information is kept')}
          className="[&_td]:align-top"
        >
          <thead className="max-md:sr-only">
            <tr>
              <Th className="pl-0!">{t('Information')}</Th>
              <Th>{t('Proposed handling')}</Th>
              <Th>{t('Proposed minimum')}</Th>
            </tr>
          </thead>
          <tbody>
            {(policies ?? []).map((p) => (
              <tr
                key={p.key}
                className="max-md:flex max-md:flex-col max-md:border-b max-md:border-line max-md:py-3 max-md:[&_td]:border-0 max-md:[&_td]:py-0.5"
              >
                <Td className="pl-0! font-semibold text-plum-900">
                  {RETENTION_NAME[p.key] ? t(RETENTION_NAME[p.key]) : String(p.key).replaceAll('_', ' ')}
                </Td>
                <Td>{t(p.description)}</Td>
                <Td className="text-muted">
                  <span className="md:hidden">{t('Proposed minimum:')} </span>
                  {p.proposed_minimum ? t(p.proposed_minimum) : t('None')}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Section>

      <Section
        title={t('Close your account')}
        description={t(
          'A closure request is recorded now. No data is deleted until a legal professional has reviewed the retention policy. Export your data first if you want a copy.',
        )}
        split
      >
        <div className="flex max-w-xl flex-col gap-4">
          <p>
            {t(
              'PIF documentation may have to be kept for ten years after the last batch of a product is placed on the market, and billing records for the statutory accounting period.',
            )}
          </p>
          {closure ? (
            <div className="flex flex-col items-start gap-3" data-testid="closure-request">
              <Badge tone="warning">
                {t('Closure requested {date}: awaiting the retention policy decision', {
                  date: when(closure.created_at),
                })}
              </Badge>
              {isOwner && (
                <ActionForm action={cancelAccountClosure}>
                  <input type="hidden" name="request_id" value={closure.id} />
                  <Button variant="secondary">{t('Cancel closure request')}</Button>
                </ActionForm>
              )}
            </div>
          ) : isOwner ? (
            <ActionForm action={requestAccountClosure} testId="closure-form">
              <Field label={t('Reason (optional)')}>
                <Textarea name="reason" rows={2} maxLength={1000} />
              </Field>
              <label className="flex items-start gap-2">
                <input type="checkbox" name="confirm" required className="mt-1 accent-plum-700" />
                <span>{t('I want to request closure of this organisation’s account.')}</span>
              </label>
              <div>
                <Button variant="danger">{t('Request account closure')}</Button>
              </div>
            </ActionForm>
          ) : (
            <p className="text-muted">{t('Only an owner can request account closure.')}</p>
          )}
        </div>
      </Section>
    </div>
  );
}
