/**
 * Server part of autosave (WP1 §3.2 to §3.5). Order matters: identity first, then permission and
 * validation, then the write guarded by app.enforce_revision, and only then, for a marked repeat
 * the database refused, a read-only comparison. Never logs customer text.
 */
import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { hasRole, type Role } from '@/lib/auth/session';
import {
  DOCUMENT_MESSAGES,
  DocumentError,
  toDocumentError,
  UnsupportedTextError,
  userMessage,
  type DocumentErrorCode,
} from '@/lib/documents/errors';
import { assertPifText } from '@/lib/validation/pif-text';
import { AUTOSAVE_TEXT, unknownBecause, type IdentityProblem, type SaveSectionResult } from './autosave';
import { isEditableStep, STEP_SCHEMAS } from './steps';

/** The authenticated user and the organisation selected now, or null when nobody is signed in. */
export type CurrentIdentity = { userId: string; organisationId: string | null; role: Role | null } | null;

export type SaveSectionDeps = {
  /** The signed-in customer's own database access (RLS applies). */
  db: SupabaseClient;
  current: () => Promise<CurrentIdentity>;
  recomputeCompleteness: (organisationId: string, recordId: string) => Promise<unknown>;
};

const inputSchema = z.object({
  /** Who typed the text. Can only cause a refusal; it never grants anything. */
  userId: z.uuid(),
  organisationId: z.uuid(),
  recordId: z.uuid(),
  step: z.number().int(),
  baseRevision: z.number().int().min(0),
  data: z.record(z.string(), z.unknown()),
  completed: z.boolean().optional(),
  /** The result of an earlier, identical request is not known. */
  repeat: z.boolean(),
});
export type SaveSectionInput = z.input<typeof inputSchema>;

/** Refusals that do not depend on the submitted text: on a repeat they prove nothing (§3.3). */
const PROVES_NOTHING: ReadonlySet<DocumentErrorCode> = new Set(['FORBIDDEN', 'NOT_FOUND', 'UNKNOWN']);

const identityProblem = (reason: IdentityProblem): SaveSectionResult => ({
  outcome: 'identity',
  reason,
  error: AUTOSAVE_TEXT[reason],
});

const code = (e: unknown) => (e instanceof DocumentError ? e.code : e instanceof Error ? e.name : 'unknown');

export async function saveSectionAs(deps: SaveSectionDeps, raw: unknown): Promise<SaveSectionResult> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return { outcome: 'refused', error: DOCUMENT_MESSAGES.INVALID_INPUT };
  const input = parsed.data;

  /** Nothing was written by THIS request. For a repeat that settles nothing unless the reason does. */
  const notWritten = (e: unknown): SaveSectionResult => {
    const c = e instanceof DocumentError ? e.code : 'UNKNOWN';
    if (input.repeat && PROVES_NOTHING.has(c)) {
      return {
        outcome: 'unknown',
        error: c === 'UNKNOWN' ? AUTOSAVE_TEXT.unknown : unknownBecause(DOCUMENT_MESSAGES[c]),
      };
    }
    // D44: the field holding a character a PIF cannot print, so the form can show it there.
    return {
      outcome: 'refused',
      error: userMessage(e),
      ...(e instanceof UnsupportedTextError ? { field: e.field } : {}),
    };
  };

  let data: Record<string, string | undefined>;
  try {
    const current = await deps.current();
    if (!current) return identityProblem('signed_out');
    if (current.userId !== input.userId) return identityProblem('user_changed');
    if (current.organisationId !== input.organisationId) return identityProblem('organisation_changed');
    if (!current.role || !hasRole(current.role, 'editor')) throw new DocumentError('FORBIDDEN');
    if (!isEditableStep(input.step)) throw new DocumentError('INVALID_INPUT');
    const checked = STEP_SCHEMAS[input.step].strict().safeParse(input.data);
    if (!checked.success) throw new DocumentError('INVALID_INPUT');
    assertPifText(checked.data);
    data = checked.data;
  } catch (e) {
    if (!(e instanceof DocumentError)) console.error('section save: failed before the write', code(e));
    return notWritten(e);
  }

  let stored: { revision: number; savedAt: string };
  try {
    const { data: row, error } = await deps.db
      .from('pif_sections')
      .update({
        data,
        revision: input.baseRevision + 1,
        ...(input.completed === undefined ? {} : { completed: input.completed }),
      })
      .eq('pif_record_id', input.recordId)
      .eq('organisation_id', input.organisationId)
      .eq('step', input.step)
      .select('revision, updated_at')
      .single();
    if (error) {
      const e = toDocumentError(error.message);
      if (e.code === 'UNKNOWN') throw e; // no answer from the database, or one that proves nothing
      if (e.code !== 'CONFLICT') return notWritten(e);
      if (!input.repeat) return { outcome: 'conflict', error: DOCUMENT_MESSAGES.CONFLICT };
      const own = await ownEarlierSave(deps.db, input, data);
      if (!own) return { outcome: 'conflict', error: AUTOSAVE_TEXT.conflictAfterUnknown };
      stored = own;
    } else {
      stored = { revision: row.revision as number, savedAt: row.updated_at as string };
    }
  } catch (e) {
    console.error('section save: result not known', code(e));
    return { outcome: 'unknown', error: AUTOSAVE_TEXT.unknown };
  }

  // The save is committed: whatever happens now, it is reported as saved (gap A3).
  try {
    await deps.recomputeCompleteness(input.organisationId, input.recordId);
    return { outcome: 'saved', ...stored, completeness: 'updated' };
  } catch (e) {
    console.error('section save: completeness not updated', code(e));
    return { outcome: 'saved', ...stored, completeness: 'pending' };
  }
}

/**
 * Whether the stored section is this very attempt, whose reply was lost (§3.4, R1 to R5). Reads
 * only. Exactly one write can take the base revision to the next one, so revision, author and
 * content together identify it. Throws when the row could not be read: that is not an answer.
 */
async function ownEarlierSave(
  db: SupabaseClient,
  input: z.output<typeof inputSchema>,
  data: Record<string, string | undefined>,
): Promise<{ revision: number; savedAt: string } | null> {
  const { data: row, error } = await db
    .from('pif_sections')
    .select('organisation_id, pif_record_id, step, revision, updated_by, data, completed, updated_at')
    .eq('pif_record_id', input.recordId)
    .eq('organisation_id', input.organisationId)
    .eq('step', input.step)
    .maybeSingle();
  if (error || !row) throw new DocumentError('UNKNOWN');
  const own =
    row.organisation_id === input.organisationId && // R1
    row.pif_record_id === input.recordId &&
    row.step === input.step &&
    row.revision === input.baseRevision + 1 && // R2
    row.updated_by === input.userId && // R3 (the signed-in user, checked above)
    isDeepStrictEqual(row.data, data) && // R4 (key order does not matter)
    (input.completed === undefined || row.completed === input.completed); // R5
  return own ? { revision: row.revision as number, savedAt: row.updated_at as string } : null;
}
