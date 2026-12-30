/**
 * Test suite strata for CI scheduling:
 * - VISUAL_AUDIT_TESTS: full-screen multi-width crawl tests that also check behaviour (113-2 deleted the ones that only checked
 *   looks, user 2026-12-06). They inform and block nothing
 *   (113-2 retired the separate visual-audit workflow): nightly and integration `full-suite.yml` runs and local runs include them,
 *   pull request `full-suite` runs leave them out.
 * - isGateMetaTest: guardrail, CI and runner self-tests already exercised by the `checks` job of `ci.yml` when their inputs
 *   change; excluded only from PR `full-suite` runs, retained in nightly/integration `full-suite` runs and local runs.
 */

export const VISUAL_AUDIT_TESTS = Object.freeze([
  "tests/dialog-submit-rules.e2e.test.ts",
  "tests/english-walkthrough.e2e.test.ts",
  "tests/remaining-forms-viewport.e2e.test.ts",
  "tests/repeat-no-accumulation.e2e.test.ts",
  "tests/touch-targets.e2e.test.ts",
  "tests/truncation-tip-desktop.e2e.test.ts",
  "tests/truncation-tip-mobile.e2e.test.ts",
  "tests/truncation-tip.e2e.test.ts",
]);

/** Opt-in live external-network / live-model E2Es: never counted as Golden E2E. */
export const LIVE_OPT_IN_TESTS = Object.freeze([
  "tests/live-product-integration.e2e.test.ts",
]);

/**
 * Live-model evaluations: every case needs a real model key (`MINIMAX_API_KEY` or `LIVE_KEY`). CI holds none, so every case would skip and
 * `--fail-on-all-skipped` would count the file as failed; the full suite leaves them out (`--exclude-live-model`, the person's
 * decision of 2026-12-21). Run one by hand with the key, e.g. `appkey exec minimax -- node scripts/run-tests.mjs <file>`.
 */
export const LIVE_MODEL_TESTS = Object.freeze([
  "tests/coding-external-wait-live.test.ts",
  "tests/prologue-node-live.test.ts",
  "tests/skl17-live.test.ts",
]);

const VISUAL_AUDIT_SET = new Set(VISUAL_AUDIT_TESTS);
const LIVE_OPT_IN_SET = new Set(LIVE_OPT_IN_TESTS);
const LIVE_MODEL_SET = new Set(LIVE_MODEL_TESTS);

// These files used to be named explicitly by the blocking workflow. A missing file must still fail the job.
const REQUIRED_GATE_RULE_FILES = [
  "tests/affected-tests.test.ts",
  "tests/ci-check-selection.test.ts",
  "tests/ci-font-install.test.ts",
  "tests/ci-full-retry.test.mjs",
  "tests/ci-install.test.ts",
  "tests/ci-linux-probe.test.ts",
  "tests/ci-product-subset-plan.test.ts",
  "tests/ci-product-subset.test.ts",
  "tests/ci-queue-verified.test.ts",
  "tests/ci-shard-weights.test.ts",
  "tests/ci-test-selection.test.ts",
  "tests/run-tests-pool.test.ts",
  "tests/run-tests-shard.test.ts",
  "tests/translation-check.test.ts",
  "tests/vendor-provenance.test.ts",
  "tests/verify-release-versions.test.ts",
];
const namedGateRules = new Set(REQUIRED_GATE_RULE_FILES);
// S-19 runs on every code build; native checks have their own jobs.
const separateGateTests = new Set([
  "tests/secret-scan.test.ts",
  "tests/native-checks.test.mjs",
]);
const gateRuleFamily = /^tests\/(?:health-gates-|ci-|run-tests-)[\w.-]+\.test\.(?:ts|mjs)$/u;
const normalize = (file) => String(file).replaceAll("\\", "/").replace(/^\.\//u, "");

export const isVisualAuditTest = (file) => VISUAL_AUDIT_SET.has(normalize(file));
export const isLiveOptInTest = (file) => LIVE_OPT_IN_SET.has(normalize(file));
export const isLiveModelTest = (file) => LIVE_MODEL_SET.has(normalize(file));
export const isGateRuleTest = (file) => !separateGateTests.has(file) && (namedGateRules.has(file) || gateRuleFamily.test(file));

export function isGateMetaTest(file) {
  const name = normalize(file);
  return isGateRuleTest(name) || separateGateTests.has(name);
}

/** Validate the selection against the entire suite so each job applies the same fallback. */
export function gateRuleFiles(testFiles, selection) {
  const suite = testFiles.filter(isGateRuleTest);
  const missing = REQUIRED_GATE_RULE_FILES.filter(file => !suite.includes(file));
  if (missing.length) throw new Error(`Missing gate self-tests: ${missing.join(", ")}`);
  if (!suite.length) throw new Error("The gate self-test suite is empty");
  if (!selection) return suite;
  let files;
  try {
    files = JSON.parse(selection);
  } catch {
    return suite;
  }
  if (!Array.isArray(files) || !files.length || !files.every(file => suite.includes(file))) return suite;
  const selected = new Set(files);
  return suite.filter(file => selected.has(file));
}
