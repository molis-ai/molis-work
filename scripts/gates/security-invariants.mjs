// Gate: the security invariants document names tests that exist (specs/archive/repository-anti-corruption §4.18, W2-19).
//
// docs/system/security-invariants/ holds one row per invariant (`| S-01 | … |`), with the code that holds it and the
// tests that assert its refusal. A table of promises is only worth what is behind it, so this reads the table and checks that
//   - stable numeric or semantic IDs are unique and match their independent filename;
//   - every row names at least one test, and every test file it names exists;
//   - each test file reference in either column has a non-blank title fragment (`tests/x.test.ts`「first」「second」…);
//   - every title fragment matches a real test/it/describe call title (AST-parsed, never comments or arbitrary code lines),
//     so a renamed or deleted test cannot leave the row pointing at a stale comment;
//   - the tests in the CI column are run by CI: the file is named (or matched by a glob) in the root package.json scripts
//     `test:security` or `test:contracts`, or in .github/workflows/ci.yml, or it is an entry of the product subset that Verify runs
//     (tests/ci-product-subset.txt, read the way its runner reads it) and is not in tests/quarantine.json; a subset plan with a problem
//     of its own counts for nothing here;
//   - a Rust test of the desktop crate is named as `apps/desktop/…/file.rs`「fn_name」: each fragment is the name of a #[test] fn in
//     that file (scripts/rust-test-source.mjs), and in the CI column a blocking ci.yml job runs `native-checks.mjs rust` (cargo test);
//   - every tests/security-invariants-*.test.ts or .e2e.test.ts file is named by some row, so a new invariant test cannot sit outside
//     the table, and a tree with such a test and no document is the document having been deleted;
//   - every `.ts` file the code column names in backticks (`path.ts` or `path.ts:12`; the line is not checked) is a tracked file,
//     written in full from the repository root, and every code symbol attributed directly next to a tracked code path
//     (e.g. `` `path.ts` 的 `sym` `` or `` `path.ts`（`sym1`、`sym2`） ``) actually appears in that file.
// Not read: whether a named test's body asserts the exact refusal described in prose (that is code review; the gate rules
// themselves are self-tested in tests/security-invariants-doc.test.ts).
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainScript } from "../script-paths.mjs";
import { LIST_FILE, QUARANTINE_FILE, parseList, parseQuarantine } from "../ci-product-subset/plan.mjs";
import { DARWIN_SKIP_TEXT, hasMacOnlyCases } from "../ci-linux-probe/select.mjs";
import { rustTestSource } from "../rust-test-source.mjs";
import { RUST_CRATES, RUST_ROOT } from "./native-checks.mjs";
export const SECURITY_RECORDS = "docs/system/security-invariants/";
export const SECURITY_DOC = "docs/system/SECURITY-INVARIANTS.md";
const ROW = /^\|\s*(S-(?:\d+|[a-z][a-z0-9-]*))\s*\|/;
// A test file in backticks, then the whole run of 「…」 title fragments that follows it (none, one or several). A test file is a
// `tests/*.test.ts|mjs` file, or a Rust file of the desktop crate whose fragments are the names of its `#[test]` functions.
const TEST_FILE = String.raw`(?:tests\/[^\`\s]+\.test\.(?:ts|mjs)|${RUST_ROOT}\/[^\`\s]+\.rs)`;
const TEST_REFERENCE = new RegExp(String.raw`\`(${TEST_FILE})\`([\s\S]*?)(?=\`${TEST_FILE}\`|$)`, "g");
const RUST_FN = /^[a-z_][a-z0-9_]*$/;
const EXPECTED_COLUMNS = 5;
const CODE_COLUMN = 2;
const CI_COLUMN = 3;
const LOCAL_COLUMN = 4;

/** A test of the security table's own: its tests named `security-invariants-<slug>`, in the plain or the browser form. */
const SECURITY_TEST = /^tests\/security-invariants-[a-z0-9-]+(?:\.e2e)?\.test\.ts$/;
/** A `.ts` path in backticks, with an optional line or range; what has a space in it is a phrase, not a path. */
const CODE_PATH = /`([^`\s]+\.ts)(?::\d+(?:[-–]\d+)?)?`/g;
/** A tracked source file path in the code column that may carry attributed code symbols right after it. */
const CODE_SYMBOL_PATH = /`([^`\s]+\.(?:ts|rs|mjs|swift))(?::\d+(?:[-–]\d+)?)?`/g;
const CODE_SYMBOL_IDENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const GENERIC_CODE_WORDS = new Set([
  "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS",
  "true", "false", "null", "undefined", "home", "project", "local", "read", "write",
  "user", "agent", "mcp", "host", "none", "once", "always", "current", "default", "self",
  "path", "kind", "type", "name", "mode", "scope", "layer", "state", "status", "error",
  "value", "result", "input", "output", "index", "limit", "query", "near", "token", "secret",
  "cookie", "origin", "header", "body", "method", "url", "uri", "port", "code", "key", "id",
  "ref", "uid", "uuid", "WeakSet", "Map", "Set", "Promise", "Error", "Date", "JSON",
  "Object", "Array", "String", "Number", "Boolean", "RegExp", "URL",
]);
const DARWIN_HEADER = /^\/\/ @requires-platform darwin\r?$/u;

/** Cached per-file static analyses so repeated mutation calls in self-tests stay O(1). */
const testFileAnalysisCache = new Map();
const hasMacOnlyCache = new Map();
const codeSymbolWordCache = new Map();
const rustSourceCache = new Map();
const recordParseCache = new Map();
const snapshotIndexCache = new WeakMap();
const listPlanCache = { raw: null, parsed: null };
const quarantineCache = { raw: null, parsed: null };
const subsetCache = { list: null, quarantine: null, set: new Set() };
const packageJsonCache = { raw: null, scripts: {}, error: false };
const ciYmlCache = { raw: null, active: "", rustInCi: false, prTokens: [], macosMeta: null, scriptsRaw: null, coversCi: null, coversPrStatic: null, coversNightlyStatic: null };
const docRowCache = { text: null, hasRow: false };

function codeFileContainsSymbol(file, source, symbol) {
  let entry = codeSymbolWordCache.get(file);
  if (!entry || entry.source !== source) {
    entry = { source, found: new Map() };
    codeSymbolWordCache.set(file, entry);
  }
  let present = entry.found.get(symbol);
  if (present === undefined) {
    const parts = symbol.split(".");
    present = parts.every((part) => new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(source));
    entry.found.set(symbol, present);
  }
  return present;
}

/**
 * Extract code symbols directly attributed right after a source file path in the code column:
 *   `` `path.ts` 的 `fnA`、`fnB` ``
 *   `` `path.ts`（`fnA`、`fnB`） ``
 *   `` `path.ts` `fnA` ``
 * Prose later in the clause is ignored so non-symbol tokens (HTTP verbs, error codes, config keys) do not false-positive.
 */
function extractCitedSymbols(codeCell) {
  const out = [];
  const matches = [...codeCell.matchAll(CODE_SYMBOL_PATH)];
  const accept = (raw) => CODE_SYMBOL_IDENT.test(raw) && raw.length >= 3 && !GENERIC_CODE_WORDS.has(raw);
  const collect = (str, allowDeInside) => {
    const syms = [];
    let pos = 0;
    while (pos < str.length) {
      const lm = /^(?:\s*(?:的|[、,，/]|与|和|及)\s*|\s+)?`([^`]+)`/.exec(str.slice(pos));
      if (!lm) break;
      const raw = lm[1].trim();
      if (accept(raw)) syms.push(raw);
      pos += lm[0].length;
      const sep = allowDeInside
        ? /^\s*(?:的|[、,，/]|与|和|及)\s*/.exec(str.slice(pos))
        : /^(?:\s*(?:[、,，/]|与|和|及)\s*|\s*（\s*)/.exec(str.slice(pos));
      if (!sep) break;
      if (!allowDeInside && sep[0].includes("（")) {
        pos += sep[0].length;
        syms.push(...collect(str.slice(pos), true));
        break;
      }
      pos += sep[0].length;
    }
    return syms;
  };
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const file = match[1];
    const afterStart = match.index + match[0].length;
    const nextPathStart = i + 1 < matches.length ? matches[i + 1].index : codeCell.length;
    const rest = codeCell.slice(afterStart, nextPathStart);
    let syms = [];
    if (/^\s*的\s*`/.test(rest)) syms = collect(rest, false);
    else if (/^\s*（\s*`/.test(rest)) syms = collect(rest.replace(/^\s*（\s*/, ""), true);
    else if (/^\s+`/.test(rest)) syms = collect(rest, false);
    for (const sym of syms) out.push({ file, symbol: sym });
  }
  return out;
}

function indexSnapshotFiles(fileList) {
  let indexed = snapshotIndexCache.get(fileList);
  if (indexed) return indexed;
  const set = new Set();
  const records = [];
  const testFiles = [];
  const securityTests = [];
  for (const file of fileList) {
    set.add(file);
    if (file.startsWith(SECURITY_RECORDS) && file !== `${SECURITY_RECORDS}README.md`) records.push(file);
    if (/^tests\/[^/]+\.test\.(?:ts|mjs)$/.test(file)) testFiles.push(file);
    if (SECURITY_TEST.test(file)) securityTests.push(file);
  }
  indexed = { set, records, testFiles, securityTests };
  snapshotIndexCache.set(fileList, indexed);
  return indexed;
}

const VALID_RECORD_FILE = new RegExp(`^${SECURITY_RECORDS}S-(?:\\d+|[a-z][a-z0-9-]*)\\.md$`);

function parseRecordFile(file, raw) {
  const cached = recordParseCache.get(file);
  if (cached && cached.raw === raw) return cached.parsed;
  const lines = raw.split("\n");
  const rows = [];
  let rowCount = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const row = line.match(ROW);
    if (!row) continue;
    rowCount++;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== EXPECTED_COLUMNS) {
      rows.push({ lineNumber: index + 1, id: row[1], columnCount: cells.length, codePaths: [], codeSymbols: [], ci: [], local: [] });
      continue;
    }
    const codeCell = cells[CODE_COLUMN] ?? "";
    const codePaths = [...codeCell.matchAll(CODE_PATH)].map((match) => match[1]);
    const codeSymbols = extractCitedSymbols(codeCell);
    rows.push({
      lineNumber: index + 1,
      id: row[1],
      columnCount: cells.length,
      codePaths,
      codeSymbols,
      ci: references(cells[CI_COLUMN] ?? ""),
      local: references(cells[LOCAL_COLUMN] ?? ""),
    });
  }
  const parsed = { validFilename: VALID_RECORD_FILE.test(file), rowCount, rows };
  recordParseCache.set(file, { raw, parsed });
  return parsed;
}

function cachedHasMacOnlyCases(file, source) {
  const cached = hasMacOnlyCache.get(file);
  if (cached && cached.source === source) return cached.value;
  const value = hasMacOnlyCases(source);
  hasMacOnlyCache.set(file, { source, value });
  return value;
}

function cachedRustTestSource(file, read) {
  const source = read(file);
  if (source === null) return null;
  const cached = rustSourceCache.get(file);
  if (cached && cached.source === source) return cached.value;
  const value = rustTestSource(file, (name) => name === file ? source : read(name));
  rustSourceCache.set(file, { source, value });
  return value;
}

/**
 * AST analysis of a JS/TS test file: extracts real test/it/describe/subtest call titles (never comments or unrelated code
 * strings) alongside per-test darwin-skip metadata. Resolves aliased `node:test` imports (e.g. `m_*_test`), helper functions
 * that wrap `test(...)`, template interpolations referencing `const` / enclosing `for..of` string tables, and `t.test(...)`
 * subtests.
 */
function analyzeTestFile(file, source) {
  const cached = testFileAnalysisCache.get(file);
  if (cached && cached.source === source) return cached.analysis;
  const firstLine = source.split("\n", 1)[0] ?? "";
  const hasHeader = DARWIN_HEADER.test(firstLine);
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const testFns = new Set(["test", "it", "describe"]);
  const darwinOpts = new Set();
  const constStrings = new Map();
  const isDarwinSkipExpr = (node) => DARWIN_SKIP_TEXT.test(node.getText(sf));

  const collectLiterals = (rootNode) => {
    const lits = [];
    const walk = (n) => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) lits.push(n.text);
      else if (ts.isTemplateExpression(n)) {
        lits.push(n.head.text);
        for (const span of n.templateSpans) { lits.push(span.literal.text); walk(span.expression); }
      }
      ts.forEachChild(n, walk);
    };
    walk(rootNode);
    return lits;
  };

  const visitDecl = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "node:test") {
      const clause = node.importClause;
      if (clause?.name) testFns.add(clause.name.text);
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const orig = (el.propertyName ?? el.name).text;
          if (orig === "test" || orig === "it" || orig === "describe") testFns.add(el.name.text);
        }
      }
    }
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      const local = node.name.text;
      const mod = node.parent?.parent?.parent?.moduleSpecifier?.text ?? "";
      if ((imported === "mac" || imported === "macOnly" || imported === "darwinOnly") && mod.includes("fixtures/")) {
        darwinOpts.add(local);
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isDarwinSkipExpr(node.initializer)) darwinOpts.add(node.name.text);
      const lits = collectLiterals(node.initializer);
      if (lits.length) constStrings.set(node.name.text, lits);
    }
    ts.forEachChild(node, visitDecl);
  };
  visitDecl(sf);

  const isDirectTestCall = (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2) return false;
    const callee = node.expression;
    if (ts.isIdentifier(callee) && testFns.has(callee.text)) return true;
    if (ts.isPropertyAccessExpression(callee)) {
      if (ts.isIdentifier(callee.expression) && testFns.has(callee.expression.text)
        && ["only", "skip", "todo", "run"].includes(callee.name.text)) return true;
      // Subtest call `t.test("...", fn)` / `st.test("...", opts, fn)` inside a node:test callback
      // (requires >=2 args with a function callback so `regex.test(str)` never matches).
      const lastArg = node.arguments[node.arguments.length - 1];
      if (ts.isIdentifier(callee.expression) && callee.name.text === "test"
        && (ts.isArrowFunction(lastArg) || ts.isFunctionExpression(lastArg))) return true;
    }
    return false;
  };

  const helperFns = new Set();
  const containsTestCall = (rootNode) => {
    let found = false;
    const walk = (n) => {
      if (found) return;
      if (isDirectTestCall(n)) { found = true; return; }
      ts.forEachChild(n, walk);
    };
    walk(rootNode);
    return found;
  };
  const findHelpers = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body && containsTestCall(node.body)) helperFns.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      && containsTestCall(node.initializer.body)) helperFns.add(node.name.text);
    ts.forEachChild(node, findHelpers);
  };
  findHelpers(sf);

  const evalTitleTexts = (node, ancestors, depth = 0) => {
    if (depth > 6) return [];
    const parts = [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      parts.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      const raw = node.getText(sf);
      if (raw.length >= 2) parts.push(raw.slice(1, -1));
      let combined = node.head.text;
      parts.push(node.head.text);
      for (const span of node.templateSpans) {
        const inner = evalTitleTexts(span.expression, ancestors, depth + 1);
        parts.push(...inner, span.literal.text);
        combined += (inner.length ? inner.join(" ") : "${...}") + span.literal.text;
      }
      parts.push(combined);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = evalTitleTexts(node.left, ancestors, depth + 1);
      const right = evalTitleTexts(node.right, ancestors, depth + 1);
      parts.push(...left, ...right, left.join(" ") + right.join(" "));
    } else if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const rootIdent = ts.isIdentifier(node) ? node.text : ts.isIdentifier(node.expression) ? node.expression.text : null;
      if (rootIdent && constStrings.has(rootIdent)) parts.push(...constStrings.get(rootIdent));
      for (const anc of ancestors) {
        if (ts.isForOfStatement(anc)) {
          parts.push(...collectLiterals(anc.expression));
          if (ts.isIdentifier(anc.expression) && constStrings.has(anc.expression.text)) {
            parts.push(...constStrings.get(anc.expression.text));
          }
        }
      }
    } else {
      ts.forEachChild(node, (child) => { parts.push(...evalTitleTexts(child, ancestors, depth + 1)); });
    }
    return parts;
  };

  const tests = [];
  const ancestors = [];
  const visit = (node) => {
    ancestors.push(node);
    if (ts.isCallExpression(node)) {
      if (isDirectTestCall(node)) {
        const titleArg = node.arguments[0];
        const texts = evalTitleTexts(titleArg, ancestors);
        let darwinSkipped = hasHeader;
        if (!darwinSkipped && node.arguments.length >= 3) {
          const opt = node.arguments[1];
          if (ts.isIdentifier(opt) && darwinOpts.has(opt.text)) darwinSkipped = true;
          else if (isDarwinSkipExpr(opt)) darwinSkipped = true;
          else if (ts.isObjectLiteralExpression(opt)) {
            for (const prop of opt.properties) {
              if (ts.isSpreadAssignment(prop) && ts.isIdentifier(prop.expression) && darwinOpts.has(prop.expression.text)) darwinSkipped = true;
              if (ts.isPropertyAssignment(prop) && prop.name.getText(sf) === "skip") {
                if (isDarwinSkipExpr(prop.initializer) || (ts.isIdentifier(prop.initializer) && darwinOpts.has(prop.initializer.text))) darwinSkipped = true;
              }
            }
          }
        }
        tests.push({ texts, darwinSkipped });
      } else if (ts.isIdentifier(node.expression) && helperFns.has(node.expression.text)) {
        const texts = node.arguments.flatMap((arg) => evalTitleTexts(arg, ancestors));
        if (texts.length) tests.push({ texts, darwinSkipped: hasHeader });
      }
    }
    ts.forEachChild(node, visit);
    ancestors.pop();
  };
  visit(sf);
  const allDarwin = hasHeader || (tests.length > 0 && tests.every((entry) => entry.darwinSkipped));
  const analysis = { allDarwin, tests, matched: new Map() };
  testFileAnalysisCache.set(file, { source, analysis });
  return analysis;
}

function testTitleContainsFragment(analysis, fragment) {
  let present = analysis.matched.get(fragment);
  if (present === undefined) {
    present = analysis.tests.some((entry) => entry.texts.some((text) => text.includes(fragment)));
    analysis.matched.set(fragment, present);
  }
  return present;
}

function isFragmentDarwinOnly(analysis, fragment) {
  if (analysis.allDarwin) return true;
  const matched = analysis.tests.filter((entry) => entry.texts.some((text) => text.includes(fragment)));
  return matched.length > 0 && matched.every((entry) => entry.darwinSkipped);
}

/** Strip full-line YAML `#` comments so commented-out CI commands never count as executed tests. */
function stripYamlCommentLines(text) {
  return text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
}

/** Parse top-level job blocks under `jobs:` in a GitHub Actions workflow. */
function parseWorkflowJobs(activeYml) {
  const jobsStart = activeYml.indexOf("\njobs:\n");
  if (jobsStart === -1) return new Map();
  const body = activeYml.slice(jobsStart + 1);
  const headers = [...body.matchAll(/^  ([a-z0-9-]+):\s*$/gm)];
  const blocks = new Map();
  for (let i = 0; i < headers.length; i++) {
    const start = headers[i].index;
    const end = i + 1 < headers.length ? headers[i + 1].index : body.length;
    blocks.set(headers[i][1], body.slice(start, end));
  }
  return blocks;
}

/**
 * Evaluate a GitHub Actions job `if:` expression for a given event name (e.g. `"pull_request"`, `"merge_group"`, `"schedule"`).
 * Assumes a code change (build succeeded, test-selection succeeded with `"whole"`/`"code"`, not cancelled, not queue-verified).
 * Unparseable conditions fail closed (return `false`) so an unreadable `if:` never certifies a job as PR-blocking.
 */
function evaluateJobIf(rawExpr, eventName) {
  const expr = rawExpr.trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1");
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    if (/\s/.test(expr[i])) { i++; continue; }
    const two = expr.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === "==" || two === "!=") { tokens.push({ kind: "op", value: two }); i += 2; continue; }
    if (expr[i] === "!" || expr[i] === "(" || expr[i] === ")") { tokens.push({ kind: "op", value: expr[i] }); i++; continue; }
    if (expr[i] === "'" || expr[i] === "\"") {
      const quote = expr[i++];
      let text = "";
      while (i < expr.length) {
        if (expr[i] === quote && expr[i + 1] === quote) { text += quote; i += 2; continue; }
        if (expr[i] === quote) break;
        text += expr[i++];
      }
      if (i >= expr.length) return false;
      i++;
      tokens.push({ kind: "str", value: text });
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_.-]*(?:\(\))?/.exec(expr.slice(i));
    if (ident) { tokens.push({ kind: "id", value: ident[0] }); i += ident[0].length; continue; }
    return false;
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const resolveId = (name) => {
    if (name === "true" || name === "always()" || name === "success()") return true;
    if (name === "false" || name === "cancelled()" || name === "failure()") return false;
    if (name === "github.event_name") return eventName;
    if (name === "needs.queue-check.result") return "skipped";
    if (name === "needs.queue-check.outputs.verified") return "";
    if (name === "needs.test-selection.outputs.documentation_mode") return "code";
    if (name.endsWith(".result")) return "success";
    if (name.startsWith("needs.test-selection.outputs.")) return "whole";
    return "";
  };
  const parsePrimary = () => {
    const tok = peek();
    if (!tok) throw new Error("unexpected eof");
    if (tok.kind === "op" && tok.value === "(") {
      pos++;
      const value = parseOr();
      if (peek()?.kind !== "op" || peek()?.value !== ")") throw new Error("missing )");
      pos++;
      return value;
    }
    if (tok.kind === "str") { pos++; return tok.value; }
    if (tok.kind === "id") { pos++; return resolveId(tok.value); }
    throw new Error(`unexpected token ${tok.value}`);
  };
  const parseEq = () => {
    let left = parsePrimary();
    while (peek()?.kind === "op" && (peek().value === "==" || peek().value === "!=")) {
      const op = tokens[pos++].value;
      const right = parsePrimary();
      left = op === "==" ? left === right : left !== right;
    }
    return left;
  };
  const parseUnary = () => {
    if (peek()?.kind === "op" && peek().value === "!") { pos++; return !parseUnary(); }
    return parseEq();
  };
  const parseAnd = () => {
    let left = parseUnary();
    while (peek()?.kind === "op" && peek().value === "&&") { pos++; const right = parseUnary(); left = Boolean(left) && Boolean(right); }
    return left;
  };
  const parseOr = () => {
    let left = parseAnd();
    while (peek()?.kind === "op" && peek().value === "||") { pos++; const right = parseAnd(); left = Boolean(left) || Boolean(right); }
    return left;
  };
  try {
    const value = Boolean(parseOr());
    return pos === tokens.length ? value : false;
  } catch {
    return false;
  }
}

/** Whether a job block runs on a given GitHub Actions event (a job without `if:` runs on all events). */
export function jobRunsOnEvent(block, eventName) {
  const match = /^    if:\s*(.+)$/m.exec(block);
  if (!match) return true;
  return evaluateJobIf(match[1], eventName);
}

/**
 * Test file tokens executed by `runs-on: macos-*` jobs in `.github/workflows/ci.yml` that `verify` waits for (and not `continue-on-error: true`),
 * split strictly into:
 * - `prBlocking`: jobs whose `if:` runs on both `pull_request` and `merge_group` (actual PR-blocking coverage);
 * - `nightlyOnly`: jobs gated off PR / merge_group by `if:` (e.g. `github.event_name != 'pull_request'`) that only run on `schedule` / push.
 * A job whose command passes `--with-macos-cases` (scripts/run-tests.mjs) also runs every `tests/` file with a test only macOS runs.
 */
function parseMacosCiMeta(activeYml, packageScripts) {
  const blocks = parseWorkflowJobs(activeYml);
  if (!blocks.size) return { prBlocking: [], nightlyOnly: [], prHasMacCases: false, nightlyHasMacCases: false };
  const verifyBlock = blocks.get("verify") ?? "";
  const verifyNeedsMatch = /^    needs:\s*\[([^\]]+)\]/m.exec(verifyBlock);
  const verifyNeeds = new Set((verifyNeedsMatch?.[1] ?? "").split(",").map((name) => name.trim()).filter(Boolean));
  const prBlocking = [];
  const nightlyOnly = [];
  let prHasMacCases = false;
  let nightlyHasMacCases = false;
  for (const [name, block] of blocks) {
    if (!verifyNeeds.has(name)) continue;
    if (!/^    runs-on:\s*macos/m.test(block)) continue;
    if (/^    continue-on-error:\s*true\b/m.test(block)) continue;
    const runsOnPr = jobRunsOnEvent(block, "pull_request") && jobRunsOnEvent(block, "merge_group");
    const runsOnSchedule = jobRunsOnEvent(block, "schedule");
    if (!runsOnPr && !runsOnSchedule) continue;
    const target = runsOnPr ? prBlocking : nightlyOnly;
    target.push(...testTokens(block));
    if (/\s--with-macos-cases\b/.test(block)) {
      if (runsOnPr) prHasMacCases = true;
      else nightlyHasMacCases = true;
    }
    for (const match of block.matchAll(/\bpnpm(?:\s+run)?\s+([A-Za-z0-9:_-]+)/g)) {
      const scriptName = match[1];
      if (Object.hasOwn(packageScripts, scriptName)) target.push(...testTokens(String(packageScripts[scriptName] ?? "")));
    }
  }
  return { prBlocking, nightlyOnly, prHasMacCases, nightlyHasMacCases };
}

export function extractMacosCiCoverage(ciYml, packageScripts, macCaseFiles = () => []) {
  const meta = parseMacosCiMeta(stripYamlCommentLines(ciYml), packageScripts);
  const prBlocking = meta.prHasMacCases ? [...meta.prBlocking, ...macCaseFiles()] : meta.prBlocking;
  const nightlyOnly = meta.nightlyHasMacCases ? [...meta.nightlyOnly, ...macCaseFiles()] : meta.nightlyOnly;
  return { prBlocking, nightlyOnly };
}

/** PR-blocking `runs-on: macos-*` test file tokens (never certifies jobs gated off PR by `if:`). */
export function extractMacosCiTokens(ciYml, packageScripts, macCaseFiles = () => []) {
  return extractMacosCiCoverage(ciYml, packageScripts, macCaseFiles).prBlocking;
}

/** Test file tokens named directly inside PR-blocking jobs of `.github/workflows/ci.yml`. */
function extractPrBlockingCiYmlTokens(ciYml) {
  const blocks = parseWorkflowJobs(ciYml);
  if (!blocks.size) return testTokens(ciYml);
  const tokens = [];
  for (const [name, block] of blocks) {
    if (name === "verify" || name === "test-selection" || name === "queue-check") continue;
    if (/^    continue-on-error:\s*true\b/m.test(block)) continue;
    if (!jobRunsOnEvent(block, "pull_request") || !jobRunsOnEvent(block, "merge_group")) continue;
    tokens.push(...testTokens(block));
  }
  return tokens;
}

/**
 * Whether CI runs the desktop crate's Rust tests: a PR-blocking job Verify waits for, not allowed to fail, runs
 * `node scripts/gates/native-checks.mjs rust`, and that command runs `cargo test` for the crate (one with no cross-compile target).
 */
function rustTestsRunByCi(ciYml) {
  if (!RUST_CRATES.some((crate) => crate.root === RUST_ROOT && !crate.target)) return false;
  const blocks = parseWorkflowJobs(ciYml);
  if (!blocks.size) return false;
  const verifyNeeds = new Set((/^    needs:\s*\[([^\]]+)\]/m.exec(blocks.get("verify") ?? "")?.[1] ?? "").split(",").map((name) => name.trim()).filter(Boolean));
  for (const [name, block] of blocks) {
    if (!verifyNeeds.has(name)) continue;
    if (/^    continue-on-error:\s*true\b/m.test(block)) continue;
    if (!jobRunsOnEvent(block, "pull_request") || !jobRunsOnEvent(block, "merge_group")) continue;
    if (/\bnode scripts\/gates\/native-checks\.mjs rust\b/.test(block)) return true;
  }
  return false;
}

/** The product subset files whose result Verify counts: listed and not quarantined, from a plan that is itself in order. */
function productSubsetFiles(snapshot) {
  const list = snapshot.read(LIST_FILE), quarantine = snapshot.read(QUARANTINE_FILE);
  if (list === null || quarantine === null) return new Set();
  if (subsetCache.list === list && subsetCache.quarantine === quarantine) return subsetCache.set;
  if (listPlanCache.raw !== list) { listPlanCache.raw = list; listPlanCache.parsed = parseList(list); }
  if (quarantineCache.raw !== quarantine) { quarantineCache.raw = quarantine; quarantineCache.parsed = parseQuarantine(quarantine); }
  const plan = listPlanCache.parsed, held = quarantineCache.parsed;
  let set;
  if (plan.problems.length || held.problems.length) {
    set = new Set();
  } else {
    const quarantined = new Set(held.entries.map(entry => entry.file));
    set = new Set(plan.entries.map(entry => entry.file).filter(file => !quarantined.has(file)));
  }
  subsetCache.list = list;
  subsetCache.quarantine = quarantine;
  subsetCache.set = set;
  return set;
}

const NIGHTLY_MACOS_MARK = /仅夜间\s*macOS|夜间\s*macOS|nightly\s+macOS/iu;
function references(cell) {
  return [...cell.matchAll(TEST_REFERENCE)].map((match) => ({
    file: match[1],
    fragments: [...match[2].matchAll(/「([^」]+)」/g)].map((fragment) => fragment[1]),
    nightlyMacos: NIGHTLY_MACOS_MARK.test(match[2]),
  }));
}

/** Words of a package.json script or a workflow that name test files: `tests/foo.test.ts`, `tests/action-*.test.ts`. */
function testTokens(text) {
  return [...text.matchAll(/tests\/[A-Za-z0-9_.*\-/]+\.test\.(?:ts|mjs)/g)].map((match) => match[0]);
}
function createCoverageMatcher(tokens) {
  const exact = new Set();
  const globs = [];
  const seenGlobs = new Set();
  for (const token of tokens) {
    if (!token.includes("*")) exact.add(token);
    else if (!seenGlobs.has(token)) {
      seenGlobs.add(token);
      globs.push(new RegExp(`^${token.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`));
    }
  }
  return (file) => exact.has(file) || globs.some((pattern) => pattern.test(file));
}

export function securityInvariantProblems(snapshot) {
  const text = snapshot.read(SECURITY_DOC);
  const { set: files, records, testFiles, securityTests } = indexSnapshotFiles(snapshot.files);
  // A tree with no security-invariants test at all (the scratch repositories the other gates' tests build) has nothing to map;
  // a tree with tests and no document is the document having been deleted.
  if (text === null) return securityTests.length ? [`${SECURITY_DOC} is missing: it maps every security invariant to its code and its tests`] : [];
  const problems = [];
  const rawPackageJson = snapshot.read("package.json") ?? "{}";
  if (packageJsonCache.raw !== rawPackageJson) {
    packageJsonCache.raw = rawPackageJson;
    try {
      packageJsonCache.scripts = JSON.parse(rawPackageJson).scripts ?? {};
      packageJsonCache.error = false;
    } catch {
      packageJsonCache.scripts = {};
      packageJsonCache.error = true;
    }
  }
  const packageScripts = packageJsonCache.scripts;
  if (packageJsonCache.error) problems.push("package.json cannot be read");
  const subset = productSubsetFiles(snapshot);
  const rawCiYml = snapshot.read(".github/workflows/ci.yml") ?? "";
  if (ciYmlCache.raw !== rawCiYml || ciYmlCache.scriptsRaw !== rawPackageJson) {
    if (ciYmlCache.raw !== rawCiYml) {
      const active = stripYamlCommentLines(rawCiYml);
      ciYmlCache.raw = rawCiYml;
      ciYmlCache.active = active;
      ciYmlCache.rustInCi = rustTestsRunByCi(active);
      ciYmlCache.prTokens = extractPrBlockingCiYmlTokens(active);
    }
    ciYmlCache.scriptsRaw = rawPackageJson;
    const macosMeta = parseMacosCiMeta(ciYmlCache.active, packageScripts);
    ciYmlCache.macosMeta = macosMeta;
    ciYmlCache.coversPrStatic = createCoverageMatcher(macosMeta.prBlocking);
    ciYmlCache.coversNightlyStatic = createCoverageMatcher(macosMeta.nightlyOnly);
    ciYmlCache.coversCi = createCoverageMatcher([
      ...testTokens(String(packageScripts["test:security"] ?? "")),
      ...macosMeta.prBlocking,
      ...testTokens(String(packageScripts["test:contracts"] ?? "")),
      ...ciYmlCache.prTokens,
    ]);
  }
  const macosMeta = ciYmlCache.macosMeta;
  const isMacCaseFile = (file, source) => /^tests\/[^/]+\.test\.(?:ts|mjs)$/.test(file) && cachedHasMacOnlyCases(file, source);
  const coversPrMacos = (file, source) => ciYmlCache.coversPrStatic(file) || (macosMeta.prHasMacCases && isMacCaseFile(file, source));
  const coversNightlyMacos = (file, source) => ciYmlCache.coversNightlyStatic(file) || (macosMeta.nightlyHasMacCases && isMacCaseFile(file, source));
  const rustInCi = ciYmlCache.rustInCi;
  const coversCi = (file, source) => ciYmlCache.coversCi(file) || (macosMeta.prHasMacCases && isMacCaseFile(file, source));
  const named = new Set(), sources = new Map(), ids = new Set();
  if (docRowCache.text !== text) {
    docRowCache.text = text;
    docRowCache.hasRow = text.split("\n").some(line => ROW.test(line));
  }
  if (docRowCache.hasRow) problems.push(`${SECURITY_DOC}: invariant rows belong in independent ${SECURITY_RECORDS} files`);
  for (const file of records) {
    const parsed = parseRecordFile(file, snapshot.read(file) ?? "");
    if (!parsed.validFilename) problems.push(`${file}: invalid record filename`);
    if (parsed.rowCount !== 1) problems.push(`${file}: expected exactly one invariant row`);
    for (const row of parsed.rows) {
      const where = `${file}:${row.lineNumber}`;
      const id = row.id;
      if (`${id}.md` !== path.posix.basename(file)) problems.push(`${where}: ${id} must match its filename`);
      if (ids.has(id)) problems.push(`${where}: ${id} is on two rows`);
      ids.add(id);
      if (row.columnCount !== EXPECTED_COLUMNS) {
        problems.push(`${where}: ${id} row must have exactly ${EXPECTED_COLUMNS} columns (found ${row.columnCount}; escape or reword any '|' inside cells)`);
        continue;
      }
      for (const code of row.codePaths) {
        if (!files.has(code)) problems.push(`${where}: ${id} names \`${code}\` in its code column, which is not a tracked file written from the repository root`);
      }
      for (const { file: codeFile, symbol } of row.codeSymbols) {
        if (!files.has(codeFile)) continue;
        if (!sources.has(codeFile)) sources.set(codeFile, snapshot.read(codeFile) ?? "");
        if (!codeFileContainsSymbol(codeFile, sources.get(codeFile), symbol)) {
          problems.push(`${where}: ${id} names \`${symbol}\` in \`${codeFile}\`, which does not appear in that file`);
        }
      }
      const ci = row.ci, local = row.local;
      if (!ci.length && !local.length) problems.push(`${where}: ${id} names no test`);
      for (const [column, list] of [["CI", ci], ["local", local]]) {
        for (const { file, fragments, nightlyMacos } of list) {
          named.add(file);
          if (!files.has(file)) { problems.push(`${where}: ${id} names ${file}, which does not exist`); continue; }
          if (!fragments.some(fragment => fragment.trim().length > 0)) problems.push(`${where}: ${id} lists ${file} in the ${column} column without a non-blank test title fragment`);
          if (file.endsWith(".rs")) {
            // A Rust test is named by its function: each fragment is the name of a `#[test]` fn in the file, and CI runs the crate's tests.
            const tests = cachedRustTestSource(file, (name) => snapshot.read(name)) ?? "";
            for (const fragment of fragments) {
              if (!RUST_FN.test(fragment) || !new RegExp(`\\bfn ${fragment}\\b`).test(tests)) problems.push(`${where}: ${id} names 「${fragment}」 in ${file}, which has no #[test] fn of that name`);
            }
            if (column === "CI" && !rustInCi) problems.push(`${where}: ${id} lists ${file} as run by CI, but no blocking job in .github/workflows/ci.yml runs \`node scripts/gates/native-checks.mjs rust\` (cargo test)`);
            continue;
          }
          if (!sources.has(file)) sources.set(file, snapshot.read(file) ?? "");
          const source = sources.get(file);
          const testAnalysis = analyzeTestFile(file, source);
          let allDarwinFragments = fragments.some((fragment) => fragment.trim().length > 0);
          for (const fragment of fragments) {
            if (!fragment.trim()) continue;
            if (!testTitleContainsFragment(testAnalysis, fragment)) {
              problems.push(`${where}: ${id} names 「${fragment}」 in ${file}, which has no matching test title`);
              allDarwinFragments = false;
            } else if (column === "CI" && isFragmentDarwinOnly(testAnalysis, fragment)) {
              if (!coversPrMacos(file, source)) {
                if (coversNightlyMacos(file, source)) {
                  if (!nightlyMacos) {
                    problems.push(`${where}: ${id} lists ${file}「${fragment}」 as PR-blocking CI, but it is darwin-only (skipped on Linux) and only covered by a nightly/non-PR macOS job in .github/workflows/ci.yml (gated by \`if:\`); remove the obsolete darwin skip for Linux PR CI, move it to the local column, or explicitly mark it nightly macOS-only (「仅夜间 macOS」 / 「nightly macOS」)`);
                  }
                } else {
                  problems.push(`${where}: ${id} lists ${file}「${fragment}」 as run by CI, but it is darwin-only (skipped on Linux) and no blocking macOS job in .github/workflows/ci.yml runs ${file}`);
                }
              }
            } else {
              allDarwinFragments = false;
            }
          }
          if (column === "CI" && !coversCi(file, source) && !subset.has(file)) {
            const allowedNightlyOnly = allDarwinFragments && coversNightlyMacos(file, source);
            if (!allowedNightlyOnly) {
              problems.push(`${where}: ${id} lists ${file} as run by CI, but package.json test:security / test:contracts, ci.yml and the product subset (unquarantined) do not run it`);
            }
          }
        }
      }
    }
  }
  if (!ids.size) problems.push(`${SECURITY_DOC} has no invariant record`);
  for (const file of securityTests) {
    if (!named.has(file)) problems.push(`${file} is named by no row of ${SECURITY_DOC}; add the invariant it holds, or the row that cites it`);
  }
  return problems;
}

if (isMainScript(import.meta.url)) {
  if (process.argv.slice(2).join(" ") !== "--report") { console.error("usage: security-invariants.mjs --report"); process.exitCode = 2; }
  else {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    console.log("| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |\n| --- | --- | --- | --- | --- |");
    for (const file of readdirSync(path.join(root, SECURITY_RECORDS)).filter(file => /^S-.*\.md$/.test(file)).sort()) {
      console.log(readFileSync(path.join(root, SECURITY_RECORDS, file), "utf8").split("\n").filter(line => ROW.test(line)).join("\n"));
    }
  }
}
