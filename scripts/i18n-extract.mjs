#!/usr/bin/env node
/**
 * Collects the interface strings from the source code (docs/architecture/i18n.md).
 *
 *   node scripts/i18n-extract.mjs                  writes lib/i18n/source-keys.json and client-keys.json
 *   node scripts/i18n-extract.mjs --check          writes nothing; compares the catalogues in
 *                                                  lib/i18n/messages. Exit 1: placeholder or plural error
 *   add --verbose to list every missing key, unused key and untranslated text
 *
 * Collected: t('…'), t.n(count, 'one', 'other'), and the string values of literals marked i18n in a
 * block comment. "Client" means: in a 'use client' file or in a module such a file imports.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIRS = ['app', 'components', 'lib'];
const MESSAGES = 'lib/i18n/messages';
const MARK = /\/\*\s*i18n\s*\*\//g;
/** Properties of a marked constant that hold code values, not text. */
const CODE_PROPERTY =
  /^(href|id|key|icon|slug|tone|variant|className|type|name|value|code|status|kind|testId|data-.*)$/;
const TEXT_ATTRIBUTE =
  /^(aria-label|aria-description|aria-roledescription|placeholder|title|alt|label|hint|description|pendingText)$/;
/** Words that stay as they are in every language. */
const KEPT = /\b(PIF|PIFs|PIF Studio|CPSR|CPSRs|INCI|CAS|GMP|PDF|GB|NI|EU|UK|SHA-256)\b/g;

const EITHER = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];

const unwrap = (n) => {
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression;
  return n;
};

/** Every text an expression can have, or null when it is not made of literals only. */
function literals(node) {
  const n = unwrap(node);
  if (ts.isStringLiteralLike(n)) return [n.text];
  const both = (a, b) => {
    const [x, y] = [literals(a), literals(b)];
    return x && y ? [...x, ...y] : null;
  };
  if (ts.isConditionalExpression(n)) return both(n.whenTrue, n.whenFalse);
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    if (EITHER.includes(op)) return both(n.left, n.right);
    if (op === ts.SyntaxKind.PlusToken) {
      const [x, y] = [literals(n.left), literals(n.right)];
      return x?.length === 1 && y?.length === 1 ? [x[0] + y[0]] : null;
    }
  }
  return null;
}

/** The literal a marker belongs to: the one it stands before, the one it is in, or that of its line. */
function markedLiteral(sf, pos) {
  const isTarget = (n) =>
    ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || ts.isStringLiteralLike(n);
  let before, inside;
  const visit = (n) => {
    if (isTarget(n)) {
      if (n.getFullStart() <= pos && pos < n.getStart(sf)) before ??= n;
      else if (n.getStart(sf) < pos && pos < n.end) inside = n;
    }
    if (n.getFullStart() <= pos && pos < n.end) ts.forEachChild(n, visit);
  };
  visit(sf);
  // `[ /* i18n */ { … }, { … } ]`: the whole list or object, not its first entry.
  if (inside && !ts.isStringLiteralLike(inside) && !sf.text.slice(inside.getStart(sf) + 1, pos).trim()) return inside;
  // `before` also matches the first value inside a marked literal: `{ /* i18n */ 'a': …`.
  if (inside && (!before || (before.pos >= inside.getStart(sf) && ts.isStringLiteralLike(before)))) return inside;
  if (before) return before;
  const line = (p) => sf.getLineAndCharacterOfPosition(p).line;
  let sameLine;
  const scan = (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer && n.end <= pos && line(n.end) === line(pos))
      sameLine = unwrap(n.initializer);
    ts.forEachChild(n, scan);
  };
  scan(sf);
  return sameLine;
}

/** Not a link, and not an upper-case code such as PRODUCT.NAME. */
const isText = (s) => /\p{L}/u.test(s) && !/^(\/|#|https?:|mailto:)/.test(s) && !/^[A-Z0-9]+([._][A-Z0-9]+)+$/.test(s);

function textsIn(node, out = []) {
  const n = unwrap(node);
  const found = literals(n);
  if (found) out.push(...found.filter(isText));
  else if (ts.isArrayLiteralExpression(n)) {
    // In a `['code', 'Label']` pair only the label is text.
    const [first, second] = n.elements.map((e) => literals(e)?.[0]);
    const pair = n.elements.length === 2 && /^[a-z_]+$/.test(first ?? '') && /^\p{Lu}/u.test(second ?? '');
    n.elements.slice(pair ? 1 : 0).forEach((e) => textsIn(e, out));
  } else if (ts.isObjectLiteralExpression(n))
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const name = ts.isStringLiteralLike(p.name) || ts.isIdentifier(p.name) ? p.name.text : '';
      // A map from a code to its label ({ draft: 'Draft' }) may use these names as codes: then the
      // value is a text with a capital letter or a space.
      const value = literals(p.initializer);
      if (CODE_PROPERTY.test(name) && value && !value.some((v) => /^\p{Lu}|\s/u.test(v))) continue;
      textsIn(p.initializer, out);
    }
  return out;
}

/** The parts of `a ?? b`, `a || b` and `c ? a : b` that are not plain text. */
function sources(node) {
  const n = unwrap(node);
  if (literals(n)) return [];
  if (ts.isConditionalExpression(n)) return [...sources(n.whenTrue), ...sources(n.whenFalse)];
  if (ts.isBinaryExpression(n) && EITHER.includes(n.operatorToken.kind))
    return [...sources(n.left), ...sources(n.right)];
  return [n];
}

/** The plain texts an expression can have, also when it has other parts: 'B' in `x ?? 'B'`. */
function partialLiterals(node) {
  const n = unwrap(node);
  const all = literals(n);
  if (all) return all;
  if (ts.isConditionalExpression(n)) return [...partialLiterals(n.whenTrue), ...partialLiterals(n.whenFalse)];
  return ts.isBinaryExpression(n) && EITHER.includes(n.operatorToken.kind)
    ? [...partialLiterals(n.left), ...partialLiterals(n.right)]
    : [];
}

/** The constant behind `LABEL[x]`, `STEPS[0].title` or `LABEL`; undefined for other expressions. */
const rootName = (node) => {
  let n = unwrap(node);
  while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isNonNullExpression(n))
    n = unwrap(n.expression);
  return ts.isIdentifier(n) ? n.text : undefined;
};

/** The last property: "label" for `item.label`. */
const propertyName = (node) => {
  const n = unwrap(node);
  return ts.isPropertyAccessExpression(n) ? n.name.text : undefined;
};

/** Property names of a marked literal whose values are text. */
function textProperties(node, out = new Set()) {
  const n = unwrap(node);
  if (ts.isArrayLiteralExpression(n)) n.elements.forEach((e) => textProperties(e, out));
  if (ts.isObjectLiteralExpression(n))
    for (const p of n.properties)
      if (ts.isPropertyAssignment(p)) {
        if (ts.isIdentifier(p.name) && literals(p.initializer)) out.add(p.name.text);
        textProperties(p.initializer, out);
      }
  return out;
}

/** Reads one file. Exported for the unit tests. */
export function extractFromSource(text, file = 'file.tsx') {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const at = (n) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const result = {
    keys: [],
    marked: [],
    markedProperties: [],
    unresolved: [],
    untranslated: [],
    imports: [],
    directive: null,
  };

  const first = sf.statements[0];
  if (first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression))
    result.directive = first.expression.text;

  for (const m of text.matchAll(MARK)) {
    const literal = markedLiteral(sf, m.index);
    if (!literal) {
      result.unresolved.push({ at: `${file}:${sf.getLineAndCharacterOfPosition(m.index).line + 1}`, code: m[0] });
      continue;
    }
    result.keys.push(...textsIn(literal).map((key) => ({ key })));
    result.markedProperties.push(...textProperties(literal));
    let owner = literal.parent;
    while (owner && !ts.isVariableDeclaration(owner)) owner = owner.parent;
    if (owner && ts.isIdentifier(owner.name)) result.marked.push(owner.name.text);
  }

  const notText = (s) => !/\p{L}{2,}/u.test(s.replace(KEPT, ''));
  const visit = (n) => {
    if (
      (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(n) && !n.isTypeOnly && n.moduleSpecifier)
    )
      result.imports.push(n.moduleSpecifier.text);
    if (ts.isCallExpression(n)) {
      // t('…') and (await getT())('…').
      const plain =
        (ts.isIdentifier(n.expression) && n.expression.text === 't') ||
        n.expression.getText(sf).replace(/\s/g, '') === '(awaitgetT())';
      const plural =
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'n' &&
        ts.isIdentifier(n.expression.expression) &&
        n.expression.expression.text === 't';
      // t(200) is another helper (lib/pif/steps.ts), not a translation.
      if (plain && n.arguments[0] && !ts.isNumericLiteral(n.arguments[0])) {
        const arg = n.arguments[0];
        result.keys.push(...partialLiterals(arg).map((key) => ({ key })));
        for (const part of sources(arg))
          result.unresolved.push({
            at: at(n),
            code: n.getText(sf).slice(0, 100),
            file,
            constant: rootName(part),
            property: propertyName(part),
          });
      }
      if (plural) {
        const [one, other] = [n.arguments[1], n.arguments[2]].map((a) => a && literals(a));
        if (one?.length === 1 && other?.length === 1) result.keys.push({ key: other[0], one: one[0] });
        else result.unresolved.push({ at: at(n), code: n.getText(sf).slice(0, 100) });
      }
    }
    if (ts.isJsxText(n) && !notText(n.text))
      result.untranslated.push({ at: at(n), text: n.text.trim().replace(/\s+/g, ' ') });
    if (ts.isJsxAttribute(n) && n.initializer && TEXT_ATTRIBUTE.test(n.name.getText(sf))) {
      const value = ts.isJsxExpression(n.initializer) ? n.initializer.expression : n.initializer;
      const found = value && literals(value)?.filter((s) => !notText(s));
      if (found?.length)
        result.untranslated.push({ at: at(n), text: `${n.name.getText(sf)}="${found.join('" / "')}"` });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return result;
}

const sourceFiles = (dir) =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });

function resolveImport(from, spec, files) {
  if (!spec.startsWith('@/') && !spec.startsWith('.')) return null;
  const base = spec.startsWith('@/') ? spec.slice(2) : path.posix.join(path.posix.dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((f) => files.has(f));
}

/** Reads the whole application. */
export function extractProject() {
  const files = new Map(
    SOURCE_DIRS.flatMap(sourceFiles)
      .sort()
      .map((f) => [f, extractFromSource(fs.readFileSync(path.join(ROOT, f), 'utf8'), f)]),
  );

  const client = new Set();
  const queue = [...files].filter(([, r]) => r.directive === 'use client').map(([f]) => f);
  while (queue.length) {
    const f = queue.pop();
    if (client.has(f) || files.get(f).directive === 'use server') continue;
    client.add(f);
    for (const spec of files.get(f).imports) {
      const next = resolveImport(f, spec, files);
      if (next) queue.push(next);
    }
  }

  const keys = new Map();
  for (const [f, r] of files)
    for (const { key, one } of r.keys) {
      const k = keys.get(key) ?? { key, plural: false, client: false };
      if (one !== undefined) Object.assign(k, { plural: true, one });
      k.client ||= client.has(f);
      keys.set(key, k);
    }
  const marked = new Set([...files.values()].flatMap((r) => r.marked));
  // `t(item.label)` in a loop: readable when this file, or one it imports, marks a literal with `label`.
  const fromMarked = ({ file, property }) =>
    property &&
    [file, ...files.get(file).imports.map((spec) => resolveImport(file, spec, files))].some(
      (f) => f && files.get(f).markedProperties.includes(property),
    );
  const all = (name) => [...files.values()].flatMap((r) => r[name]);
  return {
    keys: [...keys.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
    unresolved: all('unresolved').filter((u) => !(marked.has(u.constant) || (u.file && fromMarked(u)))),
    untranslated: all('untranslated').filter((u) => !u.at.startsWith('app/global-error.tsx')),
  };
}

const placeholders = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

/** True when a plural category means exactly one number, so a translation may write it as a word. */
function singleNumber(rules, category) {
  let n = 0;
  for (let i = 0; i <= 1000 && n < 2; i++) if (rules.select(i) === category) n++;
  return n === 1;
}

/** Compares one catalogue with the source keys. `errors` break the page text; the rest falls back to English. */
export function checkCatalogue(locale, messages, keys) {
  const source = new Map(keys.map((k) => [k.key, k]));
  const rules = new Intl.PluralRules(locale);
  const { pluralCategories } = rules.resolvedOptions();
  const errors = [];
  const compare = (key, text, label, mayOmit = []) => {
    if (typeof text !== 'string' || !text.trim()) return errors.push(`${label}: empty text`);
    const [want, have] = [placeholders(key), placeholders(text)];
    const wrong = [
      ...want.filter((p) => !have.includes(p) && !mayOmit.includes(p)),
      ...have.filter((p) => !want.includes(p)),
    ];
    if (wrong.length) errors.push(`${label}: placeholders differ: ${wrong.map((p) => `{${p}}`).join(', ')}`);
  };
  for (const [key, value] of Object.entries(messages)) {
    const label = JSON.stringify(key);
    const plural = source.get(key)?.plural ?? typeof value === 'object';
    if (!plural) {
      compare(key, value, label);
      continue;
    }
    if (value === null || typeof value !== 'object') {
      errors.push(`${label}: needs plural forms (${pluralCategories.join(', ')})`);
      continue;
    }
    for (const c of pluralCategories)
      if (!Object.hasOwn(value, c)) errors.push(`${label}: plural form "${c}" is missing`);
    for (const [c, text] of Object.entries(value)) {
      if (!pluralCategories.includes(c)) errors.push(`${label}: "${c}" is not a plural form of ${locale}`);
      else compare(key, text, `${label} (${c})`, singleNumber(rules, c) ? ['count'] : []);
    }
  }
  return {
    errors,
    missing: keys.filter((k) => !Object.hasOwn(messages, k.key)).map((k) => k.key),
    unused: Object.keys(messages).filter((k) => !source.has(k)),
  };
}

export const readMessages = () =>
  Object.fromEntries(
    fs
      .readdirSync(path.join(ROOT, MESSAGES))
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(ROOT, MESSAGES, f), 'utf8'))]),
  );

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const generatedFiles = ({ keys }) => ({
  'lib/i18n/source-keys.json': json(keys),
  'lib/i18n/client-keys.json': json(keys.filter((k) => k.client).map((k) => k.key)),
});

function main(args) {
  const check = args.includes('--check');
  const verbose = args.includes('--verbose');
  const project = extractProject();
  const list = (title, items) => {
    console.log(`\n${title}: ${items.length}`);
    if (verbose) items.forEach((i) => console.log(`  ${i}`));
  };
  console.log(`${project.keys.length} strings, ${project.keys.filter((k) => k.client).length} used in the browser`);

  for (const [file, content] of Object.entries(generatedFiles(project))) {
    const target = path.join(ROOT, file);
    const same = fs.existsSync(target) && fs.readFileSync(target, 'utf8') === content;
    if (!check) fs.writeFileSync(target, content);
    console.log(`${file}: ${same ? 'up to date' : check ? 'OUT OF DATE, run the script without --check' : 'written'}`);
  }

  console.log(`\nt() calls the script cannot read: ${project.unresolved.length}`);
  project.unresolved.forEach((u) => console.log(`  ${u.at}  ${u.code.replace(/\s+/g, ' ')}`));
  list(
    'Text that is probably not translated (a guess)',
    project.untranslated.map((u) => `${u.at}  ${u.text}`),
  );
  if (!check) return;

  let failed = false;
  for (const [locale, messages] of Object.entries(readMessages())) {
    const { errors, missing, unused } = checkCatalogue(locale, messages, project.keys);
    console.log(`\n${locale}: ${missing.length} missing, ${unused.length} unused, ${errors.length} errors`);
    errors.forEach((e) => console.log(`  ERROR ${e}`));
    if (verbose) {
      missing.forEach((k) => console.log(`  missing ${JSON.stringify(k)}`));
      unused.forEach((k) => console.log(`  unused ${JSON.stringify(k)}`));
    }
    failed ||= errors.length > 0;
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
