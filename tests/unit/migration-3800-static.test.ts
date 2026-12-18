/**
 * Static checks on Stage 7.4b migration 3800 (plan changes at renewal) and its guarded rollback
 * (docs/reviews/milestone-7-stage-4b-technical-specification.md §5.1, §6.3a, §14: S-1, S-2, S-4,
 * static parts of S-5/S-6 and M-2).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const RAW = read('supabase/migrations/20261217003800_plan_changes.sql');
const RB_RAW = read('supabase/rollback/20261217003800_plan_changes.down.sql');
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const topLevel = (sql: string) => sql.replace(/\$\$[\s\S]*?\$\$/g, '$$ $$');
const ws = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The definition `create [or replace] function NAME(` .. `\n$$;` in a file. */
function def(sql: string, name: string): string {
  const m = new RegExp(`create (?:or replace )?function ${name.replace('.', '\\.')}\\(`).exec(sql);
  expect(m, name).not.toBeNull();
  const start = m!.index;
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4);
}
/** The body between `as $$` and the closing `$$`. */
const bodyOf = (fn: string) => fn.slice(fn.indexOf('\nas $$') + 6, fn.lastIndexOf('\n$$;'));
const without74b = (s: string) => s.replace(/\n[ \t]*-- 7\.4b begin\n[\s\S]*?\n[ \t]*-- 7\.4b end/g, '');
const blocks74b = (s: string) => [...s.matchAll(/-- 7\.4b begin\n([\s\S]*?)\n[ \t]*-- 7\.4b end/g)].map((m) => m[1]);

/** Previous definition (the one in force before 3800) and the number of marked blocks allowed. */
const REPLACED: Record<string, { file: string; blocks: number }> = {
  'public.observe_subscription': { file: '20261217003700_subscription_change_safety.sql', blocks: 3 },
  'public.record_invoice_paid': { file: '20261217003700_subscription_change_safety.sql', blocks: 2 },
  'public.record_invoice_non_standard': { file: '20261217003700_subscription_change_safety.sql', blocks: 1 },
  'public.record_payment_failed': { file: '20261215000600_credit_functions.sql', blocks: 2 },
  'public.record_charge_refund': { file: '20261215001700_billing_stripe.sql', blocks: 1 },
  'public.record_dispute': { file: '20261215001800_disputes_and_billing_email.sql', blocks: 1 },
};
const previous = (name: string) => def(read(`supabase/migrations/${REPLACED[name].file}`), name);
const SIGNATURE_CHANGED = [
  'public.observe_subscription',
  'public.record_invoice_paid',
  'public.record_invoice_non_standard',
  'public.record_payment_failed',
];
const NEW_PUBLIC = [
  'public.plan_changes_enabled',
  'public.subscription_terms_for_invoice',
  'public.begin_plan_change',
  'public.record_plan_change_schedule',
  'public.fail_plan_change',
  'public.confirm_plan_change',
  'public.withdraw_plan_change',
  'public.mark_plan_change_released',
  'public.audit_plan_change_schedule',
  'public.plan_change_request_for_period',
  'public.sweep_plan_changes',
  'public.resolve_stalled_plan_change',
];
const NEW_APP = [
  'app.plan_change_requests_guard',
  'app.subscription_terms_at',
  'app.plan_change_lock',
  'app.plan_change_owner_audit',
  'app.plan_change_json',
  'app.try_accept_plan_change',
  'app.withdraw_plan_change_for_payment',
];

describe('migration 3800: replaced bodies (S-1, S-2)', () => {
  it('each replaced body minus its marked 7.4b blocks equals the body in force before 3800', () => {
    for (const [name, { blocks }] of Object.entries(REPLACED)) {
      const fn = def(RAW, name);
      expect(blocks74b(fn), name).toHaveLength(blocks);
      expect(bodyOf(previous(name)).length, name).toBeGreaterThan(300);
      expect(without74b(bodyOf(fn)), name).not.toBe(bodyOf(fn));
      expect(ws(without74b(bodyOf(fn))), name).toBe(ws(bodyOf(previous(name))));
    }
  });

  it('S-1: the acceptance block calls try_accept, then re-reads s and cur and checks them before anything else', () => {
    const fn = def(RAW, 'public.observe_subscription');
    const accept = blocks74b(fn).find((b) => b.includes('app.try_accept_plan_change'));
    expect(accept).toBeDefined();
    const a = ws(noComments(accept!));
    const call = a.indexOf('v_accept := app.try_accept_plan_change(');
    const reS = a.indexOf('select * into s from public.subscriptions where id = s.id;');
    const reCur = a.indexOf('select * into cur from public.credit_products where id = s.credit_product_id;');
    const check = a.indexOf("raise exception 'PLAN_CHANGE_ACCEPTANCE_DRIFT");
    const clear = a.indexOf("v_diffs := '[]'::jsonb;");
    expect(call).toBeGreaterThanOrEqual(0);
    expect(reS).toBeGreaterThan(call);
    expect(reCur).toBeGreaterThan(reS);
    expect(check).toBeGreaterThan(reCur);
    expect(clear).toBeGreaterThan(check);
    // Between the call and the re-read only the in_transition return and the accepted test.
    const between = a.slice(call, reS);
    expect(between).not.toMatch(/\b(update|insert into|perform)\b/);
    expect(a).toMatch(/s\.credit_product_id <> v_req\.to_product_id/);
    expect(a).toMatch(/s\.interval <> v_req\.to_interval/);
    expect(a).toMatch(/s\.credits_per_period <> v_req\.to_credits/);
    expect(a).toContain("errcode = 'PL003'");
    expect(RAW).not.toMatch(/errcode = 'PL00[12]'/);
    // The acceptance block comes before the 7.4a synced path and before any change is recorded.
    const body = ws(noComments(fn));
    expect(body.indexOf('app.try_accept_plan_change(')).toBeLessThan(
      body.indexOf('if jsonb_array_length(v_diffs) = 0 and not app.subscription_change_pending(s.id)'),
    );
    expect(body.indexOf('app.try_accept_plan_change(')).toBeLessThan(
      body.indexOf('insert into public.subscription_changes'),
    );
    // The in_transition return writes nothing.
    const it = a.slice(a.indexOf("if v_accept = 'in_transition'"), a.indexOf("if v_accept = 'accepted'"));
    expect(it).toContain("'status', 'in_transition'");
    expect(it).not.toMatch(/\b(update|insert into|perform)\b/);
  });

  it('S-1: the first-sight block only inserts the initial terms row', () => {
    const fn = def(RAW, 'public.observe_subscription');
    const first = blocks74b(fn).filter((b) => b.includes('insert into public.subscription_terms'));
    expect(first).toHaveLength(1);
    expect(ws(noComments(first[0]))).toMatch(/^insert into public\.subscription_terms .*'initial'\);$/);
  });

  it('S-2: the refund and dispute blocks only call the credit-free P12 hook', () => {
    const refund = blocks74b(def(RAW, 'public.record_charge_refund'));
    expect(ws(noComments(refund[0]))).toBe("perform app.withdraw_plan_change_for_payment(v.id, 'refund');");
    const dispute = blocks74b(def(RAW, 'public.record_dispute'));
    expect(ws(noComments(dispute[0]))).toBe(
      "if v_state = 'lost' then perform app.withdraw_plan_change_for_payment(v.id, 'dispute_lost'); end if;",
    );
    // The full-refund branch: hook after void_allowance_for_refund.
    const r = ws(noComments(def(RAW, 'public.record_charge_refund')));
    expect(r.indexOf('void_allowance_for_refund(')).toBeLessThan(r.indexOf('withdraw_plan_change_for_payment('));
  });

  it('the P12 hook and acceptance write no credit, ledger, lot or allowance', () => {
    for (const name of ['app.withdraw_plan_change_for_payment', 'app.try_accept_plan_change']) {
      const fn = noComments(def(RAW, name));
      expect(fn, name).not.toMatch(
        /(insert into|update|delete from)\s+public\.(credit_transactions|credit_balances|credit_lots|credit_grants|subscription_allowances|payments)\b/,
      );
      expect(fn, name).not.toMatch(/paid_through|admin_adjust_credits|allocate_current_allowance/);
    }
    // The only subscription columns acceptance writes are the three terms columns.
    const acc = ws(noComments(def(RAW, 'app.try_accept_plan_change')));
    expect(acc).toContain(
      'update public.subscriptions set credit_product_id = r.to_product_id, interval = r.to_interval, credits_per_period = r.to_credits where id = s.id;',
    );
    expect(acc.match(/update public\.subscriptions/g)).toHaveLength(1);
  });
});

describe('migration 3800: signatures and permissions (S-4, S-5, S-6 static)', () => {
  const M = noComments(RAW);
  it('drops each changed signature exactly (never if exists) and creates it once', () => {
    expect(M).not.toMatch(/drop function if exists/i);
    for (const name of SIGNATURE_CHANGED) {
      expect(M.match(new RegExp(`drop function ${name.replace('.', '\\.')}\\(`, 'g')), name).toHaveLength(1);
      expect(M.match(new RegExp(`create function ${name.replace('.', '\\.')}\\(`, 'g')), name).toHaveLength(1);
      expect(M.indexOf(`drop function ${name}(`)).toBeLessThan(M.indexOf(`create function ${name}(`));
      expect(M).not.toMatch(new RegExp(`create or replace function ${name.replace('.', '\\.')}\\(`));
    }
    expect([...M.matchAll(/create or replace function ([a-z_.]+)\(/g)].map((m) => m[1]).sort()).toEqual([
      'public.record_charge_refund',
      'public.record_dispute',
    ]);
    expect([...M.matchAll(/create function ([a-z_.]+)\(/g)].map((m) => m[1]).sort()).toEqual(
      [...SIGNATURE_CHANGED, ...NEW_PUBLIC, ...NEW_APP].sort(),
    );
  });

  it('new parameters default to null and come last', () => {
    expect(def(RAW, 'public.observe_subscription')).toMatch(
      /p_event_id text, p_stripe_schedule_id text default null\n\)/,
    );
    for (const name of [
      'public.record_invoice_paid',
      'public.record_invoice_non_standard',
      'public.record_payment_failed',
    ]) {
      expect(def(RAW, name), name).toMatch(/p_product_key text default null\n\) returns/);
    }
  });

  it('every public function is revoked from customer roles and granted to service_role only; private ones to nobody', () => {
    const grants = M.slice(
      M.indexOf("'public.observe_subscription(uuid"),
      M.indexOf("'app.subscription_terms_at(uuid"),
    );
    for (const name of [...SIGNATURE_CHANGED, ...NEW_PUBLIC]) expect(grants, name).toContain(`'${name}(`);
    const privateList = M.slice(M.indexOf("'app.subscription_terms_at(uuid"));
    for (const name of NEW_APP.filter((n) => n !== 'app.plan_change_requests_guard')) {
      expect(privateList, name).toContain(`'${name}(`);
    }
    expect(M).toContain("execute format('revoke all on function %s from public, anon, authenticated', f);");
    expect(M).toContain("execute format('grant execute on function %s to service_role', f);");
    expect(M).toContain('revoke all on function app.plan_change_requests_guard() from public, anon, authenticated;');
    expect(M).not.toMatch(/grant execute[^;]*to[^;]*\b(anon|authenticated|public)\b/i);
  });

  it('the postcondition checks PUBLIC through the ACL and the three roles through has_function_privilege by OID', () => {
    expect(M).toContain("aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))");
    expect(M).toContain("a.grantee = 0 and a.privilege_type = 'EXECUTE'");
    expect(M).toContain("has_function_privilege('anon', v_oid, 'EXECUTE')");
    expect(M).toContain("has_function_privilege('authenticated', v_oid, 'EXECUTE')");
    expect(M).toContain("has_function_privilege('service_role', v_oid, 'EXECUTE')");
    expect(M).not.toMatch(/has_function_privilege\('public'/);
  });
});

describe('migration 3800: data, switch and tables', () => {
  const M = noComments(RAW);
  it('writes only the terms backfill and the switch row at top level', () => {
    const writes = [...topLevel(M).matchAll(/\b(insert into|update|delete from|truncate)\s+([a-z_]+\.[a-z_]+)/gi)].map(
      (m) => `${m[1].toLowerCase()} ${m[2]}`,
    );
    expect(writes.sort()).toEqual(['insert into app.feature_flags', 'insert into public.subscription_terms']);
  });

  it('creates plan_changes off with a plain insert and never turns it on', () => {
    expect(ws(M)).toContain("insert into app.feature_flags (key, enabled, note) values ('plan_changes', false,");
    expect(M).not.toMatch(/on conflict[^;]*feature_flags|update app\.feature_flags/i);
    expect(M).not.toMatch(/'plan_changes',\s*true/);
    expect(M).not.toMatch(/credit_rollover'?,\s*true|signup_credits'?,\s*true/);
  });

  it('customer entry points check the switch first; lifecycle paths do not read it', () => {
    const begin = ws(bodyOf(noComments(def(RAW, 'public.begin_plan_change'))));
    expect(begin.slice(begin.indexOf('begin '))).toMatch(
      /^begin if not app\.feature_enabled\('plan_changes'\) then raise exception 'FEATURE_DISABLED/,
    );
    const confirm = ws(bodyOf(noComments(def(RAW, 'public.confirm_plan_change'))));
    expect(confirm.slice(confirm.indexOf('begin '))).toMatch(/^begin if not app\.feature_enabled\('plan_changes'\)/);
    expect(noComments(def(RAW, 'public.withdraw_plan_change'))).toMatch(
      /if p_actor is not null then\s+if not app\.feature_enabled\('plan_changes'\)/,
    );
    for (const name of [
      'app.try_accept_plan_change',
      'public.record_plan_change_schedule',
      'public.fail_plan_change',
      'public.mark_plan_change_released',
      'public.audit_plan_change_schedule',
      'public.sweep_plan_changes',
      'public.resolve_stalled_plan_change',
      'app.withdraw_plan_change_for_payment',
    ]) {
      expect(def(RAW, name), name).not.toContain("feature_enabled('plan_changes')");
    }
  });

  it('both tables have RLS, an admin select policy, no customer writes and append-only guards', () => {
    expect(M).toContain("foreach t in array array['plan_change_requests', 'subscription_terms'] loop");
    expect(M).toContain("execute format('alter table public.%I enable row level security', t);");
    expect(M).toContain("execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);");
    expect(M).toContain("execute format('grant select on public.%I to authenticated, service_role', t);");
    expect(M).toContain("app.has_org_role(organisation_id, ''admin'')");
    expect(M).toMatch(
      /create unique index plan_change_requests_schedule_owner_idx[^;]*where schedule_owned_from is not null and schedule_owned_until is null;/,
    );
    expect(M).toMatch(
      /create unique index plan_change_requests_subscription_owner_idx[^;]*where schedule_owned_from is not null and schedule_owned_until is null;/,
    );
    expect(M).toMatch(
      /create unique index plan_change_requests_schedule_creator_idx[^;]*where stripe_schedule_id is not null and supersedes_request_id is null;/,
    );
    expect(M).toMatch(
      /foreign key \(supersedes_request_id, stripe_schedule_id\) references public\.plan_change_requests \(id, stripe_schedule_id\)/,
    );
  });
});

describe('sweep batches (§8.5): no head-of-line blocking', () => {
  it('pending and unreleased lists rotate every UTC hour; open keeps the nearest renewal first; all bounded to 50', () => {
    const body = ws(noComments(def(RAW, 'public.sweep_plan_changes')));
    const rotate = "order by md5(id::text || to_char(v_now at time zone 'UTC', 'YYYYMMDDHH24')), id limit 50";
    expect(body.split(rotate).length - 1).toBe(2);
    expect(body).toContain("where status = 'open' order by effective_at, id limit 50");
    expect(body).not.toMatch(/order by (requested_at|status_changed_at)/);
  });
});

describe('rollback 3800 (M-2 static)', () => {
  const RB = noComments(RB_RAW);
  it('refuses before changing anything once a request or a plan_change terms row exists', () => {
    const guard = RB.indexOf('M7_4B_ROLLBACK_CHECK_FAILED');
    expect(guard).toBeGreaterThan(0);
    expect(RB).toContain('exists (select 1 from public.plan_change_requests)');
    expect(RB).toContain("exists (select 1 from public.subscription_terms where source = 'plan_change')");
    const firstChange = Math.min(
      ...['drop ', 'create function', 'create or replace', 'delete from'].map((k) => {
        const i = RB.indexOf(k);
        return i < 0 ? Infinity : i;
      }),
    );
    expect(guard).toBeLessThan(firstChange);
  });

  it('restores the exact pre-3800 definitions verbatim and re-applies their permissions', () => {
    for (const name of Object.keys(REPLACED)) {
      let want = previous(name);
      if (SIGNATURE_CHANGED.includes(name)) want = want.replace(/^create (or replace )?function/, 'create function');
      expect(RB_RAW, name).toContain(want);
    }
    for (const name of SIGNATURE_CHANGED) {
      expect(RB.indexOf(`drop function ${name}(`), name).toBeLessThan(RB.indexOf(`create function ${name}(`));
    }
    expect(RB).toContain("execute format('grant execute on function %s to service_role', f);");
    expect(RB).toContain("delete from app.feature_flags where key = 'plan_changes' and not enabled;");
    expect(RB).toContain("aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))");
    expect(RB).not.toMatch(/drop function if exists/i);
  });
});
