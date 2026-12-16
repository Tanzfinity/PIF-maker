/**
 * Step 7 "Generate PIF" (Milestone 5). Shows the server's plan: whether the record can be
 * generated as a final PIF, what changed since the last generated version, whether one credit is
 * needed, and asks for explicit confirmation before anything is reserved. The decision is the
 * database's (preview_generation now, request_generation on submit), never the browser's.
 */
import Link from 'next/link';
import { generatePif } from '@/app/(dashboard)/dashboard/_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { Button } from '@/components/ui/form';
import { planGeneration, type GenerationPlan } from '@/lib/pif/generation';
import type { TextIssue } from '@/lib/pif/text-check';
import { DECLARATION_MIN_REASON } from '@/lib/regulatory/materiality/v1';
import { PLATFORM_DISCLAIMER } from '@/lib/regulatory/status';
import { plural } from '@/lib/regulatory/completeness/v1';

const OUTCOME_TEXT: Record<GenerationPlan['outcome'], string> = {
  credit: 'New major version: generating it uses 1 PIF credit.',
  free_minor_revision: 'Minor revision: only document or descriptive details changed. No credit is used.',
  free_correction: 'Correction of entry errors only. No credit is used.',
  identical: 'Nothing has changed since the last generated version. No credit is used.',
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

export async function GenerateCard(props: { orgId: string; recordId: string; canEdit: boolean }) {
  if (!props.canEdit) return <GenerateCardBody {...props} plan={null} />;
  const plan = await planGeneration(props.orgId, props.recordId);
  return (
    <>
      <TextIssues issues={plan.textIssues} />
      <GenerateCardBody {...props} plan={plan} />
    </>
  );
}

function GenerateCardBody({
  recordId,
  canEdit,
  plan,
}: {
  orgId: string;
  recordId: string;
  canEdit: boolean;
  plan: GenerationPlan | null;
}) {
  if (!canEdit || !plan) {
    return (
      <p className="text-sm text-ink/70" data-testid="generation-viewer">
        Only owners, admins and editors can generate a PIF. Generated versions are in{' '}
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
        <p className="mt-1 text-sm text-ink/70">No credits are used while you prepare a PIF. {PLATFORM_DISCLAIMER}</p>
      </>
    );
  }
  if (!plan.eligible) {
    return (
      <div className="mt-4 flex flex-col gap-2" data-testid="generation-blocked">
        <p className="text-sm font-medium">This record cannot be generated as a final PIF yet.</p>
        <p className="text-sm text-ink/70">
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
  if (plan.outcome === 'identical') {
    return (
      <p className="mt-4 text-sm" data-testid="generation-identical">
        {OUTCOME_TEXT.identical}{' '}
        {plan.existingGenerated && (
          <>
            Version {plan.latestLabel} is already generated:{' '}
            <Link className="underline" href={`/dashboard/pifs/${recordId}/versions`}>
              download it
            </Link>
            .
          </>
        )}
      </p>
    );
  }

  const material = plan.items.filter((i) => i.classification === 'material_change');
  return (
    <ActionForm action={generatePif} className="mt-4 flex flex-col gap-4" testId="generate-form">
      <input type="hidden" name="record_id" value={recordId} />
      <input type="hidden" name="token" value={plan.token} />
      <input type="hidden" name="items_key" value={[...plan.items.map((i) => i.key)].sort().join('\n')} />
      <input type="hidden" name="credit_required" value={String(plan.creditRequired)} />
      <p className="text-sm font-medium" data-testid="generation-outcome">
        {OUTCOME_TEXT[plan.outcome]}
      </p>
      <p className="text-sm text-ink/70">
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
              <li key={i.key} className="rounded-md border border-ink/10 p-3">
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
                        className="rounded-md border border-ink/20 bg-white px-3 py-2"
                      />
                    </label>
                    {i.area === 'formulation' && (
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name={`decl_${n}_confirmed`} />I confirm the product as made and sold has
                        not changed.
                      </label>
                    )}
                  </fieldset>
                )}
                {i.classification !== 'material_change' && (
                  <p className="mt-1 text-xs text-ink/60">Free: {i.classification.replaceAll('_', ' ')}.</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.creditRequired && (
        <label className="flex items-start gap-2 text-sm font-medium" data-testid="confirm-charge">
          <input type="checkbox" name="confirm_charge" className="mt-1" />
          <span>
            I confirm that generating this new version uses 1 PIF credit
            {material.length ? ` because of the ${material.length} change(s) listed above` : ''}. The credit is only
            used if the PDF is generated successfully; if generation fails it is returned automatically.
          </span>
        </label>
      )}
      <p className="text-xs text-ink/60">
        The generated PIF organises the information and documents you supplied. It is not a safety assessment, an
        approval or a confirmation of legal compliance. {PLATFORM_DISCLAIMER}
      </p>
      <div>
        <Button>{plan.creditRequired ? 'Generate PIF (1 credit)' : 'Generate PIF (no credit)'}</Button>
      </div>
    </ActionForm>
  );
}
