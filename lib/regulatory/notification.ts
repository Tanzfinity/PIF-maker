/**
 * Market-specific product notification references (owner review of Milestone 5, item A).
 *
 * Great Britain: SCPN (Submit Cosmetic Product Notification). Northern Ireland and the European
 * Union: CPNP (Cosmetic Products Notification Portal). The mapping is part of the draft regulatory
 * profiles and awaits qualified review like them.
 *
 * The reference is the customer's own record of a notification they made. PIF Studio never
 * creates, submits or checks a notification and never invents a reference. A reference counts as
 * belonging to the PIF's market only when the customer has explicitly confirmed it
 * (`notification_system` in step 2); the server refuses a reference or confirmation that names the
 * other system (also enforced in the database, migration 2000). Existing references entered before
 * this rule are never relabelled: they are shown as "not confirmed" until the customer confirms.
 */
export type Market = 'GB' | 'NI' | 'EU';
export type NotificationSystem = 'SCPN' | 'CPNP';
export type NotificationStatus = 'none' | 'confirmed' | 'unconfirmed' | 'conflict';

export const NOTIFICATION_SYSTEM: Record<Market, NotificationSystem> = { GB: 'SCPN', NI: 'CPNP', EU: 'CPNP' };

export const NOTIFICATION_SYSTEM_NAME: Record<NotificationSystem, string> = {
  SCPN: 'Submit Cosmetic Product Notification (SCPN)',
  CPNP: 'Cosmetic Products Notification Portal (CPNP)',
};

const MARKET_NAME: Record<Market, string> = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'the European Union' };

const SYSTEMS: NotificationSystem[] = ['SCPN', 'CPNP'];

/** Systems named in the reference text, as whole words ("SCPN-123", "cpnp 456"). */
export function mentionedSystems(reference: string | null | undefined): NotificationSystem[] {
  const text = reference ?? '';
  return SYSTEMS.filter((s) => new RegExp(`(^|[^A-Za-z0-9])${s}([^A-Za-z0-9]|$)`, 'i').test(text));
}

export type NotificationAssessment = {
  status: NotificationStatus;
  expected: NotificationSystem;
  reference: string | null;
  /** The system the reference belongs to, only when confirmed for this market. */
  system: NotificationSystem | null;
};

export function assessNotification(
  market: Market,
  reference: string | null | undefined,
  confirmedSystem: string | null | undefined,
): NotificationAssessment {
  const expected = NOTIFICATION_SYSTEM[market];
  const ref = reference?.trim() ? reference.trim() : null;
  const confirmed = confirmedSystem?.trim() || null;
  if (!ref) return { status: 'none', expected, reference: null, system: null };
  const other = mentionedSystems(ref).some((s) => s !== expected);
  if (other || (confirmed && confirmed !== expected))
    return { status: 'conflict', expected, reference: ref, system: null };
  if (confirmed === expected) return { status: 'confirmed', expected, reference: ref, system: expected };
  return { status: 'unconfirmed', expected, reference: ref, system: null };
}

/** Field label for the wizard, the draft preview and the PIF. */
export function notificationLabel(a: Pick<NotificationAssessment, 'status' | 'expected'>): string {
  switch (a.status) {
    case 'confirmed':
    case 'none':
      return `${a.expected} notification reference`;
    case 'unconfirmed':
      return 'Notification reference (not confirmed for this market)';
    case 'conflict':
      return 'Notification reference (does not match this market)';
  }
}

/** Explanation printed next to the reference; never implies PIF Studio made or checked a notification. */
export function notificationNote(market: Market, a: NotificationAssessment): string {
  const where = MARKET_NAME[market];
  switch (a.status) {
    case 'confirmed':
      return `Recorded by the business as its ${a.expected} reference for ${where}. PIF Studio does not submit or check notifications.`;
    case 'none':
      return `No ${a.expected} reference has been recorded. PIF Studio does not submit or check notifications.`;
    case 'unconfirmed':
      return `Shown as entered. The business has not confirmed that this is its ${a.expected} reference for ${where}.`;
    case 'conflict':
      return `Shown as entered. It names a different notification system from the ${a.expected}, which applies to ${where} in this profile. The business must check it.`;
  }
}

/** Completeness message for BUSINESS.NOTIFICATION (non-blocking, "info"). */
export function notificationCheck(market: Market, a: NotificationAssessment): { pass: boolean; message?: string } {
  const where = MARKET_NAME[market];
  switch (a.status) {
    case 'confirmed':
      return { pass: true };
    case 'none':
      return { pass: false, message: `Record the ${a.expected} notification reference when you have one.` };
    case 'unconfirmed':
      return {
        pass: false,
        message: `Confirm that the notification reference entered is your ${a.expected} reference for ${where}.`,
      };
    case 'conflict':
      return {
        pass: false,
        message: `The notification reference does not match ${where}, where the ${a.expected} applies. Check and correct it.`,
      };
  }
}
