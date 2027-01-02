'use server';

/**
 * Final PIF generation, re-render and export package actions (Milestone 5). The browser sends
 * only the record, the random value of the form, the preview token it was shown (which names the kind of
 * credit), the item keys it was shown, any correction declarations and the explicit charge confirmation;
 * everything else is rebuilt on the server and
 * decided by the database (request_generation).
 */
import { refresh } from 'next/cache';
import { redirect, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import type { ActionState } from '@/components/forms/action-form';
import { translated } from '@/components/pif/messages';
import { CreditError, creditErrorText } from '@/lib/credits/errors';
import { getT } from '@/lib/i18n/server';
import { actingAs } from '@/lib/pif/context';
import {
  confirmGeneration,
  coveredByPlans,
  originalRequest,
  pifExportDownloadUrl,
  planGeneration,
  requestPifExport,
  rerenderVersion,
} from '@/lib/pif/generation';
import { requestKey } from '@/lib/pif/request-key';
import type { Declaration } from '@/lib/regulatory/materiality/v1';
import { withinLimit } from '@/lib/security/action-limits';

const UNKNOWN = /* i18n */ 'Something went wrong. Nothing was charged. Please try again.';
/** An earlier press may have been accepted, so this speaks of this one only. */
const UNKNOWN_PRESS =
  /* i18n */ 'Something went wrong. This request did not use a credit. Open Versions and downloads and check there before you try again.';
/** The same while the product plans are switched on: no credit is involved. */
const UNKNOWN_PRESS_PLAN =
  /* i18n */ 'Something went wrong. Open Versions and downloads and check there before you try again.';

/** The result in the language of the page. */
const run = async (fn: () => Promise<string | void>, unknown = UNKNOWN) =>
  translated(await getT(), await outcome(fn, unknown));

async function outcome(fn: () => Promise<string | void>, unknown: string): Promise<ActionState> {
  try {
    const message = await fn();
    refresh();
    return message ? { message } : {};
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof Error && e.message === 'FORBIDDEN') return { error: creditErrorText('FORBIDDEN', false) };
    const byPlan = await actingAs('viewer').then(
      (o) => coveredByPlans(o.organisationId),
      () => false,
    );
    if (e instanceof CreditError && e.code !== 'UNEXPECTED') return { error: creditErrorText(e.code, byPlan) };
    console.error('generation action failed', e instanceof Error ? e.name : 'unknown');
    return { error: byPlan && unknown === UNKNOWN_PRESS ? UNKNOWN_PRESS_PLAN : unknown };
  }
}

const TOO_MANY_MESSAGE = /* i18n */ 'Too many requests. Please wait a little and try again.';
/** No line breaks: a browser would send them changed. */
const itemsKey = (keys: string[]) => [...keys].sort().join(',');

/** Declarations from the form: decl_<n>_key, decl_<n>_on, decl_<n>_reason, decl_<n>_confirmed. */
function declarationsFrom(form: FormData): Declaration[] {
  const out: Declaration[] = [];
  for (let n = 0; n < 200; n++) {
    const key = form.get(`decl_${n}_key`);
    // The number is the place in the whole list of changes: a spelling change has no fields of its own.
    if (typeof key !== 'string') continue;
    if (form.get(`decl_${n}_on`) !== 'on') continue;
    const reason = String(form.get(`decl_${n}_reason`) ?? '').slice(0, 500);
    out.push({ key, reason, confirmed: form.get(`decl_${n}_confirmed`) === 'on' });
  }
  return out;
}

type Press = {
  recordId: string;
  token: string;
  items: string;
  declarations: Declaration[];
  confirmCharge: boolean;
  creditRequired: boolean;
  idempotencyKey: string;
};

async function requestPress(organisationId: string, press: Press) {
  let { token, creditRequired } = press;
  if (press.declarations.length) {
    // Declarations change the classification, so a fresh token is needed. It is accepted only
    // when the changes are exactly those the customer reviewed on the page.
    const plan = await planGeneration(organisationId, press.recordId, press.declarations);
    // The rest of the content is compared too, with the review as it is without declarations. It is read last, so
    // an edit made in between is found here or by the database.
    const reviewed = await planGeneration(organisationId, press.recordId);
    const decision = (t: string) => t.split('.')[0];
    if (itemsKey(plan.items.map((i) => i.key)) !== press.items || decision(reviewed.token) !== decision(press.token))
      throw new CreditError('CLASSIFICATION_CHANGED');
    // The page that offers a correction only has no charge to confirm.
    if (plan.noCharge) throw new CreditError(plan.noCharge);
    token = plan.token;
    creditRequired = plan.creditRequired;
  }
  if (creditRequired) {
    // The kind of credit is the second part of the token (migration 3930). The database compares it again.
    const [shown, now] = [press.token, token].map((t) => t.split('.')[1] ?? 'none');
    if (now === 'none') throw new CreditError('INSUFFICIENT_CREDITS');
    if (now !== shown) throw new CreditError('CREDIT_SOURCE_CHANGED');
    if (!press.confirmCharge) throw new CreditError('CONFIRMATION_REQUIRED');
  }
  return confirmGeneration(organisationId, press.recordId, {
    token,
    declarations: press.declarations,
    confirmCharge: press.confirmCharge,
    idempotencyKey: press.idempotencyKey,
  });
}

/** Refusals after which the review on the page is out of date: it is read again. Nothing was requested. */
const REVIEW_AGAIN = [
  'CLASSIFICATION_CHANGED',
  'CREDIT_SOURCE_CHANGED',
  'GENERATION_IN_PROGRESS',
  'CHARGE_WAIT',
  'INSUFFICIENT_CREDITS',
  'RULES_VERSION_CHANGED',
];

/** Nothing is known about an earlier press of the same form, so nothing is said about a charge. */
function unconfirmed(e: unknown): never {
  unstable_rethrow(e);
  throw e instanceof Error && e.message === 'FORBIDDEN' ? e : new CreditError('OUTCOME_UNKNOWN');
}

export async function generatePif(_: ActionState, form: FormData): Promise<ActionState> {
  let target = '';
  const res = await run(async () => {
    const { organisationId } = await actingAs('editor').catch(unconfirmed);
    const r = z
      .object({
        record_id: z.uuid(),
        token: z.string().min(1).max(200),
        items_key: z.string().max(20_000),
        form_key: z.uuid(),
      })
      .safeParse({
        record_id: form.get('record_id'),
        token: form.get('token'),
        items_key: form.get('items_key') ?? '',
        form_key: form.get('form_key'),
      });
    if (!r.success) throw new CreditError('NOT_FOUND');
    const recordId = r.data.record_id;
    const sent = {
      token: r.data.token,
      items: r.data.items_key,
      declarations: declarationsFrom(form),
      confirmCharge: form.get('confirm_charge') === 'on',
    };
    const press: Press = {
      ...sent,
      recordId,
      creditRequired: form.get('credit_required') === 'true',
      idempotencyKey: requestKey(r.data.form_key, sent),
    };
    // The same press sent again gets its first answer, even if the PIF was edited since. It is looked up again
    // after any failure: the first press may have been accepted between the two.
    const original = () => originalRequest(organisationId, recordId, press.idempotencyKey).catch(unconfirmed);
    const out =
      (await original()) ??
      (await requestPress(organisationId, press).catch(async (e) => {
        unstable_rethrow(e);
        const accepted = await original().catch((again) => {
          throw e instanceof CreditError && e.code === 'OUTCOME_UNKNOWN' ? e : again;
        });
        if (accepted) return accepted;
        if (e instanceof CreditError && REVIEW_AGAIN.includes(e.code)) refresh();
        throw e;
      }));
    target = `/dashboard/pifs/${recordId}/versions${out.generation_job_id ? '?started=1' : ''}`;
  }, UNKNOWN_PRESS);
  if (target) redirect(target);
  return res;
}

export async function rerenderPif(_: ActionState, form: FormData): Promise<ActionState> {
  return run(async () => {
    const { organisationId } = await actingAs('editor');
    const id = z.uuid().safeParse(form.get('version_id'));
    if (!id.success) throw new CreditError('NOT_FOUND');
    await rerenderVersion(organisationId, id.data);
    const t = await getT();
    return (await coveredByPlans(organisationId))
      ? t('A new copy of this version is being prepared.')
      : t('A new copy of this version is being prepared. No credit is used.');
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
    const t = await getT();
    return r.status === 'ready'
      ? t('The export package is ready.')
      : t('The export package is being prepared. Refresh in a moment to download it.');
  });
  return limited ? { error: (await getT())(TOO_MANY_MESSAGE) } : res;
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
  if (limited) return { error: (await getT())(TOO_MANY_MESSAGE) };
  return url ? { download: url } : res;
}
