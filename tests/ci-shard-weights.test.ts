import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { stableTimings, mergeWeights, refreshWeights } from "../scripts/ci-shard-weights.mjs";
import { fullSuiteWorkflow } from "./fixtures/ci-workflow.js";

test("CIP-08 Full and product stable samples exclude failures and both retry styles", () => {
  const logs = [
    "[1/8] ok    tests/clean.test.ts  12.4s  5/5 tests",
    "[2/8] pass  tests/product.test.ts  8.7s",
    "[attempt 1 failed] FAIL tests/bail.test.ts 12.0s",
    "[retry 1] ok tests/bail.test.ts 5.0s",
    "[3/8] ok tests/bail.test.ts 5.0s 2/2 tests",
    "[4/8] FAIL tests/later.test.ts 20.0s",
    "[retry 1] ok tests/later.test.ts 3.0s",
    "[5/8] ok tests/skipped.test.ts 0.3s 0/4 tests",
    "[7/8] ok tests/empty.test.ts 1.0s no summary",
    "[8/8] flaky (2 tries) tests/product-retry.test.ts 4s",
    "[6/8] TIMEOUT tests/timeout.test.ts 900.0s",
  ].join("\n");
  assert.deepEqual(stableTimings(logs), { "tests/clean.test.ts": 12, "tests/product.test.ts": 9 });
  assert.deepEqual(stableTimings(logs.split("\n").reverse().join("\n")), stableTimings(logs), "retry exclusion does not depend on line order");
});

test("CIP-08 refreshing weights keeps unobserved existing tests and removes deleted tests", () => {
  assert.deepEqual(mergeWeights({ a: 5, b: 10, deleted: 2 }, { b: 20, c: 30 }, (file: string) => file !== "deleted"), { a: 5, b: 20, c: 30 });
});

test("CIP-19 refreshing Linux and macOS runs writes stable timings only to their own tables", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "ci-platform-weights-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file: string, contents: string) => writeFileSync(path.join(root, file), contents);
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const linuxTable = "tests/ci-shard-weights.json", macTable = "tests/ci-shard-weights-macos.json";
  const shared = "tests/shared.test.ts", linuxOnly = "tests/linux.test.ts", native = "tests/native.test.mjs";
  mkdirSync(path.join(root, "tests"));
  mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
  const workflow = ".github/workflows/full-suite.yml";
  put(workflow, fullSuiteWorkflow);
  put(shared, "");
  put(linuxOnly, "");
  put(native, "// @requires-platform darwin\n");
  put("package.json", JSON.stringify({ scripts: {
    "test:security": `node scripts/run-tests.mjs ${shared} ${linuxOnly}`,
    "test:security:macos": `node scripts/run-tests.mjs ${shared}`,
  } }));
  const previousLinux = JSON.stringify({ [shared]: 1, [linuxOnly]: 7 });
  const previousMac = JSON.stringify({ [shared]: 3 });
  put(linuxTable, previousLinux);
  put(macTable, previousMac);

  const jobs = {
    "1": { databaseId: 11, name: "Security invariants (1/8)", conclusion: "success" },
    "2": { databaseId: 22, name: "Security invariants (macOS 1/2)", conclusion: "success" },
  };
  const gh = async (...args: string[]) => {
    const job = jobs[args[2] as keyof typeof jobs];
    if (args.includes("--json")) return JSON.stringify({ jobs: [job] });
    assert.deepEqual(args.slice(3), ["--log", "--job", String(job.databaseId)]);
    return job.databaseId === 11 ? `[1/1] ok ${shared} 10s 1/1 tests`
      : `[1/2] ok ${shared} 80s 1/1 tests\n[2/2] ok ${native} 40s 1/1 tests`;
  };
  const log = t.mock.method(console, "log", () => {});

  assert.equal(await refreshWeights(root, ["1", "--write"], gh), 0);
  assert.equal(read(macTable), previousMac, "a Linux-only refresh leaves the Mac file untouched");
  put(linuxTable, previousLinux);
  assert.equal(await refreshWeights(root, ["2", "--write"], gh), 0);
  assert.equal(read(linuxTable), previousLinux, "a Mac-only refresh leaves the Linux file untouched");

  assert.equal(await refreshWeights(root, ["1", "2", "--write"], gh), 0);
  const linux = { [shared]: 10, [linuxOnly]: 7 }, macos = { [shared]: 80, [native]: 40 };
  assert.deepEqual(JSON.parse(read(linuxTable)), linux);
  assert.deepEqual(JSON.parse(read(macTable)), macos);
  assert.ok(log.mock.calls.some(call => /^macOS: 2 files, 2 timed; predicted shard seconds: 80, 40;/.test(String(call.arguments[0]))));
  const predictions = () => {
    const line = log.mock.calls.map(call => String(call.arguments[0])).findLast(text => text.startsWith("Full:"));
    assert.ok(line);
    return line.split("predicted shard seconds: ")[1]!.split(";")[0]!.split(", ").map(Number);
  };
  assert.equal(predictions().length, 14, "the standard Full matrix, not the single targeted dispatch");
  put(workflow, fullSuiteWorkflow.replace(/\|\| '\[1, 2,[^']+\]'/, "|| '[1, 2]'"));
  assert.equal(await refreshWeights(root, ["1"], gh), 0);
  assert.deepEqual(predictions(), [10, 7], "the report follows the workflow even if max-parallel stays unchanged");
  put(workflow, fullSuiteWorkflow.replace(/\|\| '\[1, 2,[^']+\]'/, "|| '[1, 3]'"));
  put(linuxTable, previousLinux);
  await assert.rejects(refreshWeights(root, ["1", "--write"], gh), /shard matrix/);
  assert.equal(read(linuxTable), previousLinux, "an unreadable matrix never publishes new weights");
});
