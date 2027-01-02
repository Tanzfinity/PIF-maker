/**
 * Step 7 "Generate PIF" (Milestone 5). Shows the server's plan: whether the record can be
 * generated as a final PIF, what changed since the last generated version, whether one credit is
 * needed, and asks for explicit confirmation before anything is reserved. While the product plans are
 * switched on (migration 4020) it says instead whether the PIF takes a place in the plan, and nothing here
 * speaks of credits, except what an earlier attempt held. The decision is the
 * database's (preview_generation now, request_generation on submit), never the browser's.
 */
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { generatePif } from '@/app/(dashboard)/dashboard/_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { Button, controlClass } from '@/components/ui/form';
import { PlacesNote } from '@/components/dashboard/places-note';
import { creditErrorText, type CreditErrorCode } from '@/lib/credits/errors';
import { requireOrgRole } from '@/lib/auth/session';
import { coveredByPlans, planGeneration, type GenerationPlan, type PlanPlace } from '@/lib/pif/generation';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { getT } from '@/lib/i18n/server';
import type { Translate } from '@/lib/i18n/translate';
import { attemptText, GENERATION_TEXT, PLAN_TEXT, nextText, type VersionView } from '@/lib/pif/generation-status';
import { STEPS } from '@/lib/pif/steps';
import type { TextIssue } from '@/lib/pif/text-check';
import { DECLARATION_MIN_REASON, type Classification } from '@/lib/regulatory/materiality/v1';
import { PLATFORM_DISCLAIMER } from '@/lib/regulatory/status';
import { changeText } from './change-text';
import { message, placeName } from './messages';

const OUTCOME_TEXT: Record<Exclude<GenerationPlan['outcome'], 'identical'>, string> = {
  /* i18n */
  credit: 'New major version: generating it uses 1 PIF credit.',
  plan: 'New major version: included in your plan, with nothing extra to pay.',
  free_minor_revision: 'Minor revision: only document or descriptive details changed. No credit is used.',
  free_correction: 'Correction of entry errors only. No credit is used.',
};
/** While the product plans are switched on. */
const PLAN_OUTCOME_TEXT: typeof OUTCOME_TEXT = {
  /* i18n */
  ...OUTCOME_TEXT,
  free_minor_revision: 'Minor revision: only document or descriptive details changed.',
  free_correction: 'Correction of entry errors only.',
};

/** Whether this PIF takes a place in the plan, before it is generated. */
function placeText(t: Translate, { plan, limit, counts }: PlanPlace) {
  const free = plan === 'free';
  if (!counts)
    return free
      ? t('This PIF is already one of your {limit} free PIFs, so it does not count again.', { limit })
      : t('This product already has its place in your plan, so it does not count again.');
  return [
    free
      ? t('It counts as 1 of your {limit} free PIFs.', { limit })
      : t('This product will count as 1 of the {limit} products of your plan.', { limit }),
    t('If the PDF cannot be generated, it does not count.'),
    t('Later changes do not count again.'),
  ].join(' ');
}

const FREE_TEXT: Record<Exclude<Classification, 'material_change'>, string> = {
  /* i18n */
  auto_spelling_correction: 'Free: spelling correction.',
  declared_correction: 'Free: correction you declared.',
};

/**
 * D44 / S3-U4: saved text a PIF cannot print (values saved before the input check). Final
 * generation is blocked until each field is corrected; nothing is changed automatically.
 */
function TextIssues({ t, issues }: { t: Translate; issues: TextIssue[] }) {
  if (!issues.length) return null;
  return (
    <div
      role="alert"
      className="mt-4 rounded-lg border border-red-700/30 bg-red-50 p-4 text-sm text-red-900"
      data-testid="generation-text-issues"
    >
      <p className="font-semibold">{t('Some saved text contains characters a PIF cannot print.')}</p>
      <p>
        {t(
          'The final PIF cannot be generated until these fields are corrected. Your saved text has not been changed. You can still view your records, use the draft preview and upload documents.',
        )}
      </p>
      <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
        {issues.map((i) => (
          <li key={`${i.label}|${i.href}`} data-testid="generation-text-issue">
            {message(t, i.message)}{' '}
            <Link className="underline" href={i.href}>
              {t('Correct it in {place}', { place: placeName(t, i.place) })}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * WP2: originals withheld now. The step page shows it above everything else, from the documents it has
 * read itself: the role, an archived PIF, the generation state, a switched-off generation or a plan that
 * cannot be loaded does not hide it.
 */
export async function WithheldNotice({
  files,
  recordId,
  canEdit,
}: {
  files: GenerationPlan['withheld'];
  recordId: string;
  canEdit: boolean;
}) {
  if (!files.length) return null;
  const t = await getT();
  const steps = STEPS.filter((s) => files.some((f) => f.step === s.step));
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-lg border border-red-700/30 bg-red-50 p-4 text-sm text-red-900"
      data-testid="generation-withheld"
    >
      <p>{message(t, GENERATION_TEXT.withheld(files.map((f) => f.filename)))}</p>
      {canEdit && <p>{t(GENERATION_TEXT.withheldNext)}</p>}
      <p>
        {t(GENERATION_TEXT.withheldSee)}{' '}
        {steps.map((s) => (
          <Link key={s.step} className="mr-3 underline" href={`/dashboard/pifs/${recordId}/${s.step}`}>
            {t(s.title)}
          </Link>
        ))}
      </p>
    </div>
  );
}

/** WP2: what happened to an earlier attempt. Nothing for a generated version. */
function AttemptNotice({
  t,
  attempt,
  recordId,
  withheldIds,
}: {
  t: Translate;
  attempt: VersionView | null | undefined;
  recordId: string;
  withheldIds: string[];
}) {
  if (!attempt || attempt.state === 'completed') return null;
  const running = attempt.state === 'running';
  // A plan is only made from all documents of the PIF.
  const next = nextText(attempt, { ids: withheldIds, complete: true });
  return (
    <p className={`mt-4 text-sm ${running ? '' : 'text-red-800'}`} data-testid="generation-attempt">
      {message(t, attemptText(attempt))} {next && `${message(t, next)} `}
      <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
        {running ? t('Follow it in Versions and downloads') : t('Versions and downloads')}
      </Link>
    </p>
  );
}

function Unreadable({ t, incomplete = false }: { t: Translate; incomplete?: boolean }) {
  return (
    <p className="mt-4 text-sm text-red-800" data-testid="generation-unreadable">
      {incomplete ? t(GENERATION_TEXT.incomplete) : t(GENERATION_TEXT.unreadable)}
    </p>
  );
}

/** Why a charge is not offered. The server refuses the same request too. */
function ChargeBlocked({ t, code, byPlan = false }: { t: Translate; code: CreditErrorCode; byPlan?: boolean }) {
  return (
    <p className="mt-4 text-sm font-medium" data-testid="generation-charge-block">
      {t(creditErrorText(code, byPlan))}
      {['INSUFFICIENT_CREDITS', 'FREE_PIFS_USED', 'PLACES_FULL'].includes(code) && (
        <>
          {' '}
          <Link className="underline" href="/dashboard/credits">
            {t('Plan and billing')}
          </Link>
        </>
      )}
    </p>
  );
}

function PlanFields({ recordId, plan }: { recordId: string; plan: GenerationPlan }) {
  return (
    <>
      <input type="hidden" name="record_id" value={recordId} />
      {/* New for each review: the same press sent twice is one request (lib/pif/request-key.ts). */}
      <input type="hidden" name="form_key" value={randomUUID()} />
      <input type="hidden" name="token" value={plan.token} />
      <input type="hidden" name="items_key" value={[...plan.items.map((i) => i.key)].sort().join(',')} />
      {/* Without a charge to confirm, the server answers why it cannot be generated. */}
      <input
        type="hidden"
        name="credit_required"
        value={String(plan.creditRequired && plan.noCharge !== 'RULES_VERSION_CHANGED')}
      />
    </>
  );
}

/** This exact content already has a generated version: nothing new is made. */
function SameContent({ t, recordId, plan }: { t: Translate; recordId: string; plan: GenerationPlan }) {
  const v = plan.existing;
  if (!v) return <Unreadable t={t} incomplete={plan.attempts?.complete === false} />;
  // Three facts, kept apart: a problem now, the copy that exists, and whether a new one can be made.
  const latest = plan.attempts?.latest;
  const problem = plan.withheld.length > 0 || (latest !== undefined && latest.state !== 'completed');
  return (
    <>
      {/* The history could not be read to its end: said in every state. */}
      {plan.attempts?.complete ? null : <Unreadable t={t} incomplete />}
      <AttemptNotice t={t} attempt={latest} recordId={recordId} withheldIds={plan.withheldIds} />
      <p className="mt-4 text-sm" data-testid="generation-identical">
        {message(t, plan.place ? PLAN_TEXT.alreadyGenerated(v.label) : GENERATION_TEXT.alreadyGenerated(v.label))}{' '}
        {v.file === 'available' ? '' : `${t(GENERATION_TEXT.notDownloadable)} `}
        <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          {v.file === 'available' ? t('Download it') : t('Versions and downloads')}
        </Link>
      </p>
      {problem && (
        <p className="mt-2 text-sm" data-testid="generation-same-content">
          {t(GENERATION_TEXT.sameContent)}
        </p>
      )}
    </>
  );
}

/** The balance, or the places of the plan, beside it. If it cannot be read, the rest of the step stays readable. */
export async function GenerateCredits({ orgId }: { orgId: string }) {
  try {
    if (await coveredByPlans(orgId)) {
      const { user } = await requireOrgRole(orgId, 'viewer');
      return await PlacesNote({ organisationId: orgId, userId: user.id });
    }
    return await CreditSummaryCard();
  } catch (e) {
    unstable_rethrow(e);
    console.error('credit summary failed', e instanceof Error ? e.name : 'unknown');
    return (
      <p role="alert" className="text-sm text-red-800" data-testid="credits-unreadable">
        {(await getT())(GENERATION_TEXT.creditsUnreadable)}
      </p>
    );
  }
}

type CardProps = { orgId: string; recordId: string; canEdit: boolean; archived?: boolean };

export async function GenerateCard(props: CardProps) {
  const t = await getT();
  if (!props.canEdit) return <GenerateCardBody {...props} t={t} plan={null} />;
  let plan: GenerationPlan;
  try {
    plan = await planGeneration(props.orgId, props.recordId);
  } catch (e) {
    unstable_rethrow(e);
    // Only this card fails: the rest of the step, with any withheld document, stays readable.
    console.error('generation plan failed', e instanceof Error ? e.name : 'unknown');
    return (
      <p role="alert" className="mt-4 text-sm text-red-800" data-testid="generation-plan-unreadable">
        {(await coveredByPlans(props.orgId)) ? t(PLAN_TEXT.planUnreadable) : t(GENERATION_TEXT.planUnreadable)}{' '}
        <a className="underline" href={`/dashboard/pifs/${props.recordId}/7`}>
          {t('Try again')}
        </a>
      </p>
    );
  }
  return (
    <>
      <TextIssues t={t} issues={plan.textIssues} />
      <GenerateCardBody {...props} t={t} plan={plan} />
    </>
  );
}

function GenerateCardBody({
  t,
  recordId,
  canEdit,
  archived,
  plan,
}: CardProps & { t: Translate; plan: GenerationPlan | null }) {
  if (!canEdit || !plan) {
    return (
      <p className="mt-4 text-sm text-muted" data-testid="generation-viewer">
        {archived ? t(GENERATION_TEXT.archived) : t('Only owners, admins and editors can generate a PIF.')}{' '}
        <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          {t('See the generated versions')}
        </Link>
      </p>
    );
  }
  if (!plan.generationAvailable) {
    return (
      <>
        <p className="mt-4 text-sm font-medium" data-testid="generation-unavailable">
          {t('Final PDF generation is not available yet.')}
        </p>
        {!plan.attempts?.complete && <Unreadable t={t} incomplete={plan.attempts !== null} />}
        <p className="mt-1 text-sm text-muted">
          {plan.place
            ? t('Nothing counts towards your plan while you prepare a PIF.')
            : t('No credits are used while you prepare a PIF.')}{' '}
          {t(PLATFORM_DISCLAIMER)}
        </p>
      </>
    );
  }
  const latest = plan.attempts?.complete ? (
    <AttemptNotice t={t} attempt={plan.attempts.latest} recordId={recordId} withheldIds={plan.withheldIds} />
  ) : (
    <Unreadable t={t} incomplete={plan.attempts !== null} />
  );
  if (!plan.eligible) {
    return (
      <div className="mt-4 flex flex-col gap-2" data-testid="generation-blocked">
        {latest}
        <p className="text-sm font-medium">{t('This PIF cannot be generated as a final PIF yet.')}</p>
        <p className="text-sm text-muted">
          {t(
            'A final PIF is generated only when all required information and documents are present, a professional CPSR is uploaded and its declaration confirmed, and every printed field can be printed as typed. You can keep working on the draft and use the draft preview at any time. Nothing is charged.',
          )}
        </p>
        <ul className="list-disc pl-5 text-sm text-amber-900">
          {plan.problems.map((p) => (
            <li key={p}>{message(t, p)}</li>
          ))}
          {plan.textIssues.length > 0 && (
            <li>{t('Correct the fields with characters a PIF cannot print (listed above).')}</li>
          )}
        </ul>
      </div>
    );
  }
  // The attempts are read after the decision, so a version may have been generated in between.
  if (plan.outcome === 'identical' || plan.existing?.state === 'completed') {
    return <SameContent t={t} recordId={recordId} plan={plan} />;
  }
  if (plan.active) {
    const { version, joins } = plan.active;
    return (
      <>
        {version?.state === 'completed' ? (
          <p className="mt-4 text-sm" data-testid="generation-attempt">
            {message(t, attemptText(version))}{' '}
            <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
              {t('Versions and downloads')}
            </Link>
          </p>
        ) : version ? (
          <AttemptNotice t={t} attempt={version} recordId={recordId} withheldIds={plan.withheldIds} />
        ) : null}
        {(!version || !plan.attempts?.complete) && <Unreadable t={t} incomplete={plan.attempts !== null} />}
        {!joins && (
          <p className="mt-4 text-sm font-medium" data-testid="generation-charge-block">
            {t(GENERATION_TEXT.wait)}
          </p>
        )}
      </>
    );
  }
  // The same content failed because of a document, or how it failed is not known: it is not offered again.
  const blocked = plan.sameContentBlocked || plan.failed?.state === 'running';
  // Neither a charge nor another try is offered without showing what happened to earlier attempts.
  if (blocked || (!plan.attempts?.complete && (plan.creditRequired || plan.failed))) {
    return (
      <>
        {!plan.attempts?.complete && latest}
        <AttemptNotice t={t} attempt={plan.failed} recordId={recordId} withheldIds={plan.withheldIds} />
      </>
    );
  }
  if (plan.chargeBlock) {
    return (
      <>
        {latest}
        <ChargeBlocked t={t} code={plan.chargeBlock} />
      </>
    );
  }

  // No free place, or a product that cannot be finished now: the server would refuse the request too.
  if (plan.place?.problem) {
    return (
      <>
        {latest}
        <ChargeBlocked t={t} code={plan.place.problem} byPlan />
      </>
    );
  }

  const material = plan.items.filter((i) => i.classification === 'material_change');
  // Without a charge to confirm, only a correction can be requested.
  if (plan.noCharge && !material.length) {
    return (
      <>
        {latest}
        <ChargeBlocked t={t} code={plan.noCharge} />
      </>
    );
  }
  const retry = plan.existing;
  return (
    <>
      {latest}
      <ActionForm
        action={generatePif}
        className="mt-4 flex flex-col gap-4"
        testId={retry ? 'retry-form' : 'generate-form'}
      >
        <PlanFields recordId={recordId} plan={plan} />
        {!plan.noCharge && (
          <p className="text-sm font-medium" data-testid="generation-outcome">
            {!retry
              ? t((plan.place ? PLAN_OUTCOME_TEXT : OUTCOME_TEXT)[plan.outcome])
              : message(
                  t,
                  plan.place
                    ? PLAN_TEXT.retry(retry.label)
                    : plan.creditRequired
                      ? GENERATION_TEXT.retryCredit(retry.label)
                      : GENERATION_TEXT.retryFree(retry.label),
                )}
          </p>
        )}
        {plan.place && (
          <p className="text-sm" data-testid="generation-place">
            {placeText(t, plan.place)}
          </p>
        )}
        <p className="text-sm text-muted">
          {t.n(
            plan.documentCount,
            'The PIF will include {count} document by reference.',
            'The PIF will include {count} documents by reference.',
          )}{' '}
          {plan.cpsrFilename
            ? t(
                'The CPSR (“{file}”) is never changed or merged: it is listed in the PIF and supplied as the original file in the export package.',
                { file: plan.cpsrFilename },
              )
            : t(
                'The CPSR is never changed or merged: it is listed in the PIF and supplied as the original file in the export package.',
              )}
        </p>
        {plan.items.length > 0 && (
          <div>
            <h3 className="mb-1 text-sm font-medium">
              {plan.latestLabel
                ? t('Changes since version {label}', { label: plan.latestLabel })
                : t('Changes since the last generated version')}
            </h3>
            <ul
              className="flex flex-col divide-y divide-line border-y border-line text-sm"
              data-testid="generation-changes"
            >
              {plan.items.map((i, n) => (
                <li key={i.key} className="py-3">
                  <p>{changeText(t, i)}</p>
                  {i.classification === 'material_change' && (
                    <fieldset className="mt-2 flex flex-col gap-2">
                      <input type="hidden" name={`decl_${n}_key`} value={i.key} />
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name={`decl_${n}_on`} />
                        {t('This was a spelling or data-entry error, not a change to the product.')}
                      </label>
                      <label className="flex flex-col gap-1">
                        {t('Reason (at least {count} characters)', { count: DECLARATION_MIN_REASON })}
                        <input name={`decl_${n}_reason`} maxLength={500} className={controlClass} />
                      </label>
                      {i.area === 'formulation' && (
                        <label className="flex items-center gap-2">
                          <input type="checkbox" name={`decl_${n}_confirmed`} />
                          {t('I confirm the product as made and sold has not changed.')}
                        </label>
                      )}
                    </fieldset>
                  )}
                  {i.classification !== 'material_change' && (
                    <p className="mt-1 text-sm text-muted">{t(FREE_TEXT[i.classification])}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {plan.noCharge && (
          <>
            <ChargeBlocked t={t} code={plan.noCharge} />
            <p className="text-sm">{t(GENERATION_TEXT.correctionOnly)}</p>
          </>
        )}
        {plan.creditRequired && plan.creditSource && !plan.noCharge && (
          <label key={plan.token} className="flex items-start gap-2 text-sm font-medium" data-testid="confirm-charge">
            <input type="checkbox" name="confirm_charge" className="mt-1" />
            <span>
              {retry
                ? t('I confirm that generating version {label} uses 1 PIF credit.', { label: retry.label })
                : t('I confirm that generating this new version uses 1 PIF credit.')}{' '}
              {material.length > 0 &&
                `${t.n(
                  material.length,
                  'The reason is the change listed above.',
                  'The reason is the {count} changes listed above.',
                )} `}
              <span data-testid="credit-source">{t(GENERATION_TEXT.source[plan.creditSource])}</span>{' '}
              {t('The credit is only used if the PDF is generated successfully.')}
            </span>
          </label>
        )}
        <p className="text-[0.8125rem] text-muted">
          {t(
            'The generated PIF organises the information and documents you supplied. It is not a safety assessment, an approval or a confirmation of legal compliance.',
          )}{' '}
          {t(PLATFORM_DISCLAIMER)}
        </p>
        <div>
          <Button>
            {plan.place
              ? retry
                ? t('Try again')
                : t('Generate PIF')
              : plan.creditRequired && !plan.noCharge
                ? retry
                  ? t('Try again (1 credit)')
                  : t('Generate PIF (1 credit)')
                : retry
                  ? t('Try again (no credit)')
                  : t('Generate PIF (no credit)')}
          </Button>
        </div>
      </ActionForm>
    </>
  );
}
