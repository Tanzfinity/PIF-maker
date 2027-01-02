/**
 * A finished label. The customer finishes it once its checklist is filled in; the mark stored then is compared with the
 * present content, so a label that changed afterwards is a draft again until it is finished again.
 */
import { createHash } from 'node:crypto';
import { checkLabel, formulaMark, ingredientList, type LabelInput } from './label';
import type { LabelSize } from './template';

/** Changes with everything printed on the label. */
export function labelMark(l: LabelInput, size: LabelSize): string {
  const person = l.person && [l.person.name, l.person.address, l.person.country];
  // The printed list as well: formulaMark ignores letter case, the label does not.
  const list = ingredientList(l.formula ?? [], l.details.allergens).items;
  const content = [
    l.brand,
    l.productName,
    person,
    formulaMark(l.formula),
    list,
    Object.entries(l.details).sort(),
    size,
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** `changed`: it was finished, and something is different now. `open`: the checklist is not filled in, also when
 * only time passed, such as a best before month. */
export function labelState(l: LabelInput, size: LabelSize, finishedMark: string | null) {
  if (finishedMark && finishedMark !== labelMark(l, size)) return 'changed';
  if (checkLabel(l).some((c) => !c.done)) return 'open';
  return finishedMark ? 'finished' : 'ready';
}
