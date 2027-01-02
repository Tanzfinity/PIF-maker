/**
 * Final PIF document template (Milestone 5). Pure function: snapshot + generation metadata → HTML.
 * The renderer (lib/pdf/render.ts) prints it with Chromium.
 *
 * Wording rules (docs/compliance/regulatory-risks.md §4): the document never states or implies that
 * the product is safe, compliant, approved or certified, or that PIF Studio verified anything. It
 * records which information and documents were supplied (presence only), clearly separates that
 * from professional verification, and refers to the original CPSR in the export package instead
 * of reproducing or altering it. Every fixed sentence is checked by the assertion detector in
 * tests/unit/pdf-template.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FinalSnapshot, SnapshotDocument } from '@/lib/pif/snapshot';
import { snapshotCpsr } from '@/lib/pif/snapshot';
import { CPSR_DETAIL, PLATFORM_DISCLAIMER, STATUS_TEXT, SUPPLIED_EXPLANATION } from '@/lib/regulatory/status';
import { notificationLabel, notificationNote } from '@/lib/regulatory/notification';
import { truncateGraphemes } from '@/lib/text/graphemes';
import { esc, h, multiline, raw, type Raw } from './html';

export const TEMPLATE_VERSION = 'pif-template-v1';

export const MARKET_NAME = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' } as const;

/** Who a document came from, in words, when no name was given (public.document_source_type). */
const SOURCE_LABEL: Record<string, string> = {
  safety_assessor: 'Safety assessor',
  manufacturer: 'Manufacturer',
  supplier: 'Supplier',
  laboratory: 'Laboratory',
  customer: 'Uploaded by the business',
  other: 'Other',
};

export type VersionHistoryEntry = {
  label: string;
  createdAt: string;
  chargeType: string;
  changes: number;
};

export type RenderMeta = {
  versionId: string;
  recordId: string;
  majorNo: number;
  minorNo: number;
  chargeType: string;
  rendition: number;
  generatedAt: string;
  generationJobId: string;
  contentHash: string;
  materialHash: string;
  materialityRulesVersion: string;
  history: VersionHistoryEntry[];
};

/** Sections in order. `id` anchors the PDF outline and the contents page numbers. */
export const SECTIONS = [
  { id: 's1', title: 'Product identification and description' },
  { id: 's2', title: 'Responsible Person and manufacturer' },
  { id: 's3', title: 'Market and regulatory profile' },
  { id: 's4', title: 'Product formula' },
  { id: 's5', title: 'Method of manufacture and Good Manufacturing Practice' },
  { id: 's6', title: 'Cosmetic Product Safety Report (CPSR) and safety documentation' },
  { id: 's7', title: 'Proof of claimed effects' },
  { id: 's8', title: 'Animal testing information' },
  { id: 's9', title: 'Supporting document index' },
  { id: 's10', title: 'Documentation completeness record' },
  { id: 's11', title: 'Version and generation information' },
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

/** A section heading as printed (also used to find each section's page for the contents page). */
export const sectionHeading = (n: number) => `${n}. ${SECTIONS[n - 1].title}`;

export const PIF_FIXED_TEXT = {
  coverTitle: 'Product Information File',
  /** Describes generation eligibility only (ADR 0005); it is not a verification statement. */
  finalStatus:
    'Final PIF generated — required blocking documentation supplied. This is not a compliance or safety determination.',
  documentationStatus: 'Required blocking documentation supplied. This is not a compliance or safety determination.',
  pifReferenceNote: 'Identifies this product’s PIF. It stays the same for every version of this PIF.',
  versionIdNote: 'Identifies this version only. Each generated version has its own identifier.',
  notVerified:
    'This document organises information and documents supplied by the business named on this page. PIF Studio checked that the required items are present. It did not review their content and did not verify the product, the formula, the claims or the CPSR. It is not a certificate.',
  profileDraft:
    'The completeness rules in this profile are drafts awaiting review by a qualified professional. They list what this platform checks for; they are not a statement of everything the law requires.',
  cpsrReference:
    'The CPSR is not reproduced in this document. The original file, exactly as uploaded and byte-identical, is supplied as a separate file in the export package at the location below. Its integrity can be checked against the SHA-256 fingerprint shown here and in SHA256SUMS.',
  cpsrProfessional:
    'The CPSR (Part A, safety information, and Part B, safety assessment) must be prepared and signed by a suitably qualified safety assessor. PIF Studio does not prepare, review or approve it.',
  signatureNote:
    'A digital signature was detected in the file. Its presence is recorded; its validity has not been checked.',
  retention:
    'The Responsible Person must keep the Product Information File readily accessible at the address shown in this document, and keep it for ten years after the last batch of the product was placed on the market.',
  claimsNote:
    'Claim categories organise the claims and their evidence. Listing a claim or its evidence here does not mean that the claim has been substantiated or reviewed.',
  completenessNote:
    'The table records the presence checks that were run when this version was generated. A pass means the information or document was present; it is not an assessment of its content.',
} as const;

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }).format(new Date(iso)) : '';
const fmtDateTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
    timeZoneName: 'short',
  }).format(new Date(iso));

export function formatBytes(n: number) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Unit tokens recognised at the end of a value as typed, longest first. */
const UNIT_TOKENS = ['% w/w', '% v/v', '% w/v', 'mg/kg', 'ppm', '%'] as const;
const squash = (t: string) => t.replace(/\s+/g, '').toLowerCase();

/**
 * "3.5 % w/w", "120 ppm". Display only: the customer's value is printed exactly as entered and the
 * stored data is never changed. When the value as typed already ends with the unit ("<0.03 %",
 * "0.5%"), the unit is not printed a second time. When it ends with part of the unit ("4 %" with
 * "% w/w"), only the rest is added ("4 % w/w"). When it ends with a different unit, the value is
 * kept and the recorded unit follows in brackets, so nothing is hidden.
 */
export function formatConcentration(value: string | null | undefined, unit: string | null | undefined) {
  const v = (value ?? '').trim();
  if (!v) return '';
  const u = (unit ?? '').trim();
  if (!u) return v;
  const squashed = squash(v);
  const typed = UNIT_TOKENS.find((t) => squashed.endsWith(squash(t)));
  if (!typed) return `${v} ${u}`;
  const su = squash(u);
  const st = squash(typed);
  if (su === st) return v;
  if (su.startsWith(st)) {
    const rest = u.replace(/\s+/g, ' ').slice(typed.length).trim();
    return rest ? `${v} ${rest}` : v;
  }
  return `${v} (${u})`;
}

/**
 * Prints a package path or check identifier as one searchable string. Line breaks are allowed only
 * after "/", "_", "-" and "." (a zero-width <wbr>, which adds no character to the text layer), so
 * words are not split in the middle unless a single segment is wider than the column.
 */
function breakable(text: string, cls: 'path' | 'id'): Raw {
  const parts = text.split(/(?<=[/_.-])/);
  return raw(`<code class="${cls}">${parts.map(esc).join('<wbr>')}</code>`);
}
const path = (p: string) => breakable(p, 'path');

const versionLabel = (m: RenderMeta) => `${m.majorNo}.${m.minorNo}`;
const CHARGE_LABEL: Record<string, string> = {
  credit: 'New major version',
  plan: 'New major version',
  free_minor_revision: 'Minor revision',
  free_correction: 'Correction',
  rerender: 'Re-render',
};

const NOT_PROVIDED = raw('<span class="missing">Not provided</span>');
/**
 * An optional table cell with no value prints a dash: an empty cell produces no table-cell tag in the
 * PDF, which breaks the table structure for assistive technology (PDF/UA-1 7.2).
 */
const EMPTY = raw('<span class="none">–</span>');
const cell = (v: string | null | undefined): Raw | string => (v && v.trim() ? v : EMPTY);

function value(v: string | null | undefined): Raw | string {
  return v && v.trim() ? multiline(v) : NOT_PROVIDED;
}

function rows(items: [string, Raw | string | null | undefined][]): Raw {
  return h`<table class="kv"><tbody>${items.map(
    ([k, v]) => h`<tr><th scope="row">${k}</th><td>${typeof v === 'string' || v == null ? value(v) : v}</td></tr>`,
  )}</tbody></table>`;
}

/** Market-specific label; snapshots taken before the Milestone 5 review keep the generic label. */
function notificationRow(s: FinalSnapshot): [string, Raw | string | null] {
  const a = s.notification;
  if (!a) return ['Notification reference', s.notificationReference];
  const note = h`<span class="note">${notificationNote(s.market, a)}</span>`;
  return [notificationLabel(a), a.reference ? h`${a.reference}${note}` : h`${NOT_PROVIDED}${note}`];
}

function section(id: SectionId, n: number, body: Raw): Raw {
  const s = SECTIONS.find((x) => x.id === id)!;
  return h`<section id="${id}" class="section">
  <h2><span class="num">${n}.</span> ${s.title}</h2>
  ${body}
</section>`;
}

function docLine(d: SnapshotDocument): Raw {
  return h`<li><strong>${d.filename}</strong> — ${d.kindLabel}; uploaded ${fmtDate(d.uploadedAt)}; package file
    ${path(d.packagePath)}</li>`;
}

function docsOfKind(s: FinalSnapshot, kinds: string[]): Raw {
  const list = s.documents.filter((d) => kinds.includes(d.kind));
  if (!list.length) return h`<p class="muted">No document of this type was supplied.</p>`;
  return h`<ul class="docs">${list.map(docLine)}</ul>`;
}

const ALL_FACES: [string, number, string?][] = [
  ['Inter-Regular.woff2', 400],
  ['Inter-Italic.woff2', 400, 'italic'],
  ['Inter-SemiBold.woff2', 600],
  ['Inter-Bold.woff2', 700],
];

export function fontFace(faces: [string, number, string?][] = ALL_FACES): string {
  const dir = join(process.cwd(), 'templates', 'pif', 'fonts');
  const face = (file: string, weight: number, style = 'normal') =>
    `@font-face{font-family:'Inter PIF';font-style:${style};font-weight:${weight};font-display:block;` +
    `src:url(data:font/woff2;base64,${readFileSync(join(dir, file)).toString('base64')}) format('woff2');}`;
  return faces.map(([file, weight, style]) => face(file, weight, style)).join('\n');
}

let fontCss: string | null = null;
let footerFontCss: string | null = null;

const CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
html { font-family: 'Inter PIF', sans-serif; font-size: 9.5pt; color: #303C35; line-height: 1.45;
  /* Glyph alternates (contextual forms, tabular figures, ligatures) have no Unicode mapping in the
     PDF and break copying and searching, so they are switched off. */
  font-variant-ligatures: none; font-feature-settings: 'calt' 0, 'liga' 0, 'case' 0, 'tnum' 0, 'zero' 0;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; overflow-wrap: break-word; hyphens: manual; }
h1, h2, h3 { color: #303C35; line-height: 1.25; hyphens: none; break-after: avoid; page-break-after: avoid; }
h2 { font-size: 13pt; font-weight: 700; margin: 0 0 8pt; padding-bottom: 4pt; border-bottom: 1.5pt solid #728575; }
h2 .num { color: #728575; }
h3 { font-size: 10.5pt; font-weight: 600; margin: 12pt 0 4pt; }
p { margin: 0 0 6pt; }
code, .hash { font-family: 'Inter PIF', sans-serif; font-size: 8pt; hyphens: none; }
/* Hex fingerprints have no words, so they may break anywhere. */
.hash { overflow-wrap: anywhere; word-break: break-all; }
/* Paths and identifiers break only at the <wbr> after a separator; overflow-wrap is the last resort
   for a single segment wider than the column. */
code.path, code.id { word-break: normal; overflow-wrap: break-word; }
code.uuid { white-space: nowrap; }
.note { display: block; font-size: 8pt; color: #5d6a62; margin-top: 1pt; }
table.checks { table-layout: fixed; }
table.checks col.c-check { width: 31%; }
table.checks col.c-section { width: 16%; }
table.checks col.c-level { width: 10%; }
table.checks col.c-result { width: 12%; }
table.checks col.c-note { width: 31%; }
.muted { color: #5d6a62; }
.none { color: #8c968f; }
.missing { color: #8a2c1d; font-style: italic; }
.section { margin-bottom: 16pt; }
.section + .section { break-before: auto; }
.major { break-before: page; }
table { width: 100%; border-collapse: collapse; margin: 4pt 0 8pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 3.5pt 5pt; border-bottom: 0.5pt solid #d6dbd3; }
thead th { background: #E9EDE6; font-weight: 600; font-size: 8.5pt; }
table.kv th { width: 32%; font-weight: 600; color: #4b5850; background: none; }
table.data td, table.data th { font-size: 8.5pt; }
td.n, th.n { text-align: right; white-space: nowrap; }
.nowrap { white-space: nowrap; }
table.index tbody.doc { break-inside: avoid; page-break-inside: avoid; }
table.index tr:not(.sub) td { border-bottom: none; padding-bottom: 1pt; }
table.index tr.sub td { color: #4b5850; font-size: 8pt; padding-top: 0; padding-left: 7%; }
.callout { border: 0.75pt solid #728575; background: #F7F6F2; padding: 8pt 10pt; margin: 8pt 0; break-inside: avoid; }
.callout.warn { border-color: #b5703a; background: #fbf3ea; }
.callout h3 { margin-top: 0; }
ul { margin: 0 0 6pt; padding-left: 14pt; }
ul.docs li { margin-bottom: 3pt; }
.cover { break-after: page; min-height: 240mm; display: flex; flex-direction: column; }
.cover .brandline { font-size: 9pt; letter-spacing: 0.08em; text-transform: uppercase; color: #728575; font-weight: 600; }
.cover h1 { font-size: 26pt; font-weight: 700; margin: 6pt 0 2pt; }
.cover .product { font-size: 20pt; font-weight: 600; margin: 18pt 0 4pt; overflow-wrap: anywhere; }
.cover .status { margin: 14pt 0; padding: 8pt 10pt; background: #E9EDE6; border-left: 3pt solid #728575; font-weight: 600; }
.cover table.kv th { width: 36%; }
.cover .foot { margin-top: auto; font-size: 8pt; color: #5d6a62; }
.toc { break-after: page; }
.toc ol { list-style: none; padding: 0; margin: 0; }
.toc li { padding: 4pt 0; border-bottom: 0.5pt solid #d6dbd3; }
.toc li a { display: flex; align-items: baseline; color: inherit; text-decoration: none; }
.toc li .t { flex: 1; }
.toc li .p { width: 14mm; text-align: right; }
`;

/** The document title (HTML title, PDF Info Title and XMP dc:title). */
export const pdfTitle = (s: FinalSnapshot, m: RenderMeta) =>
  `${PIF_FIXED_TEXT.coverTitle} — ${s.product.name} — v${versionLabel(m)}`;

export function renderPifHtml(
  s: FinalSnapshot,
  m: RenderMeta,
  opts: { tocPages?: Partial<Record<SectionId, number>> } = {},
): string {
  fontCss ??= fontFace();
  const cpsr = snapshotCpsr(s);
  const market = MARKET_NAME[s.market];
  const warnings = s.completeness.results.filter((r) => r.outcome === 'fail' && r.severity !== 'info');
  const rp = s.responsiblePerson;

  const cover = h`<section class="cover">
  <div class="brandline">${s.organisationName}</div>
  <h1>${PIF_FIXED_TEXT.coverTitle}</h1>
  <div class="muted">${s.profile.name}</div>
  <div class="product">${s.product.name}</div>
  ${s.product.brand ? h`<div>${s.product.brand}</div>` : ''}
  <div class="status">${PIF_FIXED_TEXT.finalStatus}</div>
  ${rows([
    ['PIF version', `${versionLabel(m)} (${CHARGE_LABEL[m.chargeType] ?? m.chargeType}), rendition ${m.rendition}`],
    ['Generated', fmtDateTime(m.generatedAt)],
    ['Market', market],
    ['Regulatory profile', `${s.profile.name}, version ${s.profile.version} (status: ${s.profile.status})`],
    ['Responsible Person', rp.name],
    ['Responsible Person address', [rp.address, rp.country].filter(Boolean).join('\n') || null],
    ['Manufacturer', s.manufacturer.name],
    ['Formulation version', s.formulation.versionNo ? String(s.formulation.versionNo) : null],
    ['CPSR', cpsr ? h`Original supplied separately:<br>${path(cpsr.packagePath)}` : null],
    [
      'PIF reference',
      h`<code class="uuid">${m.recordId}</code><span class="note">${PIF_FIXED_TEXT.pifReferenceNote}</span>`,
    ],
    [
      'Version identifier',
      h`<code class="uuid">${m.versionId}</code><span class="note">${PIF_FIXED_TEXT.versionIdNote}</span>`,
    ],
  ])}
  <div class="callout"><p>${PIF_FIXED_TEXT.notVerified}</p><p>${PLATFORM_DISCLAIMER}</p></div>
  <div class="foot">${TEMPLATE_VERSION} · content fingerprint <span class="hash">${m.contentHash}</span></div>
</section>`;

  const toc = h`<section class="toc">
  <h2>Contents</h2>
  <ol>${SECTIONS.map(
    (x, i) =>
      h`<li><a href="#${x.id}"><span class="t">${i + 1}. ${x.title}</span><span class="p">${opts.tocPages?.[x.id] ?? '00'}</span></a></li>`,
  )}</ol>
  <div class="callout" style="margin-top:14pt">
    <h3>Files supplied with this PIF</h3>
    <p>This PDF is one part of the PIF export package. The package also contains every supporting document
    listed in section 9 as an original file, byte-identical to the upload, a document index and a SHA-256 manifest
    (<code>manifest.json</code>, <code>SHA256SUMS</code>).</p>
  </div>
</section>`;

  const s1 = section(
    's1',
    1,
    rows([
      ['Product name', s.product.name],
      ['Brand', s.product.brand],
      ['Category', s.product.category],
      ['Product type', s.product.type],
      ['Intended purpose and use', s.product.intendedPurpose],
      ['Description', s.product.description],
      notificationRow(s),
    ]),
  );

  const s2 = section(
    's2',
    2,
    h`<h3>Responsible Person</h3>
  ${rows([
    ['Name', rp.name],
    ['Address', rp.address],
    ['Country', rp.country],
    ['Email', rp.email],
    ['Telephone', rp.phone],
  ])}
  <h3>Manufacturer</h3>
  ${rows([
    ['Name', s.manufacturer.name],
    ['Address', s.manufacturer.address],
    ['Country', s.manufacturer.country],
    ['Manufacturing site', s.manufacturer.site],
  ])}
  <div class="callout"><p>${PIF_FIXED_TEXT.retention}</p></div>`,
  );

  const s3 = section(
    's3',
    3,
    h`${rows([
      ['Selected market', market],
      ['Regulatory profile', s.profile.name],
      ['Profile version and status', `Version ${s.profile.version} — ${s.profile.status}`],
      [
        'Legal basis referenced by the profile',
        s.profile.legalBasis.length ? h`<ul>${s.profile.legalBasis.map((l) => h`<li>${l}</li>`)}</ul>` : null,
      ],
      ['Documentation status', PIF_FIXED_TEXT.documentationStatus],
      ['CPSR status', CPSR_DETAIL[s.completeness.cpsrStatus]],
    ])}
  <div class="callout warn">
    <h3>Documentation completeness is not professional verification</h3>
    <p>${SUPPLIED_EXPLANATION}</p>
    <p>${PIF_FIXED_TEXT.profileDraft}</p>
  </div>`,
  );

  const ingredients = s.ingredients;
  const s4 = section(
    's4',
    4,
    h`${rows([
      [
        'Formulation version',
        s.formulation.versionNo
          ? `${s.formulation.versionNo}${s.formulation.versionLabel ? ` (${s.formulation.versionLabel})` : ''}`
          : null,
      ],
      ['Number of ingredients', String(ingredients.length)],
    ])}
  <table class="data">
    <thead><tr><th>#</th><th>INCI name</th><th>Trade name</th><th>CAS no.</th><th>Concentration</th><th>Function</th><th>Supplier</th></tr></thead>
    <tbody>${ingredients.map(
      (
        i,
        n,
      ) => h`<tr><td class="n">${n + 1}</td><td>${i.inci}</td><td>${cell(i.tradeName)}</td><td class="nowrap">${cell(i.cas)}</td>
        <td class="n">${formatConcentration(i.concentration, i.unit) || NOT_PROVIDED}</td><td>${cell(i.function)}</td><td>${cell(i.supplier)}</td></tr>`,
    )}</tbody>
  </table>
  <p class="muted">Concentrations are printed exactly as entered, with their units.</p>
  ${s.formulation.notes ? h`<h3>Formula notes</h3><p>${multiline(s.formulation.notes)}</p>` : ''}
  <h3>Formula documents</h3>
  ${docsOfKind(s, ['formula_sheet', 'supplier_spec'])}`,
  );

  const s5 = section(
    's5',
    5,
    h`${rows([
      ['Method of manufacture', s.manufacturer.method],
      ['Manufacturing site', s.manufacturer.site],
      ['Statement on Good Manufacturing Practice', s.manufacturer.gmpStatement],
      ['GMP standard followed', s.manufacturer.gmpStandard],
    ])}
  <h3>GMP evidence</h3>
  ${docsOfKind(s, ['gmp'])}`,
  );

  const s6 = section(
    's6',
    6,
    h`<p>${PIF_FIXED_TEXT.cpsrProfessional}</p>
  ${
    cpsr
      ? h`<div class="callout">
    <h3>Original CPSR — supplied as a separate file</h3>
    <p>${PIF_FIXED_TEXT.cpsrReference}</p>
    ${rows([
      ['File name', cpsr.filename],
      ['Location in export package', path(cpsr.packagePath)],
      ['SHA-256 fingerprint', h`<span class="hash">${cpsr.sha256}</span>`],
      ['Size', formatBytes(cpsr.sizeBytes)],
      ['Uploaded', fmtDateTime(cpsr.uploadedAt)],
      ['Safety assessor (as declared)', cpsr.cpsr?.assessorName],
      [
        'Declaration',
        cpsr.cpsr?.declared
          ? `${CPSR_DETAIL.uploaded_declared_signed}${cpsr.cpsr.declaredAt ? ` Declared ${fmtDate(cpsr.cpsr.declaredAt)}.` : ''}`
          : null,
      ],
      [
        'Digital signature',
        cpsr.signaturePresent ? PIF_FIXED_TEXT.signatureNote : 'No digital signature was detected in the file.',
      ],
    ])}
  </div>`
      : h`<p class="missing">${STATUS_TEXT.cpsr_missing.label}</p>`
  }
  <h3>Other safety documentation</h3>
  ${docsOfKind(s, ['stability', 'micro', 'packaging', 'other'])}
  ${s.safetyNotes ? h`<h3>Safety notes</h3><p>${multiline(s.safetyNotes)}</p>` : ''}`,
  );

  const s7 = section(
    's7',
    7,
    h`${rows([
      [
        'Claim categories',
        s.claims.length ? h`<ul>${s.claims.map((c) => h`<li>${c.label}</li>`)}</ul>` : 'No claim categories selected.',
      ],
      ['Claims made', s.claimsText],
    ])}
  <p class="muted">${PIF_FIXED_TEXT.claimsNote}</p>
  <h3>Claims evidence</h3>
  ${docsOfKind(s, ['claims_evidence'])}`,
  );

  const s8 = section(
    's8',
    8,
    h`${rows([
      ['Information on animal testing', s.animalTesting],
      ['Declarations and notes', s.declarationsNotes],
    ])}
  <h3>Animal testing documents</h3>
  ${docsOfKind(s, ['animal_testing'])}`,
  );

  const s9 = section(
    's9',
    9,
    h`<p>Every document below is included in the export package as the original file, byte-identical to the upload.
  Each file can be checked against its SHA-256 fingerprint.</p>
  <table class="data index">
    <thead><tr><th>#</th><th>Document</th><th>Type</th><th>Uploaded</th><th>Source</th><th class="n">Size</th></tr></thead>
    ${s.documents.map(
      (
        d,
        i,
      ) => h`<tbody class="doc"><tr><td class="n">${i + 1}</td><td><strong>${d.filename}</strong>${d.confidential ? h`<br><span class="muted">Confidential</span>` : ''}</td>
        <td>${d.kindLabel}</td><td>${fmtDate(d.uploadedAt)}</td>
        <td>${d.sourceName ?? SOURCE_LABEL[d.sourceType] ?? 'Other'}${d.sourceReference ? h`<br>${d.sourceReference}` : ''}</td>
        <td class="n">${formatBytes(d.sizeBytes)}</td></tr>
        <tr class="sub"><td colspan="6">Package file ${path(d.packagePath)}<br>SHA-256 <span class="hash">${d.sha256}</span></td></tr></tbody>`,
    )}
  </table>`,
  );

  const s10 = section(
    's10',
    10,
    h`<p>${PIF_FIXED_TEXT.completenessNote}</p>
  ${
    warnings.length
      ? h`<div class="callout warn"><h3>Optional information not supplied</h3><ul>${warnings.map(
          (w) => h`<li>${w.message}</li>`,
        )}</ul></div>`
      : ''
  }
  <table class="data checks">
    <colgroup><col class="c-check"><col class="c-section"><col class="c-level"><col class="c-result"><col class="c-note"></colgroup>
    <thead><tr><th>Check</th><th>Section</th><th>Level</th><th>Result</th><th>Note</th></tr></thead>
    <tbody>${s.completeness.results.map(
      (r) => h`<tr><td>${breakable(r.code, 'id')}</td><td>${r.section}</td><td>${r.severity}</td>
        <td>${r.outcome === 'pass' ? 'Present' : r.outcome === 'not_applicable' ? 'Not applicable' : raw('<span class="missing">Not supplied</span>')}</td>
        <td>${r.outcome === 'pass' ? EMPTY : r.message}</td></tr>`,
    )}</tbody>
  </table>
  <p class="muted">Completeness rules ${s.completeness.rulesVersion}; regulatory profile ${s.profile.name}, version ${s.profile.version} (${s.profile.status}).</p>`,
  );

  const s11 = section(
    's11',
    11,
    h`${rows([
      ['PIF version', versionLabel(m)],
      ['Type of version', CHARGE_LABEL[m.chargeType] ?? m.chargeType],
      ['Rendition', String(m.rendition)],
      ['Generated', fmtDateTime(m.generatedAt)],
      ['Generated (UTC)', h`<code>${m.generatedAt}</code>`],
      [
        'PIF reference',
        h`<code class="uuid">${m.recordId}</code><span class="note">${PIF_FIXED_TEXT.pifReferenceNote}</span>`,
      ],
      [
        'Version identifier',
        h`<code class="uuid">${m.versionId}</code><span class="note">${PIF_FIXED_TEXT.versionIdNote}</span>`,
      ],
      ['Generation identifier', h`<code>${m.generationJobId}</code>`],
      ['Content fingerprint (SHA-256)', h`<span class="hash">${m.contentHash}</span>`],
      ['Material fingerprint (SHA-256)', h`<span class="hash">${m.materialHash}</span>`],
      [
        'Rules',
        `${m.materialityRulesVersion}; ${s.completeness.rulesVersion}; ${s.snapshotVersion}; ${TEMPLATE_VERSION}`,
      ],
    ])}
  <h3>Version history</h3>
  <table class="data">
    <thead><tr><th>Version</th><th>Created</th><th>Type</th><th>Changes recorded</th></tr></thead>
    <tbody>${m.history.map(
      (v) =>
        h`<tr><td>${v.label}</td><td>${fmtDateTime(v.createdAt)}</td><td>${CHARGE_LABEL[v.chargeType] ?? v.chargeType}</td><td class="n">${v.changes}</td></tr>`,
    )}</tbody>
  </table>
  <p class="muted">Earlier versions are kept unchanged and remain available for download. Generating a new version never overwrites a previous one.</p>`,
  );

  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>${esc(pdfTitle(s, m))}</title>
<meta name="author" content="${esc(s.organisationName)}">
<style>${fontCss}${CSS}</style>
</head>
<body>
${cover}
${toc}
${[s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11].join('\n')}
</body>
</html>`;
}

/**
 * Footer printed on every page by Chromium. It is a separate document, so it carries its own copy of
 * the embedded Inter face (no host font is ever used). Page numbers are filled in by Chromium. The
 * footer is page furniture: post-processing marks it as an artifact (lib/pdf/conformance.ts).
 */
export function footerTemplate(s: FinalSnapshot, m: RenderMeta): string {
  footerFontCss ??= fontFace([['Inter-Regular.woff2', 400]]);
  const name = truncateGraphemes(s.product.name, 60);
  return `<style>${footerFontCss}</style><div style="width:100%;font-family:'Inter PIF';font-size:7pt;color:#5d6a62;padding:0 18mm;display:flex;justify-content:space-between;font-variant-ligatures:none;font-feature-settings:'calt' 0,'liga' 0;">
<span>${esc(name)} · PIF v${versionLabel(m)} · ${esc(MARKET_NAME[s.market])} · generated ${esc(fmtDate(m.generatedAt))}</span>
<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
}
