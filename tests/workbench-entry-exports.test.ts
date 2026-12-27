// W5-08 (PG-064): the workbench's public entry gives out what the workbench itself makes. It does not hand a plugin's code on to
// the Host (the Host and the tests take it from the plugin's own entry), and it has no `export *`, so a helper added to a module
// does not become public by itself. What stays for another line is named in slices/w5-08-workbench-exports.md §3.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import * as workbench from "@molis-ai/molis-work-app-workbench";
import * as workbenchTesting from "@molis-ai/molis-work-app-workbench/testing";
import * as uiHost from "@molis-ai/molis-work-ui-host";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

const PLUGIN_PACKAGE = /^@molis-ai\/molis-work-plugin-/u;
const plugins = new Set<string>(WORKSPACE_PACKAGES.filter(pkg => pkg.kind === "plugin").map(pkg => pkg.name));
const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const entry = ts.createSourceFile("index.ts", read("apps/workbench/src/index.ts"), ts.ScriptTarget.Latest, true);
const exportDeclarations = entry.statements.filter(ts.isExportDeclaration);
const testingEntry = ts.createSourceFile("testing.ts", read("apps/workbench/src/testing.ts"), ts.ScriptTarget.Latest, true);
const testingExportDeclarations = testingEntry.statements.filter(ts.isExportDeclaration);

/** What `./ui-composition.js` gives out: production (+ deferred open-PR) names from `index.ts`, test-only names from `testing.ts`. */
const UI_COMPOSITION_PROD_NAMES = ["artifactWorkbench", "createWorkbenchUiHost"];
const UI_COMPOSITION_TESTING_NAMES = [
  "renderPlatformSettingsContribution",
  "renderWorkbenchDocument", "WORKBENCH_UI_SLOTS",
];

/** Exact-source text reading and registration used by the Host. */
const TEXT_USERS: Readonly<Record<string, readonly string[]>> = {
  pluginTextForOwner: ["apps/local-host/src/ui-text-provider.ts"],
  pluginTextOwnerOfPrefix: ["apps/local-host/src/ui-text-provider.ts"],
  pluginTextReader: ["apps/local-host/src/plugin-page-authority.ts"],
  registerPlatformText: ["apps/local-host/src/ui-text-provider.ts"],
  registerPluginText: ["apps/local-host/src/plugin-host-services.ts"],
  projectDirectoryWords: ["apps/local-host/src/plugin-directory.ts"],
};
const LOCALE_NAMES = ["LOCALE_COOKIE", "LOCALE_SWITCH_STYLES", "WEB_LOCALES", "WebLocale", "WebLocalePreference", "DEFAULT_WEB_LOCALE", "webLanguage", "createWorkbenchLocale"];

test("RAC-710 the workbench entry and ./testing have no export from a plugin package", () => {
  const relayed = [...exportDeclarations, ...testingExportDeclarations].flatMap(node => node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
    && (PLUGIN_PACKAGE.test(node.moduleSpecifier.text) || plugins.has(node.moduleSpecifier.text.split("/").slice(0, 2).join("/")))
    ? [node.moduleSpecifier.text] : []);
  assert.deepEqual(relayed, [], "take these from the plugin's own entry");
});

test("RAC-710 no name of a plugin package's entry leaves the workbench entry as the same value", async () => {
  const dependencies = Object.keys((JSON.parse(read("apps/workbench/package.json")) as { dependencies: Record<string, string> }).dependencies).filter(name => PLUGIN_PACKAGE.test(name));
  assert.ok(plugins.size > 10, "read every plugin from the workspace, even when the shell has no dependencies on them");
  assert.deepEqual(dependencies.filter(name => plugins.has(name)), [], "only platform dependencies belong in the shell");
  const given = new Map<string, unknown>([...Object.entries(workbench), ...Object.entries(workbenchTesting)]);
  const relayed: string[] = [];
  for (const name of new Set([...plugins, ...dependencies])) {
    const plugin = await import(name) as Record<string, unknown>;
    for (const [key, value] of Object.entries(plugin)) if (given.has(key) && Object.is(given.get(key), value)) relayed.push(`${key} (from ${name})`);
  }
  assert.deepEqual(relayed, []);
});

test("RAC-711 the workbench entry and ./testing have no `export *`, `export type *` or `export * as`", () => {
  const unnamed = [
    ...exportDeclarations.filter(node => node.moduleSpecifier && (!node.exportClause || ts.isNamespaceExport(node.exportClause))).map(node => node.getText(entry).slice(0, 60)),
    ...testingExportDeclarations.filter(node => node.moduleSpecifier && (!node.exportClause || ts.isNamespaceExport(node.exportClause))).map(node => node.getText(testingEntry).slice(0, 60)),
  ];
  assert.deepEqual(unnamed, []);
});

test("RAC-711 the names ui-composition and i18n give out are listed in the entry, one by one", () => {
  const named = (declarations: readonly ts.ExportDeclaration[], module: string) => declarations.flatMap(node => node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === module
    && node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements.map(element => element.name.text) : []).sort();
  assert.deepEqual(named(exportDeclarations, "./ui-composition.js"), [...UI_COMPOSITION_PROD_NAMES].sort());
  assert.deepEqual(named(testingExportDeclarations, "./ui-composition.js"), [...UI_COMPOSITION_TESTING_NAMES].sort());
  assert.deepEqual(named(exportDeclarations, "./i18n.js"), [...LOCALE_NAMES].sort());
  assert.deepEqual(named(exportDeclarations, "./plugin-text.js"), ["installCatalogTextScope"]);
  for (const [name, users] of Object.entries(TEXT_USERS)) {
    assert.ok(name in uiHost, `${name} belongs to the UI Host`);
    assert.equal(name in workbench, false, `${name} is read from its owner`);
    for (const file of users) assert.match(read(file), new RegExp(`import [^\n]*\\b${name}\\b[^\n]* from "@molis-ai/molis-work-ui-host"`, "u"), `${file} uses ${name}`);
  }
  for (const name of ["EN", "registerPluginMessages", "unregisterPluginMessages", "inWordsOf", "withPluginWords"]) assert.equal(name in workbench, false, name);
  for (const name of [...UI_COMPOSITION_PROD_NAMES, "createWorkbenchLocale", "LOCALE_COOKIE", "WEB_LOCALES", "LOCALE_SWITCH_STYLES", "installCatalogTextScope"]) {
    assert.ok(name in workbench, `${name} is given out`);
  }
  for (const name of UI_COMPOSITION_TESTING_NAMES) {
    assert.equal(name in workbench, false, `${name} belongs in ./testing`);
    assert.ok(name in workbenchTesting, `${name} is given out from ./testing`);
  }
});

/** Names the entry gives out with no importer outside the workbench, each with why it stays. */
const KEPT_WITHOUT_IMPORTER: Readonly<Record<string, string>> = {
  ...Object.fromEntries(["ChooserArrival", "MolisWorkOnboardingRenderOptions",
    "ProjectSettingsFoldId", "SideViewDocumentInput"].map(name => [name, "types the Host's declarations name without importing (TS2742 without)"])),
};

/** Test-only exports deferred from ./testing to avoid test-file collisions with active open PRs (#4135, #4163, #4177). */
const DEFERRED_TO_TESTING: Readonly<Record<string, string>> = {
  createWorkbenchUiHost: "tests/goals-tree-ui.test.ts (#4163)",
  HOST_FRAMED_SURFACES: "tests/pr34-shelf.test.ts (#4163)",
  leakedMarkup: "tests/agent-review-surface.test.ts (#4135, #4163, #4177)",
  reviewPhase: "tests/agent-review-surface.test.ts (#4135, #4163, #4177)",
  AgentReviewPrimitives: "tests/fixtures/agent-review-row.ts (#4163)",
  AgentReviewRow: "tests/agent-review-deck.e2e.test.ts (#4135), tests/agent-review-surface.test.ts (#4135, #4163, #4177)",
  formatContext: "tests/model-prompt-cache.test.ts (#4163)",
  renderModelSettingsDocument: "tests/model-prompt-cache.test.ts, tests/model-settings-plan-a.test.ts (#4163)",
  ModelSettingsModel: "tests/model-settings-plan-a.test.ts (#4163)",
  ModelSettingsPrimitives: "tests/model-prompt-cache.test.ts, tests/model-settings-plan-a.test.ts (#4163)",
  pluginWorkbenchPacks: "tests/goals-tree-ui.test.ts (#4163)",
  PERMISSION_WORDS: "tests/plugin-trust-view.test.ts (#4163, #4177)",
  permissionTarget: "tests/plugin-trust-view.test.ts (#4163, #4177)",
  permissionWords: "tests/plugin-trust-view.test.ts (#4163, #4177)",
  renderPluginRail: "tests/goals-tree-ui.test.ts (#4163)",
};

test("RAC-1115 every name the workbench entry gives out has a production importer (or listed reason), ./testing has test importers, and no production code imports ./testing (BL-635)", () => {
  const PACKAGE = "@molis-ai/molis-work-app-workbench", TESTING = `${PACKAGE}/testing`;
  const ENTRY_PATH = /apps\/workbench\/(src|dist)\/index(\.js|\.ts)?$/u;
  const TESTING_PATH = /apps\/workbench\/(src|dist)\/testing(\.js|\.ts)?$/u;
  const isEntry = (specifier: string) => specifier === PACKAGE || ENTRY_PATH.test(specifier);
  const isTesting = (specifier: string) => specifier === TESTING || TESTING_PATH.test(specifier);
  const isTestFile = (file: string) => file.startsWith("tests/") || file.startsWith("scripts/") || file.includes("/tests/") || /\.test\.[cm]?[jt]sx?$/u.test(file);

  const collectExports = (declarations: readonly ts.ExportDeclaration[]) => {
    const set = new Set<string>();
    for (const node of declarations) if (node.exportClause && ts.isNamedExports(node.exportClause)) for (const element of node.exportClause.elements) set.add(element.name.text);
    return set;
  };
  const given = collectExports(exportDeclarations);
  const givenTesting = collectExports(testingExportDeclarations);
  assert.deepEqual([...given].filter(name => givenTesting.has(name)).sort(), [], "a name belongs in either index.ts or testing.ts, not both");

  const files = execFileSync("git", ["ls-files", "*.ts", "*.mts", "*.mjs", "*.js"], { cwd: fileURLToPath(root), encoding: "utf8" }).trim().split("\n")
    .filter(file => !file.includes("/dist/") && !file.includes("/dist-board/") && file !== "tests/workbench-entry-exports.test.ts");
  const usedInProd = new Set<string>();
  const usedInTesting = new Set<string>();
  const prodTestingImports: string[] = [];

  for (const file of files) {
    if (!existsSync(fileURLToPath(new URL(file, root)))) continue;
    const text = read(file);
    const inWorkbench = file.startsWith("apps/workbench/");
    if (!text.includes(PACKAGE) && !/apps\/workbench\/(src|dist)\/(index|testing)/u.test(text) && !(inWorkbench && /(?:^|\/)testing(?:\.[jt]s)?["']/u.test(text))) continue;
    let wholeEntry = false, wholeTesting = false;
    const isProd = !isTestFile(file);
    const record = (target: "entry" | "testing", name: string) => {
      if (target === "entry" && !inWorkbench && isProd) usedInProd.add(name);
      if (target === "testing" && !inWorkbench) usedInTesting.add(name);
    };
    const checkSpecifier = (specifier: string) => {
      if (isTesting(specifier) || (inWorkbench && specifier.startsWith(".") && /(?:^|\/)testing(?:\.[jt]s)?$/u.test(specifier))) {
        if (isProd) prodTestingImports.push(`${file} -> ${specifier}`);
        return "testing" as const;
      }
      if (isEntry(specifier)) return "entry" as const;
      return null;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : null;
        const kind = specifier ? checkSpecifier(specifier) : null;
        if (kind) {
          const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
          if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) for (const element of bindings.elements) record(kind, (element.propertyName ?? element.name).text);
          else if (kind === "entry") wholeEntry = true; else wholeTesting = true;
        }
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const kind = checkSpecifier(node.arguments[0].text);
        if (kind === "entry") wholeEntry = true; else if (kind === "testing") wholeTesting = true;
      }
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        const kind = checkSpecifier(node.argument.literal.text);
        if (kind) {
          if (node.qualifier) record(kind, node.qualifier.getText().split(".")[0]!);
          else if (kind === "entry") wholeEntry = true; else wholeTesting = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
    // Also detect inline dynamic imports inside test fixtures (e.g. child-process script strings).
    if (!isProd && text.includes(TESTING)) {
      for (const name of givenTesting) if (new RegExp(`\\b${name}\\b`, "u").test(text)) usedInTesting.add(name);
    }
    if (wholeEntry) for (const name of given) if (new RegExp(`\\b${name}\\b`, "u").test(text)) record("entry", name);
    if (wholeTesting) for (const name of givenTesting) if (new RegExp(`\\b${name}\\b`, "u").test(text)) record("testing", name);
  }
  assert.deepEqual(prodTestingImports, [], "production code must never import @molis-ai/molis-work-app-workbench/testing");
  assert.deepEqual([...given].filter(name => !usedInProd.has(name) && !(name in KEPT_WITHOUT_IMPORTER) && !(name in DEFERRED_TO_TESTING)).sort(), [], "move test-only exports to testing.ts or drop dead exports");
  assert.deepEqual([...givenTesting].filter(name => !usedInTesting.has(name)).sort(), [], "drop unused exports from testing.ts");
  assert.deepEqual(Object.keys(KEPT_WITHOUT_IMPORTER).filter(name => !given.has(name) || usedInProd.has(name)).sort(), [], "an entry here that left the entry or found a production importer comes off the list");
  assert.deepEqual(Object.keys(DEFERRED_TO_TESTING).filter(name => !given.has(name) || usedInProd.has(name)).sort(), [], "a deferred entry that left index.ts or gained a production importer comes off the list");
});

// RAC-2684: Schedule already mounts through its declared stage; the old factory has no caller.
test("RAC-2684 ui-composition has no Goals adapter or dead Schedule factory", () => {
  const composition = read("apps/workbench/src/ui-composition.ts");
  assert.doesNotMatch(composition, /@molis-ai\/molis-work-plugin-goals/u);
  assert.doesNotMatch(composition, /@molis-ai\/molis-work-plugin-schedule|renderScheduleContribution/u);
  assert.equal("createWorkbenchShellPageRenderer" in workbench, false, "the private shell factory stays internal to the workbench");
});
