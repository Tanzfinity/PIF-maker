import { Badge } from '@/components/ui/form';
import {
  recordStatuses,
  type CpsrStatus,
  type DocumentationStatus,
  type LifecycleStatus,
} from '@/lib/regulatory/status';

export function StatusBadges(r: {
  lifecycle_status: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status: CpsrStatus;
}) {
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="record-status">
      {recordStatuses(r).map((s) => (
        <Badge key={s.label} tone={s.tone}>
          {s.label}
        </Badge>
      ))}
    </span>
  );
}
