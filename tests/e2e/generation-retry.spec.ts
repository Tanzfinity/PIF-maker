/**
 * WP2 generation retry and honest status in the browser (docs/specifications/reliable-autosave-and-
 * generation-retry-specification.md §9.2, §15: P1, P2, P5 to P11, P14, P18, P19, P21, P24 to P26). Production build,
 * local stack, fictional data.
 *
 * An attempt that must fail is never offered to the real worker: a trigger in the LOCAL test
 * database, limited to this test's own organisation, holds its new generation jobs until the test
 * ends them through the real job functions or lets the worker have them. The trigger and the
 * generation switch are removed and restored afterwards.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { sign, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../../lib/jobs/signing';
import { registerAccount } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
const PASSWORD = 'correct horse battery staple';
const fixture = (f: string) => readFileSync(join(process.cwd(), 'tests', 'fixtures', 'pif', f));
const one = async <T>(q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0] as T;
const setSwitch = (on: boolean) =>
  db.query(`update app.feature_flags set enabled = $1 where key = 'pdf_generation'`, [on]);
const DROP_HOLD = `drop trigger if exists test_hold_generation on public.jobs; drop function if exists app.test_hold_generation();`;

type Account = { email: string; orgId: string; userId: string };
async function register(page: Page, business: string): Promise<Account> {
  const email = `e2e-retry-${randomUUID()}@example.test`;
  await registerAccount(page, { email, password: PASSWORD, business });
  const r = await one<{ organisation_id: string; id: string }>(
    `select m.organisation_id, u.id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return { email, orgId: r.organisation_id, userId: r.id };
}

const SECTIONS: Record<number, Record<string, string>> = {
  1: {
    name: 'Oat Night Balm (fictional)',
    brand: 'Hedgerow & Thyme',
    category: 'Skin care',
    product_type: 'Leave-on',
    intended_purpose: 'Leave-on balm for adults.',
    description: 'First description.',
  },
  2: {
    manufacturer_name: 'Hedgerow & Thyme Botanicals Ltd (fictional)',
    manufacturer_address: 'Unit 4, Example Business Park, Exampleton EX1 2AB',
    manufacturer_country: 'GB',
  },
  4: {
    method: 'Melt, cool, fill.',
    manufacturing_site: 'Unit 4, Example Business Park, Exampleton',
    gmp_statement: 'Manufactured following the principles of ISO 22716:2007.',
    gmp_standard: 'ISO 22716:2007',
  },
  6: {
    claim_categories: 'moisturising',
    claims: 'Skin felt softer after 4 weeks.',
    animal_testing_statement: 'No animal testing has been carried out on the finished product.',
  },
};

/** Test set-up as the database owner: credits, product, formulation and the wizard's text sections. */
async function createRecord(a: Account): Promise<string> {
  await db.query(`select public.grant_purchased_credits($1, 'credits_5', $2, $3)`, [
    a.orgId,
    `cs_e2e_${randomUUID()}`,
    JSON.stringify({
      amount_subtotal_minor: 645,
      amount_tax_minor: 0,
      amount_total_minor: 645,
      currency: 'GBP',
      tax_mode: 'off',
      customer_country: 'GB',
      customer_type: 'consumer',
    }),
  ]);
  const product = await one<{ id: string }>(
    `insert into products (organisation_id, name) values ($1, 'Oat Night Balm (fictional)') returning id`,
    [a.orgId],
  );
  const rp = await one<{ id: string }>(
    `insert into responsible_persons (organisation_id, name, address, country, email)
     values ($1, 'Hedgerow & Thyme Botanicals Ltd (fictional)', 'Unit 4, Example Business Park', 'GB', 'rp@example.test') returning id`,
    [a.orgId],
  );
  const { id: formulation } = await one<{ id: string }>(
    `select public.create_formulation($1, $2, $3, 'v1', null) as id`,
    [a.orgId, a.userId, product.id],
  );
  await db.query(`select public.save_formulation_ingredients($1, $2, $3, 0, $4)`, [
    a.orgId,
    a.userId,
    formulation,
    JSON.stringify([
      {
        inci_name: 'CERA ALBA',
        concentration_value: 100,
        concentration_unit: '% w/w',
        concentration_original: '100',
        function: 'Skin conditioning',
      },
    ]),
  ]);
  const rec = await one<{ id: string }>(
    `insert into pif_records (organisation_id, product_id, market, regulatory_profile_id)
     values ($1, $2, 'GB', (select id from regulatory_profiles where market = 'GB' order by version desc limit 1))
     returning id`,
    [a.orgId, product.id],
  );
  for (const [step, data] of Object.entries(SECTIONS))
    await db.query(`update pif_sections set data = $3 where pif_record_id = $1 and step = $2`, [
      rec.id,
      Number(step),
      JSON.stringify(data),
    ]);
  await db.query(`update pif_records set formulation_id = $2, responsible_person_id = $3 where id = $1`, [
    rec.id,
    formulation,
    rp.id,
  ]);
  return rec.id;
}

async function upload(page: Page, step: number, kind: string, file: string) {
  await page.goto(`/dashboard/pifs/${recordId}/${step}`);
  const panel = page.getByTestId(`documents-${kind}`);
  const label = kind === 'cpsr' ? 'Upload CPSR' : 'Upload';
  await panel
    .getByLabel(`${label}: file`)
    .setInputFiles({ name: `${kind}.pdf`, mimeType: 'application/pdf', buffer: fixture(file) });
  await panel.getByRole('button', { name: label, exact: true }).click();
  await expect(panel.getByTestId('document-status').filter({ hasText: /^Available/ })).toBeVisible({ timeout: 60_000 });
}
async function declareCpsr(page: Page) {
  const decl = page.getByTestId('cpsr-declaration');
  await decl.getByLabel(/Safety assessor/).fill('Dr Imogen Vale (fictional)');
  await decl.getByRole('checkbox').check();
  await decl.getByRole('button', { name: 'Confirm declaration' }).click();
  // Saved only when the form is gone: a withheld CPSR still shows its own "Declared by you on".
  await expect(decl).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText(/Declared by you on/).first()).toBeVisible();
}
const describeAs = (text: string) =>
  db.query(
    `update pif_sections set data = data || jsonb_build_object('description', $2::text) where pif_record_id = $1 and step = 1`,
    [recordId, text],
  );

const latestJob = () =>
  one<{ id: string; job_id: string; status: string }>(
    `select g.id, g.job_id, g.status from generation_jobs g join pif_versions v on v.id = g.pif_version_id
      where v.pif_record_id = $1 order by g.created_at desc limit 1`,
    [recordId],
  );
/** Ends the held attempt as the worker would after a fatal error, in one transaction. */
async function failAttempt(code = 'RENDER_FAILED') {
  const { job_id } = await latestJob();
  const c = await db.connect();
  try {
    await c.query('begin');
    // Due before every other job in this local database, so that exactly this one is claimed.
    await c.query(
      `update jobs set run_after = (select least(min(run_after), '2000-01-01') - interval '1 second'
         from jobs where status in ('queued', 'retry_scheduled')) where id = $1`,
      [job_id],
    );
    const { rows } = await c.query(`select * from public.claim_jobs('e2e-retry', 1, null)`);
    expect(rows[0]?.id).toBe(job_id);
    await c.query(`select public.fail_job($1, $2, $3, 'test failure', false)`, [job_id, rows[0].lease_token, code]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
/** Lets the real worker have the held attempt: due now, and the worker woken as the server does it. */
async function letWorkerRun() {
  await db.query(`update jobs set run_after = now() where id = $1`, [(await latestJob()).job_id]);
  if (!process.env.JOBS_SIGNING_SECRET) process.loadEnvFile('.env.local');
  const body = JSON.stringify({ reason: 'enqueue' });
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch('http://localhost:3000/api/jobs/run', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: sign(process.env.JOBS_SIGNING_SECRET!, ts, body),
      [TIMESTAMP_HEADER]: String(ts),
    },
    body,
  });
  expect(res.status).toBe(202);
}
const credits = async () => {
  const b = await one<{ purchased_available: number; purchased_held: number }>(
    `select purchased_available, purchased_held from credit_balances where organisation_id = $1`,
    [owner.orgId],
  );
  return [b.purchased_available, b.purchased_held];
};
const versionLabels = async () =>
  (
    await db.query(
      `select major_no || '.' || minor_no as v from pif_versions where pif_record_id = $1 order by created_at`,
      [recordId],
    )
  ).rows.map((r) => r.v);
const open = (page: Page, where: '7' | 'versions') => page.goto(`/dashboard/pifs/${recordId}/${where}`);
const retryForm = (page: Page) => page.getByTestId('retry-form');
const retry = async (page: Page) => {
  await page.getByTestId('confirm-charge').getByRole('checkbox').check();
  await retryForm(page).getByRole('button', { name: 'Try again (1 credit)' }).click();
};

let page: Page;
let owner: Account;
let recordId: string;

test.use({ actionTimeout: 15_000 });
test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  await setSwitch(true);
  page = await (await browser.newContext()).newPage();
  owner = await register(page, 'Retry Balms (fictional)');
  recordId = await createRecord(owner);
  await db.query(`${DROP_HOLD}
    create function app.test_hold_generation() returns trigger language plpgsql as $f$
      begin new.run_after := now() + interval '1 day'; return new; end $f$;
    create trigger test_hold_generation before insert on public.jobs for each row
      when (new.kind = 'pif_generation' and new.organisation_id = '${owner.orgId}')
      execute function app.test_hold_generation();`);
  await upload(page, 4, 'gmp', 'docs/gmp-statement.pdf');
  await upload(page, 6, 'claims_evidence', 'docs/claims-consumer-study.pdf');
  await upload(page, 5, 'cpsr', 'sample-cpsr-signed.pdf');
  await declareCpsr(page);
});
test.afterAll(async () => {
  await db.query(DROP_HOLD);
  await setSwitch(false);
  await db.end();
});

test('a failed version is explained, and can be tried again from the review step', async () => {
  await open(page, '7');
  await page.getByTestId('confirm-charge').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Generate PIF (1 credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  await expect(page.getByTestId('generation-in-progress')).toHaveText('Version 1.0 is being generated.');
  await expect(page.getByText('This page updates by itself.')).toBeVisible();

  // While it runs, step 7 offers no second attempt.
  await open(page, '7');
  await expect(page.getByTestId('generation-attempt')).toContainText('Version 1.0 is being generated.');
  await expect(retryForm(page)).toHaveCount(0);
  await expect(page.getByTestId('generate-form')).toHaveCount(0);

  // The versions page shows the failure without a reload.
  await open(page, 'versions');
  await failAttempt();
  await expect(page.getByTestId('generation-status')).toContainText(
    'Version 1.0 was not generated because of a technical problem on our side.',
    { timeout: 20_000 },
  );
  await expect(page.getByTestId('generation-status')).toContainText('has been returned');
  expect(await credits()).toEqual([5, 0]);

  await page.getByRole('link', { name: 'Open the review step to see whether you can try again.' }).click();
  await expect(page.getByTestId('generation-attempt')).toContainText('technical problem on our side');
  await expect(page.getByTestId('generation-outcome')).toContainText('Version 1.0 has not been generated yet.');
  await retryForm(page).getByRole('button', { name: 'Try again (1 credit)' }).click();
  await expect(retryForm(page).getByRole('alert')).toContainText('Please confirm that you want to use 1 credit');
  expect(await credits()).toEqual([5, 0]);
  await retry(page);
  await expect(page.getByTestId('generation-in-progress')).toHaveText('Version 1.0 is being generated.');
  expect(await credits()).toEqual([4, 1]);
});

test('a cancelled attempt says so; a viewer sees it and cannot retry; the switch stops a retry', async ({
  browser,
}) => {
  // Staff cancellation through the real function; the test administrator is removed again.
  await db.query(`insert into platform_admins (user_id) values ($1)`, [owner.userId]);
  await db.query(`select app.cancel_job_impl($1, $2, 'browser test')`, [(await latestJob()).job_id, owner.userId]);
  await db.query(`delete from platform_admins where user_id = $1`, [owner.userId]);
  await open(page, 'versions');
  await expect(page.getByTestId('generation-status')).toContainText('Generation of version 1.0 was cancelled');

  const ctx = await browser.newContext();
  const viewer = await ctx.newPage();
  const v = await register(viewer, 'Viewer Ltd (fictional)');
  // Before they join, they are another organisation: the page does not exist for them.
  await open(viewer, 'versions');
  await expect(viewer.getByRole('heading', { name: /not found/i })).toBeVisible();
  await expect(viewer.getByText('1.0')).toHaveCount(0);
  await db.query(`insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'viewer')`, [
    owner.orgId,
    v.userId,
  ]);
  await ctx.addCookies([{ name: 'pif_org', value: owner.orgId, url: 'http://localhost:3000' }]);
  await open(viewer, 'versions');
  await expect(viewer.getByTestId('generation-status')).toContainText('was cancelled');
  await expect(viewer.getByText(/tried again|try again/i)).toHaveCount(0);
  await expect(viewer.getByRole('link', { name: /Open the review step/ })).toHaveCount(0);
  await open(viewer, '7');
  await expect(retryForm(viewer)).toHaveCount(0);
  await ctx.close();

  await open(page, '7');
  await setSwitch(false);
  await retry(page);
  await expect(retryForm(page).getByRole('alert')).toContainText('is not available yet');
  await open(page, '7');
  await expect(retryForm(page)).toHaveCount(0);
  await setSwitch(true);
  expect(await credits()).toEqual([5, 0]);
});

test('double click, two tabs and a stale tab: one attempt, one credit, one version', async () => {
  const [tab2, stale] = [await page.context().newPage(), await page.context().newPage()];
  for (const p of [page, tab2, stale]) await open(p, '7');
  for (const p of [page, tab2, stale]) await p.getByTestId('confirm-charge').getByRole('checkbox').check();
  const button = (p: Page) => retryForm(p).getByRole('button', { name: 'Try again (1 credit)' });
  await Promise.all([button(page).dblclick(), button(tab2).click()]);
  await expect(page).toHaveURL(/\/versions/);
  await expect(tab2).toHaveURL(/\/versions|\/7$/);
  const active = await one<{ n: number }>(
    `select count(*)::int as n from generation_jobs g join pif_versions v on v.id = g.pif_version_id
      where v.pif_record_id = $1 and g.status in ('queued', 'running')`,
    [recordId],
  );
  expect(active.n).toBe(1);
  expect(await credits()).toEqual([4, 1]);

  // Now the real worker may have it: the PDF is produced and the open page shows it by itself.
  await open(page, 'versions');
  await letWorkerRun();
  await expect(page.getByTestId('renditions-1.0').getByText('PIF v1.0 — copy 1')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('generation-in-progress')).toHaveCount(0);
  // The result that arrived by itself is announced to screen readers.
  await expect(page.getByTestId('generation-refresh')).toHaveText(/Version 1\.0 has been generated/);

  await button(stale).click();
  // The PDF of this content exists: the old review leads to it, and nothing is started.
  await expect(stale).toHaveURL(/\/versions$/);
  await expect(stale.getByTestId('renditions-1.0').getByText('PIF v1.0 — copy 1')).toBeVisible();
  await open(stale, '7');
  await expect(stale.getByTestId('generation-identical')).toHaveText(
    'This content was already generated as version 1.0. No credit is used. Download it',
  );
  expect(await credits()).toEqual([4, 0]);
  expect(await versionLabels()).toEqual(['1.0']);
  await tab2.close();
  await stale.close();
});

test('a failed new copy is shown, and the existing copy stays available', async () => {
  await open(page, 'versions');
  await page.getByRole('button', { name: /new copy/i }).click();
  await expect(page.getByTestId('generation-in-progress')).toHaveText(
    'A new copy of version 1.0 is being prepared. No credit is used.',
  );
  await failAttempt();
  await expect(page.getByTestId('copy-status')).toContainText('The new copy of version 1.0 could not be made.', {
    timeout: 20_000,
  });
  await expect(page.getByText('PIF v1.0 — copy 1')).toBeVisible();
  await expect(page.getByRole('button', { name: /new copy/i })).toBeVisible();
  expect(await credits()).toEqual([4, 0]);

  // P26: while generation is switched off, the copy can be downloaded and no new one is offered.
  await setSwitch(false);
  await open(page, 'versions');
  await expect(page.getByTestId('generation-switch')).toHaveText(
    'New PDFs and new copies cannot be generated at the moment. PDFs that are available can be downloaded.',
  );
  await expect(page.getByTestId('copy-status')).not.toContainText('You can request');
  await expect(page.getByRole('button', { name: /new copy/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  await setSwitch(true);
});

test('the same product details are never charged twice', async () => {
  await db.query(
    `update pif_sections set data = data || '{"name": "Oat Day Balm (fictional)"}' where pif_record_id = $1 and step = 1`,
    [recordId],
  );
  const start = async () => {
    await open(page, '7');
    await page.getByTestId('confirm-charge').getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Generate PIF (1 credit)' }).click();
    await expect(page).toHaveURL(/\/versions/);
  };
  await start();
  // C2: the same product details are still being generated.
  await describeAs('Second description.');
  await open(page, '7');
  await expect(page.getByTestId('generation-charge-block')).toContainText('is being generated. Please wait');
  await expect(page.getByTestId('generate-form')).toHaveCount(0);
  await failAttempt();
  await start();
  await letWorkerRun();
  await expect(page.getByTestId('renditions-3.0').getByText('PIF v3.0 — copy 1')).toBeVisible({ timeout: 45_000 });
  // C1: back to the content of the failed version 2.0. Its details are paid for by version 3.0 now.
  await describeAs('First description.');
  await open(page, '7');
  await expect(page.getByTestId('generation-charge-block')).toHaveCount(0);
  await expect(page.getByTestId('confirm-charge')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate PIF (no credit)' })).toBeVisible();
  expect(await credits()).toEqual([3, 0]);
});

test('P8: a free revision that failed is tried again without a credit', async () => {
  // Version 3.0 is generated; only the description changes.
  await describeAs('Third description.');
  await open(page, '7');
  await page.getByRole('button', { name: 'Generate PIF (no credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  await failAttempt();
  await open(page, '7');
  await expect(page.getByTestId('generation-attempt')).toContainText(
    'Version 3.1 was not generated because of a technical problem on our side.',
  );
  await expect(page.getByTestId('generation-attempt')).toContainText('No credit was used.');
  await expect(page.getByTestId('generation-outcome')).toHaveText(
    'Version 3.1 has not been generated yet. Trying again does not use a credit.',
  );
  await expect(page.getByTestId('confirm-charge')).toHaveCount(0);
  await retryForm(page).getByRole('button', { name: 'Try again (no credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  expect(await credits()).toEqual([3, 0]);
  await letWorkerRun();
  await expect(page.getByTestId('renditions-3.1').getByText('PIF v3.1 — copy 1')).toBeVisible({ timeout: 45_000 });
  expect(await credits()).toEqual([3, 0]);
  expect(await versionLabels()).toEqual(['1.0', '2.0', '3.0', '3.1']);
});

test('P5: after a document problem the same content is not offered again, although the PIF is complete', async () => {
  await describeAs('Fourth description.');
  await open(page, '7');
  await page.getByRole('button', { name: 'Generate PIF (no credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  await failAttempt('DOCUMENT_CHANGED');
  await open(page, '7');
  await expect(page.getByTestId('generation-attempt')).toContainText('was not available or could not be verified');
  await expect(page.getByTestId('generation-blocked')).toHaveCount(0); // the PIF itself is eligible
  await expect(retryForm(page)).toHaveCount(0);
  await expect(page.getByTestId('generate-form')).toHaveCount(0);
});

test('P19: the page stops updating, resumes when asked, and announces the version that ended', async () => {
  await page.clock.install();
  await open(page, 'versions');
  // The clock jumps, so the refreshes of a whole period are sent at once and answered one after another.
  // In a real period the last one is long answered before anything else happens: wait for that.
  let reads = 0;
  page.on('request', (r) => void (r.url().includes('/versions') && reads++));
  const settled = async () => {
    for (let before = -1; before !== reads;) {
      before = reads;
      await new Promise((r) => setTimeout(r, 1_500));
    }
  };
  // Version 3.1 is the latest generated one; the new copy is of version 1.0.
  const { id } = await one<{ id: string }>(`select id from pif_versions where pif_record_id = $1 and major_no = 1`, [
    recordId,
  ]);
  await page.getByTestId(`rerender-${id}`).getByRole('button').click();
  const notice = page.getByTestId('generation-refresh');
  const again = page.getByRole('button', { name: 'Check again' });
  await expect(notice).toHaveText('This page updates by itself.');
  await expect(again).toHaveCount(0);
  await page.clock.runFor(121_000);
  await expect(notice).toHaveText('This page has stopped updating by itself.');
  await settled();

  // Stopped: a result does not appear by itself any more.
  await failAttempt();
  await page.clock.runFor(30_000);
  await expect(notice).toHaveText('This page has stopped updating by itself.');
  await again.click();
  await expect(notice).toHaveText(/^The new copy of version 1\.0 could not be made\./);
  await expect(again).toHaveCount(0);

  // A new attempt starts a new period, without the old message or the old result.
  await page.getByTestId(`rerender-${id}`).getByRole('button').click();
  await expect(notice).toHaveText('This page updates by itself.');
  // That copy ends and the next one starts, in another tab, before this page is read again.
  await page.clock.runFor(121_000);
  await expect(notice).toHaveText('This page has stopped updating by itself.');
  await settled();
  await failAttempt();
  const other = await page.context().newPage();
  await open(other, 'versions');
  await other.getByTestId(`rerender-${id}`).getByRole('button').click();
  await expect(other.getByTestId('generation-refresh')).toHaveText('This page updates by itself.');
  await other.close();
  await again.click();
  const followed =
    'An earlier attempt for version 1.0 has ended, and another one is in progress. Its result will be shown here.';
  await expect(notice).toHaveText(`${followed} This page updates by itself.`);
  await expect(notice).toHaveAttribute('role', 'status');
  // The second copy has a whole period of its own, and then it stops too.
  await page.clock.runFor(115_000);
  await expect(notice).toContainText('This page updates by itself.');
  await page.clock.runFor(6_000);
  await expect(notice).toHaveText(`${followed} This page has stopped updating by itself.`);
  await settled();
  const read = reads;
  expect(read).toBeGreaterThan(0);
  await page.clock.runFor(60_000);
  await settled();
  expect(reads).toBe(read);
  await failAttempt();
  await again.click();
  await expect(notice).toHaveText(
    'The new copy of version 1.0 could not be made. Existing copies are unchanged. No credit was used.',
  );
});

test('a withheld CPSR is explained, kept, and can be uploaded and declared again', async () => {
  await db.query(
    `update pif_sections set data = data || '{"name": "Rosehip Cleansing Bar (fictional)"}' where pif_record_id = $1 and step = 1`,
    [recordId],
  );
  await open(page, '7');
  await page.getByTestId('confirm-charge').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Generate PIF (1 credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  const cpsr = await one<{ id: string }>(`select id from pif_documents where pif_record_id = $1 and kind = 'cpsr'`, [
    recordId,
  ]);
  await db.query(`select public.record_integrity_check($1, false, 'generation')`, [cpsr.id]);
  await failAttempt('INTEGRITY_FAILED');
  await expect(page.getByTestId('generation-status').first()).toContainText(
    'A stored document no longer matches the file you uploaded',
    { timeout: 20_000 },
  );
  await expect(page.getByTestId('generation-status').first()).not.toContainText('technical');
  await open(page, '7');
  await expect(page.getByTestId('generation-attempt')).toContainText('upload the original file again');
  await expect(retryForm(page)).toHaveCount(0);
  await expect(page.getByTestId('generation-withheld')).toContainText('cpsr.pdf');

  await page.goto(`/dashboard/pifs/${recordId}/5`);
  await expect(page.getByTestId('cpsr-withheld')).toContainText('withheld and kept unchanged');
  await upload(page, 5, 'cpsr', 'sample-cpsr-signed.pdf');
  await expect(page.getByTestId('cpsr-withheld')).toHaveCount(0);
  await declareCpsr(page);
  await open(page, '7');
  await expect(page.getByTestId('generate-form')).toBeVisible();
  // P24: the correct file is available, so nothing is asked for any more, also after a reload.
  await expect(page.getByTestId('generation-withheld')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('generate-form')).toBeVisible();
  await expect(page.getByTestId('generation-withheld')).toHaveCount(0);
  expect(await one(`select status::text from pif_documents where id = $1`, [cpsr.id])).toEqual({
    status: 'integrity_failed',
  });
  expect(await credits()).toEqual([3, 0]);
  // P30: the failed version still says what happened, but no longer asks for the file.
  await open(page, 'versions');
  await expect(page.getByTestId('generation-status').first()).toContainText('we stopped and withheld that document');
  await expect(page.getByText('upload the original file again')).toHaveCount(0);

  // P29: the documents really cannot be read (the table is locked until the database gives up waiting).
  const lock = await db.connect();
  try {
    await lock.query('begin; lock table public.pif_documents in access exclusive mode');
    await page.goto(`/dashboard/pifs/${recordId}/7`, { timeout: 60_000 });
    await expect(page.getByTestId('step-unreadable')).toContainText('This does not mean that it is missing');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
  } finally {
    await lock.query('rollback');
    lock.release();
  }
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.getByTestId('generate-form')).toBeVisible();

  // A withheld replacement: the earlier CPSR does not count again (migration 3980); the customer can upload one.
  const current = await one<{ id: string }>(
    `select id from pif_documents where pif_record_id = $1 and kind = 'cpsr' and status = 'available'`,
    [recordId],
  );
  await db.query(
    `insert into pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename,
       mime_type, size_bytes, sha256, status, uploaded_at, supersedes_id)
     select organisation_id, pif_record_id, kind, storage_bucket, storage_path || '-newer', 'newer.pdf', mime_type,
       size_bytes, sha256, 'available', now(), id from pif_documents where id = $1`,
    [current.id],
  );
  const newer = await one<{ id: string }>(`select id from pif_documents where supersedes_id = $1`, [current.id]);
  await db.query(`select public.record_integrity_check($1, false, 'generation')`, [newer.id]);
  await page.goto(`/dashboard/pifs/${recordId}/5`);
  await expect(page.getByTestId('cpsr-withheld')).toBeVisible();
  await expect(page.getByLabel('Upload CPSR: file')).toBeVisible();
  // P21: the review step names the withheld document, and the PIF cannot be generated.
  await open(page, '7');
  await expect(page.getByTestId('generation-withheld')).toContainText('newer.pdf');
  await expect(page.getByTestId('generate-form')).toHaveCount(0);
  // P25: and when the PIF is archived, without asking for something that is no longer possible.
  await db.query(`update pif_records set lifecycle_status = 'archived' where id = $1`, [recordId]);
  await open(page, '7');
  await expect(page.getByTestId('generation-withheld')).toContainText('newer.pdf');
  await expect(page.getByTestId('generation-withheld')).not.toContainText('upload the original file');
  await expect(page.getByTestId('generation-viewer')).toContainText('This PIF is archived');
  await expect(page.getByTestId('generate-form')).toHaveCount(0);
});

test('T-102 the kind of credit is named; when it changes, the review is asked for again; a correction is free', async () => {
  recordId = await createRecord(owner);
  await upload(page, 4, 'gmp', 'docs/gmp-statement.pdf');
  await upload(page, 6, 'claims_evidence', 'docs/claims-consumer-study.pdf');
  await upload(page, 5, 'cpsr', 'sample-cpsr-signed.pdf');
  await declareCpsr(page);
  const start = (await credits())[0];
  const accessible = async () => {
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  };
  const confirm = page.getByTestId('confirm-charge').getByRole('checkbox');
  /** By keyboard only: tick the confirmation, go to the next control and press it. */
  const press = async (button: string) => {
    await confirm.focus();
    await page.keyboard.press('Space');
    await expect(confirm).toBeChecked();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: button })).toBeFocused();
    await page.keyboard.press('Enter');
  };

  await open(page, '7');
  await expect(page.getByTestId('credit-source')).toHaveText('This will use 1 of your purchased credits.');
  await accessible();
  // Meanwhile a subscription begins: its monthly credits are used before purchased ones.
  const sub = `sub_e2e_${randomUUID()}`;
  await db.query(
    `select public.sync_subscription($1, $2, 'plan_monthly', 'active', now() - interval '1 hour', now() - interval '1 hour',
       now() - interval '1 hour' + interval '1 month', false, null)`,
    [owner.orgId, sub],
  );
  await db.query(
    `select public.record_invoice_paid($1, $2, $3, now() - interval '1 hour', now() - interval '1 hour' + interval '1 month', $4)`,
    [
      owner.orgId,
      sub,
      `in_e2e_${randomUUID()}`,
      JSON.stringify({
        amount_subtotal_minor: 200,
        amount_tax_minor: 0,
        amount_total_minor: 200,
        currency: 'GBP',
        tax_mode: 'off',
        customer_country: 'GB',
        customer_type: 'consumer',
      }),
    ],
  );
  await press('Generate PIF (1 credit)');
  await expect(page.getByTestId('generate-form').getByRole('alert')).toContainText('A different kind of credit');
  expect(await versionLabels()).toEqual([]);
  // The page shows the new review by itself, and the old confirmation does not count for it.
  await expect(page.getByTestId('credit-source')).toHaveText('This will use 1 of your included monthly credits.');
  await expect(confirm).not.toBeChecked();
  await accessible();
  await press('Generate PIF (1 credit)');
  await expect(page).toHaveURL(/\/versions/);
  await letWorkerRun();
  await expect(page.getByTestId('renditions-1.0').getByText('PIF v1.0 — copy 1')).toBeVisible({ timeout: 45_000 });
  expect(await credits()).toEqual([start, 0]); // the purchased credits are untouched

  // A paid change fails; the same change declared as an entry error is free, and the failed version is history.
  await db.query(
    `update pif_sections set data = data || '{"name": "Marigold Hand Cream (fictional)", "category": "Another category"}' where pif_record_id = $1 and step = 1`,
    [recordId],
  );
  await open(page, '7');
  await press('Generate PIF (1 credit)');
  await expect(page).toHaveURL(/\/versions/);
  await failAttempt();
  await open(page, '7');
  await expect(page.getByTestId('generation-attempt')).toContainText('Version 2.0 was not generated');
  await accessible();
  // Two changes: a browser encodes the whole form, which no other test does.
  const changes = page.getByTestId('generation-changes').getByRole('listitem');
  await expect(changes).toHaveCount(2);
  for (const change of await changes.all()) {
    await change.getByRole('checkbox', { name: /spelling or data-entry error/ }).check();
    await change.getByLabel(/^Reason/).fill('This was typed wrongly at first');
  }
  await retryForm(page).getByRole('button', { name: 'Try again (1 credit)' }).click();
  await expect(page).toHaveURL(/\/versions/);
  await letWorkerRun();
  await expect(page.getByTestId('renditions-1.1').getByText('PIF v1.1 — copy 1')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('link', { name: /Open the review step/ })).toHaveCount(0);
  await accessible();
  expect(await credits()).toEqual([start, 0]);
  expect(
    await one(
      `select count(*)::int as n from credit_transactions where organisation_id = $1 and type = 'pif_generation'
                 and source = 'subscription'`,
      [owner.orgId],
    ),
  ).toEqual({ n: 1 });
});
