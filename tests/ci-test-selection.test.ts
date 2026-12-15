// T-130/CIP-18: test the selection for the Linux security, macOS and product jobs, the outputs written on a scratch repository
// with real affected-tests, and the ci.yml conditions that consume them.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { ciYmlTouchesNative, decideJob as rawDecideJob, decideNative as rawDecideNative, extractNativeCiSlice, FULL_WHEN, NATIVE_RUN_WHEN, outputLines, securityList } from "../scripts/ci-test-selection.mjs";
const decideJob = rawDecideJob as (input: { job: string; list: unknown; affected?: unknown; failure?: string; weights?: Record<string, number> }) => { mode: string; shards: number[]; files: string[]; reasons: string[] };
const decideNative = rawDecideNative as (input: { affected?: unknown; failure?: string; root?: string; base?: string; pairs?: Record<string, { baseText: string; headText: string }> }) => ReturnType<typeof rawDecideNative>;
import { decideChecks as rawDecideChecks } from "../scripts/ci-check-selection.mjs";
const decideChecks = rawDecideChecks as (input: { affected?: unknown; failure?: string }) => ReturnType<typeof rawDecideChecks>;
import { blockingJobs, blockingTestRuns, evaluateExpression, jobBlock, workflow } from "./fixtures/ci-workflow.js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const directories: string[] = [];
after(() => { for (const directory of directories) rmSync(directory, { recursive: true, force: true }); });

type Change = { path: string; status?: string; from?: string };
type Affected = { changes: Change[]; tests: { file: string }[]; full: { rule: string; detail: string }[]; uncovered: string[] };
const affected = (over: Partial<Affected> = {}): Affected => ({ changes: [{ path: "plugins/native/todo/src/store.ts" }], tests: [], full: [], uncovered: [], ...over });
const touching = (...files: string[]) => files.map((file) => ({ file }));
const LIST = Array.from({ length: 10 }, (_, index) => `tests/item-${index}.test.ts`);
const PRODUCT = [...LIST.map((file) => ({ file, browser: false })), ...["a", "b", "c", "d"].map((name) => ({ file: `tests/smoke-${name}.e2e.test.ts`, browser: true }))];
const wholeShards = { security: [1, 2, 3, 4, 5], product: [1, 2, 3], macos: [1, 2] };

test("RAC-1760 a job runs whole when affected-tests cannot narrow it, when what it runs with changed, or when it would select nearly all", () => {
  const whole = (job: keyof typeof wholeShards, input: Partial<Record<keyof Affected, unknown>> | null, pattern: RegExp, list: Array<string | { file: string; browser: boolean }> = LIST) => {
    const decision = decideJob({ job, list, affected: input, failure: input ? undefined : "affected-tests failed: boom" });
    assert.equal(decision.mode, "whole", `${pattern}: ${JSON.stringify(decision)}`);
    assert.deepEqual(decision.shards, wholeShards[job], "whole is every leg of this job");
    assert.deepEqual(decision.files, [], "whole names no files: an empty list is what the jobs read as the whole list");
    assert.ok(decision.reasons.some((reason: string) => pattern.test(reason)), `${pattern} in ${JSON.stringify(decision.reasons)}`);
  };
  const someTests = touching(LIST[0]!);
  whole("security", null, /affected-tests failed: boom/);
  whole("security", affected({ tests: someTests, full: [{ rule: "shared-core", detail: "packages/contracts/src/x.ts" }] }), /full suite \(shared-core\)/);
  whole("product", affected({ tests: someTests, uncovered: ["plugins/native/todo/src/new.ts"] }), /no test reads plugins\/native\/todo\/src\/new\.ts/, PRODUCT);
  // Written out here, one file for each entry, not read from FULL_WHEN, so that dropping one of them from the script is seen: what both
  // jobs run with, and what the selection and the runners import (the next test follows those imports on its own).
  const BOTH = [
    ".github/workflows/ci.yml", ".github/actions/setup-work/action.yml", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "AGENTS.md", "skills/molis-plugin-dev/SKILL.md",
    "vendor/prologue-sdk/README.md", "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs", "scripts/affected-tests.mjs", "scripts/affected-tests/select.mjs",
    "scripts/run-tests.mjs", "scripts/run-tests/pool.mjs", "scripts/build-workspace.mjs", "scripts/workspace-packages.mjs",
    "scripts/package-dev-requirements.mjs", "scripts/ci-linux-probe/run.mjs", "scripts/ci-product-subset/plan.mjs", "scripts/machine-slot.mjs", "scripts/script-paths.mjs",
  ];
  for (const file of BOTH) {
    for (const job of ["security", "product", "macos"] as const) whole(job, affected({ tests: someTests, changes: [{ path: file }] }), new RegExp(`runs whole when these change: ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  }
  assert.equal(FULL_WHEN.both.length, BOTH.length, "a new entry of FULL_WHEN.both is added to BOTH too");
  // An answer that lacks one of its four lists is not trusted: a missing `uncovered` is not "every file is covered".
  for (const key of ["tests", "full", "changes", "uncovered"] as const) {
    const partial: Partial<Affected> = affected({ tests: someTests });
    delete partial[key];
    whole("security", partial, new RegExp(`answered without ${key}`));
    whole("product", { ...affected({ tests: someTests }), [key]: null }, new RegExp(`answered without ${key}`), PRODUCT);
  }
  assert.equal(decideJob({ job: "security", list: LIST, affected: affected({ tests: someTests, uncovered: [] }) }).mode, "some", "an empty uncovered is an answer");
  // A rename counts by its old path too.
  whole("security", affected({ tests: someTests, changes: [{ path: "tests/elsewhere.test.ts", from: "tests/security-invariants-host.test.ts" }] }), /security-invariants-host/);
  whole("security", affected({ tests: someTests, changes: [{ path: "docs/system/SECURITY-INVARIANTS.md" }] }), /SECURITY-INVARIANTS\.md/);
  // CCR-08: independent security records retain the protected-document selection boundary.
  whole("security", affected({ tests: someTests, changes: [{ path: "docs/system/security-invariants/S-new-rule.md" }] }), /security-invariants/);
  for (const file of ["docs/system/SECURITY-INVARIANTS.md", "docs/system/security-invariants/S-new-rule.md", "tests/security-invariants-host.test.ts", "scripts/gates/security-invariants.mjs", "tests/ci-shard-weights-macos.json"]) {
    whole("macos", affected({ changes: [{ path: file }] }), /runs whole when these change/);
  }
  whole("macos", affected({ changes: [{ path: "docs/guide.md", from: "docs/system/security-invariants/S-old.md" }] }), /S-old/);
  whole("product", affected({ tests: someTests, changes: [{ path: "tests/quarantine.json" }] }), /quarantine\.json/, PRODUCT);
  whole("product", affected({ tests: someTests, changes: [{ path: "scripts/ci-linux-probe/select.mjs" }] }), /ci-linux-probe/, PRODUCT);
  whole("security", affected({ tests: someTests, changes: [{ path: "biome.jsonc" }] }), /biome\.jsonc/);
  whole("security", affected({ tests: touching(...LIST.slice(1)) }), /9 of its 10 files are selected/);
  // A trigger of one job does not make the other one whole.
  assert.notEqual(decideJob({ job: "product", list: PRODUCT, affected: affected({ tests: someTests, changes: [{ path: "docs/system/SECURITY-INVARIANTS.md" }] }) }).mode, "whole");
  assert.notEqual(decideJob({ job: "security", list: LIST, affected: affected({ tests: someTests, changes: [{ path: "tests/ci-product-subset.txt" }] }) }).mode, "whole");
  // A Markdown file at the root is a document, not a config; AGENTS.md is named on its own.
  assert.equal(decideJob({ job: "security", list: LIST, affected: affected({ tests: someTests, changes: [{ path: "README.md" }] }) }).mode, "some");
  // P1-7: on PRs, `spans-packages` alone (with zero uncovered files and no core/assembly/storage/deletes-code rules)
  // runs the affected union rather than forcing all 14 shards; `merge_group` still runs the complete lists.
  const multiLeaf = decideJob({ job: "security", list: LIST, affected: affected({ tests: someTests, full: [{ rule: "spans-packages", detail: "3 packages changed" }] }) });
  assert.equal(multiLeaf.mode, "some");
  assert.deepEqual(multiLeaf.files, [LIST[0]]);
  // Combining `spans-packages` with any structural rule still forces `whole`.
  whole("security", affected({ tests: someTests, full: [{ rule: "spans-packages", detail: "3 packages" }, { rule: "storage", detail: "packages/storage/src/a.ts" }] }), /full suite \(storage\)/);
});

/** The repository's files a script loads, following its relative imports (`import … from`, `import()`, `export … from`) to the end. */
function importClosure(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(path.join(repoRoot, file), "utf8");
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g)) visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]!)));
  };
  visit(entry);
  return [...seen].sort();
}

test("RAC-1760 every file the selection, affected-tests and the two runners load is a trigger, followed from the code, not from FULL_WHEN", () => {
  const someTests = touching(LIST[0]!);
  const trigger = (job: keyof typeof wholeShards, file: string) => decideJob({ job, list: job === "product" ? PRODUCT : LIST, affected: affected({ tests: someTests, changes: [{ path: file }] }) }).mode === "whole";
  // Both jobs are chosen by the selection and affected-tests, and both run through run-tests.mjs (the product runner's pool is its own,
  // but the probe's runner it shares is under scripts/ci-linux-probe/).
  const shared = [...new Set(["scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs", "scripts/affected-tests.mjs", "scripts/run-tests.mjs"].flatMap(importClosure))];
  for (const known of ["scripts/package-dev-requirements.mjs", "scripts/ci-linux-probe/select.mjs", "scripts/ci-linux-probe/run.mjs", "scripts/machine-slot.mjs", "scripts/ci-product-subset/plan.mjs"]) {
    assert.ok(shared.includes(known), `the import walk finds ${known} (it is not blind)`);
  }
  for (const file of shared) for (const job of ["security", "product", "macos"] as const) assert.ok(trigger(job, file), `${job}: ${file} is loaded by the selection or a runner, so changing it runs the job whole`);
  const product = importClosure("scripts/ci-product-subset.mjs");
  assert.ok(product.includes("scripts/ci-product-subset/report.mjs"), "the import walk follows the product runner");
  for (const file of product) assert.ok(trigger("product", file), `product: ${file} is loaded by its runner`);
});

test("RAC-1761 CIP-06 selected runner counts follow duration and browser capacity", () => {
  const selected = touching(...LIST.slice(0, 8));
  const choose = (seconds: number) => decideJob({ job: "security", list: LIST, affected: affected({ tests: selected }), weights: Object.fromEntries(LIST.map(file => [file, seconds])) });
  assert.deepEqual(choose(10).shards, [1], "eight short files need one runner");
  assert.deepEqual(choose(300).shards, [1, 2], "eight five-minute files need two four-worker runners");
  assert.deepEqual(choose(600).shards, [1, 2], "extra runners cannot make an indivisible ten-minute file faster");
  const smokes = PRODUCT.filter(entry => entry.browser).map(entry => entry.file);
  const decision = decideJob({ job: "product", list: PRODUCT, affected: affected({ tests: touching(...smokes.slice(0, 3)) }), weights: Object.fromEntries(smokes.map(file => [file, 240])) });
  assert.deepEqual(decision.shards, [1, 2, 3], "serial browser smokes each need their own runner to fit six minutes");
  assert.equal(decideJob({ job: "security", list: LIST, affected: affected() }).mode, "none");
});

test("RAC-1762 the outputs: files only for some, an anchored pattern that matches the chosen files and nothing else, the shards as JSON", () => {
  const product = decideJob({ job: "product", list: PRODUCT, affected: affected({ tests: touching(LIST[1]!, "tests/smoke-a.e2e.test.ts") }) });
  const security = decideJob({ job: "security", list: LIST, affected: affected({ tests: touching(LIST[2]!, LIST[3]!) }) });
  const macos = decideJob({ job: "macos", list: LIST, affected: affected({ tests: touching(LIST[4]!) }) });
  const lines = Object.fromEntries(outputLines({ security, product, macos }).map((line: string) => line.split(/=(.*)/s).slice(0, 2)));
  assert.deepEqual(lines, {
    security_mode: "some", security_shards: "[1]", security_files: `${LIST[2]} ${LIST[3]}`,
    product_mode: "some", product_shards: "[1]", product_only: lines.product_only,
    macos_mode: "some", macos_shards: "[1]", macos_files: LIST[4],
  });
  const only = new RegExp(lines.product_only!);
  assert.deepEqual(PRODUCT.map((entry) => entry.file).filter((file) => only.test(file)), [LIST[1], "tests/smoke-a.e2e.test.ts"]);
  assert.ok(!only.test(`${LIST[1]}x`) && !only.test(`x${LIST[1]}`) && !only.test("tests/item-1-test-ts"), "anchored, and a dot is a dot");
  const whole = decideJob({ job: "security", list: LIST, affected: null });
  const wholeLines = outputLines({ security: whole, product: whole, macos: decideJob({ job: "macos", list: LIST, affected: null }) });
  assert.ok(wholeLines.includes("security_files=") && wholeLines.includes("product_only=") && wholeLines.includes("security_shards=[1,2,3,4,5]"), wholeLines.join(" | "));
  assert.deepEqual(wholeLines.filter((line: string) => line.startsWith("macos_")), ["macos_mode=whole", "macos_shards=[1,2]", "macos_files="]);
});

test("RAC-1762 the security list is test:security with its globs expanded over tests/", () => {
  const files = readdirSync(path.join(repoRoot, "tests")).map((name) => `tests/${name}`);
  const packageJson = readFileSync(path.join(repoRoot, "package.json"), "utf8");
  const list = securityList(packageJson, files);
  const script = String(JSON.parse(packageJson).scripts["test:security"]);
  for (const file of files.filter((name) => /^tests\/security-invariants-[^/]+\.test\.ts$/.test(name))) assert.ok(list.includes(file), `${file} is matched by the glob`);
  for (const token of script.split(/\s+/).filter((word) => word.startsWith("tests/") && !word.includes("*"))) assert.ok(list.includes(token), token);
  assert.ok(list.every((file: string) => files.includes(file)), "every file of the list exists");
  assert.deepEqual(securityList(JSON.stringify({ scripts: { "test:security": "node scripts/run-tests.mjs tests/a-*.test.ts tests/b.test.ts" } }), ["tests/a-1.test.ts", "tests/a-2.test.mjs", "tests/ab.test.ts", "tests/a-x/y.test.ts"]), ["tests/a-1.test.ts", "tests/b.test.ts"]);
});

// ---- end to end ------------------------------------------------------------------------------------------------------------------
const SCRIPTS = ["scripts/run-tests/shard.mjs", "scripts/run-tests/strata.mjs", "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs", "scripts/affected-tests.mjs", "scripts/affected-tests", "scripts/ci-product-subset/plan.mjs", "scripts/ci-linux-probe/select.mjs", "scripts/package-dev-requirements.mjs", "scripts/script-paths.mjs", "scripts/machine-slot.mjs"];
function scratch() {
  const root = mkdtempSync(path.join(tmpdir(), "molis-test-selection-"));
  directories.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=selection", "-c", "user.email=selection@example.invalid", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  for (const item of SCRIPTS) cpSync(path.join(repoRoot, item), path.join(root, item), { recursive: true });
  put("package.json", JSON.stringify({ name: "scratch", private: true, scripts: {
    "test:security": "node scripts/run-tests.mjs tests/security-invariants-*.test.ts tests/demo-guard.test.ts",
    "test:security:macos": "node scripts/run-tests.mjs tests/security-invariants-*.test.ts tests/demo-guard.test.ts tests/demo-window.test.mjs",
  } }));
  put("plugins/native/demo/package.json", JSON.stringify({ name: "@molis-ai/molis-work-plugin-demo", private: true }));
  put("plugins/native/demo/src/thing.ts", "export function demoThingCount() { return 1; }\n");
  put("plugins/native/other/package.json", JSON.stringify({ name: "@molis-ai/molis-work-plugin-other", private: true }));
  put("plugins/native/other/src/other.ts", "export function otherPieceCount() { return 2; }\n");
  const plain = (body: string) => `import test from "node:test";\n${body}\ntest("ok", () => {});\n`;
  const demoTest = plain('import { demoThingCount } from "../plugins/native/demo/src/thing.ts";\nvoid demoThingCount;');
  put("tests/demo-guard.test.ts", demoTest);
  put("tests/demo-flow.test.ts", demoTest);
  put("tests/demo-native.test.ts", `// @requires-platform darwin\n${demoTest}`);
  put("tests/demo-window.test.mjs", demoTest + 'import { readFileSync } from "node:fs";\nreadFileSync("docs/guide.md", "utf8");\n');
  const macFiles = ["tests/demo-guard.test.ts", "tests/demo-native.test.ts", "tests/demo-window.test.mjs"];
  put("tests/ci-shard-weights.json", JSON.stringify(Object.fromEntries(macFiles.map(file => [file, 10]))));
  put("tests/ci-shard-weights-macos.json", JSON.stringify(Object.fromEntries(macFiles.map(file => [file, 240]))));
  put("tests/other-flow.test.ts", plain('import { otherPieceCount } from "../plugins/native/other/src/other.ts";\nvoid otherPieceCount;'));
  for (const name of ["host", "socket", "paths"]) put(`tests/security-invariants-${name}.test.ts`, plain(""));
  put("tests/i18n.test.ts", plain(""));
  for (const name of ["a", "b", "c"]) put(`tests/smoke-${name}.e2e.test.ts`, plain(""));
  put("tests/ci-product-subset.txt", ["tests/i18n.test.ts", "tests/demo-flow.test.ts", "tests/other-flow.test.ts", "tests/smoke-a.e2e.test.ts", "tests/smoke-b.e2e.test.ts", "tests/smoke-c.e2e.test.ts", ""].join("\n"));
  put("tests/quarantine.json", '{ "entries": [] }\n');
  put("docs/guide.md", "# Guide\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { root, put, commit: (message: string) => { git("add", "-A"); git("commit", "-q", "-m", message); } };
}
const select = (root: string, base = "HEAD^1", summary = "") => {
  const outputFile = path.join(root, "..", `${path.basename(root)}-output`);
  writeFileSync(outputFile, "");
  const run = spawnSync(process.execPath, [path.join(root, "scripts/ci-test-selection.mjs"), "--root", root, "--base", base], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summary } });
  directories.push(outputFile);
  const outputs = Object.fromEntries(readFileSync(outputFile, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2)));
  return { code: run.status, text: `${run.stdout}${run.stderr}`, outputs };
};

test("selection keeps the same affected files and sizes shards for actual browser and exclusive slots", () => {
  const { root, put, commit } = scratch();
  const files = Array.from({ length: 4 }, (_, index) => `tests/sizing-${index}.test.ts`);
  const product = files.slice(0, 2);
  put("package.json", JSON.stringify({ scripts: { "test:security": `node scripts/run-tests.mjs tests/security-invariants-*.test.ts ${files.join(" ")}` } }));
  put("tests/ci-product-subset.txt", [...product, "tests/i18n.test.ts", ...["a", "b", "c"].map(name => `tests/smoke-${name}.e2e.test.ts`)].join("\n"));
  put("tests/ci-shard-weights.json", JSON.stringify(Object.fromEntries(files.map(file => [file, 200]))));
  put("tests/fixtures/launch.ts", `export const browser = "google${"-chrome"}";\n`);
  commit("declare the same four security files and two product files for every selection");
  for (const [browserCount, alone, securityShards, productShards] of [[0, false, 1, 1], [2, false, 2, 2], [4, false, 4, 2], [0, true, 1, 2]] as const) {
    for (const [index, file] of files.entries()) {
      const header = index < browserCount ? 'import "./fixtures/launch.js";' : alone ? "// @runs-alone: starts four workers" : "";
      put(file, `${header}\nimport test from "node:test";\ntest("case ${browserCount} ${alone}", () => {});\n`);
    }
    commit(`${browserCount} browsers, exclusive=${alone}`);
    const { code, outputs, text } = select(root);
    assert.equal(code, 0, text);
    assert.equal(outputs.security_mode, "some", text);
    assert.deepEqual(outputs.security_files!.split(" "), files, text);
    assert.equal(JSON.parse(outputs.security_shards!).length, securityShards, text);
    assert.equal(outputs.product_mode, "some", text);
    const matches = new RegExp(outputs.product_only!);
    assert.deepEqual(files.filter(file => matches.test(file)), product, text);
    assert.equal(JSON.parse(outputs.product_shards!).length, productShards, text);
    assert.equal(outputs.macos_mode, undefined);
  }
});

test("CIP-12 end to end: a single changed gate test reaches the runner as a JSON file list", () => {
  const { root, put, commit } = scratch();
  put("tests/ci-install.test.ts", 'import test from "node:test"; test("install", () => {});\n');
  commit("change an install self-test");
  const { code, outputs, text } = select(root);
  assert.equal(code, 0, text);
  assert.equal(outputs.gate_rules_mode, "some", text);
  assert.deepEqual(JSON.parse(outputs.gate_rule_files!), ["tests/ci-install.test.ts"]);
  assert.equal(outputs.documentation_mode, "code");
  assert.equal(outputs.macos_mode, undefined, "dead PR macOS selection outputs are not emitted (tests-05)");
});

test("RAC-1763 CIP-18 end to end: ordinary docs skip runtime jobs, a plugin selects its own files, and security changes or faults run whole", () => {
  const { root, put, commit } = scratch();
  put("docs/guide.md", "# Guide\n\nMore words.\n");
  commit("docs");
  const docReaders = JSON.parse(execFileSync(process.execPath, ["scripts/affected-tests.mjs", "--base", "HEAD^1", "--wide", "--json"], { cwd: root, encoding: "utf8" }));
  assert.ok(docReaders.tests.some(({ file }: { file: string }) => file === "tests/demo-window.test.mjs"), "the doc-only override applies even when the Mac test reads the guide");
  const docs = select(root);
  assert.equal(docs.code, 0, docs.text);
  assert.deepEqual(docs.outputs, {
    security_mode: "none", security_shards: "[1]", security_files: "", product_mode: "none", product_shards: "[1]", product_only: "",
    native_mode: "none", documentation_mode: "only",
    gate_rules_mode: "none", gate_rule_files: "", shell_mode: "none", account_login_mode: "none",
  }, docs.text);

  put("plugins/native/demo/src/thing.ts", "export function demoThingCount() { return 3; }\n");
  commit("demo");
  const demo = select(root);
  assert.equal(demo.code, 0, demo.text);
  assert.equal(demo.outputs.security_mode, "some", demo.text);
  assert.equal(demo.outputs.security_files, "tests/demo-guard.test.ts");
  assert.equal(demo.outputs.product_mode, "some");
  assert.equal(demo.outputs.product_only, "^(?:tests/demo-flow\\.test\\.ts)$");
  assert.equal(demo.outputs.native_mode, "none", "a plugin's TypeScript is not read by the Rust and Swift checks");
  assert.match(demo.text, /### Security invariants: some, 1 runner/);

  put("tests/security-invariants-host.test.ts", 'import test from "node:test";\ntest("still ok", () => {});\n');
  commit("an invariant test");
  const invariant = select(root);
  assert.equal(invariant.outputs.security_mode, "whole", invariant.text);
  assert.equal(invariant.outputs.security_shards, "[1,2,3,4,5]");
  assert.equal(invariant.outputs.product_mode, "none", "the invariant test is not in the product list");

  put("docs/system/security-invariants/S-example.md", "# An invariant record\n");
  commit("edit only a protected invariant record");
  const protectedDoc = select(root);
  assert.equal(protectedDoc.outputs.documentation_mode, "code", protectedDoc.text);

  const broken = select(root, "no-such-ref");
  assert.equal(broken.code, 0, broken.text);
  assert.equal(broken.outputs.security_mode, "whole");
  assert.equal(broken.outputs.product_mode, "whole");
  assert.equal(broken.outputs.native_mode, "whole", "a selection that failed runs the macOS checks");
  assert.match(broken.text, /affected-tests failed/);

  put("tests/ci-product-subset.txt", "tests/i18n.test.ts\n");
  commit("a list that breaks its rules");
  const badList = select(root);
  assert.equal(badList.code, 0, badList.text);
  assert.deepEqual([badList.outputs.security_mode, badList.outputs.product_mode], ["whole", "whole"], badList.text);
  assert.match(badList.text, /the job lists could not be read/);
  assert.equal(badList.outputs.native_mode, "none", "the native decision reads no test list: an unreadable one does not make it run");

  put("apps/desktop/src-tauri/src/lib.rs", "pub fn one() -> u8 { 1 }\n");
  commit("a Rust file");
  assert.equal(select(root).outputs.native_mode, "whole");

  const usage = spawnSync(process.execPath, [path.join(root, "scripts/ci-test-selection.mjs"), "--bogus"], { encoding: "utf8" });
  assert.equal(usage.status, 2);
});

test("CIP-02 the entire merge group includes earlier code even when its last commit changes only docs", () => {
  const { root, put, commit } = scratch();
  put("plugins/native/demo/src/thing.ts", "export function demoThingCount() { return 4; }\n");
  commit("earlier queued code");
  put("docs/guide.md", "# Later queued document\n");
  commit("later queued docs");
  assert.equal(select(root, "HEAD^1").outputs.documentation_mode, "only", "the last parent alone would hide the earlier code");
  const group = select(root, "HEAD~2");
  assert.equal(group.code, 0, group.text);
  assert.equal(group.outputs.documentation_mode, "code");
  assert.equal(group.outputs.security_mode, "some");
  assert.equal(group.outputs.security_files, "tests/demo-guard.test.ts");
});

test("RAC-1763 end to end: a summary that cannot be written fails nothing, and an answer without uncovered runs everything", () => {
  const { root, put, commit } = scratch();
  put("plugins/native/demo/src/thing.ts", "export function demoThingCount() { return 3; }\n");
  commit("demo");
  // The summary is written before the outputs and cannot fail the step: the outputs are the step's last act.
  const noSummary = select(root, "HEAD^1", path.join(root, "no-such-directory", "summary.md"));
  assert.equal(noSummary.code, 0, noSummary.text);
  assert.match(noSummary.text, /the job summary could not be written/);
  assert.equal(noSummary.outputs.security_files, "tests/demo-guard.test.ts", "the decision is still written");

  // An affected-tests whose JSON lacks `uncovered` (an older or broken one) is not taken as "every changed file is read by a test".
  put("scripts/affected-tests.mjs", `console.log(JSON.stringify({ tests: [{ file: "tests/demo-guard.test.ts" }, { file: "tests/demo-flow.test.ts" }], full: [], changes: [{ path: "plugins/native/demo/src/thing.ts" }] }));\n`);
  const partial = select(root);
  assert.equal(partial.code, 0, partial.text);
  assert.deepEqual([partial.outputs.security_mode, partial.outputs.product_mode], ["whole", "whole"], partial.text);
  assert.match(partial.text, /answered without uncovered/);
  // What this scratch repository needs copied for the selection to run at all is a trigger of both jobs.
  for (const item of SCRIPTS) for (const job of ["security", "product", "macos"] as const) {
    const file = item.endsWith(".mjs") ? item : `${item}/index.mjs`;
    assert.equal(decideJob({ job, list: job === "product" ? PRODUCT : LIST, affected: affected({ tests: touching(LIST[0]!), changes: [{ path: file }] }) }).mode, "whole", `${job}: ${file}`);
  }
});

// ---- the workflow ------------------------------------------------------------------------------------------------------------------
test("RAC-1764 ci.yml: only a successful none skips a PR job; whole and untrusted selections run the complete list", () => {
  const selection = jobBlock("test-selection");
  assert.match(selection, /^    if: \$\{\{ github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group' \}\}$/m, "a pull request, and the merge queue for the macOS checks alone: a push, the nightly and manual runs run the whole lists");
  assert.match(selection, /^    timeout-minutes: \d+$/m);
  assert.match(selection, /fetch-depth: 2/, "HEAD^1 is in the checkout");
  assert.match(selection, /node scripts\/ci-test-selection\.mjs --base "\$base"/);
  assert.match(selection, /PUSH_BEFORE: \$\{\{ github\.event\.merge_group\.base_sha \}\}/);
  assert.doesNotMatch(selection, /pnpm install/, "no dependencies: it starts at once");
  assert.ok(!blockingJobs().includes("test-selection"), "the selector is an auxiliary Verify dependency, not a required test result");
  assert.match(jobBlock("verify"), /^    needs: \[.*test-selection\]$/m, "Verify directly receives the selection result and modes");
  assert.deepEqual(blockingJobs(), ["build", "checks", "account-login", "native-checks", "security-invariants", "security-invariants-macos", "product-subset"], "the blocking jobs are the ones of today, including the shared build and the one checks job");
  assert.match(jobBlock("verify"), /^    name: Verify$/m, "the required check keeps its name");

  for (const [name, key] of [["security-invariants", "security"], ["product-subset", "product"]] as const) {
    const job = jobBlock(name);
    assert.match(job, /^    needs: \[test-selection, queue-check, build\]$/m, name);
    assert.ok(job.includes(`    if: \${{ !cancelled() && needs.build.result == 'success' && !(github.event_name == 'push' && needs.queue-check.result == 'success' && needs.queue-check.outputs.verified == 'true') && !((github.event_name == 'pull_request' || github.event_name == 'merge_group') && needs.test-selection.result == 'success' && needs.test-selection.outputs.${key}_mode == 'none') }}`), `${name}: only successful none skips on pull_request or merge_group; all other selections run after build succeeds, except a trusted verified push (Decision 85)`);
    assert.ok(job.includes(`shard: \${{ fromJSON((github.event_name == 'pull_request' || github.event_name == 'merge_group') && needs.test-selection.result == 'success' && needs.test-selection.outputs.${key}_mode == 'some' && needs.test-selection.outputs.${key}_shards || '${key === "security" ? "[1, 2, 3, 4, 5]" : "[1, 2, 3]"}') }}`), `${name}: every leg unless a pull_request or merge_group selection that succeeded said fewer (Decision 85)`);
    assert.doesNotMatch(job, /^    continue-on-error:/m, `${name} blocks: a red run turns Verify red (decision #14, 2026-10-31)`);
    assert.ok(job.includes("${{ matrix.shard }}/${{ strategy.job-total }}"), `${name}: the shard is counted out of the legs that run`);
  }
  const security = jobBlock("security-invariants");
  assert.match(security, /if \[ -n "\$SELECTED" \]; then\n\s+read -r -a files <<< "\$SELECTED"\n\s+node scripts\/run-tests\.mjs --shard .+ "\$\{files\[@\]\}"\n\s+else\n\s+pnpm test:security --shard /, "an empty list never reaches run-tests.mjs (it would run every test): the whole list goes through test:security");
  // P0-04 / A4-2: Linux security-invariants enforces Chrome hard preflight (--no-sandbox wrapper) and --fail-on-all-skipped so browser security E2Es never silently skip green.
  assert.match(security, /test -n "\$chrome" \|\| .*exit 1/, "security-invariants hard-fails if Linux Chrome is unavailable");
  assert.match(security, /--no-sandbox/, "security-invariants wraps Linux Chrome with --no-sandbox");
  assert.match(security, /--fail-on-all-skipped/, "security-invariants selected-files path enforces --fail-on-all-skipped");
  assert.match(readFileSync(path.join(repoRoot, "package.json"), "utf8"), /"test:security":\s*"node scripts\/run-tests\.mjs --fail-on-all-skipped /, "test:security enforces --fail-on-all-skipped");
  // Decision 88 / D15 ③ (2026-12-08) covers `security-invariants-*` files only: the job keeps one retry for its other files,
  // and scripts/run-tests/pool.mjs refuses any retry to the security-invariant files (tests/run-tests-pool.test.ts).
  assert.match(security, /--skip-macos-only --fail-on-all-skipped --retries 1 "\$\{files\[@\]\}"/);
  assert.match(security, /pnpm test:security [^\n]*--retries 1\n/);
  const product = jobBlock("product-subset");
  assert.match(product, /set --\n\s+if \[ -n "\$ONLY" \]; then set -- --only "\$ONLY"; fi\n\s+exec node scripts\/ci-product-subset\.mjs --expect-platform linux "\$@" /, "--only only when files were chosen");
  // Evaluate the actual if/matrix/list expressions. Stale outputs from a failed selector, empty/unknown modes and
  // non-PR events must not turn a complete run into a one-shard or selected-file run.
  const NONE = { security_mode: "none", security_shards: "[1]", security_files: "", product_mode: "none", product_shards: "[1]", product_only: "", macos_mode: "none", macos_shards: "[1]", macos_files: "" };
  const SOME = { security_mode: "some", security_shards: "[1]", security_files: "tests/a.test.ts", product_mode: "some", product_shards: "[1]", product_only: "^(?:tests/a\\.test\\.ts)$", macos_mode: "some", macos_shards: "[1]", macos_files: "tests/mac.test.ts" };
  const WHOLE = { ...SOME, security_mode: "whole", product_mode: "whole", macos_mode: "whole" };
  const EMPTY = { security_mode: "", security_shards: "", security_files: "", product_mode: "", product_shards: "", product_only: "", macos_mode: "", macos_shards: "", macos_files: "" };
  const UNKNOWN = { ...SOME, security_mode: "unknown", product_mode: "unknown", macos_mode: "unknown" };
  const SECURITY_NONE = { ...SOME, security_mode: "none" };
  const PRODUCT_NONE = { ...SOME, product_mode: "none" };
  const MACOS_NONE = { ...SOME, macos_mode: "none" };
  type Expected = { runs: boolean; shards?: number[]; list?: string };
  const everything = {
    security: { runs: true, shards: wholeShards.security, list: "" },
    product: { runs: true, shards: wholeShards.product, list: "" },
    macos: { runs: true, shards: wholeShards.macos, list: "" },
  };
  const some: Expected = { runs: true, shards: [1], list: "some" };
  const none: Expected = { runs: false };
  const all = (expected: Expected) => ({ security: expected, product: expected, macos: expected });
  type Case = [string, string, Record<string, string>, ReturnType<typeof all>];
  const listed: Case[] = [
    ["pull_request", "success", NONE, all(none)],
    ["pull_request", "success", SOME, all(some)],
    ["pull_request", "success", { ...SOME, macos_shards: "[1,2]" }, { ...all(some), macos: { ...some, shards: [1, 2] } }],
    ["pull_request", "success", WHOLE, everything],
    ["pull_request", "success", EMPTY, everything],
    ["pull_request", "success", UNKNOWN, everything],
    ["pull_request", "success", SECURITY_NONE, { ...all(some), security: none }],
    ["pull_request", "success", PRODUCT_NONE, { ...all(some), product: none }],
    ["pull_request", "success", MACOS_NONE, { ...all(some), macos: none }],
    ...["failure", "cancelled", "skipped"].flatMap(result =>
      [NONE, SOME, WHOLE, EMPTY, UNKNOWN, SECURITY_NONE, PRODUCT_NONE, MACOS_NONE].map((left): Case =>
        ["pull_request", result, left, everything])),
    // Decision 85: merge_group honors test-selection identically to pull_request for Linux security-invariants and product-subset
    // (fail-closed to full shards on whole, empty, unknown, or selector failure/cancellation/skip), while macOS shards never run in merge_group or pull_request (user 2026-12-06).
    ["merge_group", "success", NONE, { security: none, product: none, macos: none }],
    ["merge_group", "success", SOME, { security: some, product: some, macos: none }],
    ["merge_group", "success", WHOLE, { ...everything, macos: none }],
    ["merge_group", "success", EMPTY, { ...everything, macos: none }],
    ["merge_group", "success", UNKNOWN, { ...everything, macos: none }],
    ["merge_group", "success", SECURITY_NONE, { security: none, product: some, macos: none }],
    ["merge_group", "success", PRODUCT_NONE, { security: some, product: none, macos: none }],
    ...["failure", "cancelled", "skipped"].flatMap(result =>
      [NONE, SOME, WHOLE, EMPTY, UNKNOWN, SECURITY_NONE, PRODUCT_NONE].map((left): Case =>
        ["merge_group", result, left, { ...everything, macos: none }])),
    ...["push", "schedule", "workflow_dispatch"].flatMap(event => [
      [event, "skipped", EMPTY, everything] as Case,
      [event, "success", SOME, everything] as Case,
      [event, "success", NONE, everything] as Case,
    ]),
  ];
  // Neither pull requests nor the merge queue run the macOS shards (user 2026-12-06); only pushes, the nightly and manual runs do.
  const cases: Case[] = listed.map(([event, result, outputs, expected]): Case =>
    [event, result, outputs, event === "pull_request" || event === "merge_group" ? { ...expected, macos: none } : expected]);
  for (const [name, key, env, files] of [
    ["security-invariants", "security", "SELECTED", "security_files"],
    ["product-subset", "product", "ONLY", "product_only"],
  ] as const) {
    const job = jobBlock(name);
    const expression = (pattern: RegExp) => { const found = pattern.exec(job)?.[1]; assert.ok(found, `${name}: ${pattern}`); return found; };
    const condition = expression(/^    if: \$\{\{ (.*) \}\}$/m);
    const matrix = expression(/^        shard: \$\{\{ (.*) \}\}$/m);
    const list = expression(new RegExp(`^          ${env}: \\$\\{\\{ (.*) \\}\\}$`, "m"));
    for (const [event, result, outputs, expectedJobs] of cases) {
      const expected = expectedJobs[key];
      const scope = { event, result, outputs };
      const what = `${name} on ${event}, test-selection ${result}, outputs ${JSON.stringify(outputs)}`;
      assert.equal(Boolean(evaluate(condition, scope)), expected.runs, `${what}: runs`);
      if (!expected.runs) continue;
      assert.deepEqual(evaluate(matrix, scope), expected.shards, `${what}: shards`);
      assert.equal(evaluate(list, scope), expected.list === "some" ? SOME[files] : expected.list, `${what}: the files`);
    }
  }
  // The retired linux-probe job is no longer in ci.yml (superseded by full-suite.yml).
  assert.doesNotMatch(workflow, /^  linux-probe:/m, "linux-probe has been retired from ci.yml");
  assert.ok(blockingTestRuns().some((words) => words.includes("tests/ci-test-selection.test.ts")), "a blocking job runs this file");
});

test("CIP-18 D15 tests-05 the macOS security job runs both full shards with one retry for files other than security-invariants-*, enforces --fail-on-all-skipped, and opens a nightly issue on failure", () => {
  const macos = jobBlock("security-invariants-macos");
  assert.doesNotMatch(macos, /^    continue-on-error:/m);
  assert.match(macos, /^      MOLIS_WORK_TEST_JOBS: 2$/m);
  assert.match(macos, /^        shard: \[1, 2\]$/m, "dead PR matrix branch is removed (tests-05)");
  assert.doesNotMatch(macos, /SELECTED:/, "dead PR SELECTED branch is removed (tests-05)");
  assert.match(macos, /pnpm test:security:macos [^\n]*--retries 1 /, "macOS security job keeps one retry for its non-security-invariant files");
  assert.match(readFileSync(path.join(repoRoot, "package.json"), "utf8"), /"test:security:macos":\s*"node scripts\/run-tests\.mjs --fail-on-all-skipped /, "test:security:macos enforces --fail-on-all-skipped (tests-05)");
  const step = macos.split("\n      - ").find(item => item.startsWith("name: Security invariants (macOS)"));
  assert.ok(step);
  assert.match(step, /pnpm test:security:macos --with-macos-cases --retries 1 --shard \$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}/);

  const report = jobBlock("nightly-security-report");
  assert.match(report, /^    needs: \[security-invariants-macos\]$/m);
  assert.match(report, /github\.event_name == 'schedule'/);
  assert.match(report, /issues: write/);
  assert.match(report, /gh issue create/);
  assert.match(report, /gh issue close/);
});

/**
 * A GitHub expression of the two jobs evaluated for one event, one result of `test-selection` and the outputs it left. `queue-check`
 * did not find the commit verified by the merge queue (it was skipped: not a push, or a push of its own); the skip it allows is
 * tests/ci-queue-verified.test.ts.
 */
function evaluate(expression: string, scope: { event: string; result: string; outputs: Record<string, string> }): unknown {
  const outputs = Object.fromEntries(Object.entries({ documentation_mode: "code", ...scope.outputs }).map(([name, value]) => [`needs.test-selection.outputs.${name}`, value]));
  return evaluateExpression(expression, { "github.event_name": scope.event, "needs.build.result": "success", "needs.test-selection.result": scope.result, "needs.queue-check.result": "skipped", "needs.queue-check.outputs.verified": "", ...outputs });
}

test("RAC-1765 ci.yml: every output the script writes is passed on by the job, and the jobs read only those", () => {
  const security = decideJob({ job: "security", list: LIST, affected: null });
  const written = outputLines({ security, product: security, native: decideNative({ affected: null }), ...decideChecks({ affected: null }) }).map((line: string) => line.split("=")[0]).sort();
  const selection = jobBlock("test-selection");
  const passed = [...selection.matchAll(/^      ([a-z_]+): \$\{\{ steps\.select\.outputs\.([a-z_]+) \}\}$/gm)].map((match) => { assert.equal(match[1], match[2]); return match[1]!; }).sort();
  assert.deepEqual(passed, written);
  const read = [...new Set([...workflow.matchAll(/needs\.test-selection\.outputs\.([a-z_]+)/g)].map((match) => match[1]!))].sort();
  assert.deepEqual(read.filter((name) => !written.includes(name)), [], "no job reads an output that is never written");
  assert.deepEqual(written.filter((name: string) => !read.includes(name)), [], "every output is read by a job");
});

test("RAC-1766 the Rust and Swift checks run when a changed file is one they read, and are skipped for anything else", () => {
  const change = (...paths: string[]) => decideNative({ affected: affected({ changes: paths.map((file) => ({ path: file })) }) });
  // Written out here, one file for each kind, not read from NATIVE_RUN_WHEN, so that dropping one of them from the script is seen.
  for (const file of [
    "apps/desktop/src-tauri/src/lib.rs", "apps/desktop/src-tauri/Cargo.lock", "apps/desktop/package.json", "apps/desktop/adapters/tauri/src/drop_wheel.rs",
    "apps/local-host/native/materials/MolisMaterial.swift", "apps/local-host/native/computer/Sources/main.swift", "apps/local-host/native/computer/build.sh",
    "apps/local-host/native/materials/build.sh", "crates/elsewhere/src/lib.rs", "other/Cargo.toml", "other/Cargo.lock",
    "rust-toolchain.toml", "sub/rust-toolchain", "clippy.toml", "rustfmt.toml", ".cargo/config.toml", ".github/workflows/ci.yml", ".github/workflows/full-suite.yml", ".github/actions/setup-work/action.yml",
    "scripts/gates/native-checks.mjs", "scripts/script-paths.mjs", "tests/native-checks.test.mjs", "scripts/ci-test-selection.mjs", "package.json", ".nvmrc", "pnpm-lock.yaml",
    "apps/workbench/resources/languages.json", "packages/design-system/resources/skins/pure-studio.json", "packages/design-system/resources/skins/soft-workbench.json", "packages/design-system/resources/fonts/system-sans.json",
  ]) {
    const decision = change("docs/guide.md", file);
    assert.equal(decision.mode, "whole", `${file}: ${JSON.stringify(decision)}`);
    assert.match(decision.reasons[0]!, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  // A rename is read by both names, so moving a Rust file out of the shell, or a document into it, is seen.
  assert.equal(decideNative({ affected: affected({ changes: [{ path: "docs/old.md", from: "apps/desktop/src-tauri/src/old.rs", status: "R" }] }) }).mode, "whole");
  assert.equal(decideNative({ affected: affected({ changes: [{ path: "apps/desktop/src-tauri/src/new.rs", from: "docs/new.md", status: "R" }] }) }).mode, "whole");
  // What it does not read: documents, specs, prototypes, the product's TypeScript, tests and skills.
  const none = change("docs/system/ARCHITECTURE.md", "specs/post-anticorruption-roadmap/spec.md", "AGENTS.md", "README.md", "prototypes/onboarding/index.html",
    "packages/design-system/src/styles/toast.ts", "plugins/native/todo/src/store.ts", "tests/board-overflow.e2e.test.ts", "skills/molis-plugin-dev/SKILL.md", "apps/workbench/src/primitive-catalog.ts",
    "tooling/gates/README.md", "specs/BACKLOG.md", "scripts/anything.sh", "tools/helper.py");
  assert.deepEqual(none.mode, "none", JSON.stringify(none));
  assert.equal(change().mode, "none", "an empty change reads nothing");
  // Every other way out runs it: no answer, a failed one, one without the changes.
  for (const input of [{ affected: null, failure: "affected-tests failed: boom" }, { affected: null }, { affected: { tests: [], full: [], uncovered: [] } }, { affected: { changes: "docs/guide.md" } }]) {
    assert.equal(decideNative(input as Parameters<typeof decideNative>[0]).mode, "whole", JSON.stringify(input));
  }
  assert.match(decideNative({ affected: null, failure: "affected-tests failed: boom" }).reasons[0]!, /affected-tests failed: boom/);
  // The outputs name the mode and nothing else: no shards, no files.
  const wholeJob = (job: keyof typeof wholeShards) => decideJob({ job, list: LIST, affected: null });
  assert.deepEqual(outputLines({ security: wholeJob("security"), product: wholeJob("product"), macos: wholeJob("macos"), native: none }).filter((line: string) => line.startsWith("native")), ["native_mode=none"]);
  assert.ok(NATIVE_RUN_WHEN.extensions.includes(".rs") && NATIVE_RUN_WHEN.extensions.includes(".swift"));
});

test("127-4b the Rust checks run when a Workbench language file's desktop words change, and not for its other words", () => {
  const file = "apps/workbench/resources/locales/en.json";
  const pack = (messages: Record<string, string>) => JSON.stringify({ owner: "workbench", locale: "en", messages });
  const before = pack({ "workbench.native-app.quit": "Quit", "workbench.home.title": "Home" });
  const run = (headText: string, pairs: Record<string, { baseText: string; headText: string }> = { [file]: { baseText: before, headText } }) =>
    decideNative({ affected: affected({ changes: [{ path: file }] }), pairs }).mode;
  assert.equal(run(pack({ "workbench.native-app.quit": "Quit", "workbench.home.title": "Start" })), "none", "a page's words: the shell does not compile them");
  assert.equal(run(pack({ "workbench.native-app.quit": "Quit", "workbench.native-app.unused": "Unused", "workbench.home.title": "Home" })), "whole", "an added desktop word");
  assert.equal(run(pack({ "workbench.home.title": "Home" })), "whole", "a removed desktop word");
  assert.equal(run(pack({ "workbench.native-app.quit": "Exit", "workbench.home.title": "Home" })), "whole", "a reworded desktop word");
  assert.equal(run("{"), "whole", "a file that is not a language file now fails closed");
  assert.equal(run(before, {}), "whole", "no base to compare with fails closed");
});

test("D85 native-checks skips Linux-only ci.yml edits and fails closed on header, native-checks, or unreadable base", () => {
  const baseWorkflow = [
    "name: CI",
    "on: [pull_request, merge_group]",
    "",
    "jobs:",
    "  checks:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo checks",
    "",
    "  native-checks:",
    "    name: Rust and Swift checks",
    "    runs-on: macos-latest",
    "    steps:",
    "      - run: node scripts/gates/native-checks.mjs rust",
    "",
    "  # comment before linux job",
    "  product-subset:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo subset",
    "",
  ].join("\n");
  const linuxOnlyEdit = baseWorkflow.replace("echo subset", "echo subset-scoped").replace("echo checks", "echo checks-v2");
  const nativeJobEdit = baseWorkflow.replace("native-checks.mjs rust", "native-checks.mjs swift");
  const headerEdit = baseWorkflow.replace("name: CI", "name: CI v2");
  const trailingTopLevelEdit = `${baseWorkflow}\nenv:\n  FOO: bar\n`;
  const missingNativeBlock = baseWorkflow.replace("  native-checks:", "  other-job:");

  assert.equal(ciYmlTouchesNative(baseWorkflow, linuxOnlyEdit), false);
  assert.equal(ciYmlTouchesNative(baseWorkflow, nativeJobEdit), true);
  assert.equal(ciYmlTouchesNative(baseWorkflow, headerEdit), true);
  assert.equal(ciYmlTouchesNative(baseWorkflow, trailingTopLevelEdit), true);
  assert.equal(ciYmlTouchesNative(baseWorkflow, missingNativeBlock), true);
  assert.equal(ciYmlTouchesNative(null as unknown as string, baseWorkflow), true);
  assert.equal(extractNativeCiSlice("name: CI\n"), null);

  const workflowPair = (headText: string) => ({ ".github/workflows/ci.yml": { baseText: baseWorkflow, headText } });
  const ciOnlyAffected = affected({ changes: [{ path: ".github/workflows/ci.yml" }, { path: "tests/ci-test-selection.test.ts" }] });
  // (a) Linux-only ci.yml edit skips native-checks so macos-latest is not starved.
  assert.equal(decideNative({ affected: ciOnlyAffected, pairs: workflowPair(linuxOnlyEdit) }).mode, "none");
  // (b) Edits inside native-checks: or top-level header trigger whole fail-closed.
  assert.equal(decideNative({ affected: ciOnlyAffected, pairs: workflowPair(nativeJobEdit) }).mode, "whole");
  assert.equal(decideNative({ affected: ciOnlyAffected, pairs: workflowPair(headerEdit) }).mode, "whole");
  // (c) Unreadable base or missing base/root fails closed to whole.
  assert.equal(decideNative({ affected: ciOnlyAffected }).mode, "whole");
  assert.equal(decideNative({ affected: ciOnlyAffected, root: repoRoot, base: "refs/heads/no-such-base-ref" }).mode, "whole");
  // (d) Any co-changed native trigger alongside a Linux-only ci.yml edit still runs whole.
  const withRust = affected({ changes: [{ path: ".github/workflows/ci.yml" }, { path: "apps/desktop/src-tauri/src/lib.rs" }] });
  assert.equal(decideNative({ affected: withRust, pairs: workflowPair(linuxOnlyEdit) }).mode, "whole");

  // End-to-end via real git repository + ci-test-selection.mjs CLI.
  const { root, put, commit } = scratch();
  put(".github/workflows/ci.yml", baseWorkflow);
  commit("add workflow");
  put(".github/workflows/ci.yml", linuxOnlyEdit);
  commit("linux-only workflow tweak");
  const linuxRun = select(root);
  assert.equal(linuxRun.code, 0, linuxRun.text);
  assert.equal(linuxRun.outputs.native_mode, "none", linuxRun.text);

  put(".github/workflows/ci.yml", nativeJobEdit);
  commit("edit native-checks block");
  const nativeRun = select(root);
  assert.equal(nativeRun.code, 0, nativeRun.text);
  assert.equal(nativeRun.outputs.native_mode, "whole", nativeRun.text);
});
