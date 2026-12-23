import { ActionForm } from '@/components/forms/action-form';
import { Button, Card } from '@/components/ui/form';
import { AI_SCOPE_TITLES } from '@/lib/ai/disclosure';
import { withdrawAiConsent } from '@/app/(dashboard)/dashboard/_actions/ai';

export type ConsentRow = { scope: keyof typeof AI_SCOPE_TITLES; accepted_at: string };

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso));

/** Earlier AI consents that were never withdrawn. They authorise nothing; admins can withdraw them. */
export function EarlierAiConsents({
  organisationId,
  consents,
  isAdmin,
}: {
  organisationId: string;
  consents: ConsentRow[];
  isAdmin: boolean;
}) {
  if (!consents.length) return null;
  return (
    <Card title="Earlier AI consent">
      <p className="mb-3 text-sm" data-testid="ai-consent-status">
        AI processing is not available in PIF Studio. The consent below was given earlier and has no effect. You can
        withdraw it.
      </p>
      <ul className="flex flex-col gap-4">
        {consents.map((c) => (
          <li key={c.scope} className="rounded border border-line p-3" data-testid={`consent-${c.scope}`}>
            <h3 className="text-sm font-medium">{AI_SCOPE_TITLES[c.scope]}</h3>
            <p className="mb-2 text-sm text-muted">Agreed {fmt(c.accepted_at)}</p>
            {isAdmin ? (
              <ActionForm action={withdrawAiConsent}>
                <input type="hidden" name="organisation_id" value={organisationId} />
                <input type="hidden" name="scope" value={c.scope} />
                <Button variant="secondary">Withdraw</Button>
              </ActionForm>
            ) : (
              <p className="text-xs text-muted">Only an owner or admin can change this.</p>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
