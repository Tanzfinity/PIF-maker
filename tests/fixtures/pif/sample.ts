/**
 * Synthetic, fictional PIF data for renderer tests, samples and performance runs. No real
 * business, product, person or document. Names are invented; addresses use reserved or obviously
 * fictional values. Never used outside tests and samples.
 */
import type { FinalSnapshot, SnapshotDocument } from '@/lib/pif/snapshot';
import { packagePath, SNAPSHOT_VERSION } from '@/lib/pif/snapshot';
import { assessNotification } from '@/lib/regulatory/notification';
import type { RenderMeta } from '@/lib/pdf/template';
import { createHash } from 'node:crypto';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const SAMPLE_INGREDIENTS: FinalSnapshot['ingredients'] = [
  ['BUTYROSPERMUM PARKII (SHEA) BUTTER', 'Refined shea butter', '91080-23-8', '32.5', '% w/w', 'Skin conditioning'],
  ['PRUNUS AMYGDALUS DULCIS (SWEET ALMOND) OIL', 'Sweet almond oil', '8007-69-0', '20', '% w/w', 'Emollient'],
  ['CERA ALBA', 'Beeswax, white', '8012-89-3', '12', '% w/w', 'Emulsion stabilising'],
  ['SIMMONDSIA CHINENSIS (JOJOBA) SEED OIL', 'Golden jojoba', '61789-91-1', '10', '% w/w', 'Emollient'],
  ['CALENDULA OFFICINALIS FLOWER EXTRACT', 'Calendula CO₂ extract', '84776-23-8', '5', '% w/w', 'Skin conditioning'],
  ['AVENA SATIVA (OAT) KERNEL OIL', 'Oat kernel oil', '84012-26-0', '4,5', '% w/w', 'Emollient'],
  ['SQUALANE', 'Olive squalane', '111-01-3', '4', '% w/w', 'Emollient'],
  ['CAPRYLIC/CAPRIC TRIGLYCERIDE', 'MCT', '73398-61-5', '3', '% w/w', 'Solvent'],
  ['TOCOPHEROL', 'Vitamin E (natural)', '59-02-9', '0.5', '% w/w', 'Antioxidant'],
  ['HELIANTHUS ANNUUS (SUNFLOWER) SEED OIL', 'Carrier for tocopherol', '8001-21-6', '0.48', '% w/w', 'Emollient'],
  ['LAVANDULA ANGUSTIFOLIA (LAVENDER) OIL', 'Lavender essential oil', '8000-28-0', '0.8', '% w/w', 'Perfuming'],
  ['CITRUS AURANTIUM DULCIS (ORANGE) PEEL OIL', 'Sweet orange oil', '8028-48-6', '0.4', '% w/w', 'Perfuming'],
  ['BISABOLOL', 'α-Bisabolol', '23089-26-1', '0.3', '% w/w', 'Skin conditioning'],
  [
    'ROSMARINUS OFFICINALIS (ROSEMARY) LEAF EXTRACT',
    'Rosemary antioxidant',
    '84604-14-8',
    '0.1',
    '% w/w',
    'Antioxidant',
  ],
  ['LINALOOL', '(component of essential oils)', '78-70-6', '0.0285', '% w/w', 'Perfuming'],
  ['LIMONENE', '(component of essential oils)', '5989-27-5', '0.0376', '% w/w', 'Perfuming'],
  ['GERANIOL', '(component of essential oils)', '106-24-1', '<0.001', '% w/w', 'Perfuming'],
  ['CITRAL', '(component of essential oils)', '5392-40-5', '120', 'ppm', 'Perfuming'],
].map(([inci, tradeName, cas, concentration, unit, fn], i) => ({
  inci,
  tradeName,
  cas,
  concentration,
  unit,
  function: fn,
  supplier: i % 3 === 0 ? 'Fennel & Finch Ingredients (fictional)' : 'Wren Valley Oils (fictional)',
}));

type DocSeed = [kind: string, label: string, filename: string, size: number, extra?: Partial<SnapshotDocument>];

export const SAMPLE_DOCUMENTS: DocSeed[] = [
  [
    'cpsr',
    'Cosmetic Product Safety Report (CPSR)',
    'CPSR — Calendula & Oat Night Balm (signed).pdf',
    48_211,
    {
      signaturePresent: true,
      signatureIntegrity: 'unknown',
      cpsr: {
        declared: true,
        assessorName: 'Dr Imogen Vale, Safety Assessor (fictional)',
        declaredAt: '2026-12-10T10:15:00Z',
      },
    },
  ],
  ['formula_sheet', 'Formula sheet (confidential)', 'Formula sheet v3.xlsx.pdf', 18_400, { confidential: true }],
  ['supplier_spec', 'Supplier specifications', 'Shea butter — specification.pdf', 120_331],
  ['supplier_spec', 'Supplier specifications', 'Calendula CO2 extract — TDS & CoA.pdf', 88_012],
  ['gmp', 'GMP evidence', 'ISO 22716 statement — Hedgerow & Thyme.pdf', 64_000],
  ['stability', 'Stability data', 'Stability study 12 weeks (40 °C & 25 °C).pdf', 230_870],
  ['micro', 'Microbiological data', 'Challenge test — Ph. Eur. 5.1.3.pdf', 140_115],
  ['packaging', 'Packaging compatibility', 'Aluminium tin compatibility.pdf', 51_230],
  ['claims_evidence', 'Claims evidence', 'Consumer perception study (n=32).pdf', 301_448],
  ['animal_testing', 'Animal testing statements', 'Supplier animal testing declarations.pdf', 12_090],
];

export function sampleDocuments(count = SAMPLE_DOCUMENTS.length): SnapshotDocument[] {
  const out: SnapshotDocument[] = [];
  for (let i = 0; i < count; i++) {
    const [kind, kindLabel, filename0, size, extra] = SAMPLE_DOCUMENTS[i % SAMPLE_DOCUMENTS.length];
    // Extra copies (large-package tests) are additional supporting documents, never a second CPSR.
    const k = i >= SAMPLE_DOCUMENTS.length && kind === 'cpsr' ? 'other' : kind;
    const filename = i >= SAMPLE_DOCUMENTS.length ? `${i + 1} — ${filename0}` : filename0;
    const docId = id(100 + i);
    out.push({
      id: docId,
      kind: k,
      kindLabel: k === 'other' && kind === 'cpsr' ? 'Other safety documents' : kindLabel,
      filename,
      mimeType: 'application/pdf',
      sizeBytes: size,
      sha256: sha(`doc-${i}`),
      uploadedAt: new Date(Date.UTC(2026, 10, 1 + (i % 28), 9, i % 60)).toISOString(),
      sourceType: 'customer',
      sourceName: i === 2 || i === 3 ? 'Wren Valley Oils (fictional)' : null,
      sourceReference: i === 2 ? 'SPEC-SB-0042' : null,
      signaturePresent: false,
      signatureIntegrity: 'unknown',
      confidential: false,
      cpsr: null,
      packagePath: packagePath({ id: docId, kind: k, original_filename: filename }),
      ...(k === kind ? extra : {}),
    });
  }
  return out;
}

/** Fictional, clearly labelled references, each confirmed for its own market's system. */
export const SAMPLE_REFERENCE = {
  GB: { reference: 'SCPN-FICTIONAL-000123', system: 'SCPN' },
  NI: { reference: 'CPNP-FICTIONAL-000456', system: 'CPNP' },
  EU: { reference: 'CPNP-FICTIONAL-000789', system: 'CPNP' },
} as const;

export function sampleSnapshot(over: Partial<FinalSnapshot> = {}): FinalSnapshot {
  const market = over.market ?? 'GB';
  const profile = {
    GB: {
      name: 'Great Britain — UK Cosmetics Regulation',
      legalBasis: [
        'Schedule 34 to the Product Safety and Metrology etc. (Amendment etc.) (EU Exit) Regulations 2019 (SI 2019/696)',
      ],
    },
    NI: {
      name: 'Northern Ireland — Regulation (EC) No 1223/2009 (Windsor Framework)',
      legalBasis: ['Regulation (EC) No 1223/2009'],
    },
    EU: {
      name: 'European Union — Regulation (EC) No 1223/2009',
      legalBasis: ['Regulation (EC) No 1223/2009', 'Commission Regulation (EU) No 655/2013'],
    },
  }[market];
  const base: FinalSnapshot = {
    snapshotVersion: SNAPSHOT_VERSION,
    market,
    regulatoryProfileId: id(9),
    regulatoryProfileVersion: 1,
    profile: { id: id(9), name: profile.name, version: 1, status: 'draft', legalBasis: profile.legalBasis },
    organisationName: 'Hedgerow & Thyme Botanicals Ltd (fictional)',
    product: {
      name: 'Calendula & Oat Restoring Night Balm',
      brand: 'Hedgerow & Thyme',
      type: 'Leave-on',
      category: 'Skin care — balm',
      intendedPurpose:
        'Leave-on balm for the face and body of adults. Apply a small amount to clean, dry skin in the evening. External use only; avoid the eye area.',
      description:
        'An anhydrous balm of plant butters, oils and beeswax with calendula extract and oat kernel oil.\nSupplied in a 50 ml aluminium tin with a screw lid.',
    },
    notificationReference: SAMPLE_REFERENCE[market].reference,
    notification: assessNotification(market, SAMPLE_REFERENCE[market].reference, SAMPLE_REFERENCE[market].system),
    formulation: {
      versionNo: 3,
      versionLabel: 'v3 — reduced lavender',
      notes: 'Anhydrous formula; no preservative system required (see challenge test).',
    },
    ingredients: SAMPLE_INGREDIENTS,
    manufacturer: {
      name: 'Hedgerow & Thyme Botanicals Ltd (fictional)',
      address: 'Unit 4, Example Business Park\nExampleton\nEX1 2AB',
      country: 'GB',
      site: 'Unit 4, Example Business Park, Exampleton',
      method:
        '1. Weigh butters, oils and beeswax.\n2. Melt at 70–75 °C in a jacketed vessel.\n3. Cool to 45 °C; add calendula extract, tocopherol and essential oils.\n4. Fill into tins at 42 °C; cool undisturbed for 12 hours.\n5. Batch-code, label and quarantine pending release.',
      gmpStatement:
        'The product is manufactured following the principles of ISO 22716:2007 (Cosmetics — Good Manufacturing Practices), with batch records, cleaning records and retained samples.',
      gmpStandard: 'ISO 22716:2007',
    },
    responsiblePerson: {
      name: 'Hedgerow & Thyme Botanicals Ltd (fictional)',
      address: 'Unit 4, Example Business Park, Exampleton EX1 2AB',
      country: 'GB',
      email: 'rp@example.test',
      phone: '+44 20 7946 0000',
    },
    claims: [
      { category: 'moisturising', label: 'Moisturising or hydrating' },
      { category: 'natural_organic', label: 'Natural or organic' },
    ],
    claimsText:
      '“Deeply nourishing overnight” — 87 % of 32 users agreed skin felt softer after 4 weeks.\n“99 % natural origin” (ISO 16128).',
    animalTesting:
      'No animal testing has been carried out on the finished product. Supplier declarations for each ingredient are held in the supporting documents.',
    declarationsNotes: null,
    safetyNotes: null,
    documents: sampleDocuments(),
    completeness: {
      rulesVersion: 'completeness-v2',
      documentationStatus: 'documentation_supplied',
      cpsrStatus: 'uploaded_declared_signed',
      results: [
        ['PRODUCT.NAME', 'product', 'blocking', 'pass'],
        ['PRODUCT.CATEGORY', 'product', 'blocking', 'pass'],
        ['PRODUCT.INTENDED_PURPOSE', 'product', 'blocking', 'pass'],
        ['PRODUCT.DESCRIPTION', 'product', 'warning', 'pass'],
        ['BUSINESS.RESPONSIBLE_PERSON', 'business', 'blocking', 'pass'],
        ['BUSINESS.MANUFACTURER', 'business', 'blocking', 'pass'],
        ['BUSINESS.NOTIFICATION', 'business', 'info', 'pass'],
        ['FORMULATION.INGREDIENTS', 'formulation', 'blocking', 'pass'],
        ['FORMULATION.CONCENTRATIONS', 'formulation', 'warning', 'pass'],
        ['MANUFACTURING.METHOD', 'manufacturing', 'blocking', 'pass'],
        ['MANUFACTURING.GMP_STATEMENT', 'manufacturing', 'blocking', 'pass'],
        ['MANUFACTURING.GMP_EVIDENCE', 'manufacturing', 'warning', 'pass'],
        ['SAFETY.CPSR', 'safety', 'blocking', 'pass'],
        ['SAFETY.STABILITY', 'safety', 'warning', 'pass'],
        ['SAFETY.MICRO', 'safety', 'warning', 'pass'],
        ['SAFETY.PACKAGING', 'safety', 'warning', 'pass'],
        ['CLAIMS.EVIDENCE', 'claims', 'blocking', 'pass'],
        ['CLAIMS.ANIMAL_TESTING', 'claims', 'blocking', 'pass'],
      ].map(([code, section, severity, outcome]) => ({
        code,
        section,
        severity: severity as 'blocking',
        outcome: outcome as 'pass',
        message: 'Present',
      })),
    },
  };
  return { ...base, ...over };
}

export function sampleMeta(over: Partial<RenderMeta> = {}): RenderMeta {
  return {
    versionId: id(501),
    recordId: id(500),
    majorNo: 2,
    minorNo: 1,
    chargeType: 'free_minor_revision',
    rendition: 1,
    generatedAt: '2026-12-15T14:32:05.000Z',
    generationJobId: id(502),
    contentHash: sha('content'),
    materialHash: sha('material'),
    materialityRulesVersion: 'materiality-v1',
    history: [
      { label: '1.0', createdAt: '2026-11-20T10:00:00.000Z', chargeType: 'credit', changes: 0 },
      { label: '2.0', createdAt: '2026-12-02T16:20:00.000Z', chargeType: 'credit', changes: 3 },
      { label: '2.1', createdAt: '2026-12-15T14:31:58.000Z', chargeType: 'free_minor_revision', changes: 0 },
    ],
    ...over,
  };
}
