import { Badge } from '@/components/ui/form';
import { AlertIcon, CheckIcon } from '@/components/ui/icons';
import type { Translate } from '@/lib/i18n/translate';
import type { DocumentationStatus } from '@/lib/regulatory/status';

/* prettier-ignore */
const LABEL = { /* i18n */
  incomplete: 'Incomplete PIF',
  documentation_supplied: 'All required documentation supplied',
} as const;

/**
 * The one status tag of a PIF: its documentation state. Presence only, never a determination. It has no
 * server import, so the dashboard table can use it in the browser.
 */
export function StatusTag({ t, status }: { t: Translate; status: DocumentationStatus }) {
  const supplied = status === 'documentation_supplied';
  const Icon = supplied ? CheckIcon : AlertIcon;
  return (
    <span data-testid="record-status">
      <Badge tone={supplied ? 'info' : 'warning'} icon={<Icon className="h-3.5 w-3.5 shrink-0 stroke-2" />}>
        {t(LABEL[status])}
      </Badge>
    </span>
  );
}
