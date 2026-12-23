// CIP-01/04/05: scopes for the existing CI selector. Unknown changes always retain the checks.
import { isGateMetaTest, isGateRuleTest } from "./run-tests/strata.mjs";
const ROOT_DOCUMENTS = new Set(["README.md", "README.zh.md", "PRODUCT.md", "DESIGN.md", "CHANGELOG.md"]);
const PROTECTED_DOCUMENTS = ["docs/system/", "docs/releases/", "docs/platform/", "docs/prompts/", "docs/SSOT-MATRIX.md"];
const GATE_RULE_TEST_INPUTS = [
  "tests/health-gates-", "tests/ci-", "tests/run-tests-", "tests/first-screen-",
  "tests/translation-check.test.ts", "tests/vendor-provenance.test.ts", "tests/verify-release-versions.test.ts",
  "tests/secret-scan.test.ts", "tests/native-checks.test.mjs", "tests/page-assets-budget.test.ts",
  "tests/storage-baseline.test.ts", "tests/home-store-baselines.test.ts", "tests/release-assets.test.ts",
  "tests/installer-symlink-dependencies.test.ts", "tests/shell-page-gate.test.ts", "tests/artifact-type-gate.test.ts",
  "tests/artifact-declaration-gate.test.ts",
  "tests/affected-tests.test.ts", "tests/fixtures/ci-workflow.ts",
];
const ACCOUNT_LOGIN_INPUTS = [
  ".github/", "horizontal/account/", "horizontal/installer/", "horizontal/connectors/", "apps/desktop/", "apps/local-host/", "apps/workbench/",
  "packages/contracts/", "packages/kernel/", "packages/storage/", "packages/sync-journal/", "packages/host-base/", "packages/test-kit/", "packages/design-system/", "packages/ui-host/",
  "packages/plugin-runtime/", "packages/plugin-sdk/", "modules/sync-replication/",
  "scripts/account-", "scripts/central-account.test.mjs", "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs",
  "scripts/build-workspace.mjs", "scripts/workspace-packages.mjs", "scripts/machine-slot.mjs", "vendor/",
];
const starts = (file, entries) => entries.some((entry) => entry.endsWith("/") || entry.endsWith("-") ? file.startsWith(entry) : file === entry);

/** Both ends of a rename are inputs; an incomplete answer cannot waive a check. */
export function changedPaths(affected) {
  if (!Array.isArray(affected?.changes)) return null;
  if (affected.changes.some((change) => !change || typeof change.path !== "string" || !change.path
    || (change.from !== undefined && (typeof change.from !== "string" || !change.from)))) return null;
  return [...new Set(affected.changes.flatMap((change) => [change.path, change.from].filter(Boolean)))];
}

const ordinaryDocument = (file) => ROOT_DOCUMENTS.has(file) || (/^(?:docs|specs)\/.+\.md$/.test(file)
  && !/(?:^|\/)AGENTS\.md$/.test(file) && !starts(file, PROTECTED_DOCUMENTS));
const rootConfig = (file) => !file.includes("/") && !ROOT_DOCUMENTS.has(file);
const packageConfig = (file) => /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json)$/.test(file);
const productSource = (file) => /^(?:apps|plugins|packages|horizontal|modules|server)\/(?:.*\/)?src\/.+\.(?:ts|tsx|js|css|scss)$/.test(file);
const productTest = (file) => /^tests\/(?:[^/]+\.test\.(?:ts|mjs)|fixtures\/[^/]+\.(?:ts|mjs))$/.test(file) && !starts(file, GATE_RULE_TEST_INPUTS);
const shellInput = (file) => /\.(?:sh|py)$/.test(file) || rootConfig(file)
  || starts(file, [".github/workflows/", ".github/actions/", "scripts/gates/native-checks.mjs", "tests/native-checks.test.mjs", "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs"]);
const accountLoginInput = (file) => rootConfig(file) || packageConfig(file) || starts(file, ACCOUNT_LOGIN_INPUTS)
  || (!ordinaryDocument(file) && !productSource(file) && !productTest(file));

// The wide affected-test index follows explicit readers. These groups also cover indirect
// imports and data that the rules open at runtime. Other tooling/fixtures keep the full suite.
const GATE_INPUTS = [
  // The security invariant regressions exercise these on every code build.
  { inputs: ["scripts/check-secrets.mjs", "tooling/gates/secret-allowlist.txt"], tests: [] },
  { inputs: ["scripts/gates/spec-coverage.mjs", "scripts/check-spec-coverage.mjs"], tests: ["tests/health-gates-spec-coverage.test.ts"] },
  { inputs: ["scripts/gates/translations.mjs"], tests: ["tests/translation-check.test.ts"] },
  { inputs: ["scripts/verify-release-versions.mjs", "docs/releases/"], tests: ["tests/verify-release-versions.test.ts"] },
  { inputs: ["scripts/gates/table-owners.mjs", "tooling/gates/table-owners.json"], tests: ["tests/health-gates-table-owners.test.ts"] },
  { inputs: ["scripts/gates/vendored-provenance.mjs"], tests: ["tests/vendor-provenance.test.ts"] },
  { inputs: ["scripts/gates/test-import-splits.mjs", "scripts/test-imports.mjs", "scripts/test-imports/"], tests: ["tests/health-gates-test-imports-tool.test.ts"] },
  { inputs: ["scripts/gates/platform-plugin-names.mjs", "tooling/gates/platform-plugin-names.json"], tests: ["tests/health-gates-platform-plugin-names.test.ts"] },
  { inputs: ["scripts/gates/test-assert-matchers.mjs"], tests: ["tests/health-gates-test-assert-matchers.test.ts"] },
  { inputs: ["scripts/gates/security-invariants.mjs"], tests: ["tests/health-gates-ci-conflict-records.test.ts"] },
  { inputs: ["scripts/check-health-gates.mjs"], tests: ["tests/health-gates-table-owners.test.ts", "tests/vendor-provenance.test.ts", "tests/health-gates-test-imports-tool.test.ts"] },
];
const packageContent = /^(?:apps|packages|plugins|modules|horizontal|server)\/(?:.*\/)?(?:README\.md|locales\/[^/]+\.json|tests\/.+\.test\.(?:m?js|ts))$/;
const accountTestScript = /^scripts\/(?:account-[\w-]+|central-account)\.test\.mjs$/;
// These are inputs to running checks. The PR still checks the real data. Register self-tests
// that also open it (including directory walks that the literal-path index cannot resolve).
const GATE_DATA = [
  { inputs: ["tests/home-store-baselines.test.ts"], tests: [] },
  { inputs: ["tests/ci-shard-weights.json"], tests: ["tests/ci-shard-weights.test.ts", "tests/run-tests-shard.test.ts", "tests/ci-product-subset-plan.test.ts", "tests/ci-test-selection.test.ts"] },
  { inputs: ["docs/system/DEVELOPMENT-REQUIREMENTS.md"], tests: ["tests/affected-tests.test.ts"] },
  { inputs: ["docs/platform/UI-PLATFORM.md", "tests/fixtures/web-route-table.snapshot.json"], tests: [] },
];
const designPrototype = /^docs\/design\/.+\.(?:html|css|js|svg)$/;
// Machine-read documents that no guardrail test opens since 113-2 retired the document gates.
const readOnlyDocument = (file) => /^skills\/[^/]+\/.+\.md$/.test(file) || /^docs\/.+\.md$/.test(file);
const readerReasons = new Set(["reads-file", "uses-changed-helper", "package", "readme", "readme-ui"]);

function decideGateRules(changed, affectedTests) {
  const malformed = affectedTests.some(test => !test?.file || typeof test.file !== "string" || (test.reasons !== undefined &&
    (!Array.isArray(test.reasons) || !test.reasons.length || test.reasons.some(reason => typeof reason?.code !== "string" || !reason.code))));
  if (!changed.length || malformed) {
    return { mode: "whole", reasons: ["missing changes or invalid affected test list"] };
  }
  // Keep the wide index for implementation/config changes. A snapshot or a fixture beside
  // product code should not turn coincidental folder and identifier matches into dependencies.
  const wide = changed.some(file => file.startsWith("scripts/") || isGateMetaTest(file) || GATE_INPUTS.some(group => starts(file, group.inputs)));
  const readers = affectedTests.filter(test => isGateRuleTest(test.file) && (wide || !test.reasons ||
    test.reasons.some(reason => readerReasons.has(reason.code))));
  const files = new Set(readers.map(test => test.file));
  for (const file of changed) {
    if (isGateRuleTest(file)) {
      files.add(file);
      continue;
    }
    if (isGateMetaTest(file)) continue;
    const group = GATE_INPUTS.find(group => starts(file, group.inputs)) ?? GATE_DATA.find(group => starts(file, group.inputs) || group.pattern?.test(file));
    if (group) {
      for (const test of group.tests) files.add(test);
    } else if (file.endsWith("/README.md") && packageContent.test(file)) {
      files.add("tests/affected-tests.test.ts");
    } else if (file.includes("/locales/") && packageContent.test(file)) {
      files.add("tests/translation-check.test.ts");
    } else if (!(ordinaryDocument(file) || readOnlyDocument(file) || productSource(file) || productTest(file) || packageContent.test(file) || designPrototype.test(file) || accountTestScript.test(file))) {
      return { mode: "whole", reasons: [`shared or unmapped gate input: ${file}`] };
    }
  }
  return files.size ? { mode: "some", files: [...files].sort(), reasons: ["affected readers and the self-tests of the changed rules"] }
    : { mode: "none", reasons: ["no gate self-test reads the changed inputs"] };
}

export function decideChecks({ affected, failure }) {
  const changed = changedPaths(affected);
  const whole = (reason) => ({ mode: "whole", reasons: [reason] });
  if (!changed || failure || ["tests", "full", "uncovered"].some((key) => !Array.isArray(affected?.[key]))) {
    const reason = failure ?? "the selection has no valid changed paths";
    return { documentation: { mode: "code", reasons: [reason] }, gate_rules: whole(reason), shell: whole(reason), account_login: whole(reason) };
  }
  const documentation = changed.length > 0 && changed.every(ordinaryDocument);
  const decide = (predicate, label) => {
    const touched = changed.filter(predicate);
    return touched.length ? whole(`${label} reads: ${touched.join(", ")}`)
      : { mode: "none", reasons: [`none of the ${changed.length} changed paths is an input of ${label}`] };
  };
  return {
    documentation: { mode: documentation ? "only" : "code", reasons: [documentation
      ? "only ordinary documentation changed; the secret scan and the guardrails still run"
      : "the change includes code, protected documentation or an unknown path"] },
    gate_rules: documentation ? { mode: "none", reasons: ["ordinary documentation only"] }
      : decideGateRules(changed, affected.tests),
    shell: decide(shellInput, "Shell and Python checks"),
    account_login: documentation ? { mode: "none", reasons: ["ordinary documentation only"] } : decide(accountLoginInput, "P1 login contract and regression"),
  };
}
