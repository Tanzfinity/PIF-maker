/**
 * Presentation helpers for the "PIF Sections — x of 7 complete" counter and the step ticks
 * (Batch 2B, correction C1). They only read the result of the existing completeness checker
 * (lib/regulatory/completeness): no rule, query or stored value is added or changed.
 */
import { STEPS } from '@/lib/pif/steps';

export type StepProgress = Record<number, { required: number; done: number }>;

/** The step with no required items of its own: it reviews the whole PIF. */
export const REVIEW_STEP = 7;

/**
 * Steps 1–6 count as complete when every required item on the step is present (a step with no
 * required items has nothing missing). Step 7 (Review) counts as complete only when the checker's
 * existing `supplied` result is true: no required item is missing anywhere in the PIF and the CPSR is
 * declared signed — the same condition as "All required documentation supplied". Any required item
 * the checker places on step 7 must also be present. Presence only; never a compliance or safety
 * determination.
 */
export function stepComplete(step: number, progress: StepProgress, supplied = false): boolean {
  const p = progress[step];
  const ownItemsPresent = p ? p.done === p.required : true;
  return step === REVIEW_STEP ? supplied && ownItemsPresent : ownItemsPresent;
}

/** How many of the seven steps are complete, by the definition above. */
export function stepsCompleteCount(progress: StepProgress, supplied = false): number {
  return STEPS.filter((s) => stepComplete(s.step, progress, supplied)).length;
}
