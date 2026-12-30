// CIP-09: regression coverage for the workflow contract, alongside the existing install, timeout, product and runner cases.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { decideChecks } from "../scripts/ci-check-selection.mjs";
import { gateRuleFiles } from "../scripts/run-tests/strata.mjs";
import { evaluateExpression, fullSuiteWorkflow, jobBlock, stepScript } from "./fixtures/ci-workflow.js";

const decide = (input: { affected: unknown; failure?: unknown }) =>
  (decideChecks as (arg: { affected: unknown; failure?: unknown }) => {
    documentation: { mode: string; reasons: unknown[] };
    gate_rules: { mode: string; files?: string[]; reasons: unknown[] };
    shell: { mode: string; reasons: unknown[] };
    account_login: { mode: string; reasons: unknown[] };
  })(input);

const change = (...paths: string[]) => ({ changes: paths.map(path => ({ path })), tests: [], full: [], uncovered: [] });
test("CIP-01 CIP-02 CIP-04 documentation selection rejects mixed, protected, unknown and malformed changes", () => {
  for (const file of ["docs/guide.md", "specs/example/spec.md", "specs/README.md", "README.md"]) {
    const result = decide({ affected: change(file) });
    assert.equal(result.documentation.mode, "only", file);
    assert.equal(result.gate_rules.mode, "none", file);
    assert.equal(result.shell.mode, "none", file);
  }
  for (const file of ["AGENTS.md", "skills/example/SKILL.md", "docs/system/SECURITY-INVARIANTS.md", "docs/releases/CHECKLIST.md", "docs/SSOT-MATRIX.md", "plugins/native/todo/README.md", "unknown.md", "docs/tool.json", "plugins/native/todo/src/store.ts"]) {
    assert.equal(decide({ affected: change("docs/guide.md", file) }).documentation.mode, "code", file);
  }
  const rename = { ...change("docs/guide.md"), changes: [{ path: "docs/guide.md", from: "scripts/check.mjs" }] };
  assert.equal(decide({ affected: rename }).documentation.mode, "code");
  for (const affected of [null, {}, { changes: [] }, { ...change(), changes: [{ path: null }] }]) {
    const result = decide({ affected });
    assert.equal(result.documentation.mode, "code");
    assert.equal(result.gate_rules.mode, "whole");
  }
  assert.equal(decide({ affected: change("plugins/native/todo/src/store.ts", "tests/todo-store.test.ts", "tests/fixtures/todo-helper.ts", "specs/todo/spec.md", "README.md") }).gate_rules.mode, "none");
  for (const file of ["scripts/check.mjs", "tooling/gates/new-rule.json", "tests/fixture.txt", "tests/fixtures/ci-workflow.ts", "tests/quarantine.json", "pnpm-lock.yaml", "unknown/input.toml", "apps/workbench/vite.config.ts"]) {
    assert.equal(decide({ affected: change(file) }).gate_rules.mode, "whole", file);
  }
});

test("CIP-12 gate self-tests use both rename paths, explicit readers and rule data; unknown inputs keep every rule", () => {
  const select = (affected: object) => decide({ affected }).gate_rules;
  const rule = "tests/ci-install.test.ts";
  const lint = "tests/health-gates-spec-coverage.test.ts";
  assert.deepEqual(select(change(rule)).files, [rule]);
  const renamed = { ...change(), changes: [{ path: "docs/guide.md", from: "tooling/gates/secret-allowlist.txt" }], tests: [{ file: lint }] };
  assert.deepEqual(select(renamed).files, [lint], "S-19 has its own blocking step");
  const product = { ...change("plugins/native/todo/src/store.ts"), tests: [{ file: lint, reasons: [{ code: "reads-file" }] }, { file: "tests/account-session.test.ts" }] };
  assert.deepEqual(select(product).files, [lint]);
  assert.equal(select({ ...product, tests: [{ file: lint, reasons: [{ code: "reads-folder" }] }] }).mode, "none");
  const owners = "tests/health-gates-table-owners.test.ts";
  assert.deepEqual(select({ ...change("scripts/gates/table-owners.mjs"), tests: [{ file: owners }] }).files, [owners]);
  assert.equal(select(change("scripts/gates/new-unmapped.mjs")).mode, "whole");
  assert.deepEqual(select(change("plugins/native/todo/README.md")).files, ["tests/affected-tests.test.ts"]);
  for (const file of ["scripts/run-tests/strata.mjs", "tests/fixtures/ci-workflow.ts", ".github/workflows/ci.yml", "new/fixture.json"]) {
    assert.equal(select(change(rule, file)).mode, "whole", file);
  }
  // Since 113-2 no guardrail self-test opens a document: the security-invariant records are checked by the guardrails step itself,
  // which runs on every change, so a protected document adds no self-test.
  for (const file of ["docs/system/SECURITY-INVARIANTS.md", "skills/example/AGENTS.md"]) assert.deepEqual(select(change(rule, file)).files, [rule], file);
  assert.equal(select({ ...change(rule), tests: [null] }).mode, "whole");
  assert.equal(select({ ...change(rule), tests: [{ file: lint, reasons: {} }] }).mode, "whole");
  assert.equal(select({ ...change(rule), tests: [{ file: lint, reasons: [] }] }).mode, "whole");
});

test("CIP-12 documents and fixtures beside product code scope rule self-tests to their readers", () => {
  const input = {
    ...change("apps/workbench/src/view.ts", "docs/system/CONTRACT-CHANGES.md", "skills/example/SKILL.md", "tests/fixtures/web-route-table.snapshot.json"),
    full: ["shared core"], uncovered: ["apps/workbench/src/view.ts"],
    tests: [
      { file: "tests/affected-tests.test.ts", reasons: [{ code: "readme" }] },
      { file: "tests/page-assets-budget.test.ts", reasons: [{ code: "package" }] },
      { file: "tests/ci-shard-weights.test.ts", reasons: [{ code: "uses-changed-helper" }] },
      { file: "tests/health-gates-spec-coverage.test.ts", reasons: [{ code: "uses-name" }, { code: "reads-folder" }] },
    ],
  };
  const result = decide({ affected: input });
  assert.equal(result.documentation.mode, "code");
  assert.equal(result.account_login.mode, "whole");
  // page-assets-budget reads the package but is an on-demand tool's test since 113-2, not a guardrail self-test.
  assert.deepEqual(result.gate_rules.files, ["tests/affected-tests.test.ts", "tests/ci-shard-weights.test.ts"]);
  for (const path of ["scripts/run-tests.mjs", "tooling/gates/new-rules.mjs", "tests/fixtures/goals-page-golden/unknown.mjs"]) {
    assert.equal(decide({ affected: { ...input, changes: [{ path: "docs/design/pane.css", from: path }] } }).gate_rules.mode, "whole", path);
  }
});

test("CIP-12 directory walkers and indirect rule imports still run for their inputs", () => {
  const files = (path: string) => decide({ affected: change(path) }).gate_rules.files ?? [];
  assert.ok(files("tests/ci-shard-weights.json").includes("tests/run-tests-shard.test.ts"));
  // A tool module no guardrail self-test reads (the page-asset and first-screen tools) is unmapped: whole.
  for (const tool of ["scripts/gates/page-assets.mjs", "scripts/gates/first-screen.mjs"]) {
    assert.equal(decide({ affected: change(tool) }).gate_rules.mode, "whole", tool);
  }
  assert.ok(files("scripts/gates/test-assert-matchers.mjs").includes("tests/health-gates-test-assert-matchers.test.ts"));
  assert.ok(files("tooling/gates/platform-plugin-names.json").includes("tests/health-gates-platform-plugin-names.test.ts"));
  assert.ok(files("docs/releases/POLICY.md").includes("tests/verify-release-versions.test.ts"));
  assert.ok(files("tooling/gates/table-owners.json").includes("tests/health-gates-table-owners.test.ts"));
  assert.ok(files("scripts/gates/vendored-provenance.mjs").includes("tests/vendor-provenance.test.ts"));
  assert.ok(files("scripts/test-imports/graph.mjs").includes("tests/health-gates-test-imports-tool.test.ts"));
  assert.ok(files("scripts/gates/security-invariants.mjs").includes("tests/health-gates-ci-conflict-records.test.ts"));
  for (const test of ["tests/health-gates-table-owners.test.ts", "tests/vendor-provenance.test.ts", "tests/health-gates-test-imports-tool.test.ts"]) {
    assert.ok(files("scripts/check-health-gates.mjs").includes(test), test);
  }
});

test("CIP-05 shell and account-login checks follow their own inputs", () => {
  for (const file of ["scripts/task.sh", "tools/task.py", ".github/workflows/ci.yml", ".github/actions/setup-work/action.yml", "scripts/gates/native-checks.mjs"]) assert.equal(decide({ affected: change(file) }).shell.mode, "whole");
  assert.equal(decide({ affected: change("plugins/native/todo/src/store.ts") }).shell.mode, "none");
  for (const file of [
    "horizontal/account/src/a.ts",
    "horizontal/installer/src/a.ts",
    "horizontal/connectors/src/a.ts",
    ".github/actions/setup-work/action.yml",
    "apps/local-host/src/a.ts",
    "apps/workbench/src/a.ts",
    "packages/contracts/src/a.ts",
    "packages/kernel/src/a.ts",
    "packages/plugin-runtime/src/a.ts",
    "packages/plugin-sdk/src/a.ts",
    "modules/sync-replication/src/a.ts",
    "scripts/account-authentication.test.mjs",
    "unknown/file.toml",
  ]) {
    assert.equal(decide({ affected: change(file) }).account_login.mode, "whole", file);
  }
  assert.equal(decide({ affected: change("plugins/native/todo/src/store.ts", "tests/todo-store.test.ts") }).account_login.mode, "none");
  assert.equal(decide({ affected: change("docs/guide.md") }).account_login.mode, "none");
});

const modes = { documentation_mode: "only", gate_rules_mode: "none", shell_mode: "none", account_login_mode: "none", native_mode: "none", security_mode: "none", macos_mode: "none", product_mode: "none" };
const scope = (event: string, result = "success", extra: Record<string, string> = {}) => ({ "github.event_name": event, "needs.queue-check.result": "skipped", "needs.queue-check.outputs.verified": "", "needs.build.result": "success", "needs.test-selection.result": result, ...Object.fromEntries(Object.entries({ ...modes, ...extra }).map(([k, v]) => [`needs.test-selection.outputs.${k}`, v])) });
const skipped = ["build", "account-login", "native-checks", "security-invariants", "security-invariants-macos", "product-subset"];
const condition = (block: string) => /^    if: \$\{\{ (.*) \}\}$/m.exec(block)![1]!;
const stepOf = (block: string, name: string) => block.split("\n      - ").find(item => item.startsWith(`name: ${name}`))!;
const stepCondition = (step: string) => /if: \$\{\{ (.*) \}\}/.exec(step)![1]!;
test("CIP-01 CIP-02 CIP-04 workflow skips only successful scoped work, retains the guardrails and secrets, and uses the merge-group base", () => {
  for (const name of [...skipped, "checks"]) {
    const jobCondition = condition(jobBlock(name));
    for (const event of ["pull_request", "merge_group", "push", "schedule", "workflow_dispatch"]) {
      assert.equal(Boolean(evaluateExpression(jobCondition, scope(event))), !["pull_request", "merge_group"].includes(event) || !skipped.includes(name), `${event}: ${name}`);
      // Pull requests and the merge queue never run the macOS shards (user 2026-12-06); every other selection outcome runs the full job.
      const queueMacos = (event === "merge_group" || event === "pull_request") && name === "security-invariants-macos";
      for (const result of ["failure", "cancelled", "skipped"]) assert.equal(Boolean(evaluateExpression(jobCondition, scope(event, result))), !queueMacos, `${name}: ${result} on ${event}`);
    }
  }
  // One checks job: it runs after a successful build, and without one when a documentation-only change skipped it; a failed or
  // cancelled build gives it nothing to check, so Verify fails on both.
  const checks = jobBlock("checks");
  const checksCond = condition(checks);
  assert.match(checks, /^    needs: \[test-selection, queue-check, build\]$/m);
  for (const event of ["pull_request", "merge_group", "schedule"]) {
    assert.equal(evaluateExpression(checksCond, { ...scope(event), "needs.build.result": "skipped" }), true, `${event}: checks run when build was skipped`);
    for (const result of ["failure", "cancelled"]) {
      assert.equal(evaluateExpression(checksCond, { ...scope(event), "needs.build.result": result }), false, `${event}: checks cannot run when build is ${result}`);
    }
  }
  // Decision 85: merge_group honors test-selection identically to pull_request for account-login, security-invariants, and product-subset.
  const accountCond = condition(jobBlock("account-login"));
  assert.equal(Boolean(evaluateExpression(accountCond, scope("merge_group", "success", { documentation_mode: "code", account_login_mode: "none" }))), false);
  assert.equal(Boolean(evaluateExpression(accountCond, scope("merge_group", "success", { documentation_mode: "code", account_login_mode: "whole" }))), true);
  assert.equal(Boolean(evaluateExpression(accountCond, scope("pull_request", "success", { documentation_mode: "code", account_login_mode: "none" }))), false);
  const securityCond = condition(jobBlock("security-invariants"));
  assert.equal(Boolean(evaluateExpression(securityCond, scope("merge_group", "success", { documentation_mode: "code", security_mode: "none" }))), false);
  assert.equal(Boolean(evaluateExpression(securityCond, scope("merge_group", "success", { documentation_mode: "code", security_mode: "some" }))), true);
  const productCond = condition(jobBlock("product-subset"));
  assert.equal(Boolean(evaluateExpression(productCond, scope("merge_group", "success", { documentation_mode: "code", product_mode: "none" }))), false);
  assert.equal(Boolean(evaluateExpression(productCond, scope("merge_group", "success", { documentation_mode: "code", product_mode: "some" }))), true);
  // The secret scan and the guardrails run on every event; the guardrails compare nothing with a merge-base.
  for (const name of ["No credentials in the commits this change adds", "Guardrails", "Lint rules that block"]) assert.doesNotMatch(stepOf(checks, name), /^\s+if:/m, name);
  assert.match(stepOf(checks, "Guardrails"), /run: node scripts\/check-health-gates\.mjs$/m);
  assert.match(stepOf(checks, "Lint rules that block"), /run: pnpm lint:ci$/m);
  assert.match(stepOf(checks, "No credentials in the commits this change adds"), /SECRET_SCAN_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.merge_group\.base_sha \|\| github\.event\.before \}\}/);
  // The steps a successful selection can skip: shell and Python checks, and the guardrail self-tests. Any other outcome runs them.
  for (const [name, mode] of [["Shell and Python checks", "shell_mode"], ["Guardrail and CI script tests", "gate_rules_mode"]] as const) {
    const cond = stepCondition(stepOf(checks, name));
    assert.equal(Boolean(evaluateExpression(cond, scope("pull_request"))), false, name);
    assert.equal(Boolean(evaluateExpression(cond, scope("schedule"))), true, name);
    assert.equal(Boolean(evaluateExpression(cond, scope("pull_request", "success", { [mode]: "whole" }))), true, name);
    for (const result of ["failure", "cancelled", "skipped"]) assert.equal(Boolean(evaluateExpression(cond, scope("pull_request", result))), true, `${name}: ${result}`);
  }
  const selection = jobBlock("test-selection");
  assert.match(selection, /PUSH_BEFORE: \$\{\{ github.event.merge_group.base_sha \}\}/);
  assert.match(selection, /base="\$\(node scripts\/ci-health-base.mjs\)"/);
  const reportCond = condition(jobBlock("nightly-security-report"));
  for (const event of ["pull_request", "merge_group", "push", "workflow_dispatch"]) {
    assert.equal(Boolean(evaluateExpression(reportCond, { ...scope(event), "needs.security-invariants-macos.result": "failure" })), false, `nightly-security-report skips ${event}`);
  }
  assert.equal(Boolean(evaluateExpression(reportCond, { ...scope("schedule"), "needs.security-invariants-macos.result": "failure" })), true, "nightly-security-report runs on schedule failure");
  assert.equal(Boolean(evaluateExpression(reportCond, { ...scope("schedule"), "needs.security-invariants-macos.result": "success" })), true, "nightly-security-report runs on schedule success to auto-close open issue");
  assert.equal(Boolean(evaluateExpression(reportCond, { ...scope("schedule"), "needs.security-invariants-macos.result": "cancelled" })), false, "nightly-security-report skips cancelled runs");
});

test("CIP-12 the workflow narrows gate self-tests only for a successful PR or merge group selection", () => {
  const checks = jobBlock("checks");
  const security = stepOf(checks, "Build product contracts hold");
  assert.equal(stepCondition(security), "needs.build.result == 'success'");
  assert.ok(security.includes("tests/secret-scan.test.ts"));
  for (const name of ["style-has-scope", "soft-workbench-refinement", "fill-message", "sdk-ui-markup", "project-deletion-declarations", "system-action-words"])
    assert.ok(security.includes(`tests/${name}.test.ts`), `${name} runs before a merge (CIP-20)`);
  assert.ok(!security.includes("style-source-rules"), "a scan of source text stays in the full suite");
  const step = stepOf(checks, "Guardrail and CI script tests");
  assert.ok(step.includes('run: node scripts/run-tests.mjs --gate-rules "$SELECTED_GATE_TESTS"'));
  const stepCond = stepCondition(step);
  const environment = /SELECTED_GATE_TESTS: \$\{\{ (.*) \}\}/.exec(step)![1]!;
  const files = '["tests/ci-install.test.ts"]';
  for (const event of ["pull_request", "merge_group", "push", "schedule", "workflow_dispatch"]) {
    const scoped = event === "pull_request" || event === "merge_group";
    for (const result of ["success", "failure", "cancelled", "skipped"]) {
      for (const mode of ["none", "some", "whole", "unknown", ""]) {
        const context = scope(event, result, { gate_rules_mode: mode, gate_rule_files: files });
        assert.equal(evaluateExpression(stepCond, context), !(scoped && result === "success" && mode === "none"));
        assert.equal(evaluateExpression(environment, context), scoped && result === "success" && mode === "some" ? files : "");
      }
    }
  }
  const checkout = readdirSync(new URL("./", import.meta.url)).map(name => `tests/${name}`);
  const all = gateRuleFiles(checkout, "");
  assert.ok(all.length > 0);
  assert.deepEqual(gateRuleFiles(checkout, '["outside.ts"]'), all, "a selection outside the suite runs the whole suite");
  assert.deepEqual(gateRuleFiles(checkout, files), ["tests/ci-install.test.ts"]);
});

test("CIP-03 CIP-14 Verify executes the real shell verdict and rejects unauthorized skips, failures and cancellation", () => {
  const step = jobBlock("verify").split("\n      - ").find(step => step.startsWith("name: Required package gate"))!;
  const script = stepScript(step);
  const names = ["BUILD", "ACCOUNT_LOGIN", "CHECKS", "NATIVE_CHECKS", "SECURITY_INVARIANTS", "SECURITY_INVARIANTS_MACOS", "PRODUCT_SUBSET"];
  const skippedNames = names.filter(name => name !== "CHECKS");
  // The modes Verify reads; gate_rules_mode and shell_mode only scope steps inside the checks job.
  const verifyModes = Object.fromEntries(Object.entries(modes).filter(([key]) => !["gate_rules_mode", "shell_mode"].includes(key)));
  const env = { ...process.env, GITHUB_EVENT_NAME: "merge_group", QUEUE_CHECK_RESULT: "skipped", QUEUE_VERIFIED: "", TEST_SELECTION_RESULT: "success", ...Object.fromEntries(Object.entries(verifyModes).map(([k,v]) => [k.toUpperCase(),v])), ...Object.fromEntries(names.map(name => [`${name}_RESULT`, skippedNames.includes(name) ? "skipped" : "success"])) };
  const verdict = (over: Record<string,string> = {}) => spawnSync("bash", ["-eo", "pipefail", "-c", script], { env: { ...env, ...over }, encoding: "utf8" }).status;
  assert.equal(verdict(), 0);
  assert.equal(verdict({ GITHUB_EVENT_NAME: "pull_request" }), 0);
  const green = Object.fromEntries(names.map(name => [`${name}_RESULT`, "success"]));
  assert.equal(verdict({ ...green, DOCUMENTATION_MODE: "code" }), 0);
  for (const event of ["pull_request", "merge_group"]) assert.equal(verdict({ ...green, GITHUB_EVENT_NAME: event, CHECKS_RESULT: "skipped" }), 1, `${event}: no selection authorizes skipping the checks job`);
  assert.notEqual(verdict({ GITHUB_EVENT_NAME: "merge_group", DOCUMENTATION_MODE: "code" }), 0, "non-doc merge_group cannot skip account-login/security/product");
  for (const result of ["failure", "cancelled", "skipped"]) assert.notEqual(verdict({ TEST_SELECTION_RESULT: result }), 0, result);
  for (const name of names) for (const result of ["failure", "cancelled"]) assert.notEqual(verdict({ [`${name}_RESULT`]: result }), 0, name);
  for (const mode of Object.keys(verifyModes)) for (const value of ["", "unknown"]) {
    // The macOS shards never run on pull requests or in the merge queue (user 2026-12-06), so their mode decides nothing there.
    if (mode === "macos_mode") continue;
    assert.notEqual(verdict({ [mode.toUpperCase()]: value }), 0, mode);
    assert.notEqual(verdict({ GITHUB_EVENT_NAME: "pull_request", [mode.toUpperCase()]: value }), 0, `pull_request: ${mode}`);
  }
  // Decision 85: merge_group accepts scoped none skips (with successful test-selection), rejects skips when mode is some/whole,
  // and continues to skip macOS shards by design (user 2026-12-06).
  const queue = { ...green, GITHUB_EVENT_NAME: "merge_group", DOCUMENTATION_MODE: "code" };
  assert.equal(verdict({ ...queue, SECURITY_INVARIANTS_MACOS_RESULT: "skipped" }), 0, "merge_group: the macOS shards are skipped by design");
  for (const result of ["failure", "cancelled"]) assert.notEqual(verdict({ ...queue, SECURITY_INVARIANTS_MACOS_RESULT: result }), 0, `merge_group: macOS ${result}`);
  assert.equal(verdict({ ...queue, SECURITY_MODE: "none", SECURITY_INVARIANTS_RESULT: "skipped" }), 0, "merge_group: Linux security shards skip when security_mode is none");
  assert.notEqual(verdict({ ...queue, SECURITY_MODE: "some", SECURITY_INVARIANTS_RESULT: "skipped" }), 0, "merge_group: Linux security shards cannot skip when security_mode is some");
  assert.equal(verdict({ ...queue, PRODUCT_MODE: "none", PRODUCT_SUBSET_RESULT: "skipped" }), 0, "merge_group: product subset skips when product_mode is none");
  assert.notEqual(verdict({ ...queue, PRODUCT_MODE: "some", PRODUCT_SUBSET_RESULT: "skipped" }), 0, "merge_group: product subset cannot skip when product_mode is some");
  assert.equal(verdict({ ...queue, ACCOUNT_LOGIN_MODE: "none", ACCOUNT_LOGIN_RESULT: "skipped" }), 0, "merge_group: account-login skips when account_login_mode is none");
  assert.notEqual(verdict({ ...queue, ACCOUNT_LOGIN_MODE: "whole", ACCOUNT_LOGIN_RESULT: "skipped" }), 0, "merge_group: account-login cannot skip when account_login_mode is whole");
  // Pull requests skip the macOS shards too (user 2026-12-06): a skip passes, their failure or cancellation never does.
  const pr = { ...green, GITHUB_EVENT_NAME: "pull_request", DOCUMENTATION_MODE: "code", MACOS_MODE: "some", SECURITY_MODE: "some" };
  assert.equal(verdict({ ...pr, SECURITY_INVARIANTS_MACOS_RESULT: "skipped" }), 0, "pull_request: the macOS shards are skipped by design");
  for (const result of ["failure", "cancelled"]) assert.notEqual(verdict({ ...pr, SECURITY_INVARIANTS_MACOS_RESULT: result }), 0, `pull_request: macOS ${result}`);
  assert.notEqual(verdict({ ...pr, SECURITY_INVARIANTS_RESULT: "skipped" }), 0, "pull_request: a Linux security skip without a successful none selection still fails");
  for (const event of ["push", "schedule", "workflow_dispatch"]) assert.notEqual(verdict({ GITHUB_EVENT_NAME: event }), 0, event);
});

test("CIP-06 Full builds once and requests 14 shards together with worker caps and failure semantics", () => {
  const build = jobBlock("build", fullSuiteWorkflow);
  assert.match(build, /run: pnpm build/);
  const block = jobBlock("shard", fullSuiteWorkflow);
  assert.match(block, /^    needs: \[build\]$/m);
  const shardExpr = /shard: \$\{\{ (.*) \}\}/.exec(block)![1]!;
  const fullMatrix = Array.from({ length: 14 }, (_, index) => index + 1).join(", ");
  assert.deepEqual(shardExpr.match(/'\[[0-9, ]+\]'/g), ["'[1]'", `'[${fullMatrix}]'`]);
  assert.match(block, /^      max-parallel: 14$/m);
  assert.match(block, /^      MOLIS_WORK_TEST_JOBS: 3$/m);
  assert.match(block, /^      MOLIS_WORK_TEST_BROWSER_JOBS: 1$/m);
  assert.match(block, /--shard \$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}/);
  assert.match(block, /--retries 1 \$BAIL/);
  const result = jobBlock("result", fullSuiteWorkflow);
  assert.match(result, /test "\$BUILD_RESULT" = "success"\s+test "\$SHARDS_RESULT" = "success"/);
  const evidence = result.split("\n      - ").find(step => step.startsWith("name: Verify every shard on a retry"))!;
  assert.ok(evidence.includes("if: ${{ success() && github.run_attempt > 1 }}"));
  assert.ok(evidence.includes("BUILD_ARTIFACT: ${{ needs.build.outputs.dist-artifact }}"));
  assert.ok(evidence.includes("EXPECTED_SHARDS: ${{ github.event_name == 'workflow_dispatch' && inputs.only_files != '' && 1 || 14 }}"));
  assert.ok(evidence.includes("run: node scripts/ci-full-retry.mjs"));
  // The nightly run, integration branches and roadmap batch pull requests (decision 31) run every file; everything else stops
  // at the first failure. `fail-fast` and `--bail` must use the same condition.
  const runsEveryFile =
    "(github.event_name == 'schedule' || startsWith(github.ref, 'refs/heads/integration/') || startsWith(github.ref, 'refs/heads/batch/') || startsWith(github.head_ref, 'batch/'))";
  assert.ok(block.includes(`fail-fast: \${{ !${runsEveryFile} }}`));
  assert.ok(block.includes(`BAIL: \${{ !${runsEveryFile} && '--bail' || '' }}`));
  assert.ok(block.includes("STRATA_FLAGS: ${{ github.event_name == 'pull_request' && '--exclude-gate-meta --exclude-visual-audit' || '' }}"));
  // Every full run, nightly included, leaves out the live-model evaluations (the person's decision of 2026-12-21).
  assert.ok(block.includes("node scripts/run-tests.mjs --skip-macos-only --fail-on-all-skipped --exclude-live-model $STRATA_FLAGS --shard"));
});

test("TSA-06 complete Full requires the real Worker job and only a targeted rerun can omit it", () => {
  const worker = jobBlock("sync-worker", fullSuiteWorkflow);
  assert.ok(worker.includes("!(github.event_name == 'workflow_dispatch' && inputs.only_files != '')"));
  assert.ok(worker.includes("name: ${{ needs.build.outputs.dist-artifact }}"));
  const run = worker.split("\n      - ").find(step => step.startsWith("name: Run Worker against ephemeral D1 and R2"))!;
  assert.match(run, /working-directory: examples\/personal-sync-tools/);
  assert.match(run, /npm test/);
  assert.doesNotMatch(run, /continue-on-error/);

  const result = jobBlock("result", fullSuiteWorkflow);
  assert.match(result, /needs: \[build, shard, sync-worker\]/);
  const verdict = result.split("\n      - ").find(step => step.startsWith("name: Every shard passed"))!;
  assert.ok(verdict.includes("EXPECTED_WORKER: ${{ github.event_name == 'workflow_dispatch' && inputs.only_files != '' && 'skipped' || 'success' }}"));
  for (const expected of ["success", "skipped"]) {
    for (const actual of ["success", "skipped", "failure", "cancelled"]) {
      const env = { ...process.env, BUILD_RESULT: "success", SHARDS_RESULT: "success", EXPECTED_WORKER: expected, WORKER_RESULT: actual };
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", stepScript(verdict)], { env });
      assert.equal(result.status === 0, actual === expected, `${expected}/${actual}`);
    }
  }
});
