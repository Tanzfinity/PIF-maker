import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle, ReadOnlyNotice } from '@/components/ui/form';
import { DocumentPanel } from '@/components/pif/document-panel';
import { GenerateCard, GenerateCredits, WithheldNotice } from '@/components/pif/generate-card';
import { StatusBadges } from '@/components/pif/status-badges';
import { StepForm, type FieldDef } from '@/components/pif/step-form';
import { WizardNav } from '@/components/pif/wizard-nav';
import { stepsCompleteCount } from '@/components/pif/step-progress';
import { AlertIcon, CheckCircleIcon, CircleIcon } from '@/components/ui/icons';
import { ProgressBar } from '@/components/ui/progress';
import { PrototypeImage, ProductThumbnail, prototypeImageryEnabled } from '@/components/ui/prototype-image';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { currentCpsrId } from '@/lib/pif/documents';
import { evaluateBundle, loadRecordBundle } from '@/lib/pif/records';
import { DOCUMENT_MESSAGES, DocumentError } from '@/lib/documents/errors';
import { GENERATION_TEXT } from '@/lib/pif/generation-status';
import { buildSnapshot, withheldFiles } from '@/lib/pif/snapshot';
import { documentIssues, snapshotTextIssues, stepFieldIssues } from '@/lib/pif/text-check';
import { CLAIM_CATEGORIES } from '@/lib/pif/claims';
import { STEP_DOCUMENTS, STEPS, STEP_SCHEMAS, isEditableStep } from '@/lib/pif/steps';
import { plural } from '@/lib/regulatory/completeness/v1';
import {
  assessNotification,
  NOTIFICATION_SYSTEM,
  NOTIFICATION_SYSTEM_NAME,
  notificationCheck,
} from '@/lib/regulatory/notification';
import { CPSR_DETAIL, SUPPLIED_EXPLANATION } from '@/lib/regulatory/status';
import { rememberStep, recheckCompleteness } from '../../../_actions/pif';

export const metadata: Metadata = { title: 'PIF wizard' };

// One-line descriptions under each step title (reference R6). Plain guidance only.
const STEP_INTRO: Record<number, string> = {
  1: 'What the product is, what it is for and how it is used.',
  2: 'Who makes the product and who is the Responsible Person for this market.',
  3: 'The formulation version this PIF describes, with its ingredients.',
  4: 'How and where the product is made, including Good Manufacturing Practice.',
  5: 'Your professional CPSR and the other safety documents that support it.',
  6: 'The claims the product makes, the evidence for them, and animal testing information.',
  7: 'Check what is present and what is missing before you generate.',
};

const uuid = /^[0-9a-f-]{36}$/;
const MARKET = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' } as const;
const SECTION_TITLE: Record<string, string> = {
  product: 'Product information',
  business: 'Business information',
  formulation: 'Formulation',
  manufacturing: 'Manufacturing',
  safety: 'Safety documentation',
  claims: 'Claims and declarations',
};

function maxOf(step: keyof typeof STEP_SCHEMAS, name: string): number {
  const shape = STEP_SCHEMAS[step].shape as Record<
    string,
    { maxLength?: number | null; unwrap?: () => { maxLength?: number | null } }
  >;
  const f = shape[name];
  return f?.unwrap?.().maxLength ?? 200;
}

/** The PIF could not be read: said as such, never as "Page not found". Plain links: a full reload. */
function NotLoaded({ recordId, step }: { recordId: string; step: number }) {
  return (
    <Card>
      <p role="alert" className="text-sm" data-testid="step-unreadable">
        {DOCUMENT_MESSAGES.LOAD_FAILED}
      </p>
      <p className="mt-2 flex gap-4 text-sm">
        <a className="underline" href={`/dashboard/pifs/${recordId}/${step}`}>
          Try again
        </a>
        <a className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          Versions and downloads
        </a>
      </p>
    </Card>
  );
}

export default async function WizardStepPage({ params }: PageProps<'/dashboard/pifs/[recordId]/[step]'>) {
  const { recordId, step: stepParam } = await params;
  const step = Number(stepParam);
  if (!uuid.test(recordId) || !Number.isInteger(step) || step < 1 || step > 7) notFound();
  const { user, org, canEdit } = await currentOrg();
  const db = await userClient();
  let bundle;
  try {
    bundle = await loadRecordBundle(db, org.organisationId, recordId);
  } catch (e) {
    // INVALID_INPUT: the address holds something that cannot be an ID.
    if (e instanceof DocumentError && (e.code === 'NOT_FOUND' || e.code === 'INVALID_INPUT')) notFound();
    console.error('PIF step not loaded', e instanceof DocumentError ? e.code : 'unknown');
    return <NotLoaded recordId={recordId} step={step} />;
  }
  const { record, product, profile } = bundle;
  const editable = canEdit && record.lifecycle_status !== 'archived';
  const evaluation = evaluateBundle(bundle);
  if (editable && record.current_step !== step) await rememberStep(recordId, step);
  const section = bundle.sections.find((s) => s.step === step);
  const title = STEPS[step - 1].title;

  let fields: FieldDef[] = [];
  if (isEditableStep(step)) {
    const m = (n: string) => maxOf(step, n);
    if (step === 1)
      fields = [
        { name: 'name', label: 'Product name', kind: 'text', maxLength: m('name') },
        { name: 'brand', label: 'Brand', kind: 'text', maxLength: m('brand') },
        {
          name: 'category',
          label: 'Category',
          kind: 'text',
          maxLength: m('category'),
          hint: 'For example: face cream, shampoo, lip balm.',
        },
        {
          name: 'product_type',
          label: 'Product type',
          kind: 'text',
          maxLength: m('product_type'),
          hint: 'For example: leave-on or rinse-off.',
        },
        {
          name: 'intended_purpose',
          label: 'Intended purpose and use',
          kind: 'textarea',
          maxLength: m('intended_purpose'),
        },
        { name: 'description', label: 'Product description', kind: 'textarea', maxLength: m('description') },
      ];
    if (step === 2) {
      const { data: rps } = await db
        .from('responsible_persons')
        .select('id, name, country, market_scope, archived_at')
        .eq('organisation_id', org.organisationId)
        .order('name');
      fields = [
        {
          name: 'responsible_person_id',
          label: 'Responsible Person',
          kind: 'select',
          maxLength: 36,
          hint: 'Add or edit Responsible Persons in Organisation.',
          options: (rps ?? [])
            .filter((r) => !r.archived_at || r.id === record.responsible_person_id)
            .map((r) => ({
              value: r.id,
              label: `${r.name} (${r.country})${(r.market_scope as string[]).includes(record.market) ? '' : ' — not set for this market'}`,
            })),
        },
        { name: 'manufacturer_name', label: 'Manufacturer', kind: 'text', maxLength: m('manufacturer_name') },
        {
          name: 'manufacturer_address',
          label: 'Manufacturer address',
          kind: 'textarea',
          maxLength: m('manufacturer_address'),
        },
        {
          name: 'manufacturer_country',
          label: 'Manufacturer country',
          kind: 'text',
          maxLength: 2,
          hint: 'Two-letter code.',
        },
        {
          name: 'notification_reference',
          // GB: SCPN. NI and EU: CPNP (lib/regulatory/notification.ts; draft profiles, qualified review pending).
          label: `${NOTIFICATION_SYSTEM[record.market]} notification reference (if notified)`,
          kind: 'text',
          maxLength: m('notification_reference'),
          hint: `Enter the reference exactly as the ${NOTIFICATION_SYSTEM_NAME[NOTIFICATION_SYSTEM[record.market]]} gave it to you. PIF Studio does not submit or check notifications.`,
        },
        {
          name: 'notification_system',
          label: `This is my ${NOTIFICATION_SYSTEM[record.market]} reference for this product in ${record.market === 'EU' ? 'the European Union' : MARKET[record.market]}.`,
          kind: 'confirm',
          confirmValue: NOTIFICATION_SYSTEM[record.market],
          maxLength: 4,
          hint: 'Your PIF shows the reference under this market’s notification system only after you confirm it.',
        },
      ];
    }
    if (step === 3) {
      const { data: fs } = await db
        .from('product_formulations')
        .select('id, version_no, version_label, status')
        .eq('product_id', record.product_id)
        .eq('organisation_id', org.organisationId)
        .order('version_no', { ascending: false });
      fields = [
        {
          name: 'formulation_id',
          label: 'Formulation version',
          kind: 'select',
          maxLength: 36,
          options: (fs ?? []).map((f) => ({
            value: f.id,
            label: `Version ${f.version_no}${f.version_label ? ` — ${f.version_label}` : ''}`,
          })),
        },
        { name: 'formula_notes', label: 'Notes on the formula', kind: 'textarea', maxLength: m('formula_notes') },
      ];
    }
    if (step === 4)
      fields = [
        { name: 'method', label: 'Method of manufacture', kind: 'textarea', maxLength: m('method') },
        {
          name: 'manufacturing_site',
          label: 'Manufacturing site',
          kind: 'textarea',
          maxLength: m('manufacturing_site'),
        },
        {
          name: 'gmp_statement',
          label: 'Statement on Good Manufacturing Practice',
          kind: 'textarea',
          maxLength: m('gmp_statement'),
          hint: 'Describe how the product is made in line with GMP (for example, EN ISO 22716).',
        },
        { name: 'gmp_standard', label: 'GMP standard followed', kind: 'text', maxLength: m('gmp_standard') },
      ];
    if (step === 5)
      fields = [
        {
          name: 'safety_notes',
          label: 'Notes on the safety documentation',
          kind: 'textarea',
          maxLength: m('safety_notes'),
        },
      ];
    if (step === 6)
      fields = [
        {
          name: 'claim_categories',
          label: 'Claim categories',
          kind: 'checkboxes',
          maxLength: 500,
          hint: 'Select every kind of claim the product makes. Adding or removing a category is a material change (a new major version).',
          options: CLAIM_CATEGORIES.map((c) => ({ value: c.key, label: c.label })),
        },
        { name: 'claims', label: 'Product claims (one per line)', kind: 'textarea', maxLength: m('claims') },
        {
          name: 'animal_testing_statement',
          label: 'Animal testing information',
          kind: 'textarea',
          maxLength: m('animal_testing_statement'),
        },
        {
          name: 'declarations_notes',
          label: 'Other declarations',
          kind: 'textarea',
          maxLength: m('declarations_notes'),
        },
      ];
  }
  const initialData = Object.fromEntries(
    Object.entries(section?.data ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : '']),
  );
  const cpsrId = currentCpsrId(bundle.documents);
  // D44 / S3-U4: saved values (from before the input check) a PIF cannot print. Shown at the field;
  // nothing is changed. The business name is checked on Organisation, not here.
  const textIssues = snapshotTextIssues(buildSnapshot(bundle, ''), {
    recordId,
    productId: record.product_id,
    formulationId: record.formulation_id,
  });
  const docIssues = documentIssues(textIssues);

  // Overall figure from the same deterministic checker as the step ticks: required items present.
  const totals = Object.values(evaluation.steps).reduce(
    (a, p) => ({ required: a.required + p.required, done: a.done + p.done }),
    { required: 0, done: 0 },
  );
  const pct = totals.required > 0 ? Math.round((totals.done / totals.required) * 100) : 0;
  // Step 7 (Review) counts only when the checker's existing `supplied` result is true (C1).
  const stepsComplete = stepsCompleteCount(evaluation.steps, evaluation.supplied);
  const photo = prototypeImageryEnabled();

  return (
    <div className="flex max-w-7xl flex-col gap-6">
      <PageTitle
        breadcrumbs={[
          { label: 'PIFs', href: '/dashboard/pifs' },
          { label: product.name, href: `/dashboard/products/${record.product_id}` },
          { label: `${MARKET[record.market]} PIF` },
        ]}
        leading={<ProductThumbnail size="md" />}
        description={
          <>
            {MARKET[record.market]} · {profile.name}
            {record.last_autosaved_at && (
              <>
                {' · '}Last saved{' '}
                {new Intl.DateTimeFormat('en-GB', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: 'Europe/London',
                }).format(new Date(record.last_autosaved_at))}
              </>
            )}
          </>
        }
      >
        {product.name} <span className="text-muted">· {MARKET[record.market]} PIF</span>
      </PageTitle>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadges {...record} />
        {profile.status !== 'approved' && (
          <Badge>Regulatory profile: {profile.name} (draft, awaiting professional review)</Badge>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_17rem]">
        {/* Left: the seven sections (on small screens a horizontal strip above the form). */}
        <aside aria-label="PIF sections" className="flex min-w-0 flex-col gap-4 lg:row-span-2 xl:row-span-1">
          <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 lg:p-5">
            <div className="flex flex-col gap-2">
              <h2 className="text-lg">PIF Sections</h2>
              <p className="text-sm text-muted">
                {stepsComplete} of {STEPS.length} complete
              </p>
              <ProgressBar value={stepsComplete} max={STEPS.length} />
            </div>
            <WizardNav recordId={recordId} current={step} progress={evaluation.steps} supplied={evaluation.supplied} />
          </div>
          {photo && (
            <PrototypeImage
              name="botanical"
              className="hidden aspect-square rounded-lg border border-line lg:block"
              sizes="15rem"
            />
          )}
        </aside>

        {/* Centre: the step itself. */}
        <div className="flex min-w-0 flex-col gap-5">
          {!canEdit && <ReadOnlyNotice />}
          {!bundle.documentsComplete && (
            <p
              role="alert"
              className="rounded-md border border-red-700/30 bg-red-50 p-3 text-sm text-red-900"
              data-testid="documents-incomplete"
            >
              {GENERATION_TEXT.documentsIncomplete}{' '}
              <a className="underline" href={`/dashboard/pifs/${recordId}/${step}`}>
                Try again
              </a>
            </p>
          )}

          {step <= 6 && (
            <Card title={`${step}. ${title}`}>
              <p className="-mt-2 mb-4 text-sm text-muted">{STEP_INTRO[step]}</p>
              {section && (
                <StepForm
                  key={`${section.id}:${user.id}:${org.organisationId}`}
                  identity={{ userId: user.id, organisationId: org.organisationId }}
                  recordId={recordId}
                  step={step}
                  fields={fields}
                  initialData={initialData}
                  initialRevision={section.revision}
                  editable={editable}
                  initialErrors={stepFieldIssues(textIssues, step)}
                />
              )}
              {step === 2 &&
                (() => {
                  const s2 = (section?.data ?? {}) as Record<string, unknown>;
                  const a = assessNotification(
                    record.market,
                    typeof s2.notification_reference === 'string' ? s2.notification_reference : null,
                    typeof s2.notification_system === 'string' ? s2.notification_system : null,
                  );
                  if (a.status !== 'unconfirmed' && a.status !== 'conflict') return null;
                  return (
                    <p
                      role="status"
                      data-testid="notification-flag"
                      className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                    >
                      {notificationCheck(record.market, a).message}
                    </p>
                  );
                })()}
              {step === 3 && bundle.ingredients && (
                <p className="mt-3 text-sm text-muted">
                  The selected version has {plural(bundle.ingredients.length, 'ingredient', 'ingredients')}.{' '}
                  <Link
                    className="underline"
                    href={`/dashboard/products/${record.product_id}/formulations/${record.formulation_id}`}
                  >
                    Edit ingredients
                  </Link>
                </p>
              )}
              {step === 3 && (
                <p className="mt-2 text-sm">
                  <Link className="underline" href={`/dashboard/products/${record.product_id}`}>
                    Create a formulation version
                  </Link>
                </p>
              )}
            </Card>
          )}

          {STEP_DOCUMENTS[step] && (
            <Card title="Documents">
              {step === 5 && (
                <p className="mb-3 text-sm text-muted" data-testid="cpsr-detail">
                  {CPSR_DETAIL[record.cpsr_status]} The CPSR must be completed and signed by a suitably qualified safety
                  assessor. PIF Studio never writes, changes or approves a CPSR; your uploaded file is stored exactly as
                  received.
                </p>
              )}
              <div className="flex flex-col gap-3">
                {STEP_DOCUMENTS[step].map((d) => (
                  <DocumentPanel
                    key={d.kind}
                    recordId={recordId}
                    kind={d.kind}
                    label={d.label}
                    documents={bundle.documents.filter((x) => x.kind === d.kind)}
                    currentCpsrId={cpsrId}
                    editable={editable}
                    textIssues={docIssues}
                  />
                ))}
              </div>
            </Card>
          )}

          {step === 7 && (
            <>
              <WithheldNotice files={withheldFiles(bundle.documents)} recordId={recordId} canEdit={editable} />
              <Card
                title="Completeness check"
                actions={
                  <ActionForm action={recheckCompleteness} className="flex items-center gap-2">
                    <input type="hidden" name="record_id" value={recordId} />
                    <Button variant="secondary">Check again</Button>
                  </ActionForm>
                }
              >
                <div className="mb-5 flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-muted">
                      {totals.done} of {totals.required} required items present
                    </span>
                    <span className="font-semibold tracking-tight text-3xl text-plum-900">{pct}%</span>
                  </div>
                  <ProgressBar value={totals.done} max={totals.required} />
                </div>
                <p className="mb-4 text-sm text-muted">{SUPPLIED_EXPLANATION}</p>
                {Object.keys(SECTION_TITLE).map((sec) => {
                  const rows = evaluation.results.filter((r) => r.section === sec);
                  if (!rows.length) return null;
                  return (
                    <div key={sec} className="mb-4 last:mb-0">
                      <h3 className="mb-2 text-sm font-medium">{SECTION_TITLE[sec]}</h3>
                      <ul
                        className="flex flex-col divide-y divide-line rounded-md border border-line text-sm"
                        data-testid={`completeness-${sec}`}
                      >
                        {rows.map((r) => (
                          <li key={r.code} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
                            {r.outcome === 'pass' ? (
                              <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                            ) : r.severity === 'blocking' && r.outcome !== 'not_applicable' ? (
                              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-red-800" />
                            ) : (
                              <CircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                            )}
                            <span
                              className={`w-32 shrink-0 font-medium ${
                                r.outcome === 'pass'
                                  ? 'text-sage-800'
                                  : r.severity === 'blocking'
                                    ? 'text-red-800'
                                    : r.severity === 'warning'
                                      ? 'text-amber-800'
                                      : 'text-muted'
                              }`}
                            >
                              {r.outcome === 'pass'
                                ? '✓ Present'
                                : r.outcome === 'not_applicable'
                                  ? '– Not applicable'
                                  : r.severity === 'blocking'
                                    ? '✗ Required'
                                    : r.severity === 'warning'
                                      ? '! Recommended'
                                      : 'i Optional'}
                            </span>
                            <span className="min-w-0 flex-1">
                              {r.outcome === 'pass'
                                ? r.code.split('.')[1].replaceAll('_', ' ').toLowerCase()
                                : r.message}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </Card>
              <Card title="Draft preview">
                <p className="mb-3 text-sm text-muted">
                  A watermarked preview of the information entered so far. It is not stored and is not a Product
                  Information File.
                </p>
                <Link href={`/dashboard/pifs/${recordId}/preview`} className="text-sm underline">
                  Open draft preview
                </Link>
              </Card>
              <Card title="Generate PIF">
                <Suspense fallback={null}>
                  <GenerateCredits />
                </Suspense>
                <Suspense fallback={<p className="mt-4 text-sm text-muted">Checking what this generation involves…</p>}>
                  <GenerateCard
                    orgId={org.organisationId}
                    recordId={recordId}
                    canEdit={editable}
                    archived={canEdit && !editable}
                  />
                </Suspense>
              </Card>
            </>
          )}

          <div className="flex justify-between text-sm">
            {step > 1 ? (
              <Link
                href={`/dashboard/pifs/${recordId}/${step - 1}`}
                className="rounded-md border border-line-strong bg-white px-4 py-2 hover:bg-plum-50"
              >
                ← Back
              </Link>
            ) : (
              <span />
            )}
            {step < 7 && (
              <Link
                href={`/dashboard/pifs/${recordId}/${step + 1}`}
                className="rounded-md bg-plum-700 px-4 py-2 text-white"
              >
                Next: {STEPS[step].title} →
              </Link>
            )}
          </div>
        </div>

        {/* Right: completeness and versions (below the form on small screens). */}
        <aside aria-label="PIF completeness" className="flex min-w-0 flex-col gap-4 lg:col-start-2 xl:col-start-3">
          <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-lg">PIF Completeness</h2>
              <span data-testid="completeness-percent" className="font-semibold tracking-tight text-2xl text-plum-900">
                {pct}%
              </span>
            </div>
            <ProgressBar value={totals.done} max={totals.required} />
            <p className="text-xs text-muted">
              {totals.done} of {totals.required} required items present
            </p>
            <h3 className="mt-2 text-sm font-medium text-ink">Required items by section</h3>
            <ul className="flex flex-col gap-2 text-sm" data-testid="required-checklist">
              {STEPS.filter((s) => evaluation.steps[s.step]).map((s) => {
                const p = evaluation.steps[s.step];
                const done = p.done === p.required;
                return (
                  <li key={s.step} className="flex items-center gap-2">
                    {done ? (
                      <CheckCircleIcon className="h-4 w-4 shrink-0" />
                    ) : (
                      <CircleIcon className="h-4 w-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1">{s.title}</span>
                    <span className={`text-xs ${done ? 'text-sage-800' : 'text-muted'}`}>
                      {p.done}/{p.required}
                    </span>
                  </li>
                );
              })}
              <li className="flex items-center gap-2">
                {record.cpsr_status === 'uploaded_declared_signed' ? (
                  <CheckCircleIcon className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertIcon className="h-4 w-4 shrink-0 text-red-800" />
                )}
                <span className="min-w-0 flex-1">
                  {record.cpsr_status === 'uploaded_declared_signed'
                    ? 'Professional CPSR uploaded and declared signed'
                    : 'Professional CPSR missing'}
                </span>
              </li>
            </ul>
            {/* Step 7 shows the same explanation in its completeness check. */}
            {step !== 7 && <p className="text-xs text-muted">{SUPPLIED_EXPLANATION}</p>}
          </section>
          <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-5 text-sm">
            <h2 className="text-lg">Versions</h2>
            <Link className="text-plum-700 underline underline-offset-2" href={`/dashboard/pifs/${recordId}/versions`}>
              Versions and downloads
            </Link>
            <Link className="text-plum-700 underline underline-offset-2" href={`/dashboard/pifs/${recordId}/preview`}>
              Draft preview
            </Link>
          </section>
        </aside>
      </div>
    </div>
  );
}
