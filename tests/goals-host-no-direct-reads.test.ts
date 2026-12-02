import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// PG-094 S4 (PG094-06): the Host reads Goals' facts through Goals' actions, not through the objects Goals composes (its coordinator,
// its query service, its governance, its snapshot reader) or readers of its tables. S12 emptied the lists of what still held them:
// Goals composes its own application inside its plugin. Two halves of one syntax tree are checked, never a word: what a file imports
// (a static or dynamic import, a re-export, `require`, a type import, or a path into the plugin's folder), and whether its code names
// one of those objects (an identifier, a property, a destructured name, a type member, or a string that is exactly the name, as in
// `runtime["coordinator"]`), which catches an object reached without an import, through what the registration hands back. A comment, or
// a string that only contains the word, holds nothing.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOALS = "@molis-ai/molis-work-plugin-goals", GOALS_FOLDER = "plugins/native/goals";
/** The one entry the Host imports, from its generated plugin registries (PEQ-03): the registration, which composes nothing. */
const REGISTRATION = `${GOALS}/registration`;
/** The objects Goals composes and the readers of its tables, by name: none of them is the Host's to hold. */
const GOALS_OBJECTS = new Set(["coordinator", "GoalProjectApplication", "goalsQuery", "createGoalReadServices", "readMolisWorkSnapshot"]);

function sourceFiles(directory: string): string[] {
  return execFileSync("git", ["ls-files", directory], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(path => /\.(?:[cm]?ts|tsx|[cm]?js)$/.test(path));
}

/** Whether a module named `name` (from a file at `path`) is Goals' package or a path into its folder. */
function isGoals(path: string, name: string): boolean {
  if (name === GOALS || name.startsWith(`${GOALS}/`)) return true;
  const target = name.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), name)) : name;
  return target === GOALS_FOLDER || target.startsWith(`${GOALS_FOLDER}/`) || target.endsWith(`/${GOALS_FOLDER}`) || target.includes(`/${GOALS_FOLDER}/`);
}

/**
 * What a file at `path` reaches of Goals: the modules it imports that are Goals' package (its registration aside), and the names of
 * Goals' objects its code uses. A module named by a template or a `+` sum (`import(\`${GOALS}/${part}\`)`) counts by the literal text it
 * starts with, since it may be any entry of Goals; one that does not start with literal text (`import(\`${goals}/module\`)`) cannot be
 * judged here, and the names half catches what it would hand over. Comments and the contents of strings are not code.
 */
function goalsReaches(path: string, source: string): { imports: string[]; names: string[] } {
  const kind = /\.tsx$/.test(path) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind), imports: string[] = [], names: string[] = [];
  const leading = (node: ts.Node): string | null => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return leading(node.left);
    if (ts.isParenthesizedExpression(node)) return leading(node.expression);
    return null;
  };
  const module = (node: ts.Node | undefined) => {
    if (!node) return;
    const name = leading(node), whole = ts.isStringLiteralLike(node);
    if (name === null || (whole && name === REGISTRATION)) return;
    // A computed name is Goals' when it starts inside Goals, or is still a start of Goals' package name (`@molis-ai/molis-work-plugin-`).
    if (isGoals(path, name) || (!whole && name.startsWith("@molis-ai/") && GOALS.startsWith(name))) imports.push(name);
  };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) module(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) module(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) module(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) module(node.arguments[0]);
    // An identifier covers a variable, a call, a property read or written, a shorthand or destructured name and a type member; a string
    // or a private name equal to the name covers an element access, an indexed access type and a quoted key.
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && GOALS_OBJECTS.has(node.text)) names.push(node.text);
    else if (ts.isPrivateIdentifier(node) && GOALS_OBJECTS.has(node.text.slice(1))) names.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { imports, names };
}

/**
 * Every file of `files` that reaches something of Goals but its registration, with what: the Host's holders of Goals' objects. Names are
 * read in source files (`/src/`) only: the apps' own tests may build a Goals application from the shared test fixture
 * (`tests/fixtures/goal-application.ts`, as `apps/sync-worker/test.mjs` does), which the Host does not hold.
 */
function holders(files: string[]): Record<string, { imports: string[]; names: string[] }> {
  const found: Record<string, { imports: string[]; names: string[] }> = {};
  for (const path of files) {
    const reached = goalsReaches(path, readFileSync(join(ROOT, path), "utf8"));
    if (!/\/src\//.test(path)) reached.names = [];
    if (reached.imports.length || reached.names.length) found[path] = reached;
  }
  return found;
}

test("PG094-06 RAC-250 the web layer never holds Goals' coordinator: no web file imports Goals or names its objects, and the Goals page reads through actions", () => {
  assert.deepEqual(holders(sourceFiles("apps/local-host/src").filter(path => /\/src\/web-[^/]*\.ts$/.test(path))), {});
});

test("PG094-06 RAC-251 RAC-252 / PG-094 S12 no Host object holds a Goals coordinator or reads its tables: nothing under apps imports Goals but its registration, no source names its objects, and the class is gone", () => {
  assert.deepEqual(holders(sourceFiles("apps")), {}, "read Goals through its actions; the Host composes none of its objects");
  assert.equal(existsSync(join(ROOT, "apps/local-host/src/goal-project-application.ts")), false, "the coordinator file stays deleted");
});

test("PG094-06 every way of reaching Goals counts and a word does not", () => {
  const file = "apps/local-host/src/example.ts";
  const imports = {
    static: `import { GoalsModule } from "${GOALS}/module";`,
    type: `import type { GoalsModule } from "${GOALS}/module";`,
    root: `import { GoalsModule } from "${GOALS}";`,
    sideEffect: `import "${GOALS}/page";`,
    dynamic: `const { GovernanceCollaborationModule } = await import("${GOALS}/governance");`,
    template: "const entry = await import(`" + GOALS + "/${part}`);",
    templatePrefix: "const entry = await import(`@molis-ai/molis-work-plugin-${name}`);",
    sum: `const entry = await import("${GOALS}/" + part);`,
    reExport: `export { GoalsModule } from "${GOALS}/module";`,
    reExportAll: `export * from "${GOALS}/contract";`,
    reExportNamespace: `export * as goals from "${GOALS}/module";`,
    require: `const goals = require("${GOALS}/page");`,
    importRequire: `import goals = require("${GOALS}/module");`,
    typeNode: `let query: import("${GOALS}/module").GoalsModule;`,
    folder: `import { GoalsModule } from "../../../${GOALS_FOLDER}/src/module/index.js";`,
    folderBuilt: `import { GoalsModule } from "../../../${GOALS_FOLDER}/dist/module/index.js";`,
    folderAbsolute: `import { GoalsModule } from "/work/repo/${GOALS_FOLDER}";`,
  };
  for (const [way, source] of Object.entries(imports)) assert.equal(goalsReaches(file, source).imports.length, 1, `${way} imports Goals: ${source}`);
  // Without an import: what the registration's runtime hands back, read by property, element, indexed type, destructuring or a member.
  const names = {
    property: "const query = runtime.coordinator.read(id);",
    element: `const held = runtime["coordinator"];`,
    indexedType: `type Held = MolisWorkProjectRuntime["coordinator"];`,
    destructured: "const { goalsQuery } = platform;",
    renamed: "const { goalsQuery: query } = platform;",
    member: "interface Context { readonly coordinator: unknown }",
    quotedKey: `const context = { "goalsQuery": query };`,
    shorthand: "const context = { goalsQuery };",
    call: "const services = createGoalReadServices(database);",
    reader: "const snapshot = await readMolisWorkSnapshot(home);",
    construct: "const app = new GoalProjectApplication(options);",
    privateField: "class Holder { #coordinator = null; }",
    template: "const held = runtime[`coordinator`];",
  };
  for (const [way, source] of Object.entries(names)) assert.ok(goalsReaches(file, source).names.length >= 1, `${way} names a Goals object: ${source}`);
  const words = {
    comment: `// The coordinator of Goals (GoalProjectApplication) is gone; import { GoalsModule } from "${GOALS}/module" is not written here.`,
    block: `/* coordinator: import("${GOALS}") */ export const held = 1;`,
    jsDoc: "/** Reads goalsQuery no more: the coordinator is gone. */ export function read() {}",
    string: `const message = "the coordinator reads goalsQuery via import('${GOALS}/module') and createGoalReadServices";`,
    template: "const message = `import(\"" + GOALS + "/module\") is not called by the coordinator`;",
    longer: "const coordinatorCount = 0, goalsQueryText = \"\"; const key = \"coordinator.label\";",
    registration: `import { registration } from "${REGISTRATION}";`,
    neighbour: `import { registration } from "${GOALS}-board/registration"; import "../../../${GOALS_FOLDER}-board/src/x.js";`,
    otherDynamic: "const entry = await import(`./pages/${part}.js`);",
  };
  for (const [way, source] of Object.entries(words)) assert.deepEqual(goalsReaches(file, source), { imports: [], names: [] }, `${way} holds nothing of Goals: ${source}`);
});
