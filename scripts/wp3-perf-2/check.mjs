/**
 * WP3 replacement performance protocol §6.4: the check of correctness. It only reads, on new connections, and is
 * used by the instrument and, if the instrument hangs or disappears, by its watchdog.
 */
import { createHash } from 'node:crypto';
import pg from 'pg';
import { allowanceMonths, historyPlan } from './core.mjs';

/** Every number compared per organisation. A field that no call has changed must be 0. */
export const FIELDS = [
  'avail',
  'held',
  'restricted',
  'al_avail', // the balance
  'packs',
  'granted',
  'clawed',
  'shortfall',
  'pay_restricted',
  'invoices', // payments
  'al_granted',
  'al_used',
  'al_held',
  'al_expired',
  'al_restricted', // monthly allowances
  'r_held',
  'r_used',
  'r_returned', // reserved credits
  'l_buy',
  'l_buy_sum',
  'l_adjust',
  'l_adjust_sum',
  'l_reserve',
  'l_release',
  'l_use',
  'l_refund',
  'l_refund_sum',
  'l_hold',
  'l_hold_sum',
  'l_free',
  'l_free_sum',
  'l_alloc',
  'l_alloc_sum',
  'l_expiry',
  'l_expiry_sum',
  'l_other', // ledger
  'pifs',
  'versions',
  'generated',
  'paid',
  'free',
  'corrected', // PIFs and versions
  'attempts',
  'copies',
  'open',
  'done',
  'dead',
  'stopped',
  'pdfs', // attempts and stored PDFs
];

const hold = { r_held: 1, l_reserve: 1, attempts: 1, open: 1 };
const version = { versions: 1, paid: 1 };
/** What each noted call must have changed. */
export const EFFECT = {
  organisation: () => ({}),
  pif: () => ({ pifs: 1 }),
  pack: (n) => ({ packs: 1, granted: n, avail: n, l_buy: 1, l_buy_sum: n }),
  adjust: (n) => ({ avail: n, l_adjust: 1, l_adjust_sum: n }),
  hold_new: () => ({ ...hold, ...version, avail: -1, held: 1 }),
  hold_again: () => ({ ...hold, avail: -1, held: 1 }),
  hold_monthly: () => ({ ...hold, ...version, al_avail: -1, al_held: 1 }),
  used: () => ({ held: -1, r_held: -1, r_used: 1, l_use: 1, generated: 1, open: -1, done: 1, pdfs: 1 }),
  returned: () => ({ held: -1, avail: 1, r_held: -1, r_returned: 1, l_release: 1, open: -1, dead: 1 }),
  dispute: (n) => ({ avail: -n, restricted: n, pay_restricted: n, l_hold: 1, l_hold_sum: -n }),
  dispute_won: (n) => ({ avail: n, restricted: -n, pay_restricted: -n, l_free: 1, l_free_sum: n }),
  refund: (n) => ({ avail: -n, clawed: n, l_refund: 1, l_refund_sum: -n }),
  free_version: () => ({ versions: 1, free: 1, attempts: 1, open: 1 }),
  free_done: () => ({ generated: 1, open: -1, done: 1, pdfs: 1 }),
  copy: () => ({ attempts: 1, copies: 1, open: 1 }),
  copy_failed: () => ({ open: -1, dead: 1 }),
  invoice: (n) => ({ invoices: 1, al_granted: n, al_avail: n, l_alloc: 1, l_alloc_sum: n }),
  expired: (n) => ({ al_avail: -n, al_expired: n, l_expiry: 1, l_expiry_sum: -n }),
};

/** What the noted calls add up to, for one database. A note: { s: side, o: organisation, e: effect, n?, a?: attempt }. */
export class Books {
  organisations = new Map();
  attempts = new Map();
  history = null;
  add(note) {
    if (note.history) return void (this.history = note.history);
    const f = EFFECT[note.e];
    if (!f) throw new Error(`unknown effect ${note.e}`);
    const o = this.organisations.get(note.o) ?? Object.fromEntries(FIELDS.map((x) => [x, 0]));
    for (const [k, v] of Object.entries(f(note.n))) o[k] += v;
    this.organisations.set(note.o, o);
    if (note.a) this.attempts.set(note.a.id, { ...note.a, o: note.o });
    if (note.end_of) {
      const { id, state, doc } = note.end_of;
      const a = this.attempts.get(id);
      if (!a) throw new Error(`the end of an unknown attempt ${id}`);
      Object.assign(a, { state, doc });
    }
  }
}
/** Reads calls.jsonl. A half-written last line is reported, never guessed. */
export function readNotes(text) {
  const books = { before: new Books(), after: new Books() };
  let complete = false;
  let broken = 0;
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const n = JSON.parse(line);
      if (n.end) complete = true;
      else books[n.s].add(n);
    } catch {
      broken++;
    }
  }
  return { books, complete: complete && !broken, broken };
}

const BOOKS_SQL = `
with p as (
  select organisation_id as o, count(*) filter (where kind = 'credit_pack') as packs,
         sum(credits_granted) as granted, sum(credits_clawed_back) as clawed, sum(refund_shortfall) as shortfall,
         sum(credits_restricted) as pay_restricted, count(*) filter (where kind = 'subscription_invoice') as invoices
    from public.payments group by 1),
a as (
  select organisation_id as o, sum(granted) as al_granted, sum(consumed) as al_used, sum(held) as al_held,
         sum(expired) as al_expired, sum(restricted) as al_restricted from public.subscription_allowances group by 1),
r as (
  select organisation_id as o, count(*) filter (where status = 'held') as r_held,
         count(*) filter (where status = 'consumed') as r_used, count(*) filter (where status = 'released') as r_returned
    from public.credit_reservations group by 1),
l as (
  select organisation_id as o,
         count(*) filter (where type = 'purchase_allocation') as l_buy, sum(quantity) filter (where type = 'purchase_allocation') as l_buy_sum,
         count(*) filter (where type = 'admin_adjustment') as l_adjust, sum(quantity) filter (where type = 'admin_adjustment') as l_adjust_sum,
         count(*) filter (where type = 'reservation' and quantity = -1) as l_reserve,
         count(*) filter (where type = 'release' and quantity = 1) as l_release,
         count(*) filter (where type = 'pif_generation' and quantity = 0) as l_use,
         count(*) filter (where type = 'refund') as l_refund, sum(quantity) filter (where type = 'refund') as l_refund_sum,
         count(*) filter (where type = 'dispute_hold') as l_hold, sum(quantity) filter (where type = 'dispute_hold') as l_hold_sum,
         count(*) filter (where type = 'dispute_release') as l_free, sum(quantity) filter (where type = 'dispute_release') as l_free_sum,
         count(*) filter (where type = 'subscription_allocation') as l_alloc, sum(quantity) filter (where type = 'subscription_allocation') as l_alloc_sum,
         count(*) filter (where type = 'subscription_expiry') as l_expiry, sum(quantity) filter (where type = 'subscription_expiry') as l_expiry_sum,
         count(*) filter (where type not in ('purchase_allocation','admin_adjustment','reservation','release','pif_generation','refund',
                                             'dispute_hold','dispute_release','subscription_allocation','subscription_expiry')
                             or (type = 'reservation' and quantity <> -1) or (type = 'release' and quantity <> 1)
                             or (type = 'pif_generation' and quantity <> 0)) as l_other
    from public.credit_transactions group by 1),
v as (
  select organisation_id as o, count(*) as versions, count(*) filter (where generated_at is not null) as generated,
         count(*) filter (where charge_type = 'credit') as paid, count(*) filter (where charge_type = 'free_minor_revision') as free,
         count(*) filter (where charge_type = 'free_correction') as corrected from public.pif_versions group by 1),
g as (
  select organisation_id as o, count(*) as attempts, count(*) filter (where kind = 'rerender') as copies,
         count(*) filter (where status in ('queued', 'running')) as open, count(*) filter (where status = 'succeeded') as done,
         count(*) filter (where status = 'dead') as dead, count(*) filter (where status in ('failed', 'cancelled')) as stopped
    from public.generation_jobs group by 1),
d as (select organisation_id as o, count(*) as pdfs from public.pif_documents where kind = 'generated_pif' group by 1),
f as (select organisation_id as o, count(*) as pifs from public.pif_records group by 1)
select x.id as o, b.purchased_available as avail, b.purchased_held as held, b.purchased_restricted as restricted,
       b.allowance_available as al_avail, p.packs, p.granted, p.clawed, p.shortfall, p.pay_restricted, p.invoices,
       a.al_granted, a.al_used, a.al_held, a.al_expired, a.al_restricted, r.r_held, r.r_used, r.r_returned,
       l.l_buy, l.l_buy_sum, l.l_adjust, l.l_adjust_sum, l.l_reserve, l.l_release, l.l_use, l.l_refund, l.l_refund_sum,
       l.l_hold, l.l_hold_sum, l.l_free, l.l_free_sum, l.l_alloc, l.l_alloc_sum, l.l_expiry, l.l_expiry_sum, l.l_other,
       f.pifs, v.versions, v.generated, v.paid, v.free, v.corrected, g.attempts, g.copies, g.open, g.done, g.dead,
       g.stopped, d.pdfs
  from public.organisations x
  left join public.credit_balances b on b.organisation_id = x.id
  left join p on p.o = x.id left join a on a.o = x.id left join r on r.o = x.id left join l on l.o = x.id
  left join v on v.o = x.id left join g on g.o = x.id left join d on d.o = x.id left join f on f.o = x.id
 order by x.id`;

/** One query per charging rule of migration 3930; a row is a violation. INV-6 is compared with the notes below. */
export const RULES = {
  'INV-1': `select pif_record_id as id from public.generation_jobs where kind = 'version' and status in ('queued', 'running')
             group by 1 having count(*) > 1`,
  'INV-2': `select g.id from public.generation_jobs g left join public.pif_versions v on v.id = g.pif_version_id
             where v.id is null or v.pif_record_id is distinct from g.pif_record_id or v.organisation_id is distinct from g.organisation_id`,
  'INV-3': `select pif_record_id as id from public.pif_versions where generated_at is not null and charge_type in ('credit', 'free_correction')
             group by pif_record_id, material_hash having count(*) > 1`,
  'INV-4': `select pif_record_id as id from public.pif_versions where generated_at is not null
             group by pif_record_id, content_hash having count(*) > 1`,
  'INV-5': `select pif_version_id as id from public.credit_reservations where status in ('held', 'consumed') group by 1 having count(*) > 1`,
  'INV-7': `select v.id from public.pif_versions v
              left join (select pif_version_id, count(*) as n from public.credit_reservations where status = 'consumed' group by 1) c
                on c.pif_version_id = v.id
             where v.generated_at is not null and coalesce(c.n, 0) <> case when v.charge_type = 'credit' then 1 else 0 end`,
  'INV-8': `select r.id from public.credit_reservations r left join public.pif_versions v on v.id = r.pif_version_id
             where r.status in ('held', 'consumed')
               and (v.id is null or v.organisation_id <> r.organisation_id or v.charge_type <> 'credit'
                    or (r.status = 'consumed' and v.generated_at is null)
                    or not exists (select 1 from public.generation_jobs g where g.reservation_id = r.id and g.pif_version_id = r.pif_version_id))`,
};

/** INV-6: the stored identity, end and PDF of every attempt, against the notes of the calls that made and ended it. */
const identitySql = (isNew) => `
with n as (select * from jsonb_to_recordset($1::jsonb) as x(id uuid, o uuid, actor uuid, record uuid, version uuid, kind text,
             key text, charged boolean, content text, material text, source text, state text, doc uuid))
select coalesce(n.id, g.id) as id
  from n full join (select * from public.generation_jobs where organisation_id = any ($2::uuid[])) g on g.id = n.id
  left join public.pif_versions v on v.id = g.pif_version_id
  left join public.credit_reservations r on r.id = g.reservation_id
  left join public.pif_documents d on d.id = g.output_document_id
 where n.id is null or g.id is null or g.organisation_id <> n.o or g.requested_by is distinct from n.actor
    or v.pif_record_id is distinct from n.record or g.pif_version_id <> n.version or g.kind::text <> n.kind
    or (n.state is not null and g.status::text <> n.state) or (n.state is null and g.status not in ('queued', 'running'))
    or g.output_document_id is distinct from n.doc or (n.doc is not null and d.pif_version_id is distinct from n.version)
    or g.idempotency_key <> n.key or (g.reservation_id is not null) <> n.charged
    or (n.charged and (r.pif_version_id is distinct from n.version or r.source::text is distinct from n.source))
    ${
      isNew
        ? `or g.pif_record_id <> n.record
    or g.request_fingerprint is distinct from encode(extensions.digest(
         case when n.kind = 'version'
              then jsonb_build_array(n.o, n.actor, n.record, 'version', n.content, n.material, 'materiality-v1', '[]'::jsonb, true, coalesce(n.source, 'purchased'))
              else jsonb_build_array(n.o, n.actor, n.version, 'rerender') end::text, 'sha256'), 'hex')`
        : ''
    }`;

const num = (x) => (x === null ? 0 : Number(x));
export async function connect(url) {
  const c = new pg.Client({ connectionString: url });
  c.on('error', () => {});
  await c.connect();
  return c;
}

/** The history: one checksum over the numbers of every organisation that no call of the instrument made. */
export async function readBooks(c, known = new Set()) {
  const rows = (await c.query(BOOKS_SQL)).rows.map((r) => ({
    o: r.o,
    ...Object.fromEntries(FIELDS.map((f) => [f, num(r[f])])),
    no_balance: r.avail === null,
  }));
  const history = rows.filter((r) => !known.has(r.o));
  const h = createHash('sha256');
  for (const r of history) h.update(JSON.stringify(r));
  return { rows, history: { organisations: history.length, sha256: h.digest('hex') } };
}

/**
 * Points 1 to 3 of §6.4 for one database. Every finding has its case; an error means "not completed".
 * @returns {Promise<{ complete: boolean, ok: boolean, findings: any[], error?: string, [k: string]: any }>}
 */
export async function checkSide({ url, side, books, at, final = false }) {
  const started = { at, side, final };
  const findings = [];
  const find = (c, what, detail) => findings.push({ case: c, what, detail });
  let c;
  try {
    c = await connect(url);
    await c.query('begin transaction isolation level repeatable read read only');
    for (const f of ['reconcile_balances', 'reconcile_lots']) {
      const { rows } = await c.query(`select * from public.${f}()`);
      if (rows.length) find('FC-4', f, { rows: rows.length, first: rows.slice(0, 5) });
    }
    const { rows, history } = await readBooks(c, new Set(books.organisations.keys()));
    if (!books.history) find('FC-13', 'history', 'its first numbers were not noted');
    else if (books.history.sha256 !== history.sha256 || books.history.organisations !== history.organisations)
      find('FC-4', 'history', { expected: books.history, found: history });
    const have = new Map(rows.map((r) => [r.o, r]));
    let different = 0;
    const totals = Object.fromEntries(FIELDS.map((f) => [f, 0]));
    for (const [o, want] of books.organisations) {
      const got = have.get(o);
      const diff = got && !got.no_balance ? FIELDS.filter((f) => got[f] !== want[f]) : FIELDS;
      if (got) for (const f of FIELDS) totals[f] += got[f];
      if (diff.length && ++different <= 5)
        find(
          diff.some((f) => /^(generated|paid|free|corrected|versions|attempts|copies)$/.test(f)) ? 'FC-1' : 'FC-4',
          'books',
          {
            organisation: o,
            missing: !got,
            differences: Object.fromEntries(
              diff.slice(0, 12).map((f) => [f, { expected: want[f], found: got?.[f] ?? null }]),
            ),
          },
        );
    }
    if (different > 5) find('FC-4', 'books', { organisations_with_differences: different });
    if (side === 'after')
      for (const [rule, sql] of Object.entries(RULES)) {
        const bad = (await c.query(sql)).rows;
        if (bad.length) find('FC-3', rule, { rows: bad.length, first: bad.slice(0, 5).map((r) => r.id) });
      }
    const wrong = (
      await c.query(identitySql(side === 'after'), [
        JSON.stringify([...books.attempts.values()]),
        [...books.organisations.keys()],
      ])
    ).rows;
    if (wrong.length) find('FC-3', 'INV-6', { rows: wrong.length, first: wrong.slice(0, 5).map((r) => r.id) });
    await c.query('commit');
    return {
      ...started,
      complete: true,
      ok: findings.length === 0,
      findings,
      organisations: books.organisations.size,
      attempts: books.attempts.size,
      totals,
      history,
    };
  } catch (e) {
    return { ...started, complete: false, ok: false, findings, error: `${e?.code ?? ''} ${e?.message ?? e}`.trim() };
  } finally {
    await c?.end().catch(() => {});
  }
}

/**
 * The totals of the history, against the database that scale.ts built (§6.4, point 2): every expected and found value.
 *
 * `scale.allowances` counts the PLANNED months, also those that a lost dispute about the first invoice takes away.
 * The expected allowances therefore come from historyPlan(), which repeats the decisions of scale.ts without the
 * database. The replay must also agree with every figure that scale.ts itself reports about its decisions, and the
 * months of the allowances must agree for each organisation, so that two differences cannot cancel each other out.
 * The remaining totals are the successful calls that scale.ts counted.
 */
export async function historyTotals(c, scale) {
  const one = async (sql) => Number((await c.query(sql)).rows[0].n);
  const count = (table, where) => one(`select count(*) as n from public.${table} where ${where}`);
  const pack = (s) => count('payments', `kind = 'credit_pack' and dispute_status = '${s}'`);
  const invoice = (s) => count('payments', `kind = 'subscription_invoice' and dispute_status = '${s}'`);
  const plan = historyPlan(scale.organisations);
  const text = (x) => JSON.stringify(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)));
  const found = new Map(
    (
      await c.query(`select o.name, s.interval::text as interval, coalesce(string_agg(a.period_index::text, ',' order by a.period_index), '') as months
                       from public.subscriptions s join public.organisations o on o.id = s.organisation_id
                       left join public.subscription_allowances a on a.subscription_id = s.id
                      group by o.name, s.id`)
    ).rows.map((r) => [r.name, `${r.interval} ${r.months}`]),
  );
  const wrongSubscriptions = plan.subscriptions
    .map((s) => ({ name: `M7 scale ${s.index}`, expected: `${s.interval} ${allowanceMonths(s).join()}` }))
    .filter((s) => found.get(s.name) !== s.expected)
    .map((s) => ({ ...s, found: found.get(s.name) ?? 'no subscription' }));
  const pairs = {
    replay_profiles: [text(plan.profiles), text(scale.profiles)],
    replay_packs: [plan.packs, scale.packs],
    replay_invoice_disputes: [text(plan.invoiceDisputes), text(scale.invoiceDisputes)],
    replay_planned_months: [plan.planned, scale.allowances],
    subscriptions: [plan.subscriptions.length, await count('subscriptions', 'true')],
    subscriptions_with_other_allowances: [0, wrongSubscriptions.length],
    organisations: [
      scale.organisations + (scale.adjustments ? 1 : 0), // the staff account of the adjustments has one too
      await count('organisations', 'true'),
    ],
    allowances: [plan.allowances, await count('subscription_allowances', 'true')],
    allowances_voided: [plan.invoiceDisputes.lost, await count('subscription_allowances', `status = 'voided'`)],
    used: [scale.reservations.consumed, await count('credit_reservations', `status = 'consumed'`)],
    returned: [scale.reservations.released, await count('credit_reservations', `status = 'released'`)],
    held: [scale.reservations.held, await count('credit_reservations', `status = 'held'`)],
    packs: [scale.packs, await count('payments', `kind = 'credit_pack'`)],
    adjustments: [scale.adjustments, await count('credit_transactions', `type = 'admin_adjustment'`)],
    refunds: [
      scale.refunds,
      await count('credit_transactions', `type = 'refund' and idempotency_key like 'refund\\_m7\\_%'`),
    ],
    purchased_ledger: [
      scale.orgsWithPurchasedLedger,
      await one(`select count(distinct organisation_id) as n from public.credit_transactions where source = 'purchased'
                  and type in ('purchase_allocation', 'admin_adjustment')`),
    ],
    disputes_open: [scale.disputes.needs_response, await pack('open')],
    disputes_won: [scale.disputes.won, await pack('won')],
    disputes_lost: [scale.disputes.lost, await pack('lost')],
    invoice_disputes_open: [scale.invoiceDisputes.needs_response, await invoice('open')],
    invoice_disputes_won: [scale.invoiceDisputes.won, await invoice('won')],
    invoice_disputes_lost: [scale.invoiceDisputes.lost, await invoice('lost')],
  };
  return Object.entries(pairs).map(([what, [expected, found]]) => ({
    what,
    expected,
    found,
    ...(what === 'subscriptions_with_other_allowances' && found ? { examples: wrongSubscriptions.slice(0, 5) } : {}),
  }));
}

/** Only what differs. Anything here makes the run a FAIL (FC-5). */
export const different = (totals) => totals.filter((p) => p.expected !== p.found);
