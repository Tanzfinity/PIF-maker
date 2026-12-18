/**
 * Stage 7.4b Option O-1 (docs/reviews/milestone-7-stage-4b-option-o1-invoice-classification-
 * specification.md, revision 6, §13 O-T14 and the O-T6 pin and identity checks):
 *  - migration 3860 function bodies: no pattern matching, no dynamic SQL, no DDL; the isolation
 *    guard first; the helper called exactly once; the public functions hold no organisation check,
 *    lock, C-2 call, open-request rule, deferral or terms selection; the classifier only in the
 *    paid function; no fault hook;
 *  - the U-2-style guard comes first in the 3850 rollback, before any set_config;
 *  - declaration-level identity of lib/payments/webhook.ts and stripe.ts against 39e04be, with the
 *    permitted lists of §13 (N-06); emails.ts and every lib module it imports, byte-identical;
 *  - the reference module's copied declarations byte-identical to 39e04be; its handler identical
 *    after exactly one `dispatch(` → `referenceDispatch(` substitution.
 * Git objects are read with `git show` (no checkout). A shallow clone fetches the pinned commit.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const PIN = '39e04bec75e34e7e638d51d1b78534927ac4f5d3';
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const atPin = (rel: string) => git('show', `${PIN}:${rel}`);
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

const M3860 = read('supabase/migrations/20261218003860_invoice_write_classification.sql');
const RB3850 = read('supabase/rollback/20261218003850_invoice_read_context.down.sql');

function def(sql: string, name: string): string {
  const start = sql.indexOf(`create function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4);
}
/** The plpgsql body between `begin` and the final `end;` (comments removed). */
const body = (d: string) => {
  const b = noComments(d);
  return b.slice(b.indexOf('\nbegin\n') + 7, b.lastIndexOf('\nend;'));
};
const count = (s: string, sub: string) => s.split(sub).length - 1;

const PAID = def(M3860, 'public.record_subscription_invoice_paid');
const FAILED = def(M3860, 'public.record_subscription_invoice_failed');
const HELPER = def(M3860, 'app.subscription_invoice_context');
const CLASSIFY = def(M3860, 'app.classify_subscription_invoice');
const BILLED = def(M3860, 'app.billed_product_key');
const ALL = [PAID, FAILED, HELPER, CLASSIFY, BILLED];

describe('O-T14 migration 3860 bodies', () => {
  it('no pattern matching, no dynamic SQL, no DDL inside any function body', () => {
    for (const d of ALL) {
      const b = body(d);
      expect(b, d.slice(0, 60)).not.toMatch(/\b(i?like|similar\s+to)\b|~\*?\s*'/i);
      expect(b).not.toMatch(/\bexecute\b|\bformat\s*\(/i);
      expect(b).not.toMatch(/\b(create|alter|drop|grant|revoke|truncate|comment\s+on)\b/i);
    }
  });

  it('the isolation guard is the first statement of both public functions', () => {
    for (const d of [PAID, FAILED]) {
      expect(body(d).trimStart()).toMatch(
        /^if current_setting\('transaction_isolation'\) <> 'read committed' then\s+raise exception 'INVALID_ISOLATION: read committed is required' using errcode = '0A000';\s+end if;/,
      );
    }
  });

  it('the helper is called exactly once by each public function, and by nothing else', () => {
    for (const d of [PAID, FAILED]) expect(count(body(d), 'app.subscription_invoice_context(')).toBe(1);
    // Calls (`(p_…`), not the grant and postcondition lists that name the signature.
    expect(count(noComments(M3860), 'app.subscription_invoice_context(p_')).toBe(2);
  });

  it('the public functions hold no organisation check, lock, C-2 call, open-request rule, deferral or terms selection', () => {
    for (const d of [PAID, FAILED]) {
      const b = body(d);
      for (const banned of [
        'lock_balance',
        'for update',
        'for share',
        'organisation_id',
        'FORBIDDEN',
        'NOT_FOUND',
        'invoice_classification_context',
        'subscription_observation_context',
        'plan_change_requests',
        'MULTIPLE_OPEN_REQUESTS',
        'PLAN_CHANGE_IN_TRANSITION',
        'subscription_terms',
        'effective_at',
      ]) {
        expect(b.includes(banned), `${banned} in ${d.slice(16, 60)}`).toBe(false);
      }
    }
  });

  it('the helper owns them: organisation check before the lock, one lock, one C-2 call, then the open-request and deferral rules', () => {
    const b = body(HELPER);
    const at = (s: string) => {
      const i = b.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at('FORBIDDEN')).toBeLessThan(at('app.lock_balance(p_org)'));
    expect(at('NOT_FOUND')).toBeLessThan(at('app.lock_balance(p_org)'));
    expect(count(b, 'app.lock_balance(')).toBe(1);
    expect(at('app.lock_balance(p_org)')).toBeLessThan(at('for update'));
    expect(count(b, 'public.invoice_classification_context(')).toBe(1);
    expect(at('for update')).toBeLessThan(at('public.invoice_classification_context('));
    expect(at('public.invoice_classification_context(')).toBeLessThan(at('MULTIPLE_OPEN_REQUESTS'));
    expect(at('MULTIPLE_OPEN_REQUESTS')).toBeLessThan(at('PLAN_CHANGE_IN_TRANSITION'));
  });

  it('the classifier is called only by the paid function; billed_product_key only by the paid function', () => {
    const calls = (s: string, f: string) =>
      count(noComments(s), `${f}(p_`) - count(noComments(s), `create function ${f}(p_`);
    expect(calls(M3860, 'app.classify_subscription_invoice')).toBe(1);
    expect(count(body(PAID), 'app.classify_subscription_invoice(')).toBe(1);
    expect(calls(M3860, 'app.billed_product_key')).toBe(1);
    expect(count(body(PAID), 'app.billed_product_key(')).toBe(1);
    expect(body(FAILED)).not.toContain('classify');
  });

  it('no fault hook in the migration or in the O-1 application code', () => {
    expect(noComments(M3860)).not.toMatch(/\bfaults?\b|\bfault\s*\(/i);
    const wh = read('lib/payments/webhook.ts');
    expect(wh).not.toMatch(/from '@\/lib\/jobs\/faults'|\bfault\(/);
    expect(read('lib/payments/stripe.ts')).not.toMatch(/\bfault\(/);
  });

  it('the 3850 rollback refuses first while either O-1 function exists, before any set_config', () => {
    const b = noComments(RB3850);
    const guard = b.indexOf("p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed')");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(b.indexOf('set_config'));
    expect(guard).toBeLessThan(b.indexOf('drop function'));
    // It is the first check of the first block.
    const firstIf = b.indexOf('if ', b.indexOf('do $$'));
    expect(b.slice(firstIf, guard)).not.toContain('end if');
    expect(b).toContain('M7_4B_PERF_ROLLBACK_CHECK_FAILED: roll back 20261218003860 first');
  });
});

// ---------------------------------------------------------------------------------------------
// Declaration-level identity (N-06)
// ---------------------------------------------------------------------------------------------
type Decl = { name: string; text: string };
function parse(src: string, file: string) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const decls = new Map<string, Decl>();
  const imports = new Map<string, { text: string; names: Set<string>; typeOnly: boolean; other: string }>();
  for (const st of sf.statements) {
    const text = st.getText(sf);
    if (ts.isImportDeclaration(st)) {
      const mod = (st.moduleSpecifier as ts.StringLiteral).text;
      const cl = st.importClause;
      const names = new Set<string>();
      let other = '';
      if (cl?.namedBindings && ts.isNamedImports(cl.namedBindings)) {
        for (const e of cl.namedBindings.elements) names.add(e.getText(sf));
      } else if (cl?.namedBindings) other = cl.namedBindings.getText(sf);
      if (cl?.name) other += `default:${cl.name.text}`;
      const key = `${mod}|${cl?.isTypeOnly ? 'type' : 'value'}`;
      imports.set(key, { text, names, typeOnly: !!cl?.isTypeOnly, other });
      continue;
    }
    const names: string[] = [];
    if (
      ts.isFunctionDeclaration(st) ||
      ts.isClassDeclaration(st) ||
      ts.isInterfaceDeclaration(st) ||
      ts.isTypeAliasDeclaration(st) ||
      ts.isEnumDeclaration(st)
    ) {
      if (st.name) names.push(st.name.text);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) names.push(d.name.getText(sf));
    } else names.push(`<${ts.SyntaxKind[st.kind]}:${text.slice(0, 60)}>`);
    for (const n of names) {
      expect(decls.has(n), `duplicate top-level name ${n} in ${file}`).toBe(false);
      decls.set(n, { name: n, text });
    }
  }
  return { decls, imports };
}
const firstDiffByte = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `first differing byte at ${i}: pin=${JSON.stringify(a.slice(i, i + 40))} now=${JSON.stringify(b.slice(i, i + 40))}`;
};

const PERMITTED = {
  'lib/payments/webhook.ts': {
    changed: ['applyInvoicePaid', 'applyInvoiceFailed'],
    removed: [
      'invoiceContext',
      'deferIfAwaitingAcceptance',
      'billedProductKey',
      'InvoiceContext',
      'DEFERRAL_WINDOW_MS',
    ],
  },
  'lib/payments/stripe.ts': { changed: ['StripeApi', 'createStripeApi'], removed: [] as string[] },
} as const;

beforeAll(() => {
  try {
    git('cat-file', '-e', `${PIN}^{commit}`);
  } catch {
    // CI checks out one commit only: fetch the pinned commit (read-only, no checkout).
    git('fetch', '--no-tags', '--depth=1', 'origin', PIN);
  }
}, 120_000);

describe('O-T6 pin: declaration-level identity against 39e04be', () => {
  for (const [file, allowed] of Object.entries(PERMITTED)) {
    it(`${file}: every other declaration and import unchanged; additions only under new names`, () => {
      const pin = parse(atPin(file), file);
      const now = parse(read(file), file);
      const problems: string[] = [];
      for (const [name, d] of pin.decls) {
        const cur = now.decls.get(name);
        if (!cur) {
          if (!(allowed.removed as readonly string[]).includes(name)) problems.push(`${name}: removed`);
          continue;
        }
        if ((allowed.changed as readonly string[]).includes(name)) continue;
        if (cur.text !== d.text) problems.push(`${name}: ${firstDiffByte(d.text, cur.text)}`);
      }
      for (const name of now.decls.keys()) {
        if (!pin.decls.has(name) && name.startsWith('<')) problems.push(`new non-declaration statement ${name}`);
      }
      for (const [key, imp] of pin.imports) {
        const cur = now.imports.get(key);
        if (!cur) {
          problems.push(`import ${key}: removed`);
          continue;
        }
        if (cur.other !== imp.other) problems.push(`import ${key}: default or namespace changed`);
        for (const n of imp.names) if (!cur.names.has(n)) problems.push(`import ${key}: specifier ${n} removed`);
      }
      expect(problems).toEqual([]);
      // The permitted changes did change (the lists are not wider than needed).
      for (const name of allowed.changed) expect(now.decls.get(name)?.text, name).not.toBe(pin.decls.get(name)?.text);
    });
  }

  it('lib/payments/emails.ts and every lib module it imports transitively: byte-identical files', () => {
    const seen = new Set<string>();
    const queue = ['lib/payments/emails.ts'];
    while (queue.length) {
      const rel = queue.shift()!;
      if (seen.has(rel)) continue;
      seen.add(rel);
      const now = read(rel);
      expect(now === atPin(rel), `${rel} differs from ${PIN.slice(0, 7)}`).toBe(true);
      for (const m of now.matchAll(/from '(@\/lib\/[^']+|\.{1,2}\/[^']+)'/g)) {
        const spec = m[1];
        const base = spec.startsWith('@/') ? spec.slice(2) : path.posix.join(path.posix.dirname(rel), spec);
        const file = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => existsSync(path.join(root, f)));
        expect(file, `${rel} → ${spec}`).toBeDefined();
        queue.push(file!);
      }
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('O-T6 reference module: verbatim copies of 39e04be', () => {
  it('every copied declaration is byte-identical; the handler differs by exactly one substitution', async () => {
    const pin = parse(atPin('lib/payments/webhook.ts'), 'webhook.ts');
    const ref = parse(read('tests/support/reference/invoice-path-3850.ts'), 'invoice-path-3850.ts');
    const { REFERENCE_COPIED } = await import('../support/reference/invoice-path-3850');
    expect([...REFERENCE_COPIED].sort()).toEqual(
      [
        'rpc',
        'processed',
        'review',
        'NO_EVENT',
        'linePrice',
        'isProration',
        'invoiceSubscriptionId',
        'singleOpen',
        'invoiceContext',
        'deferIfAwaitingAcceptance',
        'billedProductKey',
        'applyInvoicePaid',
        'applyInvoiceFailed',
        'alertReview',
        'DUPLICATE_SUBSCRIPTION',
        'tally',
        'OpenPlanChange',
        'InvoiceContext',
        'InvoiceLine',
        'DEFERRAL_WINDOW_MS',
      ].sort(),
    );
    for (const name of REFERENCE_COPIED) {
      const a = pin.decls.get(name)?.text;
      const b = ref.decls.get(name)?.text;
      expect(a, `${name} at the pin`).toBeDefined();
      expect(b === a, `${name}: ${a && b ? firstDiffByte(a, b) : 'missing'}`).toBe(true);
    }
    const handler = pin.decls.get('handleStripeWebhook')!.text;
    expect(count(handler, 'dispatch(')).toBe(1);
    expect(ref.decls.get('handleStripeWebhook')!.text).toBe(handler.replace('dispatch(', 'referenceDispatch('));
    // The 39e04be reconciliation loop, verbatim, inside the reference driver.
    const loop =
      'for (const id of invoices) {\n    await tally(deps, result, id, () => applyInvoicePaid(id, deps));\n  }';
    expect(pin.decls.get('applyReconcileBatch')!.text).toContain(loop);
    expect(ref.decls.get('referenceReconcileInvoices')!.text).toContain(loop);
  });
});
