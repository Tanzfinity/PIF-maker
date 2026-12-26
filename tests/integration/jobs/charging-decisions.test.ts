/**
 * WP3, migration 3930, revision 6: `app.classify_generation` gives exactly the answers of the function before the
 * change (T-140, T-141 and T-147 of the approved specification 20.7). The former function comes from the reference
 * copy, whose checksum is verified first. Both are called in one statement with the same arguments, and the complete
 * answers are compared as values and as text. Throwaway local databases, synthetic data, fixed seed.
 */
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  definition,
  query,
  referenceMigration,
  suite,
  throwaway,
  type Tools,
} from '@/tests/support/databases';

const own = throwaway('d');
const HISTORIES = 2_000;
const LONG = 24;
const WORKERS = 4;
const SEED = 3930;
const ENOUGH = 25;
let base: string;

const NAME = 'app.classify_generation';
const former = () => definition(referenceMigration(), NAME);
const install = (db: string, name: string, text: string) =>
  query(db, text.replace(`function ${NAME}(`, `function ${name}(`));

/** One deliberate difference at a time, made in a copy of the former function (T-147). */
const CONTROLS: [string, string, string][] = [
  ['1 another outcome in one case', `< 10)`, `< 11)`],
  ['2 a field missing instead of null', `    'stranded_attempt_id', v_stranded,\n`, `\n`],
  [
    '3a a number as text in a nested field',
    `'change_items', v_stored`,
    `'change_items', replace(v_stored::text, ': 7', ': "7"')::jsonb`,
  ],
  ['3b null instead of an empty list', `materiality_rules_version), '[]')`, `materiality_rules_version), null)`],
  ['4 a part of the token left out', `p_material_hash, v_outcome, v_items`, `p_material_hash, v_items`],
  [
    '5 the search skipped without looking at the active attempt',
    `if v_outcome <> 'identical' then`,
    `if v_outcome <> 'identical' and exists (select 1 from public.pif_versions v where v.pif_record_id = p_record
       and v.content_hash = p_content_hash and v.generated_at is null
       and v.id is distinct from v_attempt.pif_version_id) then`,
  ],
  [
    '6 the rule for older major numbers removed',
    `       and (v_outcome <> 'credit' or v_latest.id is null or v.major_no > v_latest.major_no)\n`,
    `\n`,
  ],
  ['7 the comparison of the base version removed', `v.base_version_id is not distinct from v_base and `, ``],
  ['8 a stranded attempt still counted as active', `    v_attempt := null;\n`, `\n`],
];

beforeAll(async () => {
  base = await own.base();
  const text = former();
  await install(base, `${NAME}_former`, text);
  const [{ stored }] = await query<{ stored: string }>(
    base,
    `select prosrc as stored from pg_proc where oid::regproc::text = '${NAME}_former'`,
  );
  expect(text.split('$$')[1]).toBe(stored);
  for (const [i, [name, from, to]] of CONTROLS.entries()) {
    expect(text.split(from), name).toHaveLength(2);
    await install(
      base,
      `${NAME}_control_${i}`,
      text.replace(from, () => to),
    );
  }
}, 60_000);
afterAll(() => own.drop());

describe('T-140 in every scenario of the charging tests', { timeout: 180_000 }, () => {
  it('the same answer to every question, before and after each step', async () => {
    const db = await own.copy(base, 'scenarios');
    // Every call by the tests, and after every change of a version, attempt or job all questions about its PIF.
    await query(
      db,
      `create sequence app.compared; create sequence app.different;
       alter function ${NAME}(uuid, text, text, jsonb) rename to classify_generation_changed;
       create function ${NAME}(p_record uuid, p_content_hash text, p_material_hash text, p_changes jsonb) returns jsonb
       language plpgsql stable security definer set search_path = '' as $$
       declare a jsonb; b jsonb;
       begin
         select ${NAME}_changed(p_record, p_content_hash, p_material_hash, p_changes),
                ${NAME}_former(p_record, p_content_hash, p_material_hash, p_changes) into a, b;
         perform nextval('app.compared');
         if a is distinct from b or a::text is distinct from b::text then
           perform nextval('app.different');
         end if;
         return a;
       end; $$;
       revoke all on function ${NAME}(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
       create function app.ask_everything() returns trigger
       language plpgsql security definer set search_path = '' as $$
       declare v_rec uuid := (to_jsonb(new) ->> 'pif_record_id')::uuid;
       begin
         if tg_table_name = 'jobs' then
           select g.pif_record_id into v_rec from public.generation_jobs g where g.job_id = new.id limit 1;
         end if;
         if v_rec is null then return null; end if;
         perform ${NAME}(v_rec, c.x, m.x, l.x)
            from (select content_hash as x from public.pif_versions where pif_record_id = v_rec
                  union select repeat('0', 64)) c,
                 (select material_hash as x from public.pif_versions where pif_record_id = v_rec
                  union select repeat('0', 64)) m,
                 (select material_changes as x from public.pif_versions where pif_record_id = v_rec
                  union select '[]' union select '[{"area":"product","field":"name","classification":"material_change"}]'
                  union select '[{"area":"product","field":"name","classification":"auto_spelling_correction"}]') l;
         return null;
       end; $$;
       create trigger zz_ask after insert or update on public.pif_versions for each row execute function app.ask_everything();
       create trigger zz_ask after insert or update on public.generation_jobs for each row execute function app.ask_everything();
       create trigger zz_ask after insert or update on public.jobs for each row execute function app.ask_everything();`,
    );
    const r = await suite(db, ['tests/integration/db/generation-charging']);
    const [n] = await query<{ compared: number; different: number }>(
      db,
      `select (select case when is_called then last_value else 0 end from app.compared)::int as compared,
              (select case when is_called then last_value else 0 end from app.different)::int as different`,
    );
    console.log(`T-140: ${r.passed} tests, ${n.compared} compared answers, ${n.different} differences`);
    expect(n.different, 'different answers').toBe(0);
    expect(r.failed).toEqual([]);
    expect(r.passed).toBeGreaterThan(100);
    expect(n.compared).toBeGreaterThan(10_000);
  });
});

// ---- T-141 ---------------------------------------------------------------------------------------
const item = (classification: string, more: object = {}) => ({
  field: 'name',
  area: 'product',
  classification,
  ...more,
});
/** Steps that end an open attempt, or leave it in one of the states built by hand. */
const ENDS = [
  'finished PDF',
  'final failure',
  'automatic retry',
  'stranded free attempt',
  'failed version, credit still held',
  'recovery, credit still held',
];
const LISTS = [
  [],
  [item('material_change')],
  [item('auto_spelling_correction')],
  [item('declared_correction', { reason: '10 letters' })],
  [item('declared_correction', { reason: 'Another honest reason' })],
  [item('material_change', { constructed: 7 })], // real items have no number
] as unknown as import('../db/helpers').ChangeItem[][];
const CONTENTS = ['c0', 'c1', 'c2'];
const DETAILS = ['m0', 'm1'];
/** Every state is asked with all contents, details and lists, and with a content that never existed. */
const ASKED = `(select c.x as c, m.x as m, l.x as l from unnest($2::text[]) c(x), unnest($3::text[]) m(x),
                 jsonb_array_elements($4::jsonb) l(x)) q`;
const answers = (other: string) => `
  select ${NAME}($1, q.c, q.m, q.l) as n, ${other}($1, q.c, q.m, q.l) as r, q.* from ${ASKED}`;
const SAME = `(a.n is not distinct from a.r and a.n::text is not distinct from a.r::text)`;
const COMPARE = `
with a as materialized (${answers(`${NAME}_former`)}),
f as (
  select a.*, ${SAME} as same, a.r ->> 'outcome' as o, a.r ->> 'failed_version_id' is not null as failed,
         a.r -> 'active_attempt' ->> 'version_id' as active, (a.r #>> '{active_attempt,joins}')::boolean as joins,
         (select v.content_hash = a.c from public.pif_versions v
           where v.id = (a.r #>> '{active_attempt,version_id}')::uuid) as active_same,
         (select v.content_hash = a.c from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
           where g.id = (a.r ->> 'stranded_attempt_id')::uuid) as stranded_same,
         a.r ->> 'latest_version_id' is null as first, a.r ->> 'paid_rules_versions' as rules
    from a),
-- A failed version with this content and these details that only one condition keeps from being used again. The kind
-- of charge never differs alone: another kind also has another base version or another stored list.
x as (
  select f.*, w.* from f, lateral (
    select coalesce(bool_or(not k) and not bool_or(k), false) as other_kind,
           coalesce(bool_or(k and not b and l1 and j), false) as other_base,
           coalesce(bool_or(k and b and not l1 and j), false) as other_list,
           coalesce(bool_or(k and b and l1 and not j), false) as older_major
      from (select v.charge_type::text = f.o as k,
                   v.base_version_id::text is not distinct from f.r ->> 'base_version_id' as b,
                   v.material_changes = f.r -> 'change_items' as l1,
                   f.o <> 'credit' or f.first or v.major_no > split_part(f.r ->> 'latest_label', '.', 1)::int as j
              from public.pif_versions v
             where v.pif_record_id = $1 and v.content_hash = f.c and v.material_hash = f.m and v.generated_at is null) t) w),
labels as (
  select unnest(array_remove(array[
    'outcome ' || o,
    'failed version: ' || case when failed then 'yes' else 'no' end || ', attempt: ' || case
      when active is null and stranded_same is null then 'none'
      when active is not null and joins then 'matching'
      when active is not null and active_same then 'same content, other decision'
      when active is not null then 'other content'
      when stranded_same then 'stranded, same content' else 'stranded, other content' end,
    case when o <> 'identical' and r ->> 'existing_version_id' is not null then 'reused' end,
    case when o <> 'identical' and older_major then 'not reused: older major number' end,
    case when o <> 'identical' and other_base then 'not reused: other base' end,
    case when o <> 'identical' and other_list then 'not reused: other list or reason' end,
    case when o <> 'identical' and other_kind then 'not reused: other kind of charge' end,
    case when first then 'O1-a used' else 'O1-a not used' end,
    case when o <> 'identical' then 'O1-b search ' || case when failed then 'kept: failed version'
      when active is not null then 'kept: active attempt only' else 'skipped' end end,
    'rules: ' || case rules when '[]' then 'none' when '["materiality-v1"]' then 'current'
      when '["materiality-v0"]' then 'other' else 'both' end], null)) as label from x)
select (select count(*)::int from f) as asked,
       (select coalesce(jsonb_agg(jsonb_build_object('new', n, 'former', r)), '[]') from f where not same) as different,
       (select jsonb_object_agg(label, n) from (select label, count(*) as n from labels group by 1) t) as labels,
       (select array_agg(distinct (select string_agg(k, ',' order by k) from jsonb_object_keys(n) k)) from f) as fields`;

/** INV-1 to INV-5, INV-7 and INV-8 for one PIF, read from the rows. INV-6 is a trigger, which stays on. */
const BROKEN = `
  select 'INV-1' as rule from public.generation_jobs where pif_record_id = $1 and kind = 'version'
    and status in ('queued', 'running') having count(*) > 1
  union all select 'INV-2' from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
    where v.pif_record_id = $1 and (g.pif_record_id, g.organisation_id) is distinct from (v.pif_record_id, v.organisation_id)
  union all (select 'INV-3' from public.pif_versions where pif_record_id = $1 and generated_at is not null
    and charge_type in ('credit', 'free_correction') group by material_hash having count(*) > 1)
  union all (select 'INV-4' from public.pif_versions where pif_record_id = $1 and generated_at is not null
    group by content_hash having count(*) > 1)
  union all (select 'INV-5' from public.credit_reservations r join public.pif_versions v on v.id = r.pif_version_id
    where v.pif_record_id = $1 and r.status in ('held', 'consumed') group by r.pif_version_id having count(*) > 1)
  union all select 'INV-7' from public.pif_versions v where v.pif_record_id = $1 and v.generated_at is not null
    and (select count(*) from public.credit_reservations r where r.pif_version_id = v.id and r.status = 'consumed')
        <> (case when v.charge_type = 'credit' then 1 else 0 end)
  union all select 'INV-8' from public.credit_reservations r join public.pif_versions v on v.id = r.pif_version_id
    where v.pif_record_id = $1 and r.status in ('held', 'consumed')
      and (v.charge_type <> 'credit' or (r.status = 'consumed' and v.generated_at is null) or not exists (
        select 1 from public.generation_jobs g where g.reservation_id = r.id and g.pif_version_id = v.id))`;

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
/** Refusals that are part of normal use. */
const EXPECTED =
  /^(?:GENERATION_IN_PROGRESS|CREDIT_SETTLING|RULES_VERSION_CHANGED|RATE_LIMITED|RECORD_ARCHIVED|CREDIT_SOURCE_CHANGED|INSUFFICIENT_CREDITS|NOT_ELIGIBLE)/;
/**
 * A state built by hand may also be refused by a constraint, and so may the end of an attempt whose content was
 * inserted by hand meanwhile. A request may not: it answers with its own code.
 */
const BY_HAND = 'details paid for under other rules';
const CONSTRAINT = /violates unique constraint "(?:pif_versions|credit_reservations|generation_jobs)_/;

type Counts = {
  asked: number;
  states: number;
  steps: Record<string, number>;
  labels: Record<string, number>;
  histories: Record<string, number>;
  different: unknown[];
  controls: number[];
  fields: string[];
  long: number;
};

async function histories(t: Tools, from: number, to: number): Promise<Counts> {
  const c = await t.h.pool.connect();
  try {
    return await historiesOn(c, t, from, to);
  } finally {
    c.release(); // otherwise the end of the pool would wait for ever after a failure
  }
}
async function historiesOn(c: PoolClient, t: Tools, from: number, to: number): Promise<Counts> {
  const { h, s } = t;
  const out: Counts = {
    asked: 0,
    states: 0,
    steps: {},
    labels: {},
    histories: {},
    different: [],
    fields: [],
    long: 0,
    controls: CONTROLS.map(() => 0),
  };
  await c.query('set synchronous_commit = off');
  let u = await h.createUser('Histories (fictional)');
  const asked = [JSON.stringify(LISTS)];
  const questions = (rec: string) => [rec, [...CONTENTS, 'never'].map(h.hash), DETAILS.map(h.hash), ...asked];

  for (let n = from; n < to; n++) {
    const rnd = random(SEED * 100_003 + n);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
    if ((n - from) % 10 === 0) {
      u = await h.createUser('Histories (fictional)');
      for (let i = 0; i < 6; i++) await h.buyPack(u.orgId, 'credits_25', 3225);
    }
    const scene = await s.scene(0, u);
    const { rec } = scene;
    const cpsr = await h.currentCpsrId(rec);
    const long = n % Math.floor(HISTORIES / LONG) === 0;
    const seen = new Set<string>();
    const count = (name: string) => (out.steps[name] = (out.steps[name] ?? 0) + 1);

    const compare = async () => {
      const { asked: k, different, labels, fields } = (await c.query(COMPARE, questions(rec))).rows[0];
      out.asked += k;
      out.states++;
      if (out.different.length < 5) out.different.push(...different.map((d: object) => ({ history: n, ...d })));
      for (const [label, x] of Object.entries<number>(labels)) {
        out.labels[label] = (out.labels[label] ?? 0) + x;
        seen.add(label);
      }
      out.fields = [...new Set([...out.fields, ...fields])];
      // Each control change only until it is found often enough: this is the slow part.
      const open = CONTROLS.map((_, i) => i).filter((i) => out.controls[i] < ENOUGH);
      if (n % 4 === 0 && !long && open.length) {
        const sums = open.map(
          (
            i,
          ) => `(select count(*)::int from (${answers(`${NAME}_control_${i}`).replace(`${NAME}(`, `${NAME}_former(`)}) a
                    where not ${SAME}) as c${i}`,
        );
        const row = (await c.query(`select ${sums}`, questions(rec))).rows[0];
        for (const i of open) out.controls[i] += row[`c${i}`];
      }
    };
    const latest = async (where: string) =>
      (
        await c.query(
          `select g.id, g.job_id, g.pif_version_id, g.reservation_id from public.generation_jobs g
         join public.pif_versions v on v.id = g.pif_version_id where g.pif_record_id = $1 and ${where}
         order by g.created_at desc limit 1`,
          [rec],
        )
      ).rows[0] as
        { id: string; job_id: string | null; pif_version_id: string; reservation_id: string | null } | undefined;
    const active = () =>
      latest(`g.kind = 'version' and g.status in ('queued', 'running') and exists (
      select 1 from public.jobs j where j.id = g.job_id and j.status in ('queued', 'retry_scheduled'))`);
    const byHand = async (fn: (q: PoolClient) => Promise<unknown>) => {
      await c.query('begin');
      try {
        await fn(c);
        await c.query('set constraints all immediate');
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw e;
      }
    };
    /** A paid and generated version with its credit and its attempt. */
    const generated = async (
      q: PoolClient,
      v: { major: number; content: string; material: string; rules?: string },
    ) => {
      const id = await s.insertVersion(q, scene, { ...v, changes: pick(LISTS) });
      const r = await s.insertReservation(q, scene, id, 'consumed');
      await s.insertAttempt(q, scene, id, { reservation: r, status: 'succeeded' });
      await q.query(`update public.pif_versions set generated_at = now() where id = $1`, [id]);
      return id;
    };
    const next = async () =>
      (
        await c.query(
          `select coalesce(max(major_no), 0)::int + 1 as n from public.pif_versions where pif_record_id = $1`,
          [rec],
        )
      ).rows[0].n as number;

    const steps: Record<string, () => Promise<unknown>> = {
      request: async () => {
        const [content, details, changes] = [pick(CONTENTS), pick(DETAILS), pick(LISTS)];
        const { token } = await s.previewOn(c, scene, content, details, changes);
        const rules = rnd() < 0.05 ? 'materiality-v0' : undefined;
        await s.askOn(c, scene, content, details, { token, changes, rules, docs: [cpsr!] });
      },
      'other declaration': async () => {
        // The content of the last attempt again, with another list: another decision about the same content.
        const last = (
          await c.query(
            `select content_hash, material_hash from public.pif_versions where pif_record_id = $1
          order by created_at desc limit 1`,
            [rec],
          )
        ).rows[0];
        const content = last && CONTENTS.find((x) => h.hash(x) === last.content_hash);
        const details = last && DETAILS.find((x) => h.hash(x) === last.material_hash);
        if (!content || !details) return 'nothing to do';
        const changes = pick(LISTS);
        const { token } = await s.previewOn(c, scene, content, details, changes);
        await s.askOn(c, scene, content, details, { token, changes, docs: [cpsr!] });
      },
      ...Object.fromEntries(
        (['success', 'fatal', 'fail'] as const).map((end) => [
          { success: 'finished PDF', fatal: 'final failure', fail: 'automatic retry' }[end],
          async () => {
            const a = await active();
            if (!a) return 'nothing to do';
            await h.runGeneration(a.id, end);
          },
        ]),
      ),
      'new copy': async () => {
        const v = (
          await c.query(
            `select id from public.pif_versions where pif_record_id = $1 and generated_at is not null
          and exists (select 1 from public.pif_documents d where d.pif_version_id = pif_versions.id) limit 1`,
            [rec],
          )
        ).rows[0];
        if (!v) return 'nothing to do';
        const r = await s.svcOn<{ generation_job_id?: string }>(c, 'request_rerender', [
          u.orgId,
          u.userId,
          v.id,
          `rr_${n}_${rnd()}`,
        ]);
        if (r.generation_job_id) await h.runGeneration(r.generation_job_id, rnd() < 0.5 ? 'success' : 'fatal');
      },
      'recovery, credit still held': async () => {
        const a = await active();
        if (!a) return 'nothing to do';
        await c.query(
          `update public.jobs set status = 'running', attempts = 3, max_attempts = 3, locked_by = 'gone',
          lease_token = gen_random_uuid(), locked_until = '1990-01-01' where id = $1`,
          [a.job_id],
        );
        await c.query(`update public.generation_jobs set status = 'running' where id = $1`, [a.id]);
        await c.query(`update public.jobs set payload = '{"generation_job_id":"damaged"}' where id = $1`, [a.job_id]);
        await s.svcOn(c, 'reap_expired_leases', []);
      },
      sweep: async () => {
        await c.query(
          `update public.credit_reservations r set expires_at = now() - interval '1 minute'
          from public.pif_versions v where v.id = r.pif_version_id and v.pif_record_id = $1 and r.status = 'held'`,
          [rec],
        );
        await s.svcOn(c, 'sweep_expired_reservations', []);
      },
      'stranded free attempt': async () => {
        const a = await active();
        if (!a || a.reservation_id) return 'nothing to do';
        await c.query(`update public.jobs set status = 'cancelled', completed_at = now() where id = $1`, [a.job_id]);
      },
      'failed version, credit still held': async () => {
        const a = await active();
        if (!a?.reservation_id) return 'nothing to do';
        await c.query(`update public.jobs set status = 'dead', dead_at = now() where id = $1`, [a.job_id]);
        await c.query(`update public.generation_jobs set status = 'dead' where id = $1`, [a.id]);
      },
      'attempt without a fingerprint': async () => {
        const v = await latest(`v.generated_at is null and g.status not in ('queued', 'running')`);
        if (!v) return 'nothing to do';
        await s.insertAttempt(c, scene, v.pif_version_id, { status: 'dead', actor: u.userId });
      },
      [BY_HAND]: async () => {
        const major = await next();
        await byHand((q) =>
          generated(q, {
            major,
            content: rnd() < 0.5 ? pick(CONTENTS) : `x${n}`,
            material: rnd() < 0.5 ? pick(DETAILS) : `y${n}`,
            rules: 'materiality-v0',
          }),
        );
      },
      archive: () => c.query(`update public.pif_records set lifecycle_status = 'archived' where id = $1`, [rec]),
    };
    const chances: [string, number][] = [
      ['request', 34],
      ['other declaration', 14],
      ['finished PDF', 16],
      ['final failure', 15],
      ['automatic retry', 3],
      ['new copy', 3],
      ['recovery, credit still held', 1],
      ['sweep', 2],
      ['stranded free attempt', 6],
      ['failed version, credit still held', 2],
      ['attempt without a fingerprint', 2],
      [BY_HAND, 1.5],
      ['archive', 0.5],
    ];

    if (long) {
      const versions = 100 + Math.floor(rnd() * 101);
      await byHand(async (q) => {
        let v = await generated(q, { major: 1, content: `l${n}`, material: 'm0' });
        let [major, minor] = [1, 0];
        for (let i = 1; i < versions; i++) {
          const kind = rnd();
          if (kind < 0.5)
            v = await s.insertVersion(q, scene, {
              major,
              minor: ++minor,
              charge: 'free_minor_revision',
              base: v,
              content: `l${n}-${i}`,
              material: 'm0',
              generated: true,
            });
          else if (kind < 0.8)
            await s.insertVersion(q, scene, {
              major,
              minor: ++minor,
              charge: pick(['free_minor_revision', 'free_correction']),
              base: v,
              content: pick(CONTENTS),
              material: pick(DETAILS),
              changes: pick(LISTS),
            });
          else if (kind < 0.95)
            await s.insertVersion(q, scene, {
              major: ++major,
              content: pick(CONTENTS),
              material: pick(DETAILS),
              changes: pick(LISTS),
            });
          else {
            v = await generated(q, {
              major: ++major,
              content: `l${n}-${i}`,
              material: `y${i}`,
              rules: 'materiality-v1',
            });
            minor = 0;
          }
          if (kind >= 0.8) minor = 0;
        }
      });
      out.long++;
    }
    await compare();
    let inserted = false; // a finished version was written by hand, perhaps with the content of an open attempt
    const length = 3 + Math.floor(23 * rnd() ** 3);
    for (let i = 0; i < length; i++) {
      // An open attempt is mostly ended next; otherwise nearly every request would only be refused.
      const open = rnd() < 0.75 && (await active());
      const from = open ? chances.filter(([k]) => ENDS.includes(k)) : chances;
      let x = rnd() * from.reduce((sum, [, w]) => sum + w, 0);
      let name = from.find(([, w]) => (x -= w) < 0)![0];
      try {
        if ((await steps[name]()) === 'nothing to do') {
          name = 'request';
          await steps.request();
        }
        inserted ||= name === BY_HAND;
        count(name);
      } catch (e) {
        const { message } = e as Error;
        const byHand = name === BY_HAND || (name === 'finished PDF' && inserted);
        if (!EXPECTED.test(message) && !(byHand && CONSTRAINT.test(message)))
          throw new Error(`history ${n}, step ${i} (${name}): ${message}`, { cause: e });
        count(`refused: ${message.split(/[:"]/)[message.startsWith('duplicate') ? 1 : 0]}`);
      }
      await compare();
    }
    const broken = (await c.query(BROKEN, [rec])).rows;
    if (broken.length) throw new Error(`history ${n} breaks ${JSON.stringify(broken)}`);
    for (const label of seen) out.histories[label] = (out.histories[label] ?? 0) + 1;
  }
  const { off } = (
    await c.query(`select count(*)::int as off from pg_trigger where not tgisinternal and tgenabled <> 'O'
    and tgrelid in ('public.pif_versions'::regclass, 'public.generation_jobs'::regclass, 'public.credit_reservations'::regclass)`)
  ).rows[0];
  if (off) throw new Error('a trigger was off');
  return out;
}

const MINIMUM: Record<string, number> = {
  ...Object.fromEntries(
    ['identical', 'free_minor_revision', 'free_correction', 'credit'].map((o) => [`outcome ${o}`, 100]),
  ),
  ...Object.fromEntries(
    ['none', 'matching', 'same content, other decision', 'other content', 'stranded, other content'].flatMap((a) => [
      [`failed version: no, attempt: ${a}`, 25],
      [`failed version: yes, attempt: ${a}`, 25],
    ]),
  ),
  'failed version: yes, attempt: stranded, same content': 25,
  reused: 100,
  'not reused: older major number': 25,
  'not reused: other base': 25,
  'not reused: other list or reason': 25,
  'not reused: other kind of charge': 25,
  'O1-a used': 100,
  'O1-a not used': 100,
  'O1-b search skipped': 100,
  'O1-b search kept: failed version': 100,
  'O1-b search kept: active attempt only': 100,
  'rules: none': 25,
  'rules: current': 25,
  'rules: other': 25,
  'rules: both': 25,
};
const FIELDS =
  'active_attempt,base_version_id,change_items,existing_generated,existing_version_id,failed_version_id,latest_label,latest_version_id,outcome,paid_rules_versions,stranded_attempt_id,token';

describe('T-141 in 2,000 generated histories, and T-147 the control changes', { timeout: 900_000 }, () => {
  it('no difference, every minimum count reached, and every control change found', async () => {
    const tools: Tools[] = [];
    for (let i = 0; i < WORKERS; i++) tools.push(await connect(await own.copy(base, `histories_${i}`)));
    const size = HISTORIES / WORKERS;
    try {
      const parts = await Promise.all(tools.map((t, i) => histories(t, i * size, (i + 1) * size)));
      const add = (k: 'labels' | 'histories' | 'steps') =>
        parts.reduce<Record<string, number>>((sum, p) => {
          for (const [x, n] of Object.entries(p[k])) sum[x] = (sum[x] ?? 0) + n;
          return sum;
        }, {});
      const [labels, inHistories, steps] = [add('labels'), add('histories'), add('steps')];
      const controls = CONTROLS.map(([name], i) => [name, parts.reduce((x, p) => x + p.controls[i], 0)]);
      console.log(
        JSON.stringify(
          {
            histories: HISTORIES,
            long: parts.reduce((x, p) => x + p.long, 0),
            states: parts.reduce((x, p) => x + p.states, 0),
            questions: parts.reduce((x, p) => x + p.asked, 0),
            differences: parts.flatMap((p) => p.different).length,
            labels: Object.fromEntries(
              Object.keys(labels)
                .sort()
                .map((l) => [l, [labels[l], inHistories[l]]]),
            ),
            steps,
            controls,
          },
          null,
          1,
        ),
      );
      expect(parts.flatMap((p) => p.different)).toEqual([]);
      expect(parts.map((p) => p.fields)).toEqual(parts.map(() => [FIELDS]));
      expect(parts.reduce((x, p) => x + p.long, 0)).toBeGreaterThanOrEqual(20);
      // Counted in different histories, which is stricter than counting questions.
      for (const [label, min] of Object.entries(MINIMUM))
        expect(inHistories[label] ?? 0, label).toBeGreaterThanOrEqual(min);
      expect(labels['failed version: no, attempt: stranded, same content']).toBeUndefined();
      for (const [name, n] of controls) expect(n, `T-147 ${name}`).toBeGreaterThan(0);
    } finally {
      for (const t of tools) await t.h.pool.end();
    }
  });
});
