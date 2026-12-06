/**
 * Test suite strata for CI scheduling:
 * - VISUAL_AUDIT_TESTS: full-screen VUX multi-width/multi-surface crawl tests (~1.35 CPU-hr). They inform and block nothing
 *   (113-2 retired the separate visual-audit workflow): nightly and integration `full-suite.yml` runs and local runs include them,
 *   pull request `full-suite` runs leave them out.
 * - isGateMetaTest: guardrail, CI and runner self-tests already exercised by the `checks` job of `ci.yml` when their inputs
 *   change; excluded only from PR `full-suite` runs, retained in nightly/integration `full-suite` runs and local runs.
 */

export const VISUAL_AUDIT_TESTS = Object.freeze([
  "tests/chinese-layers-mobile.e2e.test.ts",
  "tests/chinese-layers-settings-desktop.e2e.test.ts",
  "tests/chinese-layers-settings-mobile.e2e.test.ts",
  "tests/chinese-layers-settings-tablet.e2e.test.ts",
  "tests/chinese-layers-tablet.e2e.test.ts",
  "tests/chinese-layers.e2e.test.ts",
  "tests/chinese-walkthrough.e2e.test.ts",
  "tests/dialog-submit-rules.e2e.test.ts",
  "tests/english-walkthrough.e2e.test.ts",
  "tests/geometry-boundaries.e2e.test.ts",
  "tests/load-geometry.e2e.test.ts",
  "tests/narrow-surfaces.e2e.test.ts",
  "tests/remaining-forms-viewport.e2e.test.ts",
  "tests/repeat-no-accumulation.e2e.test.ts",
  "tests/touch-targets-dark.e2e.test.ts",
  "tests/touch-targets-fine-pointer-dark.e2e.test.ts",
  "tests/touch-targets-fine-pointer.e2e.test.ts",
  "tests/touch-targets.e2e.test.ts",
  "tests/truncation-tip-desktop.e2e.test.ts",
  "tests/truncation-tip-mobile.e2e.test.ts",
  "tests/truncation-tip.e2e.test.ts",
  "tests/visual-order-details-dark.e2e.test.ts",
  "tests/visual-order-details-layers.e2e.test.ts",
  "tests/visual-order-details-phone.e2e.test.ts",
  "tests/visual-order-details.e2e.test.ts",
  "tests/visual-order.e2e.test.ts",
]);

const VISUAL_AUDIT_SET = new Set(VISUAL_AUDIT_TESTS);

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
// S-19 runs on every code build; native checks have their own jobs; Studio replay is an on-demand tool (pnpm studio:replay).
const separateGateTests = new Set([
  "tests/secret-scan.test.ts",
  "tests/native-checks.test.mjs",
]);
const gateRuleFamily = /^tests\/(?:health-gates-|ci-|run-tests-)[\w.-]+\.test\.(?:ts|mjs)$/u;
const normalize = (file) => String(file).replaceAll("\\", "/").replace(/^\.\//u, "");

export const isVisualAuditTest = (file) => VISUAL_AUDIT_SET.has(normalize(file));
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
