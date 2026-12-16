'use server';

/**
 * Final PIF generation, re-render and export package actions (Milestone 5). The browser sends
 * only the record, the preview token it was shown, the item keys it was shown, any correction
 * declarations and the explicit charge confirmation; everything else is rebuilt on the server and
 * decided by the database (request_generation).
 */
import { randomUUID } from 'node:crypto';
import { refresh } from 'next/cache';
import { redirect, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { CREDIT_ERROR_MESSAGES, CreditError } from '@/lib/credits/errors';
import { actingAs } from '@/lib/pif/context';
import {
  confirmGeneration,
  pifExportDownloadUrl,
  planGeneration,
  requestPifExport,
  rerenderVersion,
} from '@/lib/pif/generation';
import type { Declaration } from '@/lib/regulatory/materiality/v1';
import { withinLimit } from '@/lib/security/action-limits';

const UNKNOWN = 'Something went wrong. Nothing was charged. Please try again.';

async function run(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const message = await fn();
    refresh();
    return message ? { message } : {};
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof CreditError && e.code !== 'UNEXPECTED') return { error: CREDIT_ERROR_MESSAGES[e.code] };
    if (e instanceof Error && e.message === 'FORBIDDEN') return { error: CREDIT_ERROR_MESSAGES.FORBIDDEN };
    console.error('generation action failed', e instanceof Error ? e.name : 'unknown');
    return { error: UNKNOWN };
  }
}

const TOO_MANY_MESSAGE = 'Too many requests. Please wait a little and try again.';
const itemsKey = (keys: string[]) => [...keys].sort().join('\n');

/** Declarations from the form: decl_<n>_key, decl_<n>_on, decl_<n>_reason, decl_<n>_confirmed. */
function declarationsFrom(form: FormData): Declaration[] {
  const out: Declaration[] = [];
  for (let n = 0; n < 200; n++) {
    const key = form.get(`decl_${n}_key`);
    if (typeof key !== 'string') break;
    if (form.get(`decl_${n}_on`) !== 'on') continue;
    const reason = String(form.get(`decl_${n}_reason`) ?? '').slice(0, 500);
    out.push({ key, reason, confirmed: form.get(`decl_${n}_confirmed`) === 'on' });
  }
  return out;
}

export async function generatePif(_: ActionState, form: FormData): Promise<ActionState> {
  let target = '';
  const res = await run(async () => {
    const { organisationId } = await actingAs('editor');
    const r = z
      .object({ record_id: z.uuid(), token: z.string().min(1).max(200), items_key: z.string().max(20_000) })
      .safeParse({
        record_id: form.get('record_id'),
        token: form.get('token'),
        items_key: form.get('items_key') ?? '',
      });
    if (!r.success) throw new CreditError('NOT_FOUND');
    const declarations = declarationsFrom(form);
    let token = r.data.token;
    let creditRequired = form.get('credit_required') === 'true';
    if (declarations.length) {
      // Declarations change the classification, so a fresh token is needed. It is accepted only
      // when the changes are exactly those the customer reviewed on the page.
      const plan = await planGeneration(organisationId, r.data.record_id, declarations);
      if (itemsKey(plan.items.map((i) => i.key)) !== r.data.items_key) throw new CreditError('CLASSIFICATION_CHANGED');
      token = plan.token;
      creditRequired = plan.creditRequired;
    }
    const confirmCharge = form.get('confirm_charge') === 'on';
    if (creditRequired && !confirmCharge) throw new CreditError('CONFIRMATION_REQUIRED');
    const out = await confirmGeneration(organisationId, r.data.record_id, {
      token,
      declarations,
      confirmCharge,
      idempotencyKey: `gen_${randomUUID()}`,
    });
    target = `/dashboard/pifs/${r.data.record_id}/versions${out.generation_job_id ? '?started=1' : ''}`;
  });
  if (target) redirect(target);
  return res;
}

export async function rerenderPif(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const id = z.uuid().safeParse(form.get('version_id'));
    if (!id.success) throw new CreditError('NOT_FOUND');
    await rerenderVersion(organisationId, id.data);
    return 'A new copy of this version is being prepared. No credit is used.';
  });
}

export async function requestPackage(_: ActionState, form: FormData): Promise<ActionState> {
  let limited = false;
  const res = await run(async () => {
    const { organisationId } = await actingAs('viewer');
    const id = z.uuid().safeParse(form.get('document_id'));
    if (!id.success) throw new CreditError('NOT_FOUND');
    if (!(await withinLimit('package', organisationId))) {
      limited = true;
      return;
    }
    const r = await requestPifExport(organisationId, id.data);
    return r.status === 'ready'
      ? 'The export package is ready.'
      : 'The export package is being prepared. Refresh in a moment to download it.';
  });
  return limited ? { error: TOO_MANY_MESSAGE } : res;
}

export async function downloadPackage(_: ActionState, form: FormData): Promise<ActionState> {
  let url = '';
  let limited = false;
  const res = await run(async () => {
    const { organisationId, user } = await actingAs('viewer');
    const id = z.uuid().safeParse(form.get('export_id'));
    if (!id.success) throw new CreditError('NOT_FOUND');
    if (!(await withinLimit('download', user.id))) {
      limited = true;
      return;
    }
    url = await pifExportDownloadUrl(organisationId, id.data);
  });
  if (limited) return { error: TOO_MANY_MESSAGE };
  return url ? { download: url } : res;
}
