import { getT } from '@/lib/i18n/server';
import { StatusTag } from './status-tag';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

/** The status tag on server pages. */
export async function StatusBadges({
  documentation_status: status,
}: {
  lifecycle_status?: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status?: CpsrStatus;
}) {
  const t = await getT();
  return <StatusTag t={t} status={status} />;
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
