import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { formatDateTime } from '@/components/dashboard/format';
import { Section } from '@/components/dashboard/section';
import { ActionForm } from '@/components/forms/action-form';
import { Button, PageTitle, ReadOnlyNotice } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { TextLink } from '@/components/ui/text-link';
import { DocumentPanel } from '@/components/pif/document-panel';
import { FormulaTable } from '@/components/pif/formula-table';
import { GenerateCard, GenerateCredits, WithheldNotice } from '@/components/pif/generate-card';
import { message } from '@/components/pif/messages';
import { NoteList } from '@/components/pif/note-list';
import { ReviewChecklist } from '@/components/pif/review-checklist';
import { CpsrNote, StatusBadges } from '@/components/pif/status-badges';
import { stepFields } from '@/components/pif/step-fields';
import { StepFooter, type StepLinks } from '@/components/pif/step-footer';
import { StepForm } from '@/components/pif/step-form';
import { stepNotes } from '@/components/pif/step-notes';
import { WizardNav } from '@/components/pif/wizard-nav';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { getT } from '@/lib/i18n/server';
import type { Translate } from '@/lib/i18n/translate';
import { currentOrg } from '@/lib/pif/context';
import { currentCpsrId } from '@/lib/pif/documents';
import { evaluateBundle, loadRecordBundle, type RecordBundle, formulaShown } from '@/lib/pif/records';
import { DOCUMENT_MESSAGES, DocumentError } from '@/lib/documents/errors';
import { uploadsSwitchedOn } from '@/lib/documents/service';
import { GENERATION_TEXT } from '@/lib/pif/generation-status';
import { MARKET_LABEL } from '@/lib/pif/next-step';
import { buildSnapshot, withheldFiles } from '@/lib/pif/snapshot';
import { documentIssues, snapshotTextIssues, stepFieldIssues } from '@/lib/pif/text-check';
import { STEP_DOCUMENTS, STEPS, isEditableStep } from '@/lib/pif/steps';
import { SECTION_STEP } from '@/lib/regulatory/completeness/v1';
import { assessNotification, notificationCheck } from '@/lib/regulatory/notification';
import { CPSR_DETAIL, SUPPLIED_EXPLANATION } from '@/lib/regulatory/status';
import { rememberStep, recheckCompleteness } from '../../../_actions/pif';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Prepare a PIF') };
}

/** The heading of each step. Plain guidance only. */
const HEADING = [
  /* i18n */
  { title: 'What the product is', intro: 'Enter the product details as they should appear in the PIF.' },
  {
    title: 'Who is responsible for the product',
    intro: 'Choose the Responsible Person for this market and say who makes the product.',
  },
  { title: 'What goes into the product', intro: 'Choose the formulation version that this PIF describes.' },
  { title: 'How the product is made', intro: 'Describe the method, the place and Good Manufacturing Practice.' },
  { title: 'Safety documents', intro: 'Upload your professional CPSR and the documents that support it.' },
  {
    title: 'What the product claims',
    intro: 'List the claims, the evidence for them and the animal testing information.',
  },
  { title: 'Review the PIF', intro: 'Check what is present and what is missing.' },
];

const uuid = /^[0-9a-f-]{36}$/;

/** The PIF could not be read: said as such, never as "Page not found". Plain links: a full reload. */
function NotLoaded({ t, recordId, step }: { t: Translate; recordId: string; step: number }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="alert" data-testid="step-unreadable">
        {message(t, DOCUMENT_MESSAGES.LOAD_FAILED)}
      </p>
      <p className="flex gap-5">
        <a className="underline" href={`/dashboard/pifs/${recordId}/${step}`}>
          {t('Try again')}
        </a>
        <a className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          {t('Versions and downloads')}
        </a>
      </p>
    </div>
  );
}

/** What the select of step 2 (Responsible Persons) or step 3 (formulation versions) offers. */
async function selectOptions(
  t: Translate,
  db: Awaited<ReturnType<typeof userClient>>,
  organisationId: string,
  step: number,
  record: RecordBundle['record'],
) {
  if (step === 2) {
    const { data } = await db
      .from('responsible_persons')
      .select('id, name, country, market_scope, archived_at')
      .eq('organisation_id', organisationId)
      .order('name');
    return (data ?? [])
      .filter((r) => !r.archived_at || r.id === record.responsible_person_id)
      .map((r) => ({
        value: r.id as string,
        label: (r.market_scope as string[]).includes(record.market)
          ? `${r.name} (${r.country})`
          : t('{name} ({country}), not set for this market', { name: r.name, country: r.country }),
      }));
  }
  if (step === 3) {
    const { data } = await db
      .from('product_formulations')
      .select('id, version_no, version_label, status')
      .eq('product_id', record.product_id)
      .eq('organisation_id', organisationId)
      .order('version_no', { ascending: false });
    return (data ?? []).map((f) => ({
      value: f.id as string,
      label: f.version_label
        ? t('Version {number}: {label}', { number: f.version_no, label: f.version_label })
        : t('Version {number}', { number: f.version_no }),
    }));
  }
  return [];
}

/** The saved notification reference, when it is not confirmed for this market or contradicts it. */
function notificationFlag(record: RecordBundle['record'], data: Record<string, unknown>) {
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  const a = assessNotification(record.market, text(data.notification_reference), text(data.notification_system));
  return a.status === 'unconfirmed' || a.status === 'conflict' ? notificationCheck(record.market, a).message : null;
}

export default async function WizardStepPage({ params }: PageProps<'/dashboard/pifs/[recordId]/[step]'>) {
  const { recordId, step: stepParam } = await params;
  const step = Number(stepParam);
  if (!uuid.test(recordId) || !Number.isInteger(step) || step < 1 || step > 7) notFound();
  const { user, org, canEdit } = await currentOrg();
  const [t, db] = await Promise.all([getT(), userClient()]);
  let bundle;
  try {
    bundle = await loadRecordBundle(db, org.organisationId, recordId);
  } catch (e) {
    // INVALID_INPUT: the address holds something that cannot be an ID.
    if (e instanceof DocumentError && (e.code === 'NOT_FOUND' || e.code === 'INVALID_INPUT')) notFound();
    console.error('PIF step not loaded', e instanceof DocumentError ? e.code : 'unknown');
    return <NotLoaded t={t} recordId={recordId} step={step} />;
  }
  const { record, product, profile } = bundle;
  const editable = canEdit && record.lifecycle_status !== 'archived';
  const evaluation = evaluateBundle(bundle);
  if (editable && record.current_step !== step) await rememberStep(recordId, step);
  const section = bundle.sections.find((s) => s.step === step);
  const base = `/dashboard/pifs/${recordId}`;

  const flag = step === 2 ? notificationFlag(record, section?.data ?? {}) : null;
  const sectionName = Object.keys(SECTION_STEP).find((k) => SECTION_STEP[k] === step) ?? '';
  const notes = stepNotes(
    bundle.rules,
    evaluation.results.map((r) => ({ ...r, message: message(t, r.message) })),
    sectionName,
  );
  if (flag) delete notes.notification_reference; // the same text stands below the form

  const fields = isEditableStep(step)
    ? stepFields(t, step, record.market, await selectOptions(t, db, org.organisationId, step, record)).map((f) => ({
        ...f,
        notes: notes[f.name],
      }))
    : [];
  const documents = STEP_DOCUMENTS[step] ?? [];
  const uploadsOff = editable && documents.length > 0 && (await uploadsSwitchedOn(serviceClient())) === false;
  // Items that belong to no field or document of this step.
  const other = Object.entries(notes)
    .filter(([target]) => !fields.some((f) => f.name === target) && !documents.some((d) => d.kind === target))
    .flatMap(([, list]) => list);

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

  const links: StepLinks = {
    back:
      step > 1
        ? { href: `${base}/${step - 1}`, label: t('Back to {step}', { step: t(STEPS[step - 2].short) }) }
        : undefined,
    next:
      step < 7
        ? { href: `${base}/${step + 1}`, label: t('Continue to {step}', { step: t(STEPS[step].short) }) }
        : undefined,
  };

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        breadcrumbs={[{ label: t('PIFs'), href: '/dashboard/pifs' }, { label: product.name }]}
        actions={
          <>
            {step === 7 && (
              <ButtonLink variant="secondary" href={`${base}/versions`}>
                {t('Versions and downloads')}
              </ButtonLink>
            )}
            <ButtonLink variant="secondary" href={`${base}/preview`}>
              {t('Draft preview')}
            </ButtonLink>
          </>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {t(MARKET_LABEL[record.market])}
            <StatusBadges {...record} />
            {step === 7 && <CpsrNote status={record.cpsr_status} />}
          </span>
        }
      >
        {product.name}
      </PageTitle>

      <WizardNav t={t} recordId={recordId} current={step} progress={evaluation.steps} supplied={evaluation.supplied} />

      {!canEdit && <ReadOnlyNotice />}
      {!bundle.documentsComplete && (
        <p
          role="alert"
          className="rounded-lg border border-red-700/30 bg-red-50 p-4 text-sm text-red-900"
          data-testid="documents-incomplete"
        >
          {message(t, GENERATION_TEXT.documentsIncomplete)}{' '}
          <a className="underline" href={`${base}/${step}`}>
            {t('Try again')}
          </a>
        </p>
      )}
      {step === 7 && <WithheldNotice files={withheldFiles(bundle.documents)} recordId={recordId} canEdit={editable} />}

      <Section
        title={t(HEADING[step - 1].title)}
        description={t(HEADING[step - 1].intro)}
        actions={
          step === 7 && (
            <ActionForm action={recheckCompleteness} className="flex flex-wrap items-center gap-3">
              <input type="hidden" name="record_id" value={recordId} />
              <Button variant="secondary">{t('Check again')}</Button>
            </ActionForm>
          )
        }
      >
        {other.length > 0 && (
          <div className="mb-6">
            <NoteList notes={other} />
          </div>
        )}
        {step === 7 && (
          <div className="flex flex-col gap-8">
            <ReviewChecklist t={t} recordId={recordId} results={evaluation.results} />
            <div className="flex max-w-[80ch] flex-col gap-2 text-sm text-muted">
              <p>{message(t, SUPPLIED_EXPLANATION)}</p>
              <p>
                {profile.status === 'approved'
                  ? t('Regulatory profile: {name}.', { name: profile.name })
                  : t('Regulatory profile: {name}. It is a draft and awaits professional review.', {
                      name: profile.name,
                    })}
              </p>
            </div>
          </div>
        )}
        {step <= 6 && section && (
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
            links={links}
            lastSaved={record.last_autosaved_at}
            childrenFirst={step === 5}
          >
            {flag && (
              <p
                role="status"
                data-testid="notification-flag"
                className="max-w-[80ch] rounded-lg bg-amber-50 p-4 text-sm text-amber-900"
              >
                {message(t, flag)}
              </p>
            )}
            {step === 3 && (
              <div className="flex flex-col gap-4">
                {bundle.ingredients && (
                  <>
                    <p>
                      {t.n(
                        bundle.ingredients.length,
                        'The selected version has {count} ingredient.',
                        'The selected version has {count} ingredients.',
                      )}
                    </p>
                    {bundle.ingredients.length > 0 && <FormulaTable t={t} ingredients={bundle.ingredients} />}
                  </>
                )}
                <p className="flex flex-wrap gap-x-6 gap-y-2">
                  {bundle.ingredients && (
                    <TextLink href={`/dashboard/products/${record.product_id}/formulations/${record.formulation_id}`}>
                      {t('Edit ingredients')}
                    </TextLink>
                  )}
                  <TextLink href={`/dashboard/products/${record.product_id}`}>
                    {t('Create a formulation version')}
                  </TextLink>
                </p>
              </div>
            )}
            {documents.length > 0 && (
              <div>
                {step === 5 ? (
                  <p className="mb-5 max-w-[80ch] text-sm text-muted" data-testid="cpsr-detail">
                    {message(t, CPSR_DETAIL[record.cpsr_status])}{' '}
                    {t('The CPSR must be completed and signed by a suitably qualified safety assessor.')}{' '}
                    {t(
                      'PIF Studio never writes, changes or approves a CPSR; your uploaded file is stored exactly as received.',
                    )}
                  </p>
                ) : (
                  <h3 className="mb-4 text-lg font-semibold">{t('Documents')}</h3>
                )}
                {uploadsOff && (
                  <p role="status" className="mb-5 max-w-[75ch] text-sm font-medium" data-testid="uploads-off">
                    {message(t, DOCUMENT_MESSAGES.UPLOADS_UNAVAILABLE)}
                  </p>
                )}
                <div className="-mb-6">
                  {documents.map((d) => (
                    <DocumentPanel
                      key={d.kind}
                      recordId={recordId}
                      kind={d.kind}
                      label={t(d.label)}
                      documents={bundle.documents.filter((x) => x.kind === d.kind)}
                      currentCpsrId={cpsrId}
                      formula={formulaShown(bundle.formulation)}
                      editable={editable}
                      uploads={!uploadsOff}
                      textIssues={docIssues}
                      notes={notes[d.kind]}
                    />
                  ))}
                </div>
              </div>
            )}
          </StepForm>
        )}
      </Section>

      {step === 7 && (
        <>
          <Section title={t('Generate PIF')} className="border-t border-line pt-8">
            <Suspense fallback={null}>
              <GenerateCredits />
            </Suspense>
            <Suspense
              fallback={<p className="mt-4 text-sm text-muted">{t('Checking what this generation involves…')}</p>}
            >
              <GenerateCard
                orgId={org.organisationId}
                recordId={recordId}
                canEdit={editable}
                archived={canEdit && !editable}
              />
            </Suspense>
          </Section>
          <StepFooter {...links}>
            {record.last_autosaved_at && (
              <p className="text-sm text-muted">
                {t('Last saved {date}', { date: formatDateTime(t.locale, record.last_autosaved_at) })}
              </p>
            )}
          </StepFooter>
        </>
      )}
    </div>
  );
}
