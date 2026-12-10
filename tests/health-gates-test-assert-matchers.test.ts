import assert from "node:assert/strict";
import test from "node:test";
import { findMissingAssertMatchers, findStringAssertMatchers, testAssertMatcherProblems } from "../scripts/gates/test-assert-matchers.mjs";

// F-TEST-03 (scripts/gates/test-assert-matchers.mjs): a refusal test must check what was refused, so an `assert.throws` /
// `assert.rejects` with no matcher, or whose second argument is a string or undefined (Node then accepts ANY error), is refused.
test("F-TEST-03 testAssertMatcherProblems forbids 2-arg string/undefined assert.throws and assert.rejects in tests/**", () => {
  const file = "tests/example.test.ts";
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), "should fail");').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), `bad ${x}`);").length, 1);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), "a" + b);').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), undefined);").length, 1);
  assert.equal(findStringAssertMatchers(file, "assert.throws(() => f(), JSON.stringify(x));").length, 1);
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), /bad/, "should fail");').length, 0);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), { code: "ENOENT" }, "missing");').length, 0);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => err instanceof Error, label);").length, 0);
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

test("F-TEST-03 the snapshot check names each offending test line and skips files outside tests/", () => {
  const texts: Record<string, string> = {
    "tests/bad-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, "forgot matcher");\n',
    "tests/good-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, /x/);\n',
    "tests/no-matcher.test.ts": 'import assert from "node:assert/strict";\n\nawait assert.rejects(Promise.reject(new Error("x")));\n',
    "packages/alpha/src/index.ts": 'assert.throws(() => f(), "not a test file");\n',
  };
  const problems = testAssertMatcherProblems({ files: Object.keys(texts), read: (file: string) => texts[file] ?? null });
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0], /^tests\/bad-matcher\.test\.ts:2: assert\.throws\(\) with 2 arguments passes a string or undefined as validateError/);
  assert.match(problems[1], /^tests\/no-matcher\.test\.ts:3: assert\.rejects\(\) with 1 argument accepts any error/);
});
