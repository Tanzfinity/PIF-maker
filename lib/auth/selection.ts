/**
 * Which organisation a signed-in user is working for (Milestone 6 Stage 1, SEC-H1, SEC-L9).
 *
 * One rule for every page and action:
 *   - exactly one membership: that organisation (there is nothing to choose);
 *   - several memberships: only an explicit, still-valid selection counts;
 *   - otherwise: nothing is selected, and the user is asked to choose.
 * There is never an automatic "first membership", so a new membership (for example an accepted
 * invitation) can never silently change the organisation someone is working in.
 *
 * Pure function: unit-tested in tests/unit/selection.test.ts.
 */
export type SelectableMembership = { organisationId: string };

export type Selection<M extends SelectableMembership> =
  | { selected: M; reason: 'only_membership' | 'explicit' }
  | { selected: null; reason: 'no_membership' | 'choice_required' };

export function resolveSelection<M extends SelectableMembership>(
  memberships: readonly M[],
  chosenOrganisationId: string | null | undefined,
): Selection<M> {
  if (memberships.length === 0) return { selected: null, reason: 'no_membership' };
  const chosen = chosenOrganisationId ? memberships.find((m) => m.organisationId === chosenOrganisationId) : undefined;
  if (chosen) return { selected: chosen, reason: 'explicit' };
  if (memberships.length === 1) return { selected: memberships[0], reason: 'only_membership' };
  return { selected: null, reason: 'choice_required' };
}

/** Cookie holding the explicit selection. httpOnly; validated against memberships on every read. */
export const ORG_COOKIE = 'pif_org';
export const ORG_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
