/**
 * N10-1 performance protocol revision 2: pure checks shared by the instrument
 * (tests/perf/n10-wrapper.test.ts) and its unit tests. No file, network or database access here:
 * every function takes values and returns a decision, so the refusals can be tested without a stack.
 *
 * Protocol: docs/reviews/n10-1-performance-protocol.md §3 (environment and refusals).
 */

/** The disposable stack's pinned ports (protocol §3). The existing local stack's are never accepted. */
export const DISPOSABLE = { host: ['127.0.0.1', 'localhost'], dbPort: 55322, apiPort: 55321 };
export const FORBIDDEN_PORTS = [54321, 54322, 54324];

/** The four variables that must be supplied explicitly by the operator (never from .env.local). */
export const REQUIRED_ENV = ['TEST_DATABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];

export const MIGRATION = '20261219003880';
export const SWITCHES_OFF = ['credit_rollover', 'plan_changes', 'signup_credits'];

/**
 * The six measured functions at migration 3880: identity signature -> md5(pg_get_functiondef).
 * Pinned from the disposable database at 3880 (read-only query of protocol §3). Any other signature,
 * an overload, a missing function or a different definition is refused.
 */
export const PINNED_FUNCTIONS = {
  'app.admin_adjust_credits_impl(p_org uuid, p_admin uuid, p_quantity integer, p_reason text, p_key text)': '1719581437a4cc26e36e5eb2746df0fb',
  'app.cancel_job_impl(p_job_id uuid, p_admin uuid, p_reason text)': '959de7890cd2c40b7c3d9a78b2622f3f',
  'app.record_privileged_call(p_admin uuid, p_fn text, p_org uuid, p_target jsonb)': 'b7989a89b4e6496a68d101fec183c3f6',
  'app.require_platform_admin_session(p_fresh_mfa interval)': 'b83008a2e81c704d4762af81b79c694a',
  'public.admin_adjust_credits(p_org uuid, p_quantity integer, p_reason text, p_key text)': 'f6be016700e1575b02646634156ebd49',
  'public.cancel_job(p_job_id uuid, p_reason text)': '216b827731a245bd4c5404f1ca6a3333',
};

/** The read-only SQL of the database-state check (protocol §3). Run before the evidence directory exists and again before COMPLETED.json. */
export const STATE_SQL = {
  migration: `select max(version) v from supabase_migrations.schema_migrations`,
  switches: `select key, enabled from app.feature_flags order by key`,
  functions: `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                     md5(pg_get_functiondef(p.oid)) md5
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where (n.nspname = 'public' and p.proname in ('admin_adjust_credits','cancel_job'))
                  or (n.nspname = 'app' and p.proname in ('admin_adjust_credits_impl','cancel_job_impl',
                                                           'require_platform_admin_session','record_privileged_call'))
               order by 1`,
};

/**
 * Read-only detection of an earlier run's artefacts on this database (protocol §7). Every marker is
 * written only by this instrument: the `n10perf_` idempotency key, the `n10-perf-` user e-mails and the
 * pin reason. A database reset removes them, so absence proves nothing about other databases.
 */
export const ARTEFACT_SQL = `select
   (select count(*) from public.credit_transactions where idempotency_key like 'n10perf\\_%')::int as ledger_rows,
   (select count(*) from auth.users where email like 'n10-perf-%')::int as perf_users,
   (select count(*) from public.platform_admin_changes where reason like 'N10 performance instrument%')::int as pin_changes`;

/**
 * Same-stack selection (protocol §3). Read-only. Three Auth-readable users are chosen deterministically and
 * independently: the oldest, then the newest of the rest, then the lowest md5(id) of the rest. "Auth-readable"
 * here means that the columns known to make Auth answer 500 on this database (`aud`, `role` and the token and
 * change columns) are set: legacy rows inserted directly by older test helpers have NULL token columns (they are
 * never repaired and never selected). Any other unreadable data on a selected user makes Auth answer non-200, and
 * the check then refuses; it never skips to another user. The instrument's own `n10-perf-` users and deleted users are excluded. Errors are
 * never skipped: every selected user must then be confirmed, or the check refuses.
 */
export const STACK_SAMPLE = 3;
export const STACK_PICKS = ['oldest', 'newest', 'hash'];
export const STACK_SELECT_SQL = `with r as (
  select id, email, created_at from auth.users
   where email is not null and email <> '' and email not like 'n10-perf-%' and deleted_at is null
     and aud is not null and role is not null
     and confirmation_token is not null and recovery_token is not null
     and email_change_token_new is not null and email_change_token_current is not null and email_change is not null
     and phone_change is not null and phone_change_token is not null and reauthentication_token is not null),
 a as (select id, email from r order by created_at asc, id asc limit 1),
 b as (select id, email from r where id not in (select id from a) order by created_at desc, id desc limit 1),
 c as (select id, email from r where id not in (select id from a union all select id from b) order by md5(id::text), id limit 1)
select 'oldest' pick, id::text, email from a
union all select 'newest', id::text, email from b
union all select 'hash', id::text, email from c`;
/** Re-reads the selected users by id through the database URL, after the Auth lookups. */
export const STACK_CONFIRM_SQL = `select id::text, email from auth.users where id = any($1::uuid[]) order by id`;
/** Confirms that the absent-user probe id does not exist in this database. */
export const ABSENT_SQL = `select count(*)::int n from auth.users where id = $1::uuid`;

function parseUrl(u) {
  try {
    return new URL(u);
  } catch {
    return null;
  }
}

function jwtRole(token) {
  if (typeof token !== 'string' || !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).role ?? null;
  } catch {
    return null;
  }
}

/**
 * Environment refusal (R2-03, R2-10). `env` must be the operator's process environment BEFORE any
 * module that loads .env.local is imported. Returns a list of problems; empty means accepted.
 */
export function checkEnvironment(env) {
  const problems = [];
  for (const k of REQUIRED_ENV) if (!env[k]) problems.push(`${k} is not set explicitly`);
  if (problems.length) return problems;
  // pg reads PGOPTIONS, PGHOST, PGPORT and other PG* variables when the URL does not set them: refuse any (L2).
  for (const k of Object.keys(env).filter((x) => /^PG[A-Z]/.test(x)).sort()) problems.push(`${k} is set; no PG* variable is allowed`);
  // new URL() trims whitespace that pg-connection-string treats differently: refuse any whitespace (L1).
  for (const k of ['TEST_DATABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL']) if (/\s/.test(env[k])) problems.push(`${k} contains whitespace`);
  if (problems.length) return problems;
  const db = parseUrl(env.TEST_DATABASE_URL);
  const api = parseUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  if (!db || !/^postgres(ql)?:$/.test(db.protocol)) problems.push('TEST_DATABASE_URL is not a postgres URL');
  if (!api || api.protocol !== 'http:') problems.push('NEXT_PUBLIC_SUPABASE_URL is not an http URL');
  if (problems.length) return problems;
  if (!DISPOSABLE.host.includes(db.hostname)) problems.push('database host is not local');
  if (!DISPOSABLE.host.includes(api.hostname)) problems.push('API host is not local');
  if (db.hostname !== api.hostname) problems.push('database and API hosts differ');
  const dbPort = Number(db.port);
  const apiPort = Number(api.port);
  if (FORBIDDEN_PORTS.includes(dbPort) || FORBIDDEN_PORTS.includes(apiPort)) problems.push('a port of the existing local stack is used');
  if (dbPort !== DISPOSABLE.dbPort) problems.push(`database port is not ${DISPOSABLE.dbPort}`);
  if (apiPort !== DISPOSABLE.apiPort) problems.push(`API port is not ${DISPOSABLE.apiPort}`);
  if (api.pathname !== '/' || api.search || api.hash) problems.push('API URL has a path or query');
  // pg lets ?host=, ?port= and ?options= override the authority or session settings: refuse any query (F1).
  if (db.search || db.hash) problems.push('database URL has a query or fragment');
  if (jwtRole(env.NEXT_PUBLIC_SUPABASE_ANON_KEY) !== 'anon') problems.push('NEXT_PUBLIC_SUPABASE_ANON_KEY is not an anon JWT');
  if (jwtRole(env.SUPABASE_SERVICE_ROLE_KEY) !== 'service_role') problems.push('SUPABASE_SERVICE_ROLE_KEY is not a service_role JWT');
  return problems;
}

/** Database state decision (M2, R2-05). `state` = { latest_migration, switches: {key: bool}, functions: [{sig, md5}] }. */
export function checkDatabaseState(state) {
  const problems = [];
  if (state?.latest_migration !== MIGRATION) problems.push(`latest migration is ${state?.latest_migration}, not ${MIGRATION}`);
  for (const k of SWITCHES_OFF) if (state?.switches?.[k] !== false) problems.push(`switch ${k} is not off`);
  const fns = Array.isArray(state?.functions) ? state.functions : [];
  const seen = new Map(fns.map((f) => [f.sig, f.md5]));
  if (seen.size !== fns.length) problems.push('a measured function signature appears twice');
  for (const [sig, md5] of Object.entries(PINNED_FUNCTIONS)) {
    if (!seen.has(sig)) problems.push(`function missing: ${sig}`);
    else if (seen.get(sig) !== md5) problems.push(`function definition differs: ${sig}`);
  }
  for (const sig of seen.keys()) if (!(sig in PINNED_FUNCTIONS)) problems.push(`unexpected function: ${sig}`);
  return problems;
}

/** Two state snapshots are the same state (R2-04: re-check before COMPLETED.json). */
export function sameState(a, b) {
  return JSON.stringify(normaliseState(a)) === JSON.stringify(normaliseState(b));
}
function normaliseState(s) {
  return {
    latest_migration: s?.latest_migration ?? null,
    switches: Object.fromEntries(Object.entries(s?.switches ?? {}).sort(([x], [y]) => (x < y ? -1 : 1))),
    functions: [...(s?.functions ?? [])].map((f) => [f.sig, f.md5]).sort(),
  };
}

/** Earlier-run artefacts (R2-08). `counts` = one ARTEFACT_SQL row. */
export function checkArtefacts(counts) {
  const problems = [];
  for (const k of ['ledger_rows', 'perf_users', 'pin_changes']) {
    if (!Number.isInteger(counts?.[k])) problems.push(`artefact count ${k} unreadable`);
    else if (counts[k] !== 0) problems.push(`earlier run artefacts present: ${k} = ${counts[k]}`);
  }
  return problems;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isEmail = (x) => typeof x === 'string' && x.length > 0;

/**
 * Same-stack and key decision (R2-03; revised for legacy NULL-token users), read-only. Input:
 *   health     status of GET /auth/v1/health with the anon key (must be 200)
 *   selected   rows of STACK_SELECT_SQL: exactly STACK_SAMPLE users { pick, id, email }, picks as STACK_PICKS
 *   service    for each selected user, in order: { status, body } of GET /auth/v1/admin/users/<id> with the service key
 *   anon       for each selected user, in order: { status, body } of the same request with the anon key: must be 403
 *              with error_code 'not_admin', which Auth returns only for a correctly signed non-admin token of this
 *              stack (a forged or foreign key gets 'bad_jwt')
 *   confirmed  rows of STACK_CONFIRM_SQL for the selected ids, read after the Auth lookups
 *   absent     { id, dbCount, status }: a random id, ABSENT_SQL count (must be 0), service-key lookup status (must be 404)
 * Every selected user must match in id and e-mail in the database and in Auth; nothing is skipped. Two independently
 * created stacks cannot share three random user ids with the same e-mails, so agreement shows one stack. A second
 * stack restored from a copy of this database could not be told apart (protocol §3).
 */
export function checkSameStack(input) {
  const p = [];
  if (!isObject(input)) return ['same-stack input is malformed: not one stack can be shown'];
  const { health, selected, service, anon, confirmed, absent } = input;
  if (health !== 200) p.push(`Auth health returned ${health}`);
  if (!Array.isArray(selected) || !Array.isArray(service) || !Array.isArray(anon) || !Array.isArray(confirmed))
    return [...p, 'same-stack input is malformed: not one stack can be shown'];
  if (selected.length < STACK_SAMPLE) p.push(`fewer than ${STACK_SAMPLE} Auth-readable users selected (${selected.length}): one stack cannot be shown`);
  if (selected.length > STACK_SAMPLE) p.push(`more than ${STACK_SAMPLE} users selected (${selected.length}): ambiguous selection`);
  const wellFormed = selected.every((u) => isObject(u) && typeof u.id === 'string' && UUID.test(u.id) && isEmail(u.email));
  if (!wellFormed) return [...p, 'a selected database user record is malformed or missing'];
  if (selected.map((u) => u.pick).join() !== STACK_PICKS.slice(0, selected.length).join()) p.push('selected users are not the oldest, newest and hash picks in order: ambiguous selection');
  if (new Set(selected.map((u) => u.id)).size !== selected.length) p.push('a user was selected twice: ambiguous selection');
  if (selected.some((u) => u.email.startsWith('n10-perf-'))) p.push('a performance-instrument user was selected');
  if (service.length !== selected.length || anon.length !== selected.length) return [...p, 'Auth lookups do not match the selected users one to one: ambiguous result'];
  selected.forEach((u, k) => {
    const s = service[k];
    if (!isObject(s) || s.status !== 200) p.push(`service-key lookup of the ${u.pick} user returned ${isObject(s) ? s.status : 'nothing'}`);
    else if (!isObject(s.body) || typeof s.body.id !== 'string' || typeof s.body.email !== 'string') p.push(`service-key lookup of the ${u.pick} user returned a malformed body`);
    else {
      if (s.body.id !== u.id) p.push(`the ${u.pick} user's id differs between database and Auth: not one stack`);
      if (s.body.email !== u.email) p.push(`the ${u.pick} user's e-mail differs between database and Auth: not one stack`);
    }
    const a = anon[k];
    if (isObject(a) && a.status === 200) p.push(`the anon key was accepted by Auth admin for the ${u.pick} user`);
    else if (!isObject(a) || a.status !== 403 || !isObject(a.body) || a.body.error_code !== 'not_admin')
      p.push(`anon-key lookup of the ${u.pick} user returned ${isObject(a) ? `${a.status} ${isObject(a.body) ? a.body.error_code : ''}`.trim() : 'nothing'}, not 403 not_admin: the anon key is not a valid key of this stack`);
    const rows = confirmed.filter((r) => isObject(r) && r.id === u.id);
    if (rows.length === 0) p.push(`the ${u.pick} user's database record is missing on re-read`);
    else if (rows.length > 1) p.push(`the ${u.pick} user's database record is ambiguous on re-read`);
    else if (rows[0].email !== u.email) p.push(`the ${u.pick} user's e-mail changed in the database on re-read`);
  });
  if (confirmed.length !== new Set(selected.map((u) => u.id)).size) p.push('the database re-read returned unexpected records: ambiguous result');
  if (!isObject(absent) || typeof absent.id !== 'string' || !UUID.test(absent.id)) p.push('absent-user probe is malformed');
  else {
    if (selected.some((u) => u.id === absent.id)) p.push('absent-user probe id was selected: ambiguous result');
    if (absent.dbCount !== 0) p.push(`absent-user probe id found in the database (${absent.dbCount}): ambiguous result`);
    if (absent.status !== 404) p.push(`service-key lookup of an id absent from the database returned ${absent.status}, not 404: not one stack`);
  }
  return p;
}
