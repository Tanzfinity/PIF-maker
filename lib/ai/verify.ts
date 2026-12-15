/**
 * Turns a schema-valid model output into reviewable suggestions, and refuses anything that cannot
 * be traced to the source (anti-fabrication) or that breaks the regulatory language rules.
 *
 *  - Every value must come with a quote that occurs in the document text. Quotes are matched after
 *    normalising whitespace, case and typographic punctuation. A quote found on a different page is
 *    kept with the corrected page and flagged; a quote found nowhere drops the item.
 *  - Extracted values must occur in their quote (or, for long descriptive fields, on the page).
 *    Values are kept exactly as written: nothing is converted or rounded. Ingredient concentrations
 *    are parsed by deterministic code, never taken from the model.
 *  - AI-written text (summaries, notes) that asserts status is withheld. Verbatim document text is
 *    kept as an attributed quotation and flagged.
 *  - If the document looked like it contained injected instructions, every suggestion is flagged
 *    and its confidence capped.
 * Pure functions: no I/O, fully unit-tested.
 */
import { parsePercent } from '@/lib/pif/csv';
import { containsAssertion } from './language';
import {
  FIELD_LABEL,
  FIELD_TARGETS,
  KIND_STEP,
  type ClassificationOutput,
  type ExtractionField,
  type ExtractionOutput,
  type IngredientOutput,
  type SummaryOutput,
  type TaskId,
} from './tasks';
import { STEPS, DOCUMENT_KIND_LABEL } from '@/lib/pif/steps';

export type Evidence = { document_id: string; page: number; quote: string };

export type SuggestionDraft = {
  engine: TaskId;
  target: 'section_field' | 'ingredient' | 'note';
  target_step: number | null;
  target_field: string | null;
  label: string;
  proposed: unknown;
  evidence: Evidence[];
  confidence: number | null;
  flags: string[];
  formulation_id: string | null;
};

export type VerifyStats = { items: number; unverified_dropped: number; blocked_assertions: number };

export type VerifyContext = {
  documentId: string;
  pages: string[];
  recordId: string | null;
  formulationId: string | null;
  injectionSuspected: boolean;
};

export function normalise(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The 1-based page on which `quote` occurs (preferring `page`), or null. */
export function locateQuote(pages: string[], page: number, quote: string): number | null {
  const q = normalise(quote);
  if (q.length < 2) return null;
  const norm = pages.map(normalise);
  if (page >= 1 && page <= norm.length && norm[page - 1].includes(q)) return page;
  const i = norm.findIndex((p) => p.includes(q));
  return i === -1 ? null : i + 1;
}

const LONG_FIELDS: ReadonlySet<ExtractionField> = new Set([
  'product_description',
  'manufacturing_method',
  'gmp_statement',
  'claims',
  'intended_purpose',
]);

/** Wizard field length limits (lib/pif/steps.ts). A longer value becomes a note instead. */
const FIELD_MAX: Record<string, number> = {
  name: 200,
  brand: 200,
  category: 100,
  product_type: 100,
  intended_purpose: 2000,
  description: 5000,
  manufacturer_name: 200,
  manufacturer_address: 500,
  manufacturer_country: 2,
  method: 10000,
  manufacturing_site: 500,
  gmp_statement: 5000,
  gmp_standard: 200,
  claims: 5000,
  animal_testing_statement: 2000,
};

const COUNTRY_CODES: Record<string, string> = {
  'united kingdom': 'GB',
  uk: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  ireland: 'IE',
  france: 'FR',
  germany: 'DE',
  italy: 'IT',
  spain: 'ES',
  netherlands: 'NL',
  belgium: 'BE',
  poland: 'PL',
  portugal: 'PT',
  austria: 'AT',
  denmark: 'DK',
  sweden: 'SE',
  finland: 'FI',
};

function countryCode(value: string): string | null {
  const v = value.trim();
  if (/^[A-Z]{2}$/.test(v)) return v;
  return COUNTRY_CODES[v.toLowerCase()] ?? null;
}

function finalise(d: SuggestionDraft, ctx: VerifyContext): SuggestionDraft {
  const flags = new Set(d.flags);
  let confidence = d.confidence;
  if (ctx.injectionSuspected) {
    flags.add('injection_suspected');
    confidence = confidence === null ? null : Math.min(confidence, 0.5);
  }
  if (confidence !== null && confidence < 0.6) flags.add('low_confidence');
  return { ...d, confidence, flags: [...flags] };
}

function base(engine: TaskId): Pick<SuggestionDraft, 'engine' | 'formulation_id'> {
  return { engine, formulation_id: null };
}

export function verifyExtraction(out: ExtractionOutput, ctx: VerifyContext) {
  const stats: VerifyStats = { items: 0, unverified_dropped: 0, blocked_assertions: 0 };
  const suggestions: SuggestionDraft[] = [];
  const kept: ExtractionOutput['fields'] = [];
  for (const f of out.fields) {
    const page = locateQuote(ctx.pages, f.page, f.quote);
    const value = f.value.trim();
    const inQuote = normalise(f.quote).includes(normalise(value));
    const onPage = page !== null && normalise(ctx.pages[page - 1]).includes(normalise(value));
    if (page === null || !(inQuote || (LONG_FIELDS.has(f.field) && onPage))) {
      stats.unverified_dropped++;
      continue;
    }
    const flags: string[] = [];
    if (page !== f.page) flags.push('page_corrected');
    // Verbatim customer text that makes a status statement stays a quotation, flagged.
    if (containsAssertion(value)) flags.push('quoted_status_wording');
    const evidence = [{ document_id: ctx.documentId, page, quote: f.quote.slice(0, 400) }];
    kept.push({ ...f, page });
    stats.items++;
    const target = FIELD_TARGETS[f.field];
    let fieldValue: string | null = value;
    if (target?.field === 'manufacturer_country') fieldValue = countryCode(value);
    if (target && ctx.recordId && fieldValue && fieldValue.length <= (FIELD_MAX[target.field] ?? 5000)) {
      suggestions.push(
        finalise(
          {
            ...base('document_extraction'),
            target: 'section_field',
            target_step: target.step,
            target_field: target.field,
            label: target.label,
            proposed: fieldValue,
            evidence,
            confidence: f.confidence,
            flags,
          },
          ctx,
        ),
      );
    } else {
      suggestions.push(
        finalise(
          {
            ...base('document_extraction'),
            target: 'note',
            target_step: null,
            target_field: null,
            label: FIELD_LABEL[f.field],
            proposed: { text: value, kind: 'extracted_fact', field: f.field },
            evidence,
            confidence: f.confidence,
            flags,
          },
          ctx,
        ),
      );
    }
  }
  // Missing information reported by the engine: the field names come from a fixed list.
  const uncertain = out.uncertainties.filter((u) => {
    if (containsAssertion(u.note)) {
      stats.blocked_assertions++;
      return false;
    }
    return true;
  });
  if (out.not_found.length || uncertain.length) {
    suggestions.push(
      finalise(
        {
          ...base('document_extraction'),
          target: 'note',
          target_step: null,
          target_field: null,
          label: 'Not found or unclear in this document',
          proposed: {
            kind: 'missing_information',
            not_found: [...new Set(out.not_found)].map((f) => FIELD_LABEL[f]),
            uncertain: uncertain.map((u) => ({ field: FIELD_LABEL[u.field], note: u.note })),
          },
          evidence: [],
          confidence: null,
          flags: ['ai_written'],
        },
        ctx,
      ),
    );
  }
  return { suggestions, stats, stored: { ...out, fields: kept, uncertainties: uncertain } };
}

const UNIT = /(%\s*w\/w|%\s*v\/v|ppm|mg\/kg|%)/i;

/** The ingredient table's unit for a concentration as written (default %). */
export function concentrationUnit(original: string | null): '%' | '% w/w' | '% v/v' | 'ppm' | 'mg/kg' {
  const m = original ? UNIT.exec(original)?.[1].toLowerCase().replace(/\s+/g, '') : undefined;
  if (m === '%w/w') return '% w/w';
  if (m === '%v/v') return '% v/v';
  if (m === 'ppm' || m === 'mg/kg') return m;
  return '%';
}

export function verifyIngredients(out: IngredientOutput, ctx: VerifyContext) {
  const stats: VerifyStats = { items: 0, unverified_dropped: 0, blocked_assertions: 0 };
  const suggestions: SuggestionDraft[] = [];
  const kept: IngredientOutput['ingredients'] = [];
  for (const i of out.ingredients) {
    const page = locateQuote(ctx.pages, i.page, i.quote);
    const q = normalise(i.quote);
    const ok =
      page !== null &&
      q.includes(normalise(i.inci_name)) &&
      (i.concentration_original === null || q.includes(normalise(i.concentration_original))) &&
      (i.trade_name === null || q.includes(normalise(i.trade_name)));
    if (!ok || !ctx.formulationId) {
      stats.unverified_dropped++;
      continue;
    }
    const original = i.concentration_original?.trim() ?? null;
    const unit = concentrationUnit(original);
    const numeric = original && unit.startsWith('%') ? parsePercent(original.replace(UNIT, '').trim()) : null;
    const flags: string[] = [];
    if (page !== i.page) flags.push('page_corrected');
    if (original && numeric === null) flags.push('concentration_not_parsed');
    kept.push({ ...i, page });
    stats.items++;
    suggestions.push(
      finalise(
        {
          engine: 'ingredient_extraction',
          formulation_id: ctx.formulationId,
          target: 'ingredient',
          target_step: null,
          target_field: null,
          label: i.inci_name.trim(),
          proposed: {
            inci_name: i.inci_name.trim(),
            trade_name: i.trade_name?.trim() || null,
            concentration_original: original,
            concentration_value: numeric,
            concentration_unit: unit,
            function: i.function?.trim() || null,
          },
          evidence: [{ document_id: ctx.documentId, page, quote: i.quote.slice(0, 400) }],
          confidence: i.confidence,
          flags,
        },
        ctx,
      ),
    );
  }
  const uncertain = out.uncertainties.filter((u) => {
    if (containsAssertion(u.note)) {
      stats.blocked_assertions++;
      return false;
    }
    return true;
  });
  if (uncertain.length) {
    suggestions.push(
      finalise(
        {
          engine: 'ingredient_extraction',
          formulation_id: null,
          target: 'note',
          target_step: null,
          target_field: null,
          label: 'Unclear ingredient entries',
          proposed: {
            kind: 'missing_information',
            uncertain: uncertain.map((u) => ({ field: u.inci_name, note: u.note })),
          },
          evidence: [],
          confidence: null,
          flags: ['ai_written'],
        },
        ctx,
      ),
    );
  }
  return { suggestions, stats, stored: { ...out, ingredients: kept, uncertainties: uncertain } };
}

export function verifyClassification(out: ClassificationOutput, ctx: VerifyContext, currentKind: string) {
  const stats: VerifyStats = { items: 0, unverified_dropped: 0, blocked_assertions: 0 };
  const page = locateQuote(ctx.pages, out.page, out.quote);
  if (page === null) {
    stats.unverified_dropped++;
    return { suggestions: [], stats, stored: null };
  }
  stats.items++;
  const step = KIND_STEP[out.suggested_kind] ?? 5;
  const stepTitle = STEPS.find((s) => s.step === step)?.title ?? '';
  const kindLabel = DOCUMENT_KIND_LABEL[out.suggested_kind] ?? out.suggested_kind.replace(/_/g, ' ');
  const suggestion = finalise(
    {
      ...base('document_classification'),
      target: 'note',
      target_step: null,
      target_field: null,
      label: 'Document type and PIF section',
      proposed: {
        kind: 'classification',
        suggested_kind: out.suggested_kind,
        suggested_kind_label: kindLabel,
        suggested_step: step,
        suggested_step_title: stepTitle,
        matches_upload: out.suggested_kind === currentKind,
      },
      evidence: [{ document_id: ctx.documentId, page, quote: out.quote.slice(0, 400) }],
      confidence: out.confidence,
      flags: out.suggested_kind === currentKind ? [] : ['differs_from_upload'],
    },
    ctx,
  );
  return { suggestions: [suggestion], stats, stored: { ...out, page } };
}

export function verifySummary(out: SummaryOutput, ctx: VerifyContext) {
  const stats: VerifyStats = { items: 0, unverified_dropped: 0, blocked_assertions: 0 };
  const points: { point: string; page: number; quote: string; confidence: number }[] = [];
  for (const p of out.points) {
    const page = locateQuote(ctx.pages, p.page, p.quote);
    if (page === null) {
      stats.unverified_dropped++;
      continue;
    }
    // The point itself is AI-written: a status assertion withholds it (fails closed).
    if (containsAssertion(p.point)) {
      stats.blocked_assertions++;
      continue;
    }
    points.push({ ...p, page });
    stats.items++;
  }
  const limitations = out.limitations.filter((l) => {
    if (containsAssertion(l)) {
      stats.blocked_assertions++;
      return false;
    }
    return true;
  });
  if (!points.length) return { suggestions: [], stats, stored: { points, limitations } };
  const suggestion = finalise(
    {
      ...base('evidence_summary'),
      target: 'note',
      target_step: null,
      target_field: null,
      label: 'Evidence summary',
      proposed: { kind: 'summary', points: points.map((p) => ({ point: p.point, page: p.page })), limitations },
      evidence: points.map((p) => ({ document_id: ctx.documentId, page: p.page, quote: p.quote.slice(0, 400) })),
      confidence: Math.min(...points.map((p) => p.confidence)),
      flags: ['ai_written'],
    },
    ctx,
  );
  return { suggestions: [suggestion], stats, stored: { points, limitations } };
}
