import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error the guardrail modules are plain .mjs
import { findStringAssertMatchers, testAssertMatcherProblems } from "../scripts/gates/test-assert-matchers.mjs";

// F-TEST-03 (scripts/gates/test-assert-matchers.mjs): a refusal test must check what was refused, so a 2-argument
// `assert.throws` / `assert.rejects` whose second argument is a string or undefined (Node then accepts ANY error) is refused.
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
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p());").length, 0);
  assert.equal(findStringAssertMatchers("packages/alpha/src/index.ts", 'assert.throws(() => f(), "not a test file");').length, 0);
});

test("F-TEST-03 the snapshot check names each offending test line and skips files outside tests/", () => {
  const texts: Record<string, string> = {
    "tests/bad-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, "forgot matcher");\n',
    "tests/good-matcher.test.ts": 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, /x/);\n',
    "packages/alpha/src/index.ts": 'assert.throws(() => f(), "not a test file");\n',
  };
  const problems = testAssertMatcherProblems({ files: Object.keys(texts), read: (file: string) => texts[file] ?? null });
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^tests\/bad-matcher\.test\.ts:2: assert\.throws\(\) with 2 arguments passes a string or undefined as validateError/);
});
