import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card } from '@/components/ui/form';
import { AI_DISCLOSURE_POINTS, AI_DISCLOSURE_VERSION, AI_SCOPE_TEXT } from '@/lib/ai/disclosure';
import { giveAiConsent, withdrawAiConsent } from '@/app/(dashboard)/dashboard/_actions/ai';
import { plural } from '@/lib/regulatory/completeness/v1';

export type ConsentRow = {
  scope: 'general_documents' | 'formulation_data';
  disclosure_version: string;
  accepted_at: string;
  withdrawn_at: string | null;
};

export type UsageSummary = {
  runs_this_month: number;
  documents_processed_this_month?: number;
  cache_hits_this_month: number;
  refusals_this_month: number;
  blocked_this_month: number;
  cost_micro_gbp_this_month: number;
  subscriber: boolean;
};

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso));

export function AiConsentPanel({
  organisationId,
  consents,
  isAdmin,
  platformEnabled,
  usage,
  runLimit,
}: {
  organisationId: string;
  consents: ConsentRow[];
  isAdmin: boolean;
  platformEnabled: boolean;
  usage: UsageSummary | null;
  runLimit: number;
}) {
  return (
    <Card title="AI processing">
      <p className="mb-2 text-sm" data-testid="ai-platform-status">
        {platformEnabled
          ? 'The assistant is available on this platform for the data your organisation agrees to below.'
          : 'AI processing is switched off on this platform. No document is sent to any AI service.'}
      </p>
      <p className="mb-3 text-xs text-ink/60">Notice version {AI_DISCLOSURE_VERSION} (draft, awaiting legal review).</p>
      <ul className="mb-4 list-disc pl-5 text-sm text-ink/80">
        {AI_DISCLOSURE_POINTS.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <div className="flex flex-col gap-4">
        {(['general_documents', 'formulation_data'] as const).map((scope) => {
          const c = consents.find((x) => x.scope === scope && !x.withdrawn_at);
          const current = c?.disclosure_version === AI_DISCLOSURE_VERSION;
          return (
            <div key={scope} className="rounded border border-ink/10 p-3" data-testid={`consent-${scope}`}>
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">{AI_SCOPE_TEXT[scope].title}</h3>
                {c && current ? (
                  <Badge tone="info">Agreed {fmt(c.accepted_at)}</Badge>
                ) : c ? (
                  <Badge tone="warning">Agreed to an older notice: review needed</Badge>
                ) : (
                  <Badge>Not agreed</Badge>
                )}
              </div>
              <p className="mb-2 text-sm text-ink/70">{AI_SCOPE_TEXT[scope].body}</p>
              {isAdmin ? (
                c && current ? (
                  <ActionForm action={withdrawAiConsent} className="flex flex-col gap-2">
                    <input type="hidden" name="organisation_id" value={organisationId} />
                    <input type="hidden" name="scope" value={scope} />
                    <div>
                      <Button variant="secondary">Withdraw</Button>
                    </div>
                  </ActionForm>
                ) : (
                  <ActionForm action={giveAiConsent} className="flex flex-col gap-2">
                    <input type="hidden" name="organisation_id" value={organisationId} />
                    <input type="hidden" name="scope" value={scope} />
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name="acknowledge" value="yes" required className="mt-1" />
                      <span>I have read the notice above and agree for my organisation.</span>
                    </label>
                    <div>
                      <Button>Agree</Button>
                    </div>
                  </ActionForm>
                )
              ) : (
                <p className="text-xs text-ink/60">Only an owner or admin can change this.</p>
              )}
            </div>
          );
        })}
      </div>
      {usage && (
        <p className="mt-4 text-sm" data-testid="ai-usage">
          This month: {usage.runs_this_month} of {runLimit} assistant requests used
          {usage.documents_processed_this_month !== undefined
            ? `, on ${plural(usage.documents_processed_this_month, 'document', 'documents')}`
            : ''}
          {usage.cache_hits_this_month ? `, ${usage.cache_hits_this_month} answered from earlier results` : ''}
          {usage.blocked_this_month
            ? `, ${plural(usage.blocked_this_month, 'answer', 'answers')} withheld by our checks`
            : ''}
          . The allowance is a provisional figure.
        </p>
      )}
    </Card>
  );
}
