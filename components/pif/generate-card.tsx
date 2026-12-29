/**
 * Step 7 "Generate PIF" (Milestone 5). Shows the server's plan: whether the record can be
 * generated as a final PIF, what changed since the last generated version, whether one credit is
 * needed, and asks for explicit confirmation before anything is reserved. The decision is the
 * database's (preview_generation now, request_generation on submit), never the browser's.
 */
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { generatePif } from '@/app/(dashboard)/dashboard/_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { Button } from '@/components/ui/form';
import { CREDIT_ERROR_MESSAGES } from '@/lib/credits/errors';
import { planGeneration, type GenerationPlan } from '@/lib/pif/generation';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { attemptText, GENERATION_TEXT, nextText, type VersionView } from '@/lib/pif/generation-status';
import { STEPS } from '@/lib/pif/steps';
import type { TextIssue } from '@/lib/pif/text-check';
import { DECLARATION_MIN_REASON } from '@/lib/regulatory/materiality/v1';
import { PLATFORM_DISCLAIMER } from '@/lib/regulatory/status';
import { plural } from '@/lib/regulatory/completeness/v1';

const OUTCOME_TEXT: Record<Exclude<GenerationPlan['outcome'], 'identical'>, string> = {
  credit: 'New major version: generating it uses 1 PIF credit.',
  free_minor_revision: 'Minor revision: only document or descriptive details changed. No credit is used.',
  free_correction: 'Correction of entry errors only. No credit is used.',
};

/**
 * D44 / S3-U4: saved text a PIF cannot print (values saved before the input check). Final
 * generation is blocked until each field is corrected; nothing is changed automatically.
 */
function TextIssues({ issues }: { issues: TextIssue[] }) {
  if (!issues.length) return null;
  return (
    <div
      role="alert"
      className="mt-4 rounded-md border border-red-700/30 bg-red-50 p-3 text-sm text-red-900"
      data-testid="generation-text-issues"
    >
      <p className="font-medium">Some saved text contains characters a PIF cannot print.</p>
      <p>
        The final PIF cannot be generated until these fields are corrected. Your saved text has not been changed. You
        can still view your records, use the draft preview and upload documents.
      </p>
      <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
        {issues.map((i) => (
          <li key={`${i.label}|${i.href}`} data-testid="generation-text-issue">
            {i.message}{' '}
            <Link className="underline" href={i.href}>
              Correct it in {i.place}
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
export function WithheldNotice({
  files,
  recordId,
  canEdit,
}: {
  files: GenerationPlan['withheld'];
  recordId: string;
  canEdit: boolean;
}) {
  if (!files.length) return null;
  const steps = STEPS.filter((s) => files.some((f) => f.step === s.step));
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-md border border-red-700/30 bg-red-50 p-3 text-sm text-red-900"
      data-testid="generation-withheld"
    >
      <p>{GENERATION_TEXT.withheld(files.map((f) => f.filename))}</p>
      {canEdit && <p>{GENERATION_TEXT.withheldNext}</p>}
      <p>
        {GENERATION_TEXT.withheldSee}{' '}
        {steps.map((s) => (
          <Link key={s.step} className="mr-3 underline" href={`/dashboard/pifs/${recordId}/${s.step}`}>
            {s.title}
          </Link>
        ))}
      </p>
    </div>
  );
}

/** WP2: what happened to an earlier attempt. Nothing for a generated version. */
function AttemptNotice({
  attempt,
  recordId,
  withheldIds,
}: {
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
      {attemptText(attempt)} {next && `${next} `}
      <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
        {running ? 'Follow it in Versions and downloads' : 'Versions and downloads'}
      </Link>
      .
    </p>
  );
}

function Unreadable({ incomplete = false }: { incomplete?: boolean }) {
  return (
    <p className="mt-4 text-sm text-red-800" data-testid="generation-unreadable">
      {incomplete ? GENERATION_TEXT.incomplete : GENERATION_TEXT.unreadable}
    </p>
  );
}

/** Why a charge is not offered. The server refuses the same request too. */
function ChargeBlocked({ code }: { code: keyof typeof CREDIT_ERROR_MESSAGES }) {
  return (
    <p className="mt-4 text-sm font-medium" data-testid="generation-charge-block">
      {CREDIT_ERROR_MESSAGES[code]}
      {code === 'INSUFFICIENT_CREDITS' && (
        <>
          {' '}
          <Link className="underline" href="/dashboard/credits">
            Credits and Subscription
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
function SameContent({ recordId, plan }: { recordId: string; plan: GenerationPlan }) {
  const v = plan.existing;
  if (!v) return <Unreadable incomplete={plan.attempts?.complete === false} />;
  // Three facts, kept apart: a problem now, the copy that exists, and whether a new one can be made.
  const latest = plan.attempts?.latest;
  const problem = plan.withheld.length > 0 || (latest !== undefined && latest.state !== 'completed');
  return (
    <>
      {/* The history could not be read to its end: said in every state. */}
      {plan.attempts?.complete ? null : <Unreadable incomplete />}
      <AttemptNotice attempt={latest} recordId={recordId} withheldIds={plan.withheldIds} />
      <p className="mt-4 text-sm" data-testid="generation-identical">
        {GENERATION_TEXT.alreadyGenerated(v.label)}{' '}
        {v.file === 'available' ? '' : `${GENERATION_TEXT.notDownloadable} `}
        <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          {v.file === 'available' ? 'Download it' : 'Versions and downloads'}
        </Link>
        .
      </p>
      {problem && (
        <p className="mt-2 text-sm" data-testid="generation-same-content">
          {GENERATION_TEXT.sameContent}
        </p>
      )}
    </>
  );
}

/** The balance beside it. If it cannot be read, the rest of the step stays readable. */
export async function GenerateCredits() {
  try {
    return await CreditSummaryCard();
  } catch (e) {
    unstable_rethrow(e);
    console.error('credit summary failed', e instanceof Error ? e.name : 'unknown');
    return (
      <p role="alert" className="text-sm text-red-800" data-testid="credits-unreadable">
        {GENERATION_TEXT.creditsUnreadable}
      </p>
    );
  }
}

type CardProps = { orgId: string; recordId: string; canEdit: boolean; archived?: boolean };

export async function GenerateCard(props: CardProps) {
  if (!props.canEdit) return <GenerateCardBody {...props} plan={null} />;
  let plan: GenerationPlan;
  try {
    plan = await planGeneration(props.orgId, props.recordId);
  } catch (e) {
    unstable_rethrow(e);
    // Only this card fails: the rest of the step, with any withheld document, stays readable.
    console.error('generation plan failed', e instanceof Error ? e.name : 'unknown');
    return (
      <p role="alert" className="mt-4 text-sm text-red-800" data-testid="generation-plan-unreadable">
        {GENERATION_TEXT.planUnreadable}{' '}
        <a className="underline" href={`/dashboard/pifs/${props.recordId}/7`}>
          Try again
        </a>
      </p>
    );
  }
  return (
    <>
      <TextIssues issues={plan.textIssues} />
      <GenerateCardBody {...props} plan={plan} />
    </>
  );
}

function GenerateCardBody({ recordId, canEdit, archived, plan }: CardProps & { plan: GenerationPlan | null }) {
  if (!canEdit || !plan) {
    return (
      <p className="text-sm text-muted" data-testid="generation-viewer">
        {archived ? GENERATION_TEXT.archived : 'Only owners, admins and editors can generate a PIF.'} Generated versions
        are in{' '}
        <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
          Versions and downloads
        </Link>
        .
      </p>
    );
  }
  if (!plan.generationAvailable) {
    return (
      <>
        <p className="mt-4 text-sm font-medium" data-testid="generation-unavailable">
          Final PDF generation is not available yet.
        </p>
        {!plan.attempts?.complete && <Unreadable incomplete={plan.attempts !== null} />}
        <p className="mt-1 text-sm text-muted">No credits are used while you prepare a PIF. {PLATFORM_DISCLAIMER}</p>
      </>
    );
  }
  const latest = plan.attempts?.complete ? (
    <AttemptNotice attempt={plan.attempts.latest} recordId={recordId} withheldIds={plan.withheldIds} />
  ) : (
    <Unreadable incomplete={plan.attempts !== null} />
  );
  if (!plan.eligible) {
    return (
      <div className="mt-4 flex flex-col gap-2" data-testid="generation-blocked">
        {latest}
        <p className="text-sm font-medium">This record cannot be generated as a final PIF yet.</p>
        <p className="text-sm text-muted">
          A final PIF is generated only when all required information and documents are present and a professional CPSR
          is uploaded and its declaration confirmed, and every printed field can be printed as typed. You can keep
          working on the draft and use the draft preview at any time. Nothing is charged.
        </p>
        <ul className="list-disc pl-5 text-sm text-red-800">
          {plan.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
          {plan.textIssues.length > 0 && <li>Correct the fields with characters a PIF cannot print (listed above).</li>}
        </ul>
      </div>
    );
  }
  // The attempts are read after the decision, so a version may have been generated in between.
  if (plan.outcome === 'identical' || plan.existing?.state === 'completed') {
    return <SameContent recordId={recordId} plan={plan} />;
  }
  if (plan.active) {
    const { version, joins } = plan.active;
    return (
      <>
        {version?.state === 'completed' ? (
          <p className="mt-4 text-sm" data-testid="generation-attempt">
            {attemptText(version)}{' '}
            <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
              Versions and downloads
            </Link>
          </p>
        ) : version ? (
          <AttemptNotice attempt={version} recordId={recordId} withheldIds={plan.withheldIds} />
        ) : null}
        {(!version || !plan.attempts?.complete) && <Unreadable incomplete={plan.attempts !== null} />}
        {!joins && (
          <p className="mt-4 text-sm font-medium" data-testid="generation-charge-block">
            {GENERATION_TEXT.wait}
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
        <AttemptNotice attempt={plan.failed} recordId={recordId} withheldIds={plan.withheldIds} />
      </>
    );
  }
  if (plan.chargeBlock) {
    return (
      <>
        {latest}
        <ChargeBlocked code={plan.chargeBlock} />
      </>
    );
  }

  const material = plan.items.filter((i) => i.classification === 'material_change');
  // Without a charge to confirm, only a correction can be requested.
  if (plan.noCharge && !material.length) {
    return (
      <>
        {latest}
        <ChargeBlocked code={plan.noCharge} />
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
              ? OUTCOME_TEXT[plan.outcome]
              : plan.creditRequired
                ? GENERATION_TEXT.retryCredit(retry.label)
                : GENERATION_TEXT.retryFree(retry.label)}
          </p>
        )}
        <p className="text-sm text-muted">
          The PIF will include {plural(plan.documentCount, 'document', 'documents')} by reference. The CPSR
          {plan.cpsrFilename ? ` (“${plan.cpsrFilename}”)` : ''} is never changed or merged: it is listed in the PIF and
          supplied as the original file in the export package.
        </p>
        {plan.items.length > 0 && (
          <div>
            <h3 className="mb-1 text-sm font-medium">
              Changes since version {plan.latestLabel ?? 'the last generated version'}
            </h3>
            <ul className="flex flex-col gap-3 text-sm" data-testid="generation-changes">
              {plan.items.map((i, n) => (
                <li key={i.key} className="rounded-md border border-line p-3">
                  <p>{i.explanation}</p>
                  {i.classification === 'material_change' && (
                    <fieldset className="mt-2 flex flex-col gap-2">
                      <input type="hidden" name={`decl_${n}_key`} value={i.key} />
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name={`decl_${n}_on`} />
                        This was a spelling or data-entry error, not a change to the product.
                      </label>
                      <label className="flex flex-col gap-1">
                        Reason (at least {DECLARATION_MIN_REASON} characters)
                        <input
                          name={`decl_${n}_reason`}
                          maxLength={500}
                          className="rounded-md border border-line-strong bg-white px-3 py-2"
                        />
                      </label>
                      {i.area === 'formulation' && (
                        <label className="flex items-center gap-2">
                          <input type="checkbox" name={`decl_${n}_confirmed`} />I confirm the product as made and sold
                          has not changed.
                        </label>
                      )}
                    </fieldset>
                  )}
                  {i.classification !== 'material_change' && (
                    <p className="mt-1 text-xs text-muted">Free: {i.classification.replaceAll('_', ' ')}.</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {plan.noCharge && (
          <>
            <ChargeBlocked code={plan.noCharge} />
            <p className="text-sm">{GENERATION_TEXT.correctionOnly}</p>
          </>
        )}
        {plan.creditRequired && plan.creditSource && !plan.noCharge && (
          <label key={plan.token} className="flex items-start gap-2 text-sm font-medium" data-testid="confirm-charge">
            <input type="checkbox" name="confirm_charge" className="mt-1" />
            <span>
              I confirm that generating {retry ? `version ${retry.label}` : 'this new version'} uses 1 PIF credit
              {material.length ? ` because of the ${material.length} change(s) listed above` : ''}.{' '}
              <span data-testid="credit-source">{GENERATION_TEXT.source[plan.creditSource]}</span> The credit is only
              used if the PDF is generated successfully.
            </span>
          </label>
        )}
        <p className="text-xs text-muted">
          The generated PIF organises the information and documents you supplied. It is not a safety assessment, an
          approval or a confirmation of legal compliance. {PLATFORM_DISCLAIMER}
        </p>
        <div>
          <Button>
            {`${retry ? 'Try again' : 'Generate PIF'} ${plan.creditRequired && !plan.noCharge ? '(1 credit)' : '(no credit)'}`}
          </Button>
        </div>
      </ActionForm>
    </>
  );
}
