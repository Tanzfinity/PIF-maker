import { ActionForm } from '@/components/forms/action-form';
import { Button, Card } from '@/components/ui/form';
import { formatDate } from '@/components/dashboard/format';
import { getT } from '@/lib/i18n/server';
import { AI_SCOPE_TITLES } from '@/lib/ai/disclosure';
import { withdrawAiConsent } from '@/app/(dashboard)/dashboard/_actions/ai';

export type ConsentRow = { scope: keyof typeof AI_SCOPE_TITLES; accepted_at: string };

/** Earlier AI consents that were never withdrawn. They authorise nothing; admins can withdraw them. */
export async function EarlierAiConsents({
  organisationId,
  consents,
  isAdmin,
}: {
  organisationId: string;
  consents: ConsentRow[];
  isAdmin: boolean;
}) {
  if (!consents.length) return null;
  const t = await getT();
  return (
    <Card title={t('Earlier AI consent')}>
      <p className="mb-3 text-sm" data-testid="ai-consent-status">
        {t(
          'AI processing is not available in PIF Studio. The consent below was given earlier and has no effect. You can withdraw it.',
        )}
      </p>
      <ul className="flex flex-col gap-4">
        {consents.map((c) => (
          <li key={c.scope} className="border-t border-line pt-4" data-testid={`consent-${c.scope}`}>
            <h3 className="text-sm font-medium">{t(AI_SCOPE_TITLES[c.scope])}</h3>
            <p className="mb-2 text-sm text-muted">
              {t('Agreed {date}', { date: formatDate(t.locale, c.accepted_at) })}
            </p>
            {isAdmin ? (
              <ActionForm action={withdrawAiConsent}>
                <input type="hidden" name="organisation_id" value={organisationId} />
                <input type="hidden" name="scope" value={c.scope} />
                <Button variant="secondary">{t('Withdraw')}</Button>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted">{t('Only an owner or admin can change this.')}</p>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
