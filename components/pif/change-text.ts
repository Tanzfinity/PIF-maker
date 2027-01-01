import type { Translate } from '@/lib/i18n/translate';
import { CLAIM_LABEL } from '@/lib/pif/claims';
import type { ChangeItem } from '@/lib/regulatory/materiality/v1';
import { message } from './messages';

/** Readable names of the fields that lib/regulatory/materiality compares. */
const FIELD: Record<string, string> = {
  /* i18n */
  market: 'Market',
  'product.name': 'Product name',
  'product.type': 'Product type',
  'product.category': 'Category',
  'product.intendedPurpose': 'Intended purpose and use',
  'manufacturer.name': 'Manufacturer',
  'manufacturer.site': 'Manufacturing site',
  'responsiblePerson.name': 'Responsible Person name',
  'responsiblePerson.country': 'Responsible Person country',
};

/** What changed since the last version, as a sentence. Presentation only: the item decides nothing here. */
export function changeText(t: Translate, i: ChangeItem): string {
  if (i.classification !== 'material_change') return message(t, i.explanation);
  const claim = i.area === 'claims' ? (i.new ?? i.old) : null;
  if (claim) {
    const name = t(CLAIM_LABEL[claim] ?? claim);
    return i.new ? t('Claim category added: {name}.', { name }) : t('Claim category removed: {name}.', { name });
  }
  if (!FIELD[i.path]) return message(t, i.explanation);
  const empty = t('nothing entered');
  return t('{field} changed from “{from}” to “{to}”.', {
    field: t(FIELD[i.path]),
    from: i.old ?? empty,
    to: i.new ?? empty,
  });
}
