import assert from "node:assert/strict";
import test from "node:test";
import { findMissingAssertMatchers, findStringAssertMatchers, findTautologicalAssertMatchers, testAssertMatcherProblems } from "../scripts/gates/test-assert-matchers.mjs";

// F-TEST-03 (scripts/gates/test-assert-matchers.mjs): a refusal test must check what was refused, so an `assert.throws` /
// `assert.rejects` with no matcher, or whose second argument is a string or undefined (Node then accepts ANY error), is refused.
test("F-TEST-03 testAssertMatcherProblems forbids 2-arg string/undefined assert.throws and assert.rejects in tests/**", () => {
  const file = "tests/example.test.ts";
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), "should fail");').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), `bad ${x}`);").length, 1);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), "a" + b);').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), undefined);").length, 1);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), undefined, "msg");').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), null);").length, 1);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), null, "msg");').length, 1);
  assert.equal(findStringAssertMatchers(file, "assert.throws(() => f(), JSON.stringify(x));").length, 1);
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), /bad/, "should fail");').length, 0);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), { code: "ENOENT" }, "missing");').length, 0);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), (err: unknown) => err instanceof Error && (err as { code?: string }).code === "E_X", label);').length, 0);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p());").length, 0, "the 1-argument shape is findMissingAssertMatchers' finding");
  assert.equal(findStringAssertMatchers("packages/alpha/src/index.ts", 'assert.throws(() => f(), "not a test file");').length, 0);
});

test("F-TEST-03 findMissingAssertMatchers forbids 1-argument assert.throws and assert.rejects, whatever the assert import is called", () => {
  const file = "tests/example.test.ts";
  assert.equal(findMissingAssertMatchers(file, "assert.throws(() => f());").length, 1);
  assert.equal(findMissingAssertMatchers(file, "await assert.rejects(p());").length, 1);
  assert.equal(findMissingAssertMatchers(file, "await assert.rejects(async () => { await p(); });").length, 1);
  assert.equal(findMissingAssertMatchers(file, 'assert["throws"](() => f());').length, 1);
  assert.equal(findMissingAssertMatchers(file, "await t.assert.rejects(p());").length, 1);
  assert.equal(findMissingAssertMatchers(file, "assert.strict.throws(() => f());").length, 1);
  assert.equal(findMissingAssertMatchers(file, 'import m_x_assert from "node:assert/strict";\nm_x_assert.throws(() => f());').length, 1);
  assert.equal(findMissingAssertMatchers(file, 'import * as check from "node:assert";\nawait check.rejects(p());').length, 1);
  assert.equal(findMissingAssertMatchers(file, 'import { strict as must } from "node:assert";\nmust.throws(() => f());').length, 1);
  assert.equal(findMissingAssertMatchers(file, 'import { rejects } from "node:assert/strict";\nawait rejects(p());').length, 1);
  assert.equal(findMissingAssertMatchers(file, 'assert.throws(() => f(), { code: "E_REFUSED" });').length, 0);
  assert.equal(findMissingAssertMatchers(file, "await assert.rejects(p(), /refused/);").length, 0);
  assert.equal(findMissingAssertMatchers(file, "await assert.rejects(p(), (error: unknown) => error instanceof RangeError);").length, 0);
  assert.equal(findMissingAssertMatchers(file, "assert.throws(...args);").length, 0);
  assert.equal(findMissingAssertMatchers(file, "definition.throws(() => f());").length, 0, "not node:assert");
  assert.equal(findMissingAssertMatchers(file, 'import { rejects } from "./helpers.ts";\nawait rejects(p());').length, 0, "not node:assert");
  assert.equal(findMissingAssertMatchers("packages/alpha/src/index.ts", "assert.throws(() => f());").length, 0);
});

test("F-TEST-03 findTautologicalAssertMatchers forbids always-true matchers across root and package test files", () => {
  const files = ["tests/example.test.ts", "packages/test-kit/tests/browser.test.mjs", "apps/sync-worker/runtime.test.mjs"];
  for (const file of files) {
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), () => true);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), () => true, label);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), (_err: unknown) => true);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), () => { return true; });").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), function () { return true; });").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), Boolean);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), {});").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), /.*/);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), /.+/);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), /[\\s\\S]*/);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), /./u);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, 'assert.throws(() => f(), new RegExp(".*"));').length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), Error);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), ActionError);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), (e: unknown) => Boolean(e));").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "assert.throws(() => f(), (e: unknown) => !!e);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, 'assert.throws(() => f(), (e: unknown) => typeof (e as { code?: unknown }).code === "string");').length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => err instanceof Error);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => err instanceof ActionError);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => { assert.doesNotMatch(String(err), /secret/); return true; });").length, 1, file);
    // P2-6 regressions: bare truthiness coercions on .code / .message and comment/no-op multi-statement bypasses must be refused.
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: { code?: string }) => Boolean(err.code));").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: { code?: string }) => !!err.code);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: Error) => Boolean(err.message));").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: Error) => !!err.message);").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => err instanceof Error && Boolean((err as { code?: string }).code));").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => {\n  // err.code checked elsewhere\n  assert.doesNotMatch(String(err), /secret/);\n  return true;\n});").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (err: { code?: string }) => {\n  const c = err.code;\n  void c;\n  return true;\n});").length, 1, file);
    // Multi-statement blocks returning weak predicates and `||` disjuncts containing weak predicates must also be refused.
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (e: unknown) => { const x = e; return Boolean(x); });").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (e: unknown) => { const x = e; return x instanceof Error; });").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (e: { code?: unknown }) => { const x = e; return typeof x.code === "string"; });').length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, "await assert.rejects(p(), (e: { code?: string }) => Boolean(e) || Boolean(e.code));").length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (e: { code?: string }) => e.code === "E_DENIED" || true);').length, 1, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (e: { code?: string }) => e.code === "E_DENIED" || Boolean(e));').length, 1, file);
    // Paired with a real value comparison or matcher call, Boolean/!!, ||, and multi-statement predicates pass.
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: { code?: string }) => Boolean(err.code === "E_DENIED"));').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: Error) => !!/denied/.test(err.message));').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: { code?: string }) => { if (err.code !== "E_DENIED") return false; return true; });').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: { code?: string }) => { assert.equal(err.code, "E_DENIED"); return Boolean(err); });').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: { code?: string }) => err.code === "E_A" || err.code === "E_B");').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: unknown) => (err instanceof Error && (err as { code?: string }).code === "E_A") || (err as { code?: string }).code === "E_B");').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: unknown) => { assert.partialDeepStrictEqual({ ...(err as object) }, { code: "E_DENIED" }); return true; });').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'assert.throws(() => f(), { code: "host.owner_file_unsafe" });').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: { code?: string }) => { assert.equal(err.code, "x"); return true; });').length, 0, file);
    assert.equal(findTautologicalAssertMatchers(file, 'await assert.rejects(p(), (err: unknown) => err instanceof ActionError && err.code === "actions.forbidden");').length, 0, file);
  }
  assert.equal(findTautologicalAssertMatchers("packages/alpha/src/index.ts", "assert.throws(() => f(), () => true);").length, 0);
  assert.equal(findTautologicalAssertMatchers("specs/archive/old/contracts.test.mjs", "assert.throws(() => f(), () => true);").length, 0);
});

test("F-TEST-03 the snapshot check names each offending test line across workspace tests and skips non-test files", () => {
  const texts: Record<string, string> = {
    "tests/bad-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, "forgot matcher");\n',
    "tests/good-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, /x/);\n',
    "tests/no-matcher.test.ts": 'import assert from "node:assert/strict";\n\nawait assert.rejects(Promise.reject(new Error("x")));\n',
    "packages/demo/tests/tautology.test.mjs": 'import assert from "node:assert/strict";\nawait assert.rejects(Promise.reject(new Error("x")), () => true);\n',
    "apps/demo/feature.test.mjs": 'import assert from "node:assert/strict";\nawait assert.rejects(Promise.reject(new Error("x")));\n',
    "packages/alpha/src/index.ts": 'assert.throws(() => f(), "not a test file");\n',
  };
  const problems = testAssertMatcherProblems({ files: Object.keys(texts), read: (file: string) => texts[file] ?? null });
  assert.equal(problems.length, 4, problems.join("\n"));
  assert.match(problems[0], /^tests\/bad-matcher\.test\.ts:2: assert\.throws\(\) passes a string, null, or undefined as validateError/);
  assert.match(problems[1], /^tests\/no-matcher\.test\.ts:3: assert\.rejects\(\) with 1 argument accepts any error/);
  assert.match(problems[2], /^packages\/demo\/tests\/tautology\.test\.mjs:2: assert\.rejects\(\) uses a tautological matcher/);
  assert.match(problems[3], /^apps\/demo\/feature\.test\.mjs:2: assert\.rejects\(\) with 1 argument accepts any error/);
});
