import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle, Textarea } from '@/components/ui/form';
import { OrgSelector } from '@/components/ai/org-selector';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { hasRole } from '@/lib/auth/session';
import { selectedOrganisation } from '@/lib/pif/context';
import { activeDocuments, evaluateBundle, loadRecordBundle } from '@/lib/pif/records';
import { DOCUMENT_KIND_LABEL, STEPS } from '@/lib/pif/steps';
import { TASKS, type TaskId } from '@/lib/ai/tasks';
import { isAiReadable } from '@/lib/ai/text';
import { checkConsistency, type SuggestionFact } from '@/lib/ai/consistency';
import { EXPLANATION_STATUS, explainRule, type Market } from '@/lib/ai/explanations';
import type { Evidence } from '@/lib/ai/verify';
import { decideSuggestion, runAssistant, setDocumentAiExclusion } from '../../../_actions/ai';

export const metadata: Metadata = { title: 'Assistant' };

const uuid = /^[0-9a-f-]{36}$/;

const FLAG_TEXT: Record<string, string> = {
  injection_suspected:
    'The document contains text that looks like instructions to the assistant. Check this value with extra care.',
  low_confidence: 'The assistant was not confident about this value.',
  page_corrected:
    'The quote was found on a different page from the one the assistant gave; the page shown is corrected.',
  quoted_status_wording:
    'This text is quoted from your document and makes a safety or compliance statement. PIF Studio has not verified it.',
  concentration_not_parsed: 'The concentration is kept exactly as written; it could not be read as a number.',
  differs_from_upload: 'This differs from the document type chosen at upload. The upload type is not changed.',
  ai_written: 'Written by the assistant from your document. It is not a professional assessment.',
};

const EVIDENCE_TEXT: Record<string, string> = {
  source_replaced: 'The source document has been replaced by a newer upload. This value is no longer supported by it.',
  source_removal_requested:
    'A removal has been requested for the source document. This value is no longer supported by it.',
  source_unavailable: 'The source document is unavailable. This value is no longer supported by it.',
};

type SuggestionRow = SuggestionFact & {
  engine: string;
  source_document_id: string | null;
  confidence: number | null;
  flags: string[];
  base_value: unknown;
  decided_at: string | null;
  decision_replaced_existing: boolean | null;
  created_at: string;
};

function EvidenceList({ evidence, names }: { evidence: Evidence[]; names: Record<string, string> }) {
  if (!evidence.length) return null;
  return (
    <ul className="mt-1 flex flex-col gap-1 text-xs text-ink/70">
      {evidence.map((e, i) => (
        <li key={i}>
          Source: {names[e.document_id] ?? 'document'}, page {e.page}: <q className="italic">{e.quote}</q>
        </li>
      ))}
    </ul>
  );
}

function Flags({ flags }: { flags: string[] }) {
  const known = flags.filter((f) => FLAG_TEXT[f]);
  if (!known.length) return null;
  return (
    <ul className="mt-1 flex flex-col gap-0.5 text-xs text-amber-900">
      {known.map((f) => (
        <li key={f}>⚠ {FLAG_TEXT[f]}</li>
      ))}
    </ul>
  );
}

function NoteBody({ proposed }: { proposed: Record<string, unknown> }) {
  switch (proposed.kind) {
    case 'extracted_fact':
      return <p className="text-sm">{String(proposed.text)}</p>;
    case 'classification':
      return (
        <p className="text-sm">
          Looks like: {String(proposed.suggested_kind_label)}. It belongs in step {String(proposed.suggested_step)} (
          {String(proposed.suggested_step_title)}).
          {proposed.matches_upload ? ' This matches the type chosen at upload.' : ''}
        </p>
      );
    case 'summary':
      return (
        <div className="text-sm">
          <ul className="list-disc pl-5">
            {(proposed.points as { point: string; page: number }[]).map((p, i) => (
              <li key={i}>
                {p.point} <span className="text-xs text-ink/60">(page {p.page})</span>
              </li>
            ))}
          </ul>
          {(proposed.limitations as string[]).length > 0 && (
            <p className="mt-1 text-xs">
              Limitations noted in the document: {(proposed.limitations as string[]).join('; ')}
            </p>
          )}
        </div>
      );
    case 'missing_information': {
      const nf = (proposed.not_found as string[] | undefined) ?? [];
      const un = (proposed.uncertain as { field: string; note: string }[] | undefined) ?? [];
      return (
        <div className="text-sm">
          {nf.length > 0 && <p>Not found in this document: {nf.join(', ')}.</p>}
          {un.map((u, i) => (
            <p key={i}>
              Unclear: {u.field} — {u.note}
            </p>
          ))}
        </div>
      );
    }
    default:
      return null;
  }
}

export default async function AssistantPage({ params }: PageProps<'/dashboard/pifs/[recordId]/assistant'>) {
  const { recordId } = await params;
  if (!uuid.test(recordId)) notFound();
  const { selected, memberships } = await selectedOrganisation();
  if (!selected) {
    return (
      <div className="flex max-w-4xl flex-col gap-6">
        <PageTitle>Assistant</PageTitle>
        <OrgSelector memberships={memberships} selected={null} />
      </div>
    );
  }
  const org = selected.organisationId;
  const canEdit = hasRole(selected.role, 'editor');
  const db = await userClient();
  let bundle;
  try {
    bundle = await loadRecordBundle(db, org, recordId);
  } catch {
    notFound();
  }
  const { record, product } = bundle;
  const env = serverEnv();
  const [{ data: rows }, { data: consents }] = await Promise.all([
    db
      .from('ai_suggestions')
      .select(
        'id, engine, target, target_step, target_field, label, proposed, base_value, evidence, confidence, flags, status, source_document_id, decided_at, decision_replaced_existing, created_at, evidence_state',
      )
      .eq('organisation_id', org)
      .eq('pif_record_id', recordId)
      .in('status', ['proposed', 'accepted'])
      .order('created_at', { ascending: false })
      .limit(300),
    db.from('organisation_ai_consents').select('scope').eq('organisation_id', org).is('withdrawn_at', null),
  ]);
  const suggestions = (rows ?? []) as SuggestionRow[];
  const names = Object.fromEntries(bundle.documents.map((d) => [d.id, d.original_filename]));
  const sections = Object.fromEntries(bundle.sections.map((s) => [s.step, s.data]));
  const proposed = suggestions.filter((s) => s.status === 'proposed');
  const isCurrent = (s: SuggestionRow) => (s.evidence_state ?? 'current') === 'current';
  const fieldSuggestions = proposed.filter((s) => s.target !== 'note' && isCurrent(s));
  const notes = proposed.filter((s) => s.target === 'note' && isCurrent(s));
  const withdrawn = proposed.filter((s) => !isCurrent(s));
  const accepted = suggestions.filter((s) => s.status === 'accepted' && s.target !== 'note').slice(0, 30);
  const findings = checkConsistency({
    facts: suggestions,
    sections,
    ingredients: (bundle.ingredients ?? []).map((i) => ({
      inci_name: i.inci_name ?? '',
      concentration_value: i.concentration_value,
      concentration_original: i.concentration_original,
    })),
    documentNames: names,
  });
  const evaluation = evaluateBundle(bundle);
  const missing = evaluation.results.filter((r) => r.outcome === 'fail');
  const consentScopes = new Set((consents ?? []).map((c) => c.scope as string));
  const docs = activeDocuments(bundle.documents).filter((d) => d.kind !== 'generated_pif');

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageTitle
        description={
          <>
            {product?.name ?? 'Product'} · {record.market} ·{' '}
            <Link className="underline" href={`/dashboard/pifs/${recordId}/${record.current_step}`}>
              Back to the wizard
            </Link>
          </>
        }
      >
        Assistant (optional)
      </PageTitle>
      <OrgSelector memberships={memberships} selected={selected} />

      <Card>
        <p className="text-sm" data-testid="assistant-intro">
          The assistant reads documents you choose and proposes values with their source. Nothing changes in your
          records until you accept it. It does not assess safety, does not prepare or change a CPSR, and does not decide
          whether a product or PIF meets legal requirements.
        </p>
        {!env.AI_EXTERNAL_PROCESSING_ENABLED && (
          <p className="mt-2 text-sm font-medium" data-testid="assistant-disabled">
            AI processing is switched off on this platform. You can complete everything manually.
          </p>
        )}
        <p className="mt-2 text-xs text-ink/60">
          Agreements in place:{' '}
          {consentScopes.size
            ? [...consentScopes]
                .map((s) => (s === 'formulation_data' ? 'confidential formulation data' : 'general documents'))
                .join(', ')
            : 'none'}
          .{' '}
          <Link className="underline" href="/dashboard/settings">
            Manage in Settings
          </Link>
        </p>
      </Card>

      <Card title="Documents">
        {docs.length === 0 && <p className="text-sm text-ink/60">No available documents in this PIF yet.</p>}
        <ul className="flex flex-col gap-4">
          {docs.map((d) => {
            const tasks = (Object.keys(TASKS) as TaskId[]).filter((t) => TASKS[t].kinds.includes(d.kind));
            const isCpsr = d.kind === 'cpsr';
            return (
              <li key={d.id} className="border-b border-ink/5 pb-3" data-testid={`ai-doc-${d.original_filename}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{d.original_filename}</span>
                  <span className="text-ink/60">{DOCUMENT_KIND_LABEL[d.kind] ?? d.kind.replaceAll('_', ' ')}</span>
                  {d.confidentiality === 'confidential_formulation' && (
                    <Badge tone="warning">Confidential formulation</Badge>
                  )}
                  {isCpsr ? (
                    <Badge>Never sent to the assistant</Badge>
                  ) : d.ai_excluded ? (
                    <Badge>Excluded from AI</Badge>
                  ) : (
                    <Badge tone="info">Assistant may read</Badge>
                  )}
                </div>
                {!isCpsr && canEdit && (
                  <ActionForm action={setDocumentAiExclusion} className="mt-2 flex items-center gap-2">
                    <input type="hidden" name="organisation_id" value={org} />
                    <input type="hidden" name="document_id" value={d.id} />
                    <input type="hidden" name="exclude" value={d.ai_excluded ? 'false' : 'true'} />
                    <Button variant="secondary">
                      {d.ai_excluded ? 'Allow the assistant to read this document' : 'Exclude from AI processing'}
                    </Button>
                  </ActionForm>
                )}
                {!isCpsr && !isAiReadable(d.mime_type) && (
                  <p className="mt-1 text-xs text-ink/60">
                    The assistant cannot read this file type (it reads PDFs with text and CSV files).
                  </p>
                )}
                {!isCpsr && canEdit && !d.ai_excluded && isAiReadable(d.mime_type) && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {tasks.map((t) => (
                      <ActionForm key={t} action={runAssistant} className="flex flex-col gap-1">
                        <input type="hidden" name="organisation_id" value={org} />
                        <input type="hidden" name="record_id" value={recordId} />
                        <input type="hidden" name="document_id" value={d.id} />
                        <input type="hidden" name="task" value={t} />
                        {t === 'ingredient_extraction' && (
                          <input type="hidden" name="formulation_id" value={record.formulation_id ?? ''} />
                        )}
                        <Button variant="secondary">{TASKS[t].title}</Button>
                      </ActionForm>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title="Suggestions to review">
        {fieldSuggestions.length === 0 && <p className="text-sm text-ink/60">No suggestions waiting for review.</p>}
        <ul className="flex flex-col gap-4" data-testid="suggestions">
          {fieldSuggestions.map((s) => {
            const current =
              s.target === 'section_field' ? sections[s.target_step ?? 0]?.[s.target_field ?? ''] : undefined;
            const hasCurrent = typeof current === 'string' && current.trim() !== '' && current !== s.proposed;
            const where =
              s.target === 'section_field'
                ? `Step ${s.target_step} (${STEPS[(s.target_step ?? 1) - 1]?.title}) · ${s.label}`
                : `Ingredient for the formulation · ${s.label}`;
            return (
              <li key={s.id} className="rounded border border-ink/10 p-3" data-testid="suggestion">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone="info">AI-proposed</Badge>
                  <span className="font-medium">{where}</span>
                  {s.confidence !== null && (
                    <span className="text-xs text-ink/60">confidence {Math.round(Number(s.confidence) * 100)} %</span>
                  )}
                </div>
                {s.target === 'ingredient' ? (
                  <p className="mt-1 text-sm">
                    {(s.proposed as { inci_name: string }).inci_name}
                    {(s.proposed as { concentration_original: string | null }).concentration_original
                      ? ` · ${(s.proposed as { concentration_original: string }).concentration_original}`
                      : ''}
                    {(s.proposed as { function: string | null }).function
                      ? ` · ${(s.proposed as { function: string }).function}`
                      : ''}
                  </p>
                ) : null}
                {hasCurrent && (
                  <p className="mt-1 text-sm">
                    Your record currently says: <q>{String(current)}</q>
                  </p>
                )}
                <EvidenceList evidence={s.evidence} names={names} />
                <Flags flags={s.flags} />
                {canEdit && (
                  <div className="mt-2 flex flex-wrap items-start gap-3">
                    <ActionForm action={decideSuggestion} className="flex min-w-80 flex-1 flex-col gap-2">
                      <input type="hidden" name="organisation_id" value={org} />
                      <input type="hidden" name="suggestion_id" value={s.id} />
                      <input type="hidden" name="decision" value="accept" />
                      {s.target === 'section_field' && (
                        <label className="flex flex-col gap-1 text-xs text-ink/70">
                          Value to save (you can edit it)
                          <Textarea name="value" defaultValue={String(s.proposed)} rows={2} maxLength={10000} />
                        </label>
                      )}
                      {(hasCurrent || s.target === 'ingredient') && (
                        <label className="flex items-start gap-2 text-sm">
                          <input type="checkbox" name="replace_existing" value="yes" className="mt-1" />
                          <span>
                            {s.target === 'ingredient'
                              ? 'If this ingredient is already in the formulation, replace its entry'
                              : 'Replace the current value'}
                          </span>
                        </label>
                      )}
                      <div>
                        <Button>Accept</Button>
                      </div>
                    </ActionForm>
                    <ActionForm action={decideSuggestion} className="flex flex-col gap-2">
                      <input type="hidden" name="organisation_id" value={org} />
                      <input type="hidden" name="suggestion_id" value={s.id} />
                      <input type="hidden" name="decision" value="reject" />
                      <Button variant="secondary">Reject</Button>
                    </ActionForm>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title="Notes from your documents">
        {notes.length === 0 && <p className="text-sm text-ink/60">No notes.</p>}
        <ul className="flex flex-col gap-3" data-testid="notes">
          {notes.map((n) => (
            <li key={n.id} className="rounded border border-ink/10 p-3" data-testid="note">
              <div className="mb-1 flex items-center gap-2 text-sm">
                <Badge tone="info">AI-assisted</Badge>
                <span className="font-medium">{n.label}</span>
                {n.source_document_id && <span className="text-xs text-ink/60">{names[n.source_document_id]}</span>}
              </div>
              <NoteBody proposed={n.proposed as Record<string, unknown>} />
              <EvidenceList evidence={n.evidence} names={names} />
              <Flags flags={n.flags} />
              {canEdit && (
                <div className="mt-2 flex gap-2">
                  <ActionForm action={decideSuggestion} className="contents">
                    <input type="hidden" name="organisation_id" value={org} />
                    <input type="hidden" name="suggestion_id" value={n.id} />
                    <input type="hidden" name="decision" value="accept" />
                    <Button variant="secondary">Mark as reviewed</Button>
                  </ActionForm>
                  <ActionForm action={decideSuggestion} className="contents">
                    <input type="hidden" name="organisation_id" value={org} />
                    <input type="hidden" name="suggestion_id" value={n.id} />
                    <input type="hidden" name="decision" value="reject" />
                    <Button variant="secondary">Dismiss</Button>
                  </ActionForm>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Consistency between your documents and records">
        <p className="mb-2 text-xs text-ink/60">
          Checked by fixed rules, not by AI. These are differences to look at; PIF Studio does not decide which value is
          right.
        </p>
        {findings.length === 0 ? (
          <p className="text-sm text-ink/60">No differences found in the information read so far.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm" data-testid="consistency">
            {findings.map((f, i) => (
              <li key={i} className={f.severity === 'warning' ? 'text-amber-900' : ''}>
                {f.message}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="What is still missing, and why it is needed">
        <p className="mb-2 text-xs text-ink/60">{EXPLANATION_STATUS}</p>
        {missing.length === 0 ? (
          <p className="text-sm text-ink/60">No missing items found by the completeness check.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm" data-testid="explanations">
            {missing.map((r) => (
              <li key={r.code}>
                <span className="font-medium">{r.message}</span>{' '}
                <span className="text-ink/70">{explainRule(r.code, record.market as Market)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {withdrawn.length > 0 && (
        <Card title="Suggestions without current evidence">
          <p className="mb-2 text-xs text-ink/60">
            These can no longer be accepted. They are kept, not deleted, and become available again if the source
            document does.
          </p>
          <ul className="flex flex-col gap-1 text-sm" data-testid="withdrawn">
            {withdrawn.map((s) => (
              <li key={s.id}>
                {s.label}: {EVIDENCE_TEXT[s.evidence_state ?? 'source_unavailable']}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {accepted.length > 0 && (
        <Card title="Accepted from the assistant">
          <ul className="flex flex-col gap-1 text-sm" data-testid="accepted">
            {accepted.map((s) => (
              <li key={s.id}>
                {s.label}: AI-assisted, confirmed by your organisation
                {s.decision_replaced_existing ? ' (replaced the earlier value)' : ''}.
                {!isCurrent(s) && (
                  <span className="block text-xs text-amber-900" data-testid="evidence-warning">
                    ⚠ {EVIDENCE_TEXT[s.evidence_state ?? 'source_unavailable']} Check the value in the wizard.
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
