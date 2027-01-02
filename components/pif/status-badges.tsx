import { Badge } from '@/components/ui/form';
import { getT } from '@/lib/i18n/server';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

/* prettier-ignore */
const LABEL = { /* i18n */
  incomplete: 'Incomplete PIF',
  documentation_supplied: 'All required documentation supplied',
} as const;

/** The one status tag of a PIF: its documentation state. Presence only, never a determination. */
export async function StatusBadges({
  documentation_status: status,
}: {
  lifecycle_status?: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status?: CpsrStatus;
}) {
  const t = await getT();
  return (
    <span
      data-testid="record-status"
      className={status === 'incomplete' ? 'whitespace-nowrap' : 'min-[1400px]:whitespace-nowrap'}
    >
      <Badge tone={status === 'documentation_supplied' ? 'info' : 'warning'}>{t(LABEL[status])}</Badge>
    </span>
  );
}

/* prettier-ignore */
const CPSR_NOTE = { /* i18n */
  missing: 'Professional CPSR missing',
  uploaded_pending_declaration: 'CPSR declaration not confirmed',
} as const;

/** The CPSR fact as plain text beside the tag; nothing once the CPSR is uploaded and declared signed. */
export async function CpsrNote({ status }: { status: CpsrStatus }) {
  const t = await getT();
  if (status === 'uploaded_declared_signed') return null;
  return (
    <span data-testid="cpsr-note" className="text-sm text-muted">
      {t(CPSR_NOTE[status])}
    </span>
  );
}
