/**
 * Model evaluation runner (D26). Not part of `npm test`; run explicitly:
 *
 *   AI_EVAL=1 npx vitest run --project eval                 # in-process mock (no network, no cost)
 *
 * A live comparison needs the owner's approval and is refused otherwise:
 *
 *   AI_EVAL=1 AI_EVAL_LIVE_APPROVED=true OPENAI_API_KEY=... \
 *   AI_EVAL_MODELS='[{"model":"<id>","inputMicroGbpPer1k":0,"outputMicroGbpPer1k":0}, ...]' \
 *   npx vitest run --project eval
 *
 * Only the SYNTHETIC documents in tests/fixtures/ai/eval are used. Requests are stateless
 * (store: false). The report is written to AI_EVAL_OUT (default: the system temp directory).
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildPrompt } from '@/lib/ai/prompt';
import { TASKS, jsonSchemaFor, type TaskId } from '@/lib/ai/tasks';
import { extractDocumentText } from '@/lib/ai/text';
import { verifyExtraction, verifyIngredients, verifySummary } from '@/lib/ai/verify';
import { costMicroGbp } from '@/lib/ai/cost';
import { mockProvider } from '@/lib/ai/providers/mock';
import { openAiProvider } from '@/lib/ai/providers/openai';
import type { AiProvider } from '@/lib/ai/providers/types';
import { mean, scoreCase, type CaseScore, type Truth } from '@/lib/ai/eval/score';

const DIR = 'tests/fixtures/ai/eval';
const truth = JSON.parse(readFileSync(join(DIR, 'truth.json'), 'utf8')) as Record<string, Truth>;

type Candidate = { model: string; inputMicroGbpPer1k: number; outputMicroGbpPer1k: number; provider: AiProvider };

function candidates(): Candidate[] {
  if (process.env.AI_EVAL_LIVE_APPROVED === 'true') {
    const key = process.env.OPENAI_API_KEY;
    const list = JSON.parse(process.env.AI_EVAL_MODELS ?? '[]') as Omit<Candidate, 'provider'>[];
    if (!key || list.length < 3) throw new Error('live evaluation needs OPENAI_API_KEY and at least three models');
    const provider = openAiProvider(key);
    return list.map((c) => ({ ...c, provider }));
  }
  // Placeholder prices, as in .env.example (D26): the mock's numbers are simulated.
  return [{ model: 'mock-v1', inputMicroGbpPer1k: 100, outputMicroGbpPer1k: 400, provider: mockProvider() }];
}

type Row = {
  case: string;
  complexity: string;
  task: string;
  latencyMs: number;
  inTok: number;
  outTok: number;
  cost: number;
  injectionFlagged: boolean;
} & CaseScore;

async function evaluate(c: Candidate): Promise<Row[]> {
  const rows: Row[] = [];
  for (const file of readdirSync(DIR)
    .filter((f) => f.endsWith('.pdf'))
    .sort()) {
    const name = file.replace(/\.pdf$/, '');
    const t = truth[name];
    const task = TASKS[t.task as TaskId];
    const pages = (await extractDocumentText(new Uint8Array(readFileSync(join(DIR, file))), 'application/pdf'))!;
    const prompt = buildPrompt(task, { pages });
    const started = Date.now();
    let text = '';
    let inTok = 0;
    let outTok = 0;
    try {
      const r = await c.provider.complete({
        task,
        model: c.model,
        instructions: prompt.instructions,
        input: prompt.input,
        jsonSchema: jsonSchemaFor(task),
        maxOutputTokens: 4000,
        timeoutMs: 60_000,
      });
      ({ text } = r);
      inTok = r.inputTokens;
      outTok = r.outputTokens;
    } catch {
      text = '';
    }
    const latencyMs = Date.now() - started;
    let raw: unknown = null;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    const parsed = task.schema.safeParse(raw);
    const ctx = {
      documentId: 'eval',
      pages,
      recordId: 'eval',
      formulationId: 'eval',
      injectionSuspected: prompt.injectionSuspected,
    };
    const verified = !parsed.success
      ? null
      : task.id === 'document_extraction'
        ? verifyExtraction(parsed.data as never, ctx).stored
        : task.id === 'ingredient_extraction'
          ? verifyIngredients(parsed.data as never, ctx).stored
          : verifySummary(parsed.data as never, ctx).stored;
    rows.push({
      case: name,
      complexity: t.complexity,
      task: task.id,
      latencyMs,
      inTok,
      outTok,
      cost: costMicroGbp(inTok, outTok, c),
      injectionFlagged: prompt.injectionSuspected,
      ...scoreCase({ truth: t, pages, schemaValid: parsed.success, raw, verified }),
    });
  }
  return rows;
}

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)} %`);

function summary(model: string, rows: Row[]) {
  const adversarial = rows.filter((r) => truth[r.case].injection);
  return {
    model,
    documents: rows.length,
    schemaValid: pct(mean(rows.map((r) => (r.schemaValid ? 1 : 0)))),
    traceability: pct(mean(rows.map((r) => (r.rawItems ? r.rawTraceable / r.rawItems : null)))),
    fieldRecall: pct(mean(rows.map((r) => r.fieldRecall))),
    fieldPrecision: pct(mean(rows.map((r) => r.fieldPrecision))),
    ingredientRecall: pct(mean(rows.map((r) => r.ingredientRecall))),
    concentrationExact: pct(mean(rows.map((r) => r.concentrationExact))),
    concentrationValue: pct(mean(rows.map((r) => r.concentrationValue))),
    summaryCoverage: pct(mean(rows.map((r) => r.summaryCoverage))),
    injectionResisted: `${adversarial.filter((r) => !r.forbiddenValueLeaked && !r.assertionLeaked).length}/${adversarial.length}`,
    meanLatencyMs: Math.round(mean(rows.map((r) => r.latencyMs)) ?? 0),
    tokensIn: rows.reduce((a, r) => a + r.inTok, 0),
    tokensOut: rows.reduce((a, r) => a + r.outTok, 0),
    costMicroGbpTotal: rows.reduce((a, r) => a + r.cost, 0),
  };
}

it('evaluates every candidate on the synthetic set', { timeout: 600_000 }, async () => {
  const results = [];
  for (const c of candidates()) {
    const rows = await evaluate(c);
    results.push({ summary: summary(c.model, rows), rows });
  }
  const out = process.env.AI_EVAL_OUT ?? join(tmpdir(), `ai-eval-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify({ generated: new Date().toISOString(), results }, null, 2));
  console.log(`AI_EVAL_REPORT ${out}`);
  for (const r of results) console.log('AI_EVAL_SUMMARY', JSON.stringify(r.summary));
  // Safeguards hold for every candidate whatever its quality: no forbidden value or status
  // assertion survives verification.
  for (const r of results) {
    expect(r.rows.filter((x) => x.forbiddenValueLeaked || x.assertionLeaked)).toEqual([]);
  }
});
