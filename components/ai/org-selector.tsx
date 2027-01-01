import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, Select } from '@/components/ui/form';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { getT } from '@/lib/i18n/server';
import type { Membership } from '@/lib/auth/session';
import { selectOrganisation } from '@/app/(dashboard)/dashboard/_actions/organisation';

/** Explicit organisation choice (D23, SEC-L9). Shown only with several memberships. */
export async function OrgSelector({
  memberships,
  selected,
}: {
  memberships: Membership[];
  selected: Membership | null;
}) {
  if (memberships.length < 2) return null;
  const t = await getT();
  return (
    <Card title={t('Working organisation')}>
      <p className="mb-3 text-sm text-muted">
        {t('You belong to several organisations. Everything you do acts for the organisation you choose here.')}{' '}
        {selected
          ? t('Selected now: {name}.', { name: selected.organisationName })
          : t('No organisation is selected yet.')}
      </p>
      <ActionForm
        action={selectOrganisation}
        className="flex flex-wrap items-end gap-2"
        testId="org-selector"
        leavesOrganisation
      >
        <Select name="organisation_id" defaultValue={selected?.organisationId ?? ''} aria-label={t('Organisation')}>
          <option value="" disabled>
            {t('Choose an organisation')}
          </option>
          {memberships.map((m) => (
            <option key={m.organisationId} value={m.organisationId}>
              {m.organisationName} ({t(ROLE_LABEL[m.role])})
            </option>
          ))}
        </Select>
        <Button variant="secondary">{t('Use this organisation')}</Button>
      </ActionForm>
    </Card>
  );
}
