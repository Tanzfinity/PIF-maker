import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, ReadOnlyNotice } from '@/components/ui/form';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { DocumentPanel } from '@/components/pif/document-panel';
import { GenerateCard } from '@/components/pif/generate-card';
import { StatusBadges } from '@/components/pif/status-badges';
import { StepForm, type FieldDef } from '@/components/pif/step-form';
import { WizardNav } from '@/components/pif/wizard-nav';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { currentCpsrId } from '@/lib/pif/documents';
import { evaluateBundle, loadRecordBundle } from '@/lib/pif/records';
import { buildSnapshot } from '@/lib/pif/snapshot';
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

export default async function WizardStepPage({ params }: PageProps<'/dashboard/pifs/[recordId]/[step]'>) {
  const { recordId, step: stepParam } = await params;
  const step = Number(stepParam);
  if (!uuid.test(recordId) || !Number.isInteger(step) || step < 1 || step > 7) notFound();
  const { org, canEdit } = await currentOrg();
  const db = await userClient();
  let bundle;
  try {
    bundle = await loadRecordBundle(db, org.organisationId, recordId);
  } catch {
    notFound();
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
          hint: 'Add or edit Responsible Persons in My Business.',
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
  // nothing is changed. The business name is checked on My Business, not here.
  const textIssues = snapshotTextIssues(buildSnapshot(bundle, ''), {
    recordId,
    productId: record.product_id,
    formulationId: record.formulation_id,
  });
  const docIssues = documentIssues(textIssues);

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link href="/dashboard/pifs" className="text-sm text-muted hover:underline">
          ← My PIF Library
        </Link>
        <h1 className="text-3xl">
          {product.name} <span className="text-muted">· {MARKET[record.market]} PIF</span>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadges {...record} />
          {profile.status !== 'approved' && (
            <Badge>Regulatory profile: {profile.name} (draft, awaiting professional review)</Badge>
          )}
        </div>
        {record.last_autosaved_at && (
          <p className="text-xs text-muted">
            Last saved{' '}
            {new Intl.DateTimeFormat('en-GB', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Europe/London',
            }).format(new Date(record.last_autosaved_at))}
          </p>
        )}
      </div>
      <WizardNav recordId={recordId} current={step} progress={evaluation.steps} />
      <p className="text-sm">
        <Link className="underline" href={`/dashboard/pifs/${recordId}/assistant`}>
          Assistant (optional): read your documents and propose values for review
        </Link>
      </p>
      {!canEdit && <ReadOnlyNotice />}

      {step <= 6 && (
        <Card title={`${step}. ${title}`}>
          {section && (
            <StepForm
              key={`${section.id}:${section.revision}`}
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
          <Card
            title="Completeness"
            actions={
              <ActionForm action={recheckCompleteness} className="flex items-center gap-2">
                <input type="hidden" name="record_id" value={recordId} />
                <Button variant="secondary">Check again</Button>
              </ActionForm>
            }
          >
            <p className="mb-4 text-sm text-muted">{SUPPLIED_EXPLANATION}</p>
            {Object.keys(SECTION_TITLE).map((sec) => {
              const rows = evaluation.results.filter((r) => r.section === sec);
              if (!rows.length) return null;
              return (
                <div key={sec} className="mb-4">
                  <h3 className="mb-1 text-sm font-medium">{SECTION_TITLE[sec]}</h3>
                  <ul className="flex flex-col gap-1 text-sm" data-testid={`completeness-${sec}`}>
                    {rows.map((r) => (
                      <li key={r.code} className="flex gap-2">
                        <span
                          className={
                            r.outcome === 'pass'
                              ? 'text-sage-800'
                              : r.severity === 'blocking'
                                ? 'text-red-800'
                                : r.severity === 'warning'
                                  ? 'text-amber-800'
                                  : 'text-muted'
                          }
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
                        <span>
                          {r.outcome === 'pass' ? r.code.split('.')[1].replaceAll('_', ' ').toLowerCase() : r.message}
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
              A watermarked preview of the information entered so far. It is not stored and is not a Product Information
              File.
            </p>
            <Link href={`/dashboard/pifs/${recordId}/preview`} className="text-sm underline">
              Open draft preview
            </Link>
          </Card>
          <Card title="Generate PIF">
            <Suspense fallback={null}>
              <CreditSummaryCard />
            </Suspense>
            <Suspense fallback={<p className="mt-4 text-sm text-muted">Checking what this generation involves…</p>}>
              <GenerateCard orgId={org.organisationId} recordId={recordId} canEdit={editable} />
            </Suspense>
            <p className="mt-4 text-sm">
              <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
                Versions and downloads
              </Link>
            </p>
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
  );
}
