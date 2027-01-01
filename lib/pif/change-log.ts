/**
 * Turns rows of the change history and the audit log into readable entries. No database access
 * (lib/pif/change-log-load.ts reads the rows and the names). Identifiers, hashes, storage details and
 * scan results are never part of an entry.
 */
import type { Translate } from '@/lib/i18n/translate';
import { FIELDS, MARKET_NAME, WORDS } from './change-log-fields';
import { CLAIM_LABEL, parseClaimCategories } from './claims';

export type Values = Record<string, unknown>;
export type HistoryRow = {
  table_name: string;
  row_id: string;
  operation: 'insert' | 'update' | 'delete';
  changed_fields: string[];
  old_values: Values | null;
  new_values: Values | null;
  actor_user_id: string | null;
  created_at: string;
};
export type AuditRow = {
  action: string;
  actor_user_id: string | null;
  target_table: string | null;
  target_id: string | null;
  created_at: string;
};

/** Everything needed to name things. Filled only from what the signed-in user may read. */
export type Names = {
  products: Map<string, string>;
  formulations: Map<string, { product_id: string; version_no: number }>;
  records: Map<string, { product_id: string; market: string }>;
  persons: Map<string, string>;
  sections: Map<string, string>;
  ingredients: Map<string, { formulation_id: string; inci_name: string }>;
  documents: Map<string, { original_filename: string; pif_record_id: string | null; pif_version_id: string | null }>;
  versions: Map<string, { label: string; pif_record_id: string }>;
  people: Map<string, string>;
};
export const emptyNames = (): Names => ({
  products: new Map(),
  formulations: new Map(),
  records: new Map(),
  persons: new Map(),
  sections: new Map(),
  ingredients: new Map(),
  documents: new Map(),
  versions: new Map(),
  people: new Map(),
});

export type FieldChange = {
  label: string;
  before: string;
  after: string;
  /** The ingredient it belongs to. */ item?: string;
};
export type Entry = {
  at: string;
  sentence: string;
  actor: string;
  changes: FieldChange[];
  productId: string | null;
  /** Ingredient rows saved together become one entry. */
  group?: { key: string; items: string[]; write: (items: string[]) => string };
};

export const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

function display(field: string, v: unknown, names: Names, t: Translate): string {
  if (v === null || v === undefined || v === '') return '';
  if (field === 'archived_at' || field === 'deletion_requested_at') return t('Yes');
  if (typeof v === 'boolean') return v ? t('Yes') : t('No');
  if (Array.isArray(v))
    return v
      .filter((m) => Object.hasOwn(MARKET_NAME, String(m)))
      .map((m) => t(MARKET_NAME[String(m)]))
      .join(', ');
  if (field === 'claim_categories')
    return parseClaimCategories(v)
      .map((k) => t(CLAIM_LABEL[k]))
      .join(', ');
  // A reference is shown by its name only; an identifier is never shown.
  if (field === 'responsible_person_id') return names.persons.get(text(v)) ?? t('Name not available');
  if (field === 'formulation_id') {
    const f = names.formulations.get(text(v));
    return f ? t('Version {number}', { number: f.version_no }) : t('Version not available');
  }
  // An unknown code is not shown as it is stored.
  if (field in WORDS) return text(v) in WORDS[field] ? t(WORDS[field][text(v)]) : t('Not known');
  return text(v);
}

function diff(table: string, before: Values, after: Values, names: Names, t: Translate): FieldChange[] {
  return Object.keys(FIELDS[table])
    .filter((f) => f in before || f in after)
    .map((f) => ({
      label: t(FIELDS[table][f]),
      before: display(f, before[f], names, t),
      after: display(f, after[f], names, t),
    }))
    .filter((c) => c.before !== c.after);
}

/** "Method of manufacture changed in Oat Cream, Great Britain", or a summary for several fields. */
function changeSentence(c: FieldChange[], place: { product: string; market?: string }, t: Translate): string {
  const vars = { ...place, market: place.market ?? '' };
  if (c.length > 1)
    return place.market
      ? t.n(
          c.length,
          '{count} field changed in {product}, {market}',
          '{count} fields changed in {product}, {market}',
          vars,
        )
      : t.n(c.length, '{count} field changed in {product}', '{count} fields changed in {product}', vars);
  const v = { ...vars, field: c[0].label };
  if (place.market) {
    if (!c[0].before) return t('{field} added in {product}, {market}', v);
    if (!c[0].after) return t('{field} removed in {product}, {market}', v);
    return t('{field} changed in {product}, {market}', v);
  }
  if (!c[0].before) return t('{field} added in {product}', v);
  if (!c[0].after) return t('{field} removed in {product}', v);
  return t('{field} changed in {product}', v);
}

/** One row of change_history as an entry, or null when there is nothing a reader needs to see. */
export function describeChange(r: HistoryRow, names: Names, t: Translate): Entry | null {
  const before = r.old_values ?? {};
  const after = r.new_values ?? {};
  const now = { ...before, ...after };
  const person = (id: unknown) =>
    typeof id === 'string' ? names.people.get(id) || t('Name not available') : t('Person not recorded');
  const entry = (sentence: string, more: Partial<Entry> = {}): Entry => ({
    at: r.created_at,
    sentence,
    actor: person(r.actor_user_id),
    changes: [],
    productId: null,
    ...more,
  });
  const productName = (id: string | null | undefined) =>
    (id && names.products.get(id)) || t('a product that is no longer listed');
  const marketName = (m: unknown) => (text(m) in MARKET_NAME ? t(MARKET_NAME[text(m)]) : t('Market not known'));
  const place = (recordId: unknown) => {
    const rec = names.records.get(text(recordId));
    return rec
      ? {
          productId: rec.product_id,
          product: productName(rec.product_id),
          market: marketName(rec.market),
        }
      : null;
  };

  switch (r.table_name) {
    case 'products': {
      const product = names.products.get(r.row_id) ?? (text(now.name) || productName(null));
      if (r.operation === 'insert') return entry(t('{product} added', { product }), { productId: r.row_id });
      if (r.operation === 'delete') return entry(t('{product} deleted', { product }), { productId: r.row_id });
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      if (changes.length === 1 && 'archived_at' in after) {
        return entry(after.archived_at ? t('{product} archived', { product }) : t('{product} restored', { product }), {
          productId: r.row_id,
        });
      }
      return entry(changeSentence(changes, { product }, t), { changes, productId: r.row_id });
    }
    case 'product_formulations': {
      const known = names.formulations.get(r.row_id);
      const productId = known?.product_id ?? (text(now.product_id) || null);
      const number = known?.version_no ?? (Number(now.version_no) || 0);
      const vars = { number, product: productName(productId) };
      if (r.operation === 'insert')
        return entry(t('Formula version {number} created for {product}', vars), { productId });
      if (r.operation === 'delete')
        return entry(t('Formula version {number} deleted for {product}', vars), { productId });
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      return entry(t('Formula version {number} changed for {product}', vars), { changes, productId });
    }
    case 'ingredients': {
      const known = names.ingredients.get(r.row_id);
      const formulationId = text(now.formulation_id) || known?.formulation_id || '';
      const productId = names.formulations.get(formulationId)?.product_id ?? null;
      const product = productName(productId);
      const item = text(now.inci_name) || known?.inci_name || t('Name not available');
      const changes = r.operation === 'update' ? diff(r.table_name, before, after, names, t) : [];
      if (r.operation === 'update' && !changes.length) return null;
      const write = (items: string[]) => {
        const v = { ingredient: items[0], product };
        const n = items.length;
        if (r.operation === 'insert')
          return n === 1
            ? t('{ingredient} added to the formula of {product}', v)
            : t.n(
                n,
                '{count} ingredient added to the formula of {product}',
                '{count} ingredients added to the formula of {product}',
                v,
              );
        if (r.operation === 'delete')
          return n === 1
            ? t('{ingredient} removed from the formula of {product}', v)
            : t.n(
                n,
                '{count} ingredient removed from the formula of {product}',
                '{count} ingredients removed from the formula of {product}',
                v,
              );
        return n === 1
          ? t('{ingredient} changed in the formula of {product}', v)
          : t.n(
              n,
              '{count} ingredient changed in the formula of {product}',
              '{count} ingredients changed in the formula of {product}',
              v,
            );
      };
      return entry(write([item]), {
        productId,
        changes: changes.map((c) => ({ ...c, item })),
        // Only rows of one save (one transaction) have the same time, operation and formula.
        group: {
          key: [r.created_at, r.operation, formulationId, r.actor_user_id].join(' '),
          items: [item],
          write,
        },
      });
    }
    case 'pif_records': {
      const at = place(r.row_id);
      const productId = at?.productId ?? (text(now.product_id) || null);
      const where = at ?? { product: productName(productId), market: marketName(now.market) };
      if (r.operation === 'insert') return entry(t('PIF started for {product}, {market}', where), { productId });
      if (r.operation === 'delete') return entry(t('PIF deleted for {product}, {market}', where), { productId });
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      return entry(changeSentence(changes, where, t), {
        changes,
        productId,
        // Statuses are set by the server after a check, not typed by a person.
        ...(r.actor_user_id ? {} : { actor: t('Recorded automatically') }),
      });
    }
    case 'pif_sections': {
      const was = (before.data ?? {}) as Values;
      const is = (after.data ?? {}) as Values;
      const changes = r.operation === 'update' ? diff(r.table_name, was, is, names, t) : [];
      if (!changes.length) return null;
      const at = place(names.sections.get(r.row_id) ?? now.pif_record_id);
      const where = at ?? { product: productName(null) };
      return entry(changeSentence(changes, where, t), { changes, productId: at?.productId ?? null });
    }
    case 'pif_documents': {
      const doc = names.documents.get(r.row_id);
      const file = doc?.original_filename || text(now.original_filename) || t('Name not available');
      const at = place(doc?.pif_record_id ?? now.pif_record_id);
      const productId = at?.productId ?? null;
      const version = names.versions.get(doc?.pif_version_id ?? text(now.pif_version_id));
      if (r.operation === 'insert') {
        if (now.kind === 'generated_pif') {
          const actor = r.actor_user_id ? person(r.actor_user_id) : t('Recorded automatically');
          return at && version
            ? entry(
                t('PDF of version {version} generated for {product}, {market}', { ...at, version: version.label }),
                { productId, actor },
              )
            : entry(t('PDF generated: {file}', { file }), { productId, actor });
        }
        const actor = person(r.actor_user_id ?? now.uploaded_by);
        return at
          ? entry(t('Upload of {file} started for {product}, {market}', { ...at, file }), { productId, actor })
          : entry(t('Upload of {file} started', { file }), { productId, actor });
      }
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      const by = (id: unknown) => person(r.actor_user_id ?? id);
      if ('deletion_requested_at' in after)
        return after.deletion_requested_at
          ? entry(t('Deletion requested for {file}', { file }), { productId, actor: by(after.deletion_requested_by) })
          : entry(t('Deletion request cancelled for {file}', { file }), { productId });
      if (after.cpsr_signed_declaration === true)
        return entry(t('{file} declared as a complete, signed CPSR', { file }), {
          productId,
          actor: by(after.cpsr_declared_by),
        });
      if (after.status === 'integrity_failed')
        return entry(t('{file} withheld after an integrity check', { file }), {
          productId,
          actor: t('Recorded automatically'),
        });
      if ('status' in after)
        return entry(
          after.status === 'available'
            ? t('{file} passed the file check and is available', { file })
            : after.status === 'rejected'
              ? t('{file} was rejected by the file check', { file })
              : t('Status changed for {file}', { file }),
          { productId, actor: t('Recorded automatically') },
        );
      return entry(t('Details changed for {file}', { file }), { changes, productId });
    }
    case 'responsible_persons': {
      const name = names.persons.get(r.row_id) ?? (text(now.name) || t('Name not available'));
      if (r.operation === 'insert') return entry(t('Responsible Person added: {name}', { name }));
      if (r.operation === 'delete') return entry(t('Responsible Person deleted: {name}', { name }));
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      if (changes.length === 1 && 'archived_at' in after)
        return entry(
          after.archived_at
            ? t('Responsible Person archived: {name}', { name })
            : t('Responsible Person restored: {name}', { name }),
        );
      return entry(t('Responsible Person details changed: {name}', { name }), { changes });
    }
    case 'organisation_members': {
      if (r.operation === 'update') {
        const changes = diff(r.table_name, before, after, names, t);
        return changes.length ? entry(t('Role of a user changed'), { changes }) : null;
      }
      const name = names.people.get(text(now.user_id));
      const role = display('role', now.role, names, t);
      if (r.operation === 'insert')
        return entry(
          name
            ? t('{name} joined with the role {role}', { name, role })
            : t('A user joined with the role {role}', { role }),
        );
      return entry(
        name ? t('{name} was removed from the organisation', { name }) : t('A user was removed from the organisation'),
      );
    }
    case 'organisations': {
      const changes = diff(r.table_name, before, after, names, t);
      if (!changes.length) return null;
      return entry(t('Business details changed'), { changes });
    }
    default:
      return null;
  }
}

/** Account activity shown to admins and owners. Actions not listed here are not shown. */
export const ACTIVITY: Record<string, string> = {
  /* i18n */
  'document.downloaded': 'File downloaded',
  'pif.generation_requested': 'Generation of a PIF requested',
  'pif_export.requested': 'Export package requested',
  'pif_export.downloaded': 'Export package downloaded',
  'invitation.created': 'Invitation created',
  'invitation.accepted': 'Invitation accepted',
  'invitation.revoked': 'Invitation withdrawn',
  'data_export.requested': 'Export of all organisation data requested',
  'data_export.downloaded': 'Export of all organisation data downloaded',
  'account_closure.requested': 'Account closure requested',
  'account_closure.cancelled': 'Account closure request cancelled',
  'ai.consent_given': 'Consent to AI processing given',
  'ai.consent_withdrawn': 'Consent to AI processing withdrawn',
};

export function describeActivity(r: AuditRow, names: Names, t: Translate): Entry | null {
  if (!Object.hasOwn(ACTIVITY, r.action)) return null;
  const doc = r.target_table === 'pif_documents' ? names.documents.get(r.target_id ?? '') : undefined;
  return {
    at: r.created_at,
    sentence:
      r.action === 'document.downloaded' && doc
        ? t('{file} downloaded', { file: doc.original_filename })
        : t(ACTIVITY[r.action]),
    actor: r.actor_user_id ? names.people.get(r.actor_user_id) || t('Name not available') : t('Recorded automatically'),
    changes: [],
    productId: null,
  };
}
