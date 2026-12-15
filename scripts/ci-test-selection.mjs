#!/usr/bin/env node
// CIP-01/06/18 + Decision 85: select Linux security, macOS, product, and native checks for pull requests and merge groups.
// Verify reads each job's mode. Only a successful `none` skips it; `some` runs selected shards/files; `whole` or any selector
// fault fails closed to complete lists. Direct pushes, nightly, and manual runs always use the whole lists.
//
// For a pull request or merge group it asks scripts/affected-tests.mjs which tests the change touches (`--json --wide`: every limit lifted, so a
// test that reaches a changed file only through a shared helper is selected too) and keeps, for each job, the files of that job's
// own list that are among them: test:security, test:security:macos with --with-macos-cases, or tests/ci-product-subset.txt. A job runs:
//   whole   when affected-tests recommends the full suite (shared core, assembly, storage, eight or more packages, a block of old
//           code deleted), when a changed source file is read by no test (it cannot say who is affected), when a file the job or the
//           selection itself depends on changed (FULL_WHEN below), when more than all but one file would be selected anyway, or when
//           anything here fails: no base, affected-tests exits non-zero or prints something that is not its JSON;
//   some    the selected files only, on enough runners for the selected duration (LEGS), at least one;
//   none    when none of its files is selected: the job is skipped.
// For `native-checks`, Linux-only job edits inside `.github/workflows/ci.yml` also yield `none` when top-level header and
// `native-checks:` block are provably unchanged against `--base` (fail-closed to `whole` on any parse or git-diff error).
// When in doubt it runs more, never less: every way out of this script that is not a clean answer is `whole`.
//
//   node scripts/ci-test-selection.mjs --base <ref> [--root <dir>]     print the decision; in CI also write it to $GITHUB_OUTPUT
//                                                                      and $GITHUB_STEP_SUMMARY
// Each test job outputs mode and shards. security_files and macos_files are space-separated paths for scripts/run-tests.mjs.
// product_only is an anchored regular expression for scripts/ci-product-subset.mjs --only. All are empty unless the mode is some, so an empty value means
// "the whole list" to the jobs; only a successful `some` on a pull_request or merge_group supplies a selected list or shard count.
// Exit: 0 whenever a decision was written (a `whole` that comes from a failure included), 2 on a usage error.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainScript } from "./script-paths.mjs";
import { readPlan } from "./ci-product-subset/plan.mjs";
import { changedPaths, decideChecks } from "./ci-check-selection.mjs";
import { MACOS_WEIGHTS_FILE, planShards, readWeights } from "./run-tests/shard.mjs";
import { createTestReader, hasMacOnlyCases } from "./ci-linux-probe/select.mjs";

const securityInputs = ["docs/system/SECURITY-INVARIANTS.md", "docs/system/security-invariants/", "tests/security-invariants-", "scripts/gates/security-invariants.mjs"];

/**
 * Changed paths that make a job run whole whatever affected-tests says: what the job runs with (its runner, its list, the workflow,
 * the install, the build), and files the tests read in ways the test index does not follow (skills/ is copied whole by the install
 * tests; AGENTS.md is read by the Skills and the documentation tests). A string is a file, or a folder when it ends in `/`.
 */
export const FULL_WHEN = {
  both: [
    ".github/workflows/ci.yml", ".github/actions/", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "AGENTS.md", "skills/", "vendor/",
    "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs", "scripts/affected-tests.mjs", "scripts/affected-tests/", "scripts/run-tests.mjs", "scripts/run-tests/",
    "scripts/build-workspace.mjs", "scripts/workspace-packages.mjs",
    // What this script, affected-tests and the two runners import (tests/ci-test-selection.test.ts follows the imports and holds this):
    // the READMEs' test lists, the browser marks and the probe's runner, the product list's rules, the machine slot.
    "scripts/package-dev-requirements.mjs", "scripts/ci-linux-probe/", "scripts/ci-product-subset/plan.mjs", "scripts/machine-slot.mjs", "scripts/script-paths.mjs",
  ],
  security: securityInputs,
  macos: [...securityInputs, MACOS_WEIGHTS_FILE],
  product: ["tests/ci-product-subset.txt", "tests/quarantine.json", "scripts/ci-product-subset.mjs", "scripts/ci-product-subset/", "scripts/ci-linux-probe.mjs"],
};
/** A file at the root of the repository that is not a Markdown document (a config of the install, the build or the tests). */
const ROOT_CONFIG = /^[^/]+$/;

/**
 * What makes `native-checks` (rustfmt, clippy, cargo test, the Swift type check, on a macOS runner whose capacity is scarce) run: the
 * desktop shell, any Rust or Swift file (an added, changed, renamed or deleted one), the Swift helpers under
 * apps/local-host/native/, the workflows, the script and tests of the checks and of this selection, the Rust toolchain and its caches,
 * the language table and design resources the shell's build script compiles in, and any file at the root that is not a Markdown
 * document. The list errs wide: a change outside it is one the job cannot see. The Workbench's language files are read by the same build
 * script, but only for their `workbench.native-*` words: `decideNative` runs the job when those words changed, not for every new phrase.
 */
export const NATIVE_RUN_WHEN = {
  prefixes: ["apps/desktop/", "apps/local-host/native/", ".github/workflows/", ".github/actions/", ".cargo/"],
  files: ["scripts/gates/native-checks.mjs", "scripts/script-paths.mjs", "tests/native-checks.test.mjs", "scripts/ci-test-selection.mjs", "scripts/ci-check-selection.mjs",
    "apps/workbench/resources/languages.json", "packages/design-system/resources/skins/pure-studio.json", "packages/design-system/resources/skins/soft-workbench.json",
    "packages/design-system/resources/fonts/system-sans.json"],
  extensions: [".rs", ".swift"],
  names: ["Cargo.toml", "Cargo.lock", "rust-toolchain", "rust-toolchain.toml", "clippy.toml", ".clippy.toml", "rustfmt.toml", ".rustfmt.toml"],
};

const matches = (file, entry) => (entry.endsWith("/") || entry.endsWith("-") ? file.startsWith(entry) : file === entry);

/** The test files a package.json security script names, its globs expanded over `testFiles`. */
export function securityList(packageJsonText, testFiles, scriptName = "test:security") {
  const script = String(JSON.parse(packageJsonText).scripts?.[scriptName] ?? "");
  const tokens = [...script.matchAll(/tests\/[A-Za-z0-9_.*\-/]+\.test\.(?:ts|mjs)/g)].map((match) => match[0]);
  const files = new Set();
  for (const token of tokens) {
    if (!token.includes("*")) { files.add(token); continue; }
    const pattern = new RegExp(`^${token.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    for (const file of testFiles) if (pattern.test(file)) files.add(file);
  }
  return [...files].sort();
}

/**
 * The macOS job's whole list, as `test:security:macos --with-macos-cases` builds it: the files `test:security:macos` names plus every
 * top-level test file with a case only macOS runs (hasMacOnlyCases, the same reading as scripts/run-tests.mjs).
 */
export function macosList(packageJsonText, testFiles, readText) {
  const files = new Set(securityList(packageJsonText, testFiles, "test:security:macos"));
  for (const file of testFiles) if (!files.has(file) && /^tests\/[^/]+\.test\.(?:ts|mjs)$/.test(file) && hasMacOnlyCases(readText(file))) files.add(file);
  return [...files].sort();
}

/** How many runners each job spreads its whole list over (the matrix of the whole run in .github/workflows/ci.yml). */
export const LEGS = { security: 5, product: 3, macos: 2 };
/** Test files each runner of a job runs at once (MOLIS_WORK_TEST_JOBS / --jobs in the workflow). */
export const JOBS = { security: 4, product: 4, macos: 2 };
const legsOf = (job) => Array.from({ length: LEGS[job] }, (_, index) => index + 1);

const CI_WORKFLOW = ".github/workflows/ci.yml";

/**
 * Extracts the slices of `.github/workflows/ci.yml` that can affect `native-checks`:
 * the top-level workflow header (lines before `jobs:`) and the `native-checks:` job block.
 * Returns null if the workflow cannot be parsed unambiguously (callers MUST fail closed to `whole`).
 */
export function extractNativeCiSlice(text) {
  if (typeof text !== "string" || !text.length) return null;
  const normalized = text.replace(/\r\n/g, "\n");
  const jobsMatch = /^jobs:\s*$/m.exec(normalized);
  if (!jobsMatch) return null;
  const header = normalized.slice(0, jobsMatch.index);
  const body = normalized.slice(jobsMatch.index + jobsMatch[0].length);
  // Any top-level YAML key after `jobs:` (e.g. a trailing `env:` or `defaults:`) fails closed.
  if (/^[A-Za-z0-9_-]+:/m.test(body)) return null;
  const headers = [...body.matchAll(/^  ([a-z0-9-]+):\s*$/gm)];
  const nativeHeaders = headers.filter((match) => match[1] === "native-checks");
  if (nativeHeaders.length !== 1) return null;
  const index = headers.indexOf(nativeHeaders[0]);
  const start = headers[index].index;
  const end = index + 1 < headers.length ? headers[index + 1].index : body.length;
  // Exclude trailing comment/blank lines that introduce the following job, keeping everything inside native-checks intact.
  const nativeBlock = body.slice(start, end).replace(/(?:\n(?:[ \t]*#.*|[ \t]*))+$/, "");
  return { header, nativeBlock };
}

/**
 * True when `.github/workflows/ci.yml` changed its top-level header or `native-checks:` job block,
 * or when either version cannot be parsed (fail-closed).
 */
export function ciYmlTouchesNative(baseText, headText) {
  const before = extractNativeCiSlice(baseText);
  const after = extractNativeCiSlice(headText);
  if (!before || !after) return true;
  return before.header !== after.header || before.nativeBlock !== after.nativeBlock;
}

/** A changed file as it was at the merge base with `base` and as it is now; null when either side cannot be read (callers fail closed). */
function readPair(root, base, file) {
  if (!root || !base) return null;
  try {
    const mergeBase = execFileSync("git", ["merge-base", "HEAD", base], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    if (!mergeBase) return null;
    const baseText = execFileSync("git", ["show", `${mergeBase}:${file}`], { cwd: root, encoding: "utf8", maxBuffer: 1 << 24, stdio: ["ignore", "pipe", "pipe"] });
    const headText = readFileSync(path.join(root, file), "utf8");
    return { baseText, headText };
  } catch {
    return null;
  }
}

/** The Workbench's language files; the desktop shell's build script compiles their `workbench.native-*` words (decision 97, 127-4b). */
const WORKBENCH_LOCALE = /^apps\/workbench\/resources\/locales\/[^/]+\.json$/u;

/** The shell's words in one language file, in file order, or null when the text is not a language file. */
function nativeWords(text) {
  try {
    const messages = JSON.parse(text).messages;
    if (!messages || typeof messages !== "object") return null;
    return JSON.stringify(Object.entries(messages).filter(([key]) => key.startsWith("workbench.native-")));
  } catch {
    return null;
  }
}

/**
 * The decision for `native-checks`: `none` only when affected-tests answered and no changed path (a rename counts by both names) is one the
 * job reads — or, when `.github/workflows/ci.yml` is the sole matching file, its top-level header and `native-checks:` block are
 * provably unchanged against `base`. A changed Workbench language file counts when its desktop words differ from `base`. `whole` (the job
 * runs) for every other way out, a failure of affected-tests or git diff, or a language file unreadable on either side, included.
 * `pairs` stands in for git in tests: each file's `{ baseText, headText }`.
 */
export function decideNative({ affected, failure, root, base, pairs }) {
  const whole = (reasons) => ({ mode: "whole", reasons });
  if (!affected) return whole([failure ?? "affected-tests gave no answer"]);
  const changed = changedPaths(affected);
  if (!changed) return whole(["affected-tests answered without valid changes"]);
  const reads = (file) => NATIVE_RUN_WHEN.prefixes.some((prefix) => file.startsWith(prefix)) || NATIVE_RUN_WHEN.files.includes(file)
    || NATIVE_RUN_WHEN.extensions.some((extension) => file.endsWith(extension)) || NATIVE_RUN_WHEN.names.includes(file.split("/").pop())
    || (ROOT_CONFIG.test(file) && !file.endsWith(".md"));
  const pairOf = (file) => (pairs ? pairs[file] ?? null : readPair(root, base, file));
  const wordsChanged = (file) => {
    const pair = pairOf(file);
    const before = pair && nativeWords(pair.baseText), after = pair && nativeWords(pair.headText);
    return before === null || after === null || before !== after;
  };
  const touched = [...new Set(changed.filter((file) => reads(file) || (WORKBENCH_LOCALE.test(file) && wordsChanged(file))))];
  if (touched.length === 1 && touched[0] === CI_WORKFLOW) {
    const pair = pairOf(CI_WORKFLOW);
    if (!pair) return whole([`the job reads these changed files: ${CI_WORKFLOW} (base diff unavailable; fail-closed)`]);
    if (!ciYmlTouchesNative(pair.baseText, pair.headText)) {
      return { mode: "none", reasons: [`only non-native jobs in ${CI_WORKFLOW} changed (top-level header and native-checks block unchanged)`] };
    }
    return whole([`the job reads these changed files: ${CI_WORKFLOW} (top-level header or native-checks block changed)`]);
  }
  if (touched.length) return whole([`the job reads these changed files: ${touched.join(", ")}`]);
  return { mode: "none", reasons: [`none of the ${changed.length} changed files is one the Rust and Swift checks read`] };
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The decision for one job. `list` is the job's whole list with browser marks and any exclusive product entries.
 * `affected` is the parsed JSON of affected-tests, or null when it could not be had (`failure` says why).
 */
export function decideJob({ job, list, affected, failure, weights = {} }) {
  const entries = list.map((item) => (typeof item === "string" ? { file: item, browser: false } : item));
  const whole = (reasons) => ({ mode: "whole", shards: legsOf(job), files: [], reasons });
  if (!affected) return whole([failure ?? "affected-tests gave no answer"]);
  // A missing list is not an empty one: an answer without all four is not affected-tests' whole answer, and is not trusted.
  const missing = ["tests", "full", "changes", "uncovered"].filter((key) => !Array.isArray(affected[key]));
  if (missing.length) return whole([`affected-tests answered without ${missing.join(", ")}`]);
  const reasons = [];
  // `spans-packages` alone (leaf packages with zero uncovered files and no core/assembly/storage/delete rules)
  // can safely run the union of wide-affected tests across those packages on both pull_request and merge_group (Decision 85).
  for (const item of affected.full) {
    if (item.rule === "spans-packages") continue;
    reasons.push(`affected-tests recommends the full suite (${item.rule}): ${item.detail}`);
  }
  if (affected.uncovered.length) reasons.push(`no test reads ${affected.uncovered.join(", ")}, so who is affected cannot be told`);
  const changed = changedPaths(affected);
  if (!changed) return whole(["affected-tests answered without valid changes"]);
  const pinned = changed.filter((file) => [...FULL_WHEN.both, ...FULL_WHEN[job]].some((entry) => matches(file, entry))
    || (ROOT_CONFIG.test(file) && !file.endsWith(".md")));
  if (pinned.length) reasons.push(`the job runs whole when these change: ${[...new Set(pinned)].join(", ")}`);
  if (reasons.length) return whole(reasons);

  const wanted = new Set(affected.tests.map((test) => test.file));
  const selected = entries.filter((entry) => wanted.has(entry.file));
  if (!selected.length) return { mode: "none", shards: [1], files: [], reasons: [`none of its ${entries.length} files is among the ${wanted.size} tests this change touches`] };
  if (selected.length >= entries.length - 1) return whole([`${selected.length} of its ${entries.length} files are selected`]);
  // CIP-06: target six minutes of tests per runner. A few slow files can need more runners than many short files.
  // Product smokes run before the other files. The Mac runner can use both workers for browsers.
  const maximum = Math.min(LEGS[job], selected.length);
  const targetSeconds = Math.max(360, ...selected.map((entry) => weights[entry.file] ?? 0));
  let count = 1;
  for (; count < maximum; count++) {
    const plan = planShards(selected, { count, jobs: JOBS[job], browserJobs: job === "macos" ? JOBS.macos : 1, separateBrowser: job === "product", aloneOf: (entry) => entry.alone === true }, weights, (entry) => entry.file, (entry) => entry.browser);
    if (Math.max(...plan.loads.map((load) => load.seconds)) <= targetSeconds) break;
  }
  return {
    mode: "some",
    shards: legsOf(job).slice(0, count),
    files: selected.map((entry) => entry.file),
    reasons: [`${selected.length} of its ${entries.length} files are among the tests this change touches; ${count} runner(s), targeting ${targetSeconds} s of tests per runner (six minutes or the longest indivisible file)`],
  };
}

/** The outputs the workflow reads, as `name=value` lines. */
export function outputLines(decisions) {
  const lines = [];
  for (const job of ["security", "product"]) lines.push(`${job}_mode=${decisions[job].mode}`, `${job}_shards=${JSON.stringify(decisions[job].shards)}`);
  if (decisions.macos) lines.push(`macos_mode=${decisions.macos.mode}`, `macos_shards=${JSON.stringify(decisions.macos.shards)}`);
  for (const job of ["native", "documentation", "gate_rules", "shell", "account_login"]) if (decisions[job]) lines.push(`${job}_mode=${decisions[job].mode}`);
  if (decisions.gate_rules) lines.push(`gate_rule_files=${decisions.gate_rules.mode === "some" ? JSON.stringify(decisions.gate_rules.files) : ""}`);
  lines.push(`security_files=${decisions.security.mode === "some" ? decisions.security.files.join(" ") : ""}`);
  if (decisions.macos) lines.push(`macos_files=${decisions.macos.mode === "some" ? decisions.macos.files.join(" ") : ""}`);
  lines.push(`product_only=${decisions.product.mode === "some" ? `^(?:${decisions.product.files.map(escape).join("|")})$` : ""}`);
  return lines;
}

function summary(decisions, base) {
  const out = [`## CI test selection`, "", `Compared with \`${base}\`. On a pull request or merge group \`some\` runs selected files, \`whole\` runs the complete list, and only successful \`none\` skips it.`, ""];
  const titles = { security: "Security invariants", macos: "Security invariants (macOS)", product: "Product subset", native: "Rust and Swift checks", documentation: "Documentation scope", gate_rules: "Gate-rule tests", shell: "Shell and Python checks", account_login: "P1 login contract and regression" };
  for (const [job, decision] of Object.entries(decisions)) {
    out.push(`### ${titles[job]}: ${decision.mode}${decision.mode === "none" ? " (skipped)" : !decision.shards ? "" : `, ${decision.shards.length} runner${decision.shards.length === 1 ? "" : "s"}`}`, "");
    for (const reason of decision.reasons) out.push(`- ${reason}`);
    if (decision.mode === "some") out.push("", ...decision.files.map((file) => `- \`${file}\``));
    out.push("");
  }
  return out.join("\n");
}

if (isMainScript(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => { const index = args.indexOf(name); return index === -1 ? undefined : args[index + 1]; };
  const known = new Set(["--base", "--root"]);
  for (let index = 0; index < args.length; index += 2) {
    if (!known.has(args[index]) || args[index + 1] === undefined) {
      console.error("usage: ci-test-selection.mjs --base <ref> [--root <dir>]");
      process.exit(2);
    }
  }
  const base = value("--base");
  if (!base) { console.error("ci-test-selection: --base <ref> is required"); process.exit(2); }
  const root = path.resolve(value("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));

  let affected = null, failure = null;
  try {
    const text = execFileSync(process.execPath, [path.join(root, "scripts/affected-tests.mjs"), "--root", root, "--base", base, "--json", "--wide"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
    affected = JSON.parse(text);
    if (!affected || typeof affected !== "object") { affected = null; failure = "affected-tests printed JSON that is not an object"; }
  } catch (error) {
    failure = `affected-tests failed: ${String(error?.stderr || error?.message || error).trim().split("\n")[0]}`;
  }
  const nativeAnswer = affected, nativeFailure = failure;
  let lists = null;
  try {
    const testFiles = readdirSync(path.join(root, "tests")).map((name) => `tests/${name}`);
    const plan = readPlan(root, new Date().toISOString().slice(0, 10));
    if (!plan.applies || plan.problems.length) throw new Error(`${plan.applies ? plan.problems[0] : "tests/ci-product-subset.txt is missing"}`);
    const packageJson = readFileSync(path.join(root, "package.json"), "utf8");
    const reader = createTestReader(root);
    lists = {
      security: securityList(packageJson, testFiles).map(file => ({ file, browser: reader.classify(file).marks.includes("browser") })),
      product: plan.entries,
    };
    if (!lists.security.length) throw new Error("package.json test:security names no test file");
  } catch (error) {
    affected = null;
    failure = `the job lists could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  const checks = decideChecks({ affected, failure });
  const weights = readWeights(root, { platform: "linux" });
  const decisions = {
    security: decideJob({ job: "security", list: lists?.security ?? [], affected, failure, weights }),
    product: decideJob({ job: "product", list: lists?.product ?? [], affected, failure, weights }),
    // The native checks read no test list: only whether the change touches what they check, so a list that could not be read does not change it.
    native: decideNative({ affected: nativeAnswer, failure: nativeFailure, root, base }),
    ...checks,
  };
  if (checks.documentation.mode === "only") for (const job of ["security", "product"]) {
    decisions[job] = { mode: "none", shards: [1], files: [], reasons: ["only ordinary documentation changed; no product build or runtime test is needed"] };
  }
  const lines = outputLines(decisions);
  const text = summary(decisions, base);
  console.log(text);
  console.log(lines.filter((line) => !/^(?:security_files|macos_files|product_only)=/.test(line)).join("\n"));
  // The summary is only for people: it cannot fail the step. The outputs are written last, so nothing can fail after them; the jobs
  // read them only when this job succeeded (needs.test-selection.result), so a step that fails while writing them leaves them unread.
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); } catch (error) { console.error(`ci-test-selection: the job summary could not be written: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
