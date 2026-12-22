// F-TEST-03: a refusal test must check what was refused. Three shapes let an `assert.throws` / `assert.rejects` pass for the wrong
// reason, so a C-01..C-12 refusal test written that way proves nothing:
//   - one argument, `assert.throws(fn)` / `assert.rejects(p)`: ANY error passes (a TypeError from a typo, a SyntaxError, a missing
//     fixture), so the call states nothing about the refusal it claims to test;
//   - a string, null, or undefined second argument, `assert.throws(fn, "message")` / `assert.throws(fn, undefined, "msg")` / `assert.throws(fn, null)`:
//     Node's 2nd argument is `validateError`, and a string/undefined/null there accepts ANY error;
//   - a tautological or overly broad second argument (`() => true`, `(_) => { return true; }`, `Boolean`, `Object`, `{}`, `/.*/`, `/.+/`,
//     `/[\s\S]*/`, `/./u`, `new RegExp(".*")`, `e => Boolean(e)`, `e => !!e`, `e => typeof e.code === "string"`, bare `Error`, bare `ActionError`,
//     `e => e instanceof Error`, `e => e instanceof ActionError`, or a block ending in `return true` that inspects no error property/assertion).
// The matcher must say what is expected: an object such as `{ code: "…" }` (preferred: codes are the public contract, message
// text is not), a non-trivial RegExp, a specific Error subclass, or a validation function that actually checks the error. An absolute refusal
// in scripts/check-health-gates.mjs over every tracked test file across the workspace (113-2 kept it out of the retired
// scripts/gates/source-counts.mjs).
import ts from "typescript";

const TEST_SOURCE_FILE = /^(?:tests\/.+|(?:apps|examples|horizontal|modules|packages|plugins|scripts|server|tooling)\/.+\/tests?\/.+|.+\.test)\.(?:ts|mts|mjs)$/;
const ARCHIVED_SPEC_FILE = /^specs\/archive\//;
const ASSERT_RECEIVER = /^(?:assert|strict|nodeAssert)$/;
const ASSERT_MODULE = /^(?:node:)?assert(?:\/strict)?$/;
const REFUSAL_METHODS = new Set(["throws", "rejects"]);
const TAUTOLOGICAL_REGEX = /^\/(?:\^?(?:\.\*|\.\+|\.\*\?|\[\\s\\S\]\*|\[\\s\\S\]\+|\[\^\]\*|\.)\$?)\/[a-z]*$/;
const TAUTOLOGICAL_REGEX_BODY = /^\^?(?:\.\*|\.\+|\.\*\?|\[\\s\\S\]\*|\[\\s\\S\]\+|\[\^\]\*|\.)\$?$/;
const BARE_ERROR_CLASSES = new Set(["Error", "ActionError", "Object"]);
const COMPARISON_OPERATORS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);
const POSITIVE_ASSERT_METHODS = new Set([
  "equal",
  "strictEqual",
  "notEqual",
  "notStrictEqual",
  "deepEqual",
  "deepStrictEqual",
  "partialDeepStrictEqual",
  "notDeepEqual",
  "notDeepStrictEqual",
  "match",
  "throws",
  "rejects",
  "fail",
  "ifError",
]);
const NON_CHECKING_GLOBAL_CALLS = new Set(["Boolean", "String", "Number", "Object", "Symbol", "BigInt"]);
const NON_CHECKING_METHODS = new Set([
  "hasOwn",
  "keys",
  "values",
  "entries",
  "getPrototypeOf",
  "isArray",
  "stringify",
  "toString",
  "valueOf",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "slice",
  "join",
  "split",
  "replace",
  "log",
  "warn",
  "error",
  "info",
  "debug",
]);

function isTestSourceFile(file) {
  return typeof file === "string" && !ARCHIVED_SPEC_FILE.test(file) && !file.endsWith(".d.ts") && TEST_SOURCE_FILE.test(file);
}

function unwrapTypeNodes(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    node = node.expression;
  }
  return node;
}

function isStringOrUndefinedMatcher(expression) {
  const node = unwrapTypeNodes(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return true;
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  if (ts.isVoidExpression(node)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return isStringOrUndefinedMatcher(node.left) || isStringOrUndefinedMatcher(node.right);
  }
  if (ts.isCallExpression(node)) {
    const callee = unwrapTypeNodes(node.expression);
    if (ts.isIdentifier(callee) && callee.text === "String") return true;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "JSON" && callee.name.text === "stringify") return true;
  }
  return false;
}

function isAlwaysTrueExpression(expression) {
  const node = unwrapTypeNodes(expression);
  return node.kind === ts.SyntaxKind.TrueKeyword;
}

function isBareErrorInstanceOf(expression) {
  const node = unwrapTypeNodes(expression);
  return ts.isBinaryExpression(node)
    && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    && ts.isIdentifier(unwrapTypeNodes(node.right))
    && BARE_ERROR_CLASSES.has(unwrapTypeNodes(node.right).text);
}

function isNullishLiteral(expression) {
  const node = unwrapTypeNodes(expression);
  return node.kind === ts.SyntaxKind.NullKeyword
    || (ts.isIdentifier(node) && node.text === "undefined")
    || ts.isVoidExpression(node);
}

function isAssertReceiverNode(node, bindings) {
  const receiver = unwrapTypeNodes(node);
  const isAssertName = (name) => ASSERT_RECEIVER.test(name) || bindings.receivers.has(name);
  return (ts.isIdentifier(receiver) && isAssertName(receiver.text))
    || (ts.isPropertyAccessExpression(receiver) && isAssertName(receiver.name.text));
}

function isRealValueCheckExpression(node, bindings) {
  const expr = unwrapTypeNodes(node);
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (COMPARISON_OPERATORS.has(op)) {
      const left = unwrapTypeNodes(expr.left);
      const right = unwrapTypeNodes(expr.right);
      // Existence/type-only checks (`typeof e === "object"`, `typeof e.code === "string"`, `e !== null`)
      // do not assert what was refused.
      if (ts.isTypeOfExpression(left) || ts.isTypeOfExpression(right)) return false;
      if (isNullishLiteral(left) || isNullishLiteral(right)) return false;
      return true;
    }
    if (op === ts.SyntaxKind.InstanceOfKeyword) {
      const right = unwrapTypeNodes(expr.right);
      return !(ts.isIdentifier(right) && BARE_ERROR_CLASSES.has(right.text));
    }
  }
  if (ts.isCallExpression(expr)) {
    const callee = unwrapTypeNodes(expr.expression);
    if (ts.isIdentifier(callee)) {
      return !NON_CHECKING_GLOBAL_CALLS.has(callee.text);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (isAssertReceiverNode(callee.expression, bindings)) {
        if (POSITIVE_ASSERT_METHODS.has(method)) return true;
        if (method === "ok") return expr.arguments.length >= 1 && hasRealValueCheck(expr.arguments[0], bindings);
        return false;
      }
      if (ts.isIdentifier(unwrapTypeNodes(callee.expression)) && unwrapTypeNodes(callee.expression).text === "console") {
        return false;
      }
      return !NON_CHECKING_METHODS.has(method);
    }
  }
  return false;
}

/**
 * AST check (ignoring comments/trivia) for whether `node` performs a real error value comparison,
 * specific Error subclass `instanceof`, matcher call (e.g. `.test`/`.includes`/`.has`), or positive
 * `assert.*` check, rather than bare truthiness (`Boolean(err.code)` / `!!err.code`) or a no-op read.
 */
function hasRealValueCheck(node, bindings) {
  if (!node) return false;
  let found = false;
  const visit = (current) => {
    if (found) return;
    if (ts.isExpression(current) && isRealValueCheckExpression(current, bindings)) {
      found = true;
      return;
    }
    // Do not descend into nested function bodies that are never executed as checks.
    if (ts.isFunctionLike(current) && current !== node) return;
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function unwrapBooleanCoercion(expression) {
  const node = unwrapTypeNodes(expression);
  if (ts.isCallExpression(node)
    && ts.isIdentifier(unwrapTypeNodes(node.expression))
    && unwrapTypeNodes(node.expression).text === "Boolean"
    && node.arguments.length === 1) {
    return node.arguments[0];
  }
  if (ts.isPrefixUnaryExpression(node)
    && node.operator === ts.SyntaxKind.ExclamationToken
    && ts.isPrefixUnaryExpression(unwrapTypeNodes(node.operand))
    && unwrapTypeNodes(node.operand).operator === ts.SyntaxKind.ExclamationToken) {
    return unwrapTypeNodes(node.operand).operand;
  }
  return null;
}

function isBooleanCoercion(expression, bindings) {
  const inner = unwrapBooleanCoercion(expression);
  return inner !== null && !hasRealValueCheck(inner, bindings);
}

function isTypeofCodeStringCheck(expression) {
  const node = unwrapTypeNodes(expression);
  if (!ts.isBinaryExpression(node) || (node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken && node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsToken)) return false;
  const check = (a, b) => {
    const left = unwrapTypeNodes(a), right = unwrapTypeNodes(b);
    if (!ts.isTypeOfExpression(left) || !ts.isStringLiteral(right) || right.text !== "string") return false;
    const inner = unwrapTypeNodes(left.expression);
    return ts.isPropertyAccessExpression(inner) && inner.name.text === "code";
  };
  return check(node.left, node.right) || check(node.right, node.left);
}

function isWeakPredicateReturnExpression(expression, bindings) {
  const node = unwrapTypeNodes(expression);
  if (isAlwaysTrueExpression(node)
    || isBooleanCoercion(node, bindings)
    || isBareErrorInstanceOf(node)
    || isTypeofCodeStringCheck(node)) {
    return true;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return !hasRealValueCheck(node, bindings)
      && (isWeakPredicateReturnExpression(node.left, bindings) || isWeakPredicateReturnExpression(node.right, bindings));
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return isWeakPredicateReturnExpression(node.left, bindings) || isWeakPredicateReturnExpression(node.right, bindings);
  }
  return false;
}

function isTautologicalMatcher(expression, bindings) {
  const node = unwrapTypeNodes(expression);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const body = node.body;
    if (!ts.isBlock(body)) return isWeakPredicateReturnExpression(body, bindings);
    if (body.statements.length === 1 && ts.isReturnStatement(body.statements[0]) && body.statements[0].expression) {
      return isWeakPredicateReturnExpression(body.statements[0].expression, bindings);
    }
    if (body.statements.length > 1) {
      const last = body.statements[body.statements.length - 1];
      if (ts.isReturnStatement(last) && last.expression && isWeakPredicateReturnExpression(last.expression, bindings)) {
        const prior = body.statements.slice(0, -1);
        return !prior.some((stmt) => hasRealValueCheck(stmt, bindings));
      }
    }
    return false;
  }
  if (ts.isIdentifier(node) && (node.text === "Boolean" || node.text === "Object" || BARE_ERROR_CLASSES.has(node.text))) return true;
  if (ts.isObjectLiteralExpression(node) && node.properties.length === 0) return true;
  if (ts.isRegularExpressionLiteral(node) && TAUTOLOGICAL_REGEX.test(node.text)) return true;
  if (ts.isNewExpression(node) && ts.isIdentifier(unwrapTypeNodes(node.expression)) && unwrapTypeNodes(node.expression).text === "RegExp" && node.arguments?.length) {
    const pat = unwrapTypeNodes(node.arguments[0]);
    if (ts.isStringLiteralLike(pat) && TAUTOLOGICAL_REGEX_BODY.test(pat.text)) return true;
  }
  return false;
}

/** Local names this file binds to `node:assert` (any import name, e.g. `import m_x_assert from "node:assert/strict"`) and to its bare `throws` / `rejects`. */
function assertBindings(sf) {
  const receivers = new Set();
  const bareMethods = new Map();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !ASSERT_MODULE.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name) receivers.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) receivers.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === "strict" || imported === "default") receivers.add(element.name.text);
        else if (REFUSAL_METHODS.has(imported)) bareMethods.set(element.name.text, imported);
      }
    }
  }
  return { receivers, bareMethods };
}

/** `throws` / `rejects` when `node` calls node:assert's refusal assertion, else null. */
function refusalMethod(node, bindings) {
  const callee = unwrapTypeNodes(node.expression);
  if (ts.isIdentifier(callee)) return bindings.bareMethods.get(callee.text) ?? null;
  let method = null;
  let receiver = null;
  if (ts.isPropertyAccessExpression(callee)) {
    method = callee.name.text;
    receiver = unwrapTypeNodes(callee.expression);
  } else if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    method = callee.argumentExpression.text;
    receiver = unwrapTypeNodes(callee.expression);
  }
  if (!REFUSAL_METHODS.has(method) || receiver === null) return null;
  const isAssertName = (name) => ASSERT_RECEIVER.test(name) || bindings.receivers.has(name);
  const isAssert = (ts.isIdentifier(receiver) && isAssertName(receiver.text))
    || (ts.isPropertyAccessExpression(receiver) && isAssertName(receiver.name.text));
  return isAssert ? method : null;
}

function scanRefusalAssertions(file, text, onCall) {
  if (!isTestSourceFile(file) || typeof text !== "string") return [];
  if (!text.includes("throws") && !text.includes("rejects")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const bindings = assertBindings(sf);
  const violations = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const method = refusalMethod(node, bindings);
      if (method !== null) {
        const problem = onCall(method, node.arguments, bindings);
        if (problem) violations.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${problem}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/**
 * F-TEST-03: `assert.throws(fn, "message")` and `assert.rejects(p, "message")` pass a string as Node's 2nd argument (`validateError`),
 * which Node treats as a failure message ONLY when no error is thrown and otherwise accepts ANY error (even a TypeError or SyntaxError).
 * Exported for unit and mutation tests.
 */
export function findStringAssertMatchers(file, text) {
  return scanRefusalAssertions(file, text, (method, args) => (
    args.length >= 2 && isStringOrUndefinedMatcher(args[1])
      ? `assert.${method}() passes a string, null, or undefined as validateError (argument 2); pass an error matcher (preferred: { code: "…" }, non-trivial RegExp, specific Error subclass, or predicate checking error fields) as argument 2 and move the message to argument 3`
      : null
  ));
}

/**
 * F-TEST-03: `assert.throws(fn)` and `assert.rejects(p)` with no matcher accept ANY error, so the call does not say what refusal it
 * expects. Exported for unit and mutation tests.
 */
export function findMissingAssertMatchers(file, text) {
  return scanRefusalAssertions(file, text, (method, args) => (
    args.length === 1 && !ts.isSpreadElement(args[0])
      ? `assert.${method}() with 1 argument accepts any error; pass the expected error as argument 2 (prefer { code: "…" }; else a RegExp, Error class, or validation function)`
      : null
  ));
}

/**
 * F-TEST-03: `assert.throws(fn, () => true)` (or `(_) => { return true; }`, `Boolean`, `Object`, `{}`, catch-all regex) passes for
 * EVERY thrown error without inspecting what was refused. Exported for unit and mutation tests.
 */
export function findTautologicalAssertMatchers(file, text) {
  return scanRefusalAssertions(file, text, (method, args, bindings) => (
    args.length >= 2 && isTautologicalMatcher(args[1], bindings)
      ? `assert.${method}() uses a tautological matcher (${args[1].getText().trim()}) that accepts any error; assert a specific { code: "…" }, RegExp, Error class, or predicate checking the error`
      : null
  ));
}

/** Absolute gate across all tracked test files forbidding `assert.throws` / `assert.rejects` without a real error matcher. */
export function testAssertMatcherProblems(snapshot) {
  const problems = [];
  for (const file of snapshot.files) {
    if (!isTestSourceFile(file)) continue;
    const text = snapshot.read(file);
    if (text !== null) {
      problems.push(
        ...findStringAssertMatchers(file, text),
        ...findMissingAssertMatchers(file, text),
        ...findTautologicalAssertMatchers(file, text),
      );
    }
  }
  return problems;
}
