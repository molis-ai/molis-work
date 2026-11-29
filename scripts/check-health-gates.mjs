#!/usr/bin/env node
import { healthBaselinePath } from "./gates/local-health-baseline.mjs";
import { isSource } from "./gates/giant-units.mjs";
// Repository health gates (tooling/gates/README.md): numbers that may only go down, including the
// anti-backflow count of compatibility markers per file (CONTRACT-CHANGES.md, 当前保留机制). The per-file counts of old names and of empty catches in
// browser scripts are defined in scripts/gates/source-counts.mjs, those of the static checks (Biome: empty catches, `as
// unknown as` casts, floating promises, explicit `any`, console calls, debugger statements) in scripts/gates/lint.mjs. The public API of the contracts package and the
// plugin SDK is not a number: it is compared with the snapshots in tooling/gates/api (scripts/gates/api-snapshot.mjs) and
// refreshed on purpose with `pnpm api:update`. tooling/gates/README.md lists what each file and counter means.
//
// It also fails, with no comparison against the merge-base, when the current table of docs/system/PACKAGE-BOUNDARIES.md
// disagrees with scripts/workspace-packages.mjs or with the layer and status the code gives a package (a package
// added or deleted, a plugin moved to the Plugin Runtime supervisor, an import that changes what is reachable from the
// product entry): scripts/gates/package-inventory.mjs --table prints the rows, --check reports the disagreement. In the same
// way it fails when apps/workbench/src/builtin-plugins.ts is not exactly the list the built-in plugins' own registrations
// give, or one of them cannot be listed (scripts/generate-plugin-registry.mjs, whose --check is this rule).
//
// The translation check (scripts/gates/translations.mjs, apps/workbench/README.md section 界面文字) is one more metric: conflicting
// translations are a number that may only go down; a translator call with no English and a `*_EN` dictionary the served catalog
// never reaches fail outright, with no comparison.
//
//   node scripts/check-health-gates.mjs                  compare with the checkout-local quick baseline; without it,
//                                                        measure the merge-base with origin/main
//   node scripts/check-health-gates.mjs --base <ref>     measure the working tree AND the merge-base of HEAD and <ref>
//                                                        with this same script and compare the two. The local
//                                                        baseline is not consulted, so rewriting it hides
//                                                        nothing. CI always runs this form.
//   --update                      rewrite the checkout-local quick baseline (with --base: only when nothing grew relative to the merge-base)
//   --report [--top N] [--json]   print the per-file and per-unit numbers (with --base: next to the merge-base's)
//   --root <dir>                  gate another repository root (tests/health-gates-merge-base.test.ts)
// Exit codes: 0 passed, 1 a gate failed, 2 the command or the environment is unusable (there is no silent fallback).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { acquireSlot } from "./machine-slot.mjs";
import ts from "typescript";
import { oldNamesWantsText, SOURCE_COUNT_RULES, testAssertMatcherProblems } from "./gates/source-counts.mjs";
import { browserWantsText } from "./gates/browser-graph.mjs";
import { checkApiSnapshots } from "./gates/api-snapshot.mjs";
import { docGateInputs, docGateMetrics, docGateProblems } from "./gates/doc-gates.mjs";
import { DOCS_JSON_LIMIT_KEY } from "./gates/doc-raw-data.mjs";
import { domEventProblems } from "./gates/dom-events.mjs";
import { dualInstanceProblems } from "./gates/dual-instance.mjs";
import { kernelContextualProblems } from "./gates/kernel-contextual.mjs";
import { createTranslationMetric } from "./gates/translations.mjs";
import { createImpeccableMetric } from "./gates/impeccable-files.mjs";
import { vendoredProvenanceProblems } from "./gates/vendored-provenance.mjs";
import { productSubsetProblems } from "./gates/product-subset.mjs";
import { splitsWantText, testImportSplits } from "./gates/test-import-splits.mjs";
import { inventoryProblems, loadRegistry } from "./gates/package-inventory.mjs";
import { layerExceptionsWantsText } from "./gates/layer-exceptions.mjs";
import { structureMetrics, structureWantsText } from "./gates/structure.mjs";
import { hostLineDetails, hostLineSummary, hostLinesWantText, reportHostLines } from "./gates/host-lines.mjs";
import { hostEntryWidthSummary, measureHostEntryWidth } from "./gates/host-entry-exports.mjs";
import { tableOwnerProblems } from "./gates/table-owners.mjs";
import { pluginNameExceptionProblems } from "./gates/plugin-name-exceptions.mjs";
import { specCoverageLine } from "./gates/spec-coverage.mjs";
import { createLintMetrics, isLintFile, isOwnRepository, lintWantsText, scopedLintFiles } from "./gates/lint.mjs";
import { actionInputMetrics } from "./gates/action-input-counts.mjs";
import { pluginRegistryProblems } from "./generate-plugin-registry.mjs";

const USAGE = "usage: check-health-gates.mjs [--base <ref>] [--update] [--report [--top N] [--json]] [--root <dir>]";
const fail = (message) => { console.error(message); process.exit(2); };

// ---- command line ---------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const options = {};
const flags = new Set();
for (let index = 0; index < args.length; index++) {
  const [name, inline] = args[index].split(/=(.*)/s);
  if (["--update", "--report", "--json"].includes(name)) flags.add(name);
  else if (["--base", "--root", "--top"].includes(name)) {
    const value = inline ?? args[++index];
    if (!value || value.startsWith("--")) fail(`${name} needs a value\n${USAGE}`);
    options[name.slice(2)] = value;
  } else fail(`unknown argument ${args[index]}\n${USAGE}`);
}
if (flags.has("--json") && !flags.has("--report")) fail(`--json goes with --report\n${USAGE}`);
if (options.top !== undefined && !(Number(options.top) > 0)) fail(`--top needs a positive number\n${USAGE}`);
const update = flags.has("--update"), report = flags.has("--report");
const root = options.root ? path.resolve(options.root) : path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
await acquireSlot("health", { label: `health ${path.basename(root)}`, say: line => console.error(line) });
const baselinePath = healthBaselinePath(root);
const limitsPath = path.join(root, "tooling/gates/limits.json");
// The package table of specs/archive/repository-anti-corruption §5 is checked against the registry (the scratch repositories of
// tests/health-gates-merge-base.test.ts have none, so the check does not apply to them).
const packageRegistry = await loadRegistry(root);


const run = (gitArgs, extra = {}) => execFileSync("git", gitArgs, { cwd: root, encoding: "utf8", maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"], ...extra });
const git = (gitArgs, extra) => {
  try { return run(gitArgs, extra); } catch (error) { fail(`git ${gitArgs.join(" ")} failed in ${root}: ${String(error.stderr ?? error.message).trim()}`); }
};
const gitMaybe = (gitArgs) => {
  try {
    return run(gitArgs).trimEnd();
  } catch {
    /* ref or blob absent in git */
    return null;
  }
};

// ---- the thresholds (§4.5): they may be tightened, never loosened; --base compares them with the merge-base's --------
const LIMIT_KEYS = ["vendoredPrologueSdk"];
// Read by a rule of its own (scripts/gates/doc-raw-data.mjs says when it must be there); compared like the others once the
// merge-base has it, and dropping it is loosening it.
const RULE_LIMIT_KEYS = [DOCS_JSON_LIMIT_KEY];
const parseLimits = (text, where) => {
  let parsed;
  try { parsed = JSON.parse(text); } catch { fail(`${where} is not valid JSON`); }
  for (const key of LIMIT_KEYS) if (!(parsed[key] > 0)) fail(`${where} needs a positive number for "${key}"`);
  for (const key of RULE_LIMIT_KEYS) if (key in parsed && !(parsed[key] > 0)) fail(`${where} needs a positive number for "${key}"`);
  return parsed;
};
if (!existsSync(limitsPath)) fail(`${limitsPath} is missing`);
const limits = parseLimits(readFileSync(limitsPath, "utf8"), limitsPath);

// ---- what is scanned ------------------------------------------------------------------------------------------------
const isTestFile = (file) => /^tests\/.*\.(ts|mts|mjs)$/.test(file);
const isVendoredSdk = (file) => /^vendor\/prologue-sdk\/.*\.tgz$/.test(file);
// The structure gates (scripts/gates/) also scan a `fixtures/` directory that is not under a `tests/` one: production code
// cannot hide from them in a directory of that name. `tests/`, `dist/` and `node_modules/` are still skipped.
const FIXTURES_DIR = /(^|\/)fixtures\//;
const isStructureSource = (file) => isSource(file) || (FIXTURES_DIR.test(file) && isSource(file.replace(FIXTURES_DIR, "$1")));
const needsText = (file) => isStructureSource(file) || oldNamesWantsText(file) || isTestFile(file) || structureWantsText(file) || docGateInputs(file) || lintWantsText(file) || splitsWantText(file) || browserWantsText(file) || hostLinesWantText(file);

// A snapshot is a file list plus a reader: the working tree for the head, a commit read from the object database for the
// merge-base (no checkout, so it cannot disturb the working tree or another session's worktree).
const workingTree = () => {
  // Share working-tree reads across metrics, absolute checks and reports.
  const texts = new Map();
  const readText = (file) => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  return {
    files: git(["-c", "core.quotepath=off", "ls-files", "-z"]).split("\0").filter(Boolean),
    read(file) {
      if (!texts.has(file)) texts.set(file, readText(file));
      return texts.get(file);
    },
  };
};
const commitTree = (commit) => {
  const files = git(["ls-tree", "-r", "-z", "--name-only", commit]).split("\0").filter(Boolean);
  const paths = files.filter(needsText);
  const out = git(["cat-file", "--batch"], { input: Buffer.from(paths.map((file) => `${commit}:${file}\n`).join("")), encoding: "buffer" });
  const texts = new Map();
  let position = 0;
  for (const file of paths) {
    const end = out.indexOf(10, position);
    const [, type, size] = out.toString("utf8", position, end).split(" ");
    position = end + 1;
    if (type === "missing") continue;
    texts.set(file, out.toString("utf8", position, position + Number(size)));
    position += Number(size) + 1;
  }
  return { files, read: (file) => texts.get(file) ?? null };
};

// ---- the metrics ----------------------------------------------------------------------------------------------------
// Each metric measures one snapshot, writes itself into baseline.json (and reads itself back) and says what counts as
// growth relative to a reference: the committed baseline, or the merge-base measured by this same code. A new gate adds
// one entry here. Measuring both sides with one definition means a change of definition needs no re-baselining in CI.
const sumOf = (record) => Object.values(record).reduce((sum, count) => sum + count, 0);
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const requireShape = (ok, what) => { if (!ok) fail(`the local Git health baseline: ${what} is missing or has an old shape; regenerate it with \`node scripts/check-health-gates.mjs --update\``); };
// A file renamed or moved between the reference and the head keeps its record under the new name; only content that is
// new counts as new.
const unitFile = (unit) => unit.replace(/^(?:file|class|function) /, "").split("#")[0];
const rekeyUnit = (unit, renames) => (renames.has(unitFile(unit)) ? unit.replace(unitFile(unit), renames.get(unitFile(unit))) : unit);
const rekeyFile = (file, renames) => renames.get(file) ?? file;
const rekey = (record, renames, rename) => {
  const out = {};
  for (const [key, value] of Object.entries(record)) {
    const next = rename(key, renames);
    out[next] = typeof value === "number" ? Math.max(out[next] ?? 0, value) : value;
  }
  return out;
};

// Per-file counts that may only fall; a file with no record (a new file, or one that had none) starts at 0.
const perFile = {
  grew: (what, hint) => (head, ref, { renames }) => {
    const before = rekey(ref, renames, rekeyFile);
    return Object.entries(head).filter(([file, count]) => count > (before[file] ?? 0))
      .map(([file, count]) => `${what} in ${file} ${before[file] ?? 0} → ${count}; ${hint}`);
  },
  fromBaseline(json, key) {
    requireShape(isRecord(json[key]) && Object.values(json[key]).every(Number.isInteger), key);
    return json[key];
  },
  lowered: (head, ref) => sumOf(head) < sumOf(ref) || Object.entries(head).some(([file, count]) => ref[file] !== undefined && count < ref[file]),
  // `unit` names what the keys are when they are not files (a root entry, a group, a subpath); the default is the per-file count.
  lines(title, head, ref, { top }, unit = { many: "files", one: "file" }) {
    const rows = Object.entries(head).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const out = [`${title}: ${sumOf(head)} in ${rows.length} ${unit.many}`, `  ${"count".padStart(5)}${ref ? "   base" : ""}  ${unit.one}`];
    for (const [file, count] of rows.slice(0, top)) out.push(`  ${String(count).padStart(5)}${ref ? String(ref[file] ?? "new").padStart(7) : ""}  ${file}`);
    if (top && rows.length > top) out.push(`  … ${rows.length - top} more (omit --top to see all)`);
    return out;
  },
};

// 2. Tests that reach into another package's source or build output instead of its public entry. Counted per test file
// by parsing it: every import, export … from, import() and require() whose literal specifier resolves to a package's
// src/ or dist/ (server/src included). A test file may only lose them and a new test file starts with none.
const INTERNAL_TARGET = /^(?:apps|horizontal|modules|packages|plugins|server)\/(?:.+\/)?(?:src|dist)(?:\/|$)/;
const internalImportCache = new Map();
const internalImportCount = (file, text) => {
  const cached = internalImportCache.get(file);
  if (cached && cached.text === text) return cached.count;
  if (!/(?:src|dist)\b/.test(text)) { internalImportCache.set(file, { text, count: 0 }); return 0; }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  let count = 0;
  const specifier = (node) => {
    if (!node || !ts.isStringLiteralLike(node) || !node.text.startsWith(".")) return;
    if (INTERNAL_TARGET.test(path.posix.normalize(path.posix.join(path.posix.dirname(file), node.text)))) count++;
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) specifier(node.moduleReference.expression);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) specifier(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  internalImportCache.set(file, { text, count });
  return count;
};
const testImports = {
  id: "testImports",
  measure(snapshot) {
    const counts = {};
    for (const file of snapshot.files.filter(isTestFile)) {
      const text = snapshot.read(file);
      const count = text === null ? 0 : internalImportCount(file, text);
      if (count) counts[file] = count;
    }
    return counts;
  },
  toBaseline: (counts) => ({ testInternalImports: sumOf(counts), testImports: counts }),
  fromBaseline: (json) => perFile.fromBaseline(json, "testImports"),
  grew: perFile.grew("tests reach into package internals", "import the public entry instead"),
  lowered: perFile.lowered,
  lines: (head, ref, env) => perFile.lines("Test internal imports", head, ref, env),
  summary: (counts) => `${sumOf(counts)} test internal imports`,
};

// 3. Vendored Prologue SDK packages (AGENTS.md: the current one, at most one more for a branch in flight).
const vendoredSdk = {
  id: "vendored",
  measure: (snapshot) => snapshot.files.filter(isVendoredSdk).length,
  toBaseline: (count) => ({ vendoredPrologueSdk: count }),
  fromBaseline(json) { requireShape(Number.isInteger(json.vendoredPrologueSdk), "vendoredPrologueSdk"); return json.vendoredPrologueSdk; },
  absolute: (count) => (count > limits.vendoredPrologueSdk ? [`vendor/prologue-sdk holds ${count} packages; keep the current one and at most ${limits.vendoredPrologueSdk - 1} in flight`] : []),
  grew: () => [],
  lowered: (head, ref) => head < ref,
  lines: (head, ref) => [`Vendored Prologue SDK packages: ${head} (limit ${limits.vendoredPrologueSdk})${ref !== undefined && ref !== head ? `, base ${ref}` : ""}`],
  summary: (count) => `${count} vendored SDK`,
};

// 5. Compatibility code coming back (§4.1 "no compat logic"): words that keep an old shape alive, counted per source
// file. A file may only lose them and a new file starts with none; a kept mechanism is recorded in the spec and stays in
// the baseline. Scene "compatible" alone is ordinary vocabulary; identifiers built on it (compatibleRun) are counted.
const COMPAT_MARKERS = /[Ll]egacy|LEGACY|\b[Cc]ompat(?![a-z])|\bcompatible(?=[A-Z])|@deprecated|[Bb]ackfill/g;
const compatMarkers = {
  id: "compatMarkers",
  measure(snapshot) {
    const counts = {};
    for (const file of snapshot.files.filter(isSource)) {
      const count = (snapshot.read(file)?.match(COMPAT_MARKERS) ?? []).length;
      if (count) counts[file] = count;
    }
    return counts;
  },
  toBaseline: (counts) => ({ compatMarkerTotal: sumOf(counts), compatMarkers: counts }),
  fromBaseline: (json) => perFile.fromBaseline(json, "compatMarkers"),
  grew: perFile.grew("compatibility markers", "delete the old path instead of keeping it (CI has no way to accept more, and neither does --update)"),
  lowered: perFile.lowered,
  lines: (head, ref, env) => perFile.lines("Compatibility markers", head, ref, env),
  summary: (counts) => `${sumOf(counts)} compat markers`,
};

// 5b. Per-file counts of what a minimal lint rule set flags (empty catch, `as unknown as`) and of the old names
// (goalboard, board_id). The definitions live in scripts/gates/source-counts.mjs; here each rule becomes a per-file metric.
const sourceCounts = SOURCE_COUNT_RULES.map((rule) => ({
  id: rule.id,
  measure: (snapshot) => rule.measure(snapshot, { isSource, isTestFile }),
  absolute: rule.absolute,
  toBaseline: (counts) => ({ [`${rule.id}Total`]: sumOf(counts), [rule.id]: counts }),
  fromBaseline: (json) => perFile.fromBaseline(json, rule.id),
  grew: perFile.grew(rule.what, rule.hint),
  lowered: perFile.lowered,
  lines: (head, ref, env) => perFile.lines(rule.title, head, ref, env),
  summary: (counts) => `${sumOf(counts)} ${rule.summary}`,
}));

const METRICS = [testImports, vendoredSdk, compatMarkers, ...sourceCounts];
// The structure gates (W1-05) live in scripts/gates/: each module says what to count, this file compares.
METRICS.push(...structureMetrics({ isSource: isStructureSource, perFile, rekey, rekeyUnit, sumOf }));
METRICS.push(...docGateMetrics({ perFile }));
// 7. Translations (decision #16): missing English fails, conflicting translations are frozen, dead keys are reported. The rules live in scripts/gates/translations.mjs.
METRICS.push(createTranslationMetric({ isSource, requireShape, isRecord }));
METRICS.push(createImpeccableMetric({ perFile }));
// 8. Static checks (W1-09): Biome with a minimal rule set, counted per file; the rules live in scripts/gates/lint.mjs.
// The repository this script belongs to must have the configuration; another --root (the scratch repositories of the gate tests) may lack one.
let activeLintScope = null;
METRICS.push(...createLintMetrics({ root, required: isOwnRepository(root, import.meta.url), fail, perFile, rekey, rekeyFile, sumOf, requireShape, lintScope: () => activeLintScope }));
// 9. Test processes that load a package both from source and from the build (W2-10, interim form): per test file, only falls. The graph is shared with scripts/test-imports.mjs (header of scripts/gates/test-import-splits.mjs).
METRICS.push(testImportSplits({ perFile }));
// 10. `as` on an action handler's input and input types written by hand at a definition, interim until N22-G turns them into absolute rules (scripts/gates/action-input-counts.mjs).
METRICS.push(...actionInputMetrics({ perFile }));
const isActionInputFile = (file) => isLintFile(file) && !(/(^|\/)tests?\//.test(file) || /\.test\.(?:ts|mts|mjs)$/.test(file));
// Exact input predicates for reusing head measurements on baseSnapshot when zero inputs of a metric changed.
const METRIC_BASE_INPUTS = {
  testImports: isTestFile,
  vendored: isVendoredSdk,
  compatMarkers: isSource,
  emptyCatchesInScripts: isSource,
  oldNames: (file) => isSource(file) || oldNamesWantsText(file),
  scriptConstants: isSource,
  directEllipsisCuts: isSource,
  curveLiterals: isSource,
  rawFetchInScripts: (file) => isSource(file) || browserWantsText(file),
  packedStatements: isSource,
  platformPluginNames: (file) => isSource(file) || /^plugins\/[^/]+\/[^/]+\/package\.json$/u.test(file),
  contractsPurity: (file) => isStructureSource(file) || structureWantsText(file),
  hostEntryExports: (file) => isStructureSource(file) || structureWantsText(file),
  layerExceptions: (file) => isStructureSource(file) || layerExceptionsWantsText(file) || structureWantsText(file),
  moduleRepositoryExports: (file) => isStructureSource(file) || structureWantsText(file),
  typedCapabilities: (file) => isStructureSource(file) || structureWantsText(file),
  translations: (file) => isSource(file) || file.endsWith(".json"),
  testImportSplits: (file) => isSource(file) || isTestFile(file) || splitsWantText(file),
  handlerInputCasts: isActionInputFile,
  handwrittenActionInputs: isActionInputFile,
};
const measureAll = (snapshot, unchanged = null) => Object.fromEntries(METRICS.map((metric) => {
  if (unchanged && Object.hasOwn(METRIC_BASE_INPUTS, metric.id) && !unchanged.changed.some(METRIC_BASE_INPUTS[metric.id])) {
    return [metric.id, unchanged.head[metric.id]];
  }
  return [metric.id, metric.measure(snapshot)];
}));
const summaryOf = (measured) => METRICS.map((metric) => metric.summary(measured[metric.id])).join(", ");

// 6. specs/ root: only work in progress and current norms, each with a status line. Reads the working tree.
const specProblems = () => {
  const problems = [];
  const specs = path.join(root, "specs");
  if (!existsSync(specs)) return problems;
  for (const entry of readdirSync(specs, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "archive" || entry.name === "backlog") continue;
    const spec = path.join(specs, entry.name, "spec.md");
    if (!existsSync(spec)) { problems.push(`specs/${entry.name}: no spec.md`); continue; }
    if (!/^状态：/m.test(readFileSync(spec, "utf8").split("\n").slice(0, 8).join("\n"))) problems.push(`specs/${entry.name}: no status line near the top`);
  }
  return problems;
};

// ---- the reference to compare with -----------------------------------------------------------------------------------
const committedBaseline = () => {
  if (!existsSync(baselinePath)) fail(`${baselinePath} is missing; create it with --update`);
  let json;
  try { json = JSON.parse(readFileSync(baselinePath, "utf8")); } catch { fail(`${baselinePath} is not valid JSON; regenerate it with \`node scripts/check-health-gates.mjs --update\``); }
  return Object.fromEntries(METRICS.map((metric) => [metric.id, metric.fromBaseline(json)]));
};

// A new checkout with no quick check performs the real comparison; absence is never permission to grow.
if (!options.base && !update && !report && !existsSync(baselinePath)) options.base = "origin/main";
let mergeBase = "";
if (options.base) {
  const target = gitMaybe(["rev-parse", "--verify", "--quiet", `${options.base}^{commit}`]);
  if (!target) fail(`--base ${options.base} is not a commit in this clone; fetch it first (CI: actions/checkout with fetch-depth: 0)`);
  mergeBase = gitMaybe(["merge-base", "HEAD", target]);
  if (!mergeBase) fail(`HEAD and ${options.base} share no history in this clone; fetch the full history (CI: actions/checkout with fetch-depth: 0)`);
}

// Review visibility uses the actual merge-base registry, independently of admission and of any later gate failure.
const baseSnapshot = mergeBase ? commitTree(mergeBase) : undefined;
const headSnapshot = workingTree();
if (mergeBase && !report && !update) activeLintScope = scopedLintFiles(headSnapshot, baseSnapshot);
const head = measureAll(headSnapshot);
const renames = new Map();
let reference;
if (mergeBase) {
  const changedSet = new Set(git(["diff", "--no-renames", "--name-only", "-z", mergeBase]).split("\0").filter(Boolean));
  const headFileSet = new Set(headSnapshot.files);
  const baseFileSet = new Set(baseSnapshot.files);
  for (const file of headFileSet) if (!baseFileSet.has(file)) changedSet.add(file);
  for (const file of baseFileSet) if (!headFileSet.has(file)) changedSet.add(file);
  reference = measureAll(baseSnapshot, { head, changed: [...changedSet] });
  // Renames between the merge-base and the working tree, so moving a file does not make its records look new.
  const fields = git(["diff", "-M", "-l", "5000", "--name-status", "--diff-filter=R", "-z", mergeBase]).split("\0");
  fields.forEach((field, index) => { if (/^R\d*$/.test(field)) renames.set(fields[index + 1], fields[index + 2]); });
} else if (!update && !report) reference = committedBaseline();

// A2 is informational and is kept out of the metrics that determine admission or write the local baseline.
const hostLines = reportHostLines(headSnapshot, baseSnapshot, renames);
if (!report) console.log(hostLineSummary(hostLines));
// R4: the Host entry's importable names, at the merge-base and now; report only until the batch's combined head is read (decision 37 ③).
if (!report) console.log(hostEntryWidthSummary(measureHostEntryWidth(headSnapshot, root), baseSnapshot ? measureHostEntryWidth(baseSnapshot, root) : null));

// ---- the guards ------------------------------------------------------------------------------------------------------
const notes = [];
const growth = () => METRICS.flatMap((metric) => metric.grew(head[metric.id], reference[metric.id], { renames }));
// The limits may be tightened but never loosened or removed: compared with the merge-base's tooling/gates/limits.json.
const limitErrors = () => {
  if (!mergeBase) return [];
  const limitsFile = "tooling/gates/limits.json";
  // `git()` exits 2 when git itself fails, so only a clean answer that the file is not in the merge-base's tree (the first
  // run, before limits.json existed) skips the comparison; an unreadable tree or blob is an error, never a pass.
  if (!git(["ls-tree", "--name-only", mergeBase, "--", limitsFile]).trim()) {
    notes.push(`the merge-base has no ${limitsFile}, so the limits were not compared`);
    return [];
  }
  const before = parseLimits(git(["cat-file", "blob", `${mergeBase}:${limitsFile}`]), `${mergeBase.slice(0, 8)}:${limitsFile}`);
  const removed = RULE_LIMIT_KEYS.filter((key) => key in before && !(key in limits));
  return [...LIMIT_KEYS, ...RULE_LIMIT_KEYS].filter((key) => limits[key] > before[key]).map((key) => `limit "${key}" loosened ${before[key]} → ${limits[key]} in tooling/gates/limits.json; limits only get tighter`)
    .concat(removed.map((key) => `limit "${key}" removed from tooling/gates/limits.json (it was ${before[key]}); limits only get tighter`));
};
const retiredRecordErrors = () => [
  ...headSnapshot.files.filter(file => ["tooling/gates/baseline.json", "tooling/gates/page-assets.json", "tooling/gates/giant-exceptions.json"].includes(file)).map(file => `${file}: retired shared record; use checkout-local state or independent records`),
  ...headSnapshot.files.filter(file => file.startsWith("tooling/gates/page-asset-allowances/") && file.endsWith(".json")).map(file => `${file}: retired per-byte page-asset allowance; use route budgets in tooling/gates/page-asset-budgets.json`),
];
const absolute = () => [...retiredRecordErrors(), ...METRICS.flatMap((metric) => metric.absolute?.(head[metric.id]) ?? []), ...specProblems(), ...(packageRegistry ? inventoryProblems(headSnapshot, packageRegistry) : []), ...(packageRegistry ? pluginRegistryProblems(headSnapshot, packageRegistry) : []), ...docGateProblems(headSnapshot), ...domEventProblems(headSnapshot), ...vendoredProvenanceProblems(root), ...tableOwnerProblems(headSnapshot, { isSource }), ...pluginNameExceptionProblems(headSnapshot, head.platformPluginNames ?? {}, { required: isOwnRepository(root, import.meta.url) }), ...kernelContextualProblems(headSnapshot), ...dualInstanceProblems(headSnapshot), ...productSubsetProblems(root), ...testAssertMatcherProblems(headSnapshot)];
// The public API of the contracts and the plugin SDK against the snapshots in tooling/gates/api (scripts/gates/api-snapshot.mjs):
// not a number that falls but a list that never changes silently. With a merge-base it also lists what changed against it.
const apiSnapshots = () => checkApiSnapshots({ root, git, mergeBase });
const against = mergeBase ? `merge-base ${mergeBase.slice(0, 8)} (${options.base})` : "the local Git health baseline";

// ---- --report --------------------------------------------------------------------------------------------------------
if (report) {
  if (flags.has("--json")) {
    console.log(JSON.stringify({ limits, mergeBase: mergeBase || null, head, base: reference ?? null, hostLines }, null, 2));
  } else {
    const env = { top: options.top ? Number(options.top) : undefined };
    console.log(`Health report: working tree${mergeBase ? ` against ${against}` : ""}; limits ${JSON.stringify(limits)}`);
    console.log("\n" + [hostLineSummary(hostLines), ...hostLineDetails(hostLines, env.top)].join("\n"));
    for (const metric of METRICS) console.log("\n" + metric.lines(head[metric.id], reference?.[metric.id], env).join("\n"));
    const problems = specProblems();
    console.log(`\nSpec status lines: ${problems.length ? problems.join("; ") : "every specs/ root directory has one"}`);
    const api = apiSnapshots();
    console.log(`Public API snapshots: ${api.errors.length ? "out of date (see the gate's output)" : api.summary || api.notes.join("; ")}`);
    const docProblems = docGateProblems(headSnapshot);
    console.log(`\nDocument references: ${docProblems.length ? `${docProblems.length} problems\n- ${docProblems.join("\n- ")}` : "none broken"}`);
    console.log(`\n${specCoverageLine(headSnapshot)}`); // report only, never a gate here (scripts/check-spec-coverage.mjs)
  }
  // When stdout is a pipe, queued report data can outlive a synchronous exit.
  await new Promise((resolve, reject) => {
    process.stdout.write("", (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  process.exit(0);
}

// ---- --update --------------------------------------------------------------------------------------------------------
if (update) {
  const browserErrors = sourceCounts.flatMap((metric) => metric.absolute?.(head[metric.id]) ?? []);
  if (browserErrors.length) {
    console.error(`Baseline not written: executable browser programs failed:\n- ` + browserErrors.join("\n- "));
    process.exit(1);
  }
  const splitMetric = METRICS.find(metric => metric.id === "testImportSplits");
  const errors = [...(splitMetric?.absolute(head.testImportSplits) ?? []), ...(mergeBase ? [...growth(), ...limitErrors()] : [])];
  if (errors.length) {
    console.error(`Baseline not written: the working tree violates a gate${mergeBase ? ` relative to ${against}` : ""}:\n- ` + errors.join("\n- "));
    process.exit(1);
  }
  const written = Object.assign({}, ...METRICS.map((metric) => metric.toBaseline(head[metric.id])),
    { note: "Only decreases. Lower it with `node scripts/check-health-gates.mjs --update --base origin/main` in the PR that lowers a number. CI compares with the merge-base, not with this file." });
  writeFileSync(baselinePath, JSON.stringify(written, null, 2) + "\n");
  console.log(`baseline written: ${summaryOf(head)}`);
  process.exit(0);
}

// ---- the verdict -----------------------------------------------------------------------------------------------------
const api = apiSnapshots();
const errors = [...growth(), ...limitErrors(), ...absolute(), ...api.errors];
if (errors.length) {
  console.error(`Health gates failed against ${against}:\n- ` + errors.join("\n- "));
  // Gate self-tests capture both streams through pipes. Let Node drain them before exiting.
  process.exitCode = 1;
} else {
  const lowered = METRICS.filter((metric) => metric.lowered(head[metric.id], reference[metric.id])).map((metric) => metric.id);
  let hint = "";
  // --base never reads the checkout-local health baseline: it may be missing, old or rewritten without changing this comparison.
  if (lowered.length && mergeBase) hint = ` Lower than the merge-base: ${lowered.join(", ")}; \`--update --base origin/main\` lowers the local quick check in the local Git health baseline.`;
  else if (lowered.length) hint = ` Lower than the baseline: ${lowered.join(", ")}; lower it with --update --base origin/main.`;
  console.log(`Health gates passed against ${against} (${summaryOf(head)}${api.summary ? `, ${api.summary}` : ""}).${hint}${notes.length ? ` Note: ${notes.join("; ")}.` : ""}`);
  for (const note of api.notes) console.log(`Note: ${note}`);
}
