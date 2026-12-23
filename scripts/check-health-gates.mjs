#!/usr/bin/env node
// Repository guardrails (tooling/gates/README.md). Since 113-2 (decision 70) the health check keeps only the checks that hold a
// C-01..C-12 security floor or prevent real damage, and each of them passes or fails on the working tree alone: no number that
// "may only go down", no merge-base comparison, no baseline to update. Quality rules (length, counts, lint style, document shape,
// API snapshots) live in the development requirements, the Skills and the reviewers' prompts instead.
//
// What it checks (8 blocking guardrails; every rule is an absolute refusal):
//   1. security invariants: every docs/system/security-invariants/ record names tests that exist and that CI runs
//      (scripts/gates/security-invariants.mjs; C-01..C-12; PR-blocking vs nightly macOS-only parsed from ci.yml `if:`)
//   2. table owners: a table is read and written only by the package that creates it (scripts/gates/table-owners.mjs; C-10/C-12)
//   3. plugin names in the platform: platform code and platform dictionaries name no plugin; every place still on main is listed, one line per file, with
//      the lane that removes it, and anything else fails (scripts/gates/platform-plugin-names.mjs, tooling/gates/platform-plugin-names.json)
//   4. test import splits: no test process loads a package from both its source and its build (scripts/gates/test-import-splits.mjs)
//   5. refusal assertions: no assert.throws/rejects without a matcher, with a bare string/undefined one, or with a tautological one (() => true, Boolean, Object, {}, /.*/) across workspace test files excluding specs/archive/ (scripts/gates/test-assert-matchers.mjs)
//   6. plugin packages: check the inputs to the standard package build, and keep plugin imports out of the apps
//   7. vendored packages: vendored package archives match their sha256 & provenance records (scripts/gates/vendored-provenance.mjs)
//   8. interface words: every t(…) call reads a declared key written in full, consistent across locales, and every word is read (scripts/gates/translations.mjs)
// Plus a non-blocking advisory warning when AGENTS.md exceeds 16,384 bytes (Decision 87 A5-2).
// The package boundaries (dependency direction and cycles, deep imports, node:sqlite only, plugin built-in imports, install
// package integrity) need the test kit built, so they run as `pnpm boundary:check`; the secret scan reads the commits of a change
// (scripts/check-secrets.mjs); both are steps of the same CI job.
//
//   node scripts/check-health-gates.mjs              check this repository
//   node scripts/check-health-gates.mjs --root <dir> check another repository root (the guardrails' own tests use scratch repositories)
// Exit codes: 0 passed, 1 a guardrail failed, 2 the command or the environment is unusable.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acquireSlot } from "./machine-slot.mjs";
import { isSource } from "./gates/giant-units.mjs";
import { securityInvariantProblems } from "./gates/security-invariants.mjs";
import { tableOwnerProblems } from "./gates/table-owners.mjs";
import { platformPluginNameProblems } from "./gates/platform-plugin-names.mjs";
import { testImportSplitProblems } from "./gates/test-import-splits.mjs";
import { testAssertMatcherProblems } from "./gates/test-assert-matchers.mjs";
import { vendoredProvenanceProblems } from "./gates/vendored-provenance.mjs";
import { repositoryProblems, scanTree } from "./gates/translations.mjs";
import { pluginPackageProblems } from "./gates/home-runtime-entries.mjs";
import { pluginPackageEntries, WORKSPACE_PACKAGES } from "./workspace-packages.mjs";

const USAGE = "usage: check-health-gates.mjs [--root <dir>]";
const fail = (message) => { console.error(message); process.exit(2); };

const args = process.argv.slice(2);
let rootOption;
for (let index = 0; index < args.length; index++) {
  const [name, inline] = args[index].split(/=(.*)/s);
  if (name !== "--root") fail(`unknown argument ${args[index]}\n${USAGE}`);
  rootOption = inline ?? args[++index];
  if (!rootOption || rootOption.startsWith("--")) fail(`--root needs a value\n${USAGE}`);
}
const ownRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = rootOption ? path.resolve(rootOption) : ownRoot;
await acquireSlot("health", { label: `health ${path.basename(root)}`, say: line => console.error(line) });

let files;
try {
  files = execFileSync("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 }).split("\0").filter(Boolean);
} catch (error) {
  fail(`git ls-files failed in ${root}: ${String(error.stderr ?? error.message).trim()}`);
}
const texts = new Map();
const snapshot = {
  files,
  read(file) {
    if (!texts.has(file)) {
      let text = null;
      try { text = readFileSync(path.join(root, file), "utf8"); } catch { /* a tracked file deleted from the working tree reads as absent */ }
      texts.set(file, text);
    }
    return texts.get(file);
  },
};

// For --root, inspect only the target's own package declarations.
const packages = root === ownRoot ? WORKSPACE_PACKAGES : pluginPackageEntries(root);
const hasPackages = packages.some(item => item.kind === "plugin");
const isCodeSource = (file) => /^(?:apps|horizontal|modules|packages|plugins|server|tooling)\//.test(file)
  && /\.(ts|mts|tsx|js|mjs|cjs)$/.test(file) && !file.endsWith(".d.ts")
  && !/(^|\/)(tests?|dist|node_modules|fixtures)\//.test(file) && !/(^|\/|\.)test\.(ts|mts|tsx|js|mjs|cjs)$/.test(file);
const guardrails = [
  ["security invariants", () => securityInvariantProblems(snapshot)],
  ["table owners", () => tableOwnerProblems(snapshot, { isSource })],
  ["plugin names in the platform", () => platformPluginNameProblems(snapshot, isCodeSource)],
  ["test import splits", () => testImportSplitProblems(snapshot)],
  ["refusal assertions", () => testAssertMatcherProblems(snapshot)],
  [hasPackages ? "plugin packages" : "plugin packages (not applicable, no registrations)", () => pluginPackageProblems(snapshot, packages)],
  ["vendored packages", () => vendoredProvenanceProblems(root)],
  ["interface words", () => repositoryProblems(scanTree(snapshot, isCodeSource))],
];

const AGENTS_MD_ADVISORY_BYTES = 16_384;
const agentsText = snapshot.read("AGENTS.md");
if (agentsText !== null) {
  const bytes = Buffer.byteLength(agentsText, "utf8");
  if (bytes > AGENTS_MD_ADVISORY_BYTES) {
    console.warn(`Warning: AGENTS.md is ${bytes} bytes (recommended <= ${AGENTS_MD_ADVISORY_BYTES} bytes; non-blocking advisory).`);
  }
}

const failed = [];
for (const [name, check] of guardrails) {
  const problems = check();
  if (problems.length) failed.push(`${name}:\n  - ${problems.join("\n  - ")}`);
}
if (failed.length) {
  console.error(`Guardrails failed:\n${failed.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`Guardrails passed: ${guardrails.map(([name]) => name).join(", ")}.`);
}
