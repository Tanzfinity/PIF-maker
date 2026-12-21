import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { ButtonLink } from '@/components/ui/button-link';
import { Badge, Button, Card, Field, PageTitle, Textarea } from '@/components/ui/form';
import { TabLinks } from '@/components/ui/tabs';
import { hasRole } from '@/lib/auth/session';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { currentOrg, selectedOrganisation } from '@/lib/pif/context';
import { serviceClient } from '@/lib/database/service';
import { getUser } from '@/lib/auth/session';
import { AiConsentPanel, type ConsentRow, type UsageSummary } from '@/components/ai/consent-panel';
import { OrgSelector } from '@/components/ai/org-selector';
import { cancelAccountClosure, downloadExport, requestAccountClosure, requestDataExport } from '../_actions/settings';

export const metadata: Metadata = { title: 'Settings' };

const fmt = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
        new Date(iso),
      )
    : '—';
const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`;

const REQUEST_STATUS: Record<string, string> = {
  received: 'Received',
  processing: 'Being prepared',
  completed: 'Ready',
  failed: 'Failed',
  cancelled: 'Cancelled',
  awaiting_legal_review: 'Recorded: awaiting the retention policy decision',
};

export default async function SettingsPage() {
  const { org } = await currentOrg();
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
  // AI settings act for the explicitly selected organisation (D23), never a default.
  const { selected, memberships } = await selectedOrganisation();
  let ai: { consents: ConsentRow[]; usage: UsageSummary | null } | null = null;
  if (selected) {
    const user = await getUser();
    const [{ data: consents }, usage] = await Promise.all([
      db
        .from('organisation_ai_consents')
        .select('scope, disclosure_version, accepted_at, withdrawn_at')
        .eq('organisation_id', selected.organisationId)
        .is('withdrawn_at', null),
      serviceClient().rpc('ai_usage_summary', { p_org: selected.organisationId, p_actor: user?.id }),
    ]);
    ai = { consents: (consents ?? []) as ConsentRow[], usage: (usage.data as UsageSummary | null) ?? null };
  }
  const env = serverEnv();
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
    <div className="flex max-w-4xl flex-col gap-6">
      <PageTitle description="Organisation settings, assistant consent, storage, data export and account closure.">
        Settings
      </PageTitle>
      <TabLinks
        label="Settings sections"
        items={[
          { label: 'Organisation settings', href: '/dashboard/settings', current: true },
          { label: 'Your account', href: '/dashboard/settings/account' },
        ]}
      />

      <Card title="Your account">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">Your name and password are managed on your account page.</p>
          <ButtonLink href="/dashboard/settings/account" variant="secondary">
            Manage your account
          </ButtonLink>
        </div>
      </Card>

      <OrgSelector memberships={memberships} selected={selected} />
      {selected && ai && (
        <AiConsentPanel
          organisationId={selected.organisationId}
          consents={ai.consents}
          isAdmin={hasRole(selected.role, 'admin')}
          platformEnabled={env.AI_EXTERNAL_PROCESSING_ENABLED}
          usage={ai.usage}
          runLimit={ai.usage?.subscriber ? env.AI_RUNS_PER_MONTH_SUBSCRIBER : env.AI_RUNS_PER_MONTH_FREE}
        />
      )}

      <Card title="Storage">
        <p className="text-sm" data-testid="storage-usage">
          {mb(used)} used of {mb(quota)} included storage.
        </p>
        <p className="mt-1 text-xs text-muted">
          The storage allowance is a provisional figure and may change before launch. Generated PIFs do not count
          towards it.
        </p>
      </Card>

      <Card title="Export your data">
        <p className="mb-3 text-sm text-muted">
          A ZIP file with your business, product, formulation and PIF data (as JSON) and every original document exactly
          as uploaded, with its SHA-256 checksum. Owners and admins can request it; the download link works for{' '}
          {serverEnv().EXPORT_LINK_DAYS} days.
        </p>
        {isAdmin ? (
          <>
            <ActionForm action={requestDataExport}>
              <div>
                <Button>Request a data export</Button>
              </div>
            </ActionForm>
            <ul className="mt-4 flex flex-col gap-2 text-sm" data-testid="exports">
              {exports.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2">
                  <span>
                    Requested {fmt(r.created_at)} · {REQUEST_STATUS[r.status] ?? r.status}
                    {r.export_size_bytes ? ` · ${mb(r.export_size_bytes)}` : ''}
                  </span>
                  {r.status === 'completed' && r.export_expires_at && new Date(r.export_expires_at) > new Date() && (
                    <ActionForm action={downloadExport} className="contents">
                      <input type="hidden" name="request_id" value={r.id} />
                      <Button variant="secondary">Download</Button>
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted">Ask an owner or admin of your organisation to request an export.</p>
        )}
      </Card>

      <Card title="Close your account">
        <p className="text-sm text-muted">
          Closing an account is separate from deleting documents. PIF documentation may have to be kept for ten years
          after the last batch of a product is placed on the market, and billing records for the statutory accounting
          period. A closure request is recorded now; no data is deleted until the retention policy has been reviewed by
          a legal professional. Export your data first if you want a copy.
        </p>
        {closure ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm" data-testid="closure-request">
            <Badge tone="warning">
              Closure requested {fmt(closure.created_at)}: awaiting the retention policy decision
            </Badge>
            {isOwner && (
              <ActionForm action={cancelAccountClosure} className="contents">
                <input type="hidden" name="request_id" value={closure.id} />
                <Button variant="secondary">Cancel closure request</Button>
              </ActionForm>
            )}
          </div>
        ) : isOwner ? (
          <ActionForm action={requestAccountClosure} className="mt-3 flex flex-col gap-3" testId="closure-form">
            <Field label="Reason (optional)">
              <Textarea name="reason" rows={2} maxLength={1000} />
            </Field>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="confirm" required className="mt-1" />
              <span>I want to request closure of this organisation’s account.</span>
            </label>
            <div>
              <Button variant="danger">Request account closure</Button>
            </div>
          </ActionForm>
        ) : (
          <p className="mt-3 text-sm text-muted">Only an owner can request account closure.</p>
        )}
      </Card>

      <Card title="How long information is kept">
        <p className="mb-3 text-sm text-muted">
          These policies are proposals pending legal review. Nothing is deleted automatically.
        </p>
        <table className="w-full text-left text-sm" data-testid="retention-policies">
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1">Information</th>
              <th>Proposed handling</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {(policies ?? []).map((p) => (
              <tr key={p.key} className="border-t border-line align-top">
                <td className="py-2">{String(p.key).replaceAll('_', ' ')}</td>
                <td className="py-2">
                  {p.description}
                  {p.proposed_minimum ? ` Proposed minimum: ${p.proposed_minimum}.` : ''}
                </td>
                <td className="py-2">{p.status === 'pending_legal_review' ? 'Pending legal review' : p.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
