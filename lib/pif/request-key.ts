/**
 * The key of one press of "Generate PIF" (WP3, migration 3930; approved specification §9.1). It joins the random
 * value of the form shown with a hash of everything the customer sent, so the same press sent again has the same
 * key and gets its first answer, and a changed choice is a new request.
 */
import { createHash } from 'node:crypto';
import type { Declaration } from '@/lib/regulatory/materiality/v1';

export function requestKey(
  formKey: string,
  /** `token` also names the kind of credit that was shown. */
  sent: { token: string; items: string; declarations: Declaration[]; confirmCharge: boolean },
): string {
  const choices = [
    sent.token,
    sent.items,
    sent.declarations.map((d) => [d.key, d.reason, d.confirmed === true]),
    sent.confirmCharge,
  ];
  return `gen_${formKey}_${createHash('sha256').update(JSON.stringify(choices)).digest('hex')}`;
}
