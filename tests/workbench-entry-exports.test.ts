// W5-08 (PG-064): the workbench's public entry gives out what the workbench itself makes. It does not hand a plugin's code on to
// the Host (the Host and the tests take it from the plugin's own entry), and it has no `export *`, so a helper added to a module
// does not become public by itself. What stays for another line is named in slices/w5-08-workbench-exports.md §3.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import * as workbench from "@molis-ai/molis-work-app-workbench";
import * as uiHost from "@molis-ai/molis-work-ui-host";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

const PLUGIN_PACKAGE = /^@molis-ai\/molis-work-plugin-/u;
const plugins = new Set<string>(WORKSPACE_PACKAGES.filter(pkg => pkg.kind === "plugin").map(pkg => pkg.name));
const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const entry = ts.createSourceFile("index.ts", read("apps/workbench/src/index.ts"), ts.ScriptTarget.Latest, true);
const exportDeclarations = entry.statements.filter(ts.isExportDeclaration);

/** What `./ui-composition.js` gives out: the names that have a user outside it, each named here. */
const UI_COMPOSITION_NAMES = [
  "artifactWorkbench", "createWorkbenchUiHost", "renderPlatformSettingsContribution",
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

test("RAC-710 the workbench entry has no export from a plugin package", () => {
  const relayed = exportDeclarations.flatMap(node => node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
    && (PLUGIN_PACKAGE.test(node.moduleSpecifier.text) || plugins.has(node.moduleSpecifier.text.split("/").slice(0, 2).join("/")))
    ? [node.moduleSpecifier.text] : []);
  assert.deepEqual(relayed, [], "take these from the plugin's own entry");
});

test("RAC-710 no name of a plugin package's entry leaves the workbench entry as the same value", async () => {
  const dependencies = Object.keys((JSON.parse(read("apps/workbench/package.json")) as { dependencies: Record<string, string> }).dependencies).filter(name => PLUGIN_PACKAGE.test(name));
  assert.ok(plugins.size > 10, "read every plugin from the workspace, even when the shell has no dependencies on them");
  assert.deepEqual(dependencies.filter(name => plugins.has(name)), [], "only platform dependencies belong in the shell");
  const given = new Map(Object.entries(workbench));
  const relayed: string[] = [];
  for (const name of new Set([...plugins, ...dependencies])) {
    const plugin = await import(name) as Record<string, unknown>;
    for (const [key, value] of Object.entries(plugin)) if (given.has(key) && Object.is(given.get(key), value)) relayed.push(`${key} (from ${name})`);
  }
  assert.deepEqual(relayed, []);
});

test("RAC-711 the workbench entry has no `export *`, `export type *` or `export * as`", () => {
  const unnamed = exportDeclarations.filter(node => node.moduleSpecifier && (!node.exportClause || ts.isNamespaceExport(node.exportClause)));
  assert.deepEqual(unnamed.map(node => node.getText(entry).slice(0, 60)), []);
});

test("RAC-711 the names ui-composition and i18n give out are listed in the entry, one by one", () => {
  const named = (module: string) => exportDeclarations.flatMap(node => node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === module
    && node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements.map(element => element.name.text) : []).sort();
  assert.deepEqual(named("./ui-composition.js"), [...UI_COMPOSITION_NAMES].sort());
  assert.deepEqual(named("./i18n.js"), [...LOCALE_NAMES].sort());
  assert.deepEqual(named("./plugin-text.js"), ["installCatalogTextScope"]);
  for (const [name, users] of Object.entries(TEXT_USERS)) {
    assert.ok(name in uiHost, `${name} belongs to the UI Host`);
    assert.equal(name in workbench, false, `${name} is read from its owner`);
    for (const file of users) assert.match(read(file), new RegExp(`import [^\n]*\\b${name}\\b[^\n]* from "@molis-ai/molis-work-ui-host"`, "u"), `${file} uses ${name}`);
  }
  for (const name of ["EN", "registerPluginMessages", "unregisterPluginMessages", "inWordsOf", "withPluginWords"]) assert.equal(name in workbench, false, name);
  for (const name of [...UI_COMPOSITION_NAMES, "createWorkbenchLocale", "LOCALE_COOKIE", "WEB_LOCALES", "LOCALE_SWITCH_STYLES", "installCatalogTextScope"]) {
    assert.ok(name in workbench, `${name} is given out`);
  }
});

/** Names the entry gives out with no importer outside the workbench, each with why it stays. */
const KEPT_WITHOUT_IMPORTER: Readonly<Record<string, string>> = {
  ...Object.fromEntries(["ChooserArrival",
    "ProjectSettingsFoldId", "SideViewDocumentInput"].map(name => [name, "types the Host's declarations name without importing (TS2742 without)"])),
};

test("RAC-1115 every name the workbench entry gives out has an importer outside the workbench, or a listed reason to stay (BL-635)", () => {
  const PACKAGE = "@molis-ai/molis-work-app-workbench", ENTRY_PATH = /apps\/workbench\/(src|dist)\/index(\.js|\.ts)?$/u;
  const isEntry = (specifier: string) => specifier === PACKAGE || ENTRY_PATH.test(specifier);
  const given = new Set<string>();
  for (const node of exportDeclarations) if (node.exportClause && ts.isNamedExports(node.exportClause)) for (const element of node.exportClause.elements) given.add(element.name.text);
  const files = execFileSync("git", ["ls-files", "*.ts", "*.mts", "*.mjs", "*.js"], { cwd: fileURLToPath(root), encoding: "utf8" }).trim().split("\n")
    .filter(file => !file.startsWith("apps/workbench/") && !file.includes("/dist/") && file !== "tests/workbench-entry-exports.test.ts");
  const used = new Set<string>();
  for (const file of files) {
    const text = read(file);
    if (!text.includes(PACKAGE) && !/apps\/workbench\/(src|dist)\/index/u.test(text)) continue;
    let whole = false;
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : null;
        if (specifier && isEntry(specifier)) {
          const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
          if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) for (const element of bindings.elements) used.add((element.propertyName ?? element.name).text);
          else whole = true;
        }
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && isEntry(node.arguments[0].text)) whole = true;
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) && isEntry(node.argument.literal.text)) {
        if (node.qualifier) used.add(node.qualifier.getText().split(".")[0]!); else whole = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
    // A namespace or dynamic import: a name written in the file counts as taken.
    if (whole) for (const name of given) if (new RegExp(`\\b${name}\\b`, "u").test(text)) used.add(name);
  }
  assert.deepEqual([...given].filter(name => !used.has(name) && !(name in KEPT_WITHOUT_IMPORTER)).sort(), [], "take these out of the entry; the workbench's own modules still have them");
  assert.deepEqual(Object.keys(KEPT_WITHOUT_IMPORTER).filter(name => !given.has(name) || used.has(name)).sort(), [], "an entry here that left the entry or found an importer comes off the list");
});

// RAC-2684: Schedule already mounts through its declared stage; the old factory has no caller.
test("RAC-2684 ui-composition has no Goals adapter or dead Schedule factory", () => {
  const composition = read("apps/workbench/src/ui-composition.ts");
  assert.doesNotMatch(composition, /@molis-ai\/molis-work-plugin-goals/u);
  assert.doesNotMatch(composition, /@molis-ai\/molis-work-plugin-schedule|renderScheduleContribution/u);
  assert.equal("createWorkbenchShellPageRenderer" in workbench, false, "the private shell factory stays internal to the workbench");
});
