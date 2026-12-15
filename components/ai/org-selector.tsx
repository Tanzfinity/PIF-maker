import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, Select } from '@/components/ui/form';
import type { Membership } from '@/lib/auth/session';
import { selectOrganisation } from '@/app/(dashboard)/dashboard/_actions/organisation';

/** Explicit organisation choice (D23, SEC-L9). Shown only with several memberships. */
export function OrgSelector({ memberships, selected }: { memberships: Membership[]; selected: Membership | null }) {
  if (memberships.length < 2) return null;
  return (
    <Card title="Working organisation">
      <p className="mb-3 text-sm text-ink/70">
        You belong to several organisations. Everything you do, including the assistant, acts for the organisation you
        choose here, with that organisation’s own consent and allowance.
        {selected ? ` Currently: ${selected.organisationName}.` : ' No organisation is selected yet.'}
      </p>
      <ActionForm action={selectOrganisation} className="flex flex-wrap items-end gap-2" testId="org-selector">
        <Select name="organisation_id" defaultValue={selected?.organisationId ?? ''} aria-label="Organisation">
          <option value="" disabled>
            Choose an organisation
          </option>
          {memberships.map((m) => (
            <option key={m.organisationId} value={m.organisationId}>
              {m.organisationName} ({m.role})
            </option>
          ))}
        </Select>
        <Button variant="secondary">Use this organisation</Button>
      </ActionForm>
    </Card>
  );
}
