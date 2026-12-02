import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// PG-094 S4 (PG094-06): the Host reads Goals' facts through Goals' actions, not through the objects Goals composes (its module, its
// query service, its governance, its snapshot reader) or readers of its tables. S12 emptied the lists of what still held them: Goals
// composes its own application inside its plugin. What is checked is what a file imports, however it is written (a static or dynamic
// import, a re-export, `require`, a type import, or a path into the plugin's folder), never a word: a comment or a string that says
// "coordinator" holds nothing.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOALS = "@molis-ai/molis-work-plugin-goals", GOALS_FOLDER = "plugins/native/goals";
/** The one entry the Host imports, from its generated plugin registries (PEQ-03): the registration, which composes nothing. */
const REGISTRATION = `${GOALS}/registration`;

function sourceFiles(directory: string): string[] {
  return execFileSync("git", ["ls-files", directory], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(path => /\.(ts|mts|mjs|js)$/.test(path));
}

/** Whether a module named `name` (from a file at `path`) is Goals' package or a path into its folder. */
function isGoals(path: string, name: string): boolean {
  if (name === GOALS || name.startsWith(`${GOALS}/`)) return true;
  const target = name.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), name)) : name;
  return target === GOALS_FOLDER || target.startsWith(`${GOALS_FOLDER}/`) || target.endsWith(`/${GOALS_FOLDER}`) || target.includes(`/${GOALS_FOLDER}/`);
}

/**
 * The modules a file at `path` imports that are Goals' package, its registration aside. A module named by a template or a `+` sum
 * (`import(\`${GOALS}/${part}\`)`) counts by the text it starts with, since it may be any entry of Goals. Comments and the contents of
 * strings are not code, so no word in them is read as an import.
 */
function goalsImports(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS), found: string[] = [];
  const leading = (node: ts.Node): string | null => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return leading(node.left);
    if (ts.isParenthesizedExpression(node)) return leading(node.expression);
    return null;
  };
  const note = (node: ts.Node | undefined) => {
    if (!node) return;
    const name = leading(node), whole = ts.isStringLiteralLike(node);
    if (name === null || (whole && name === REGISTRATION)) return;
    // A computed name is Goals' when it starts inside Goals, or is still a start of Goals' package name (`@molis-ai/molis-work-plugin-`).
    if (isGoals(path, name) || (!whole && name.startsWith("@molis-ai/") && GOALS.startsWith(name))) found.push(name);
  };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) note(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) note(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) note(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) note(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every file of `files` that imports something of Goals but its registration, with what: the Host's holders of Goals' objects. */
function holders(files: string[]): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const path of files) {
    const reached = goalsImports(path, readFileSync(join(ROOT, path), "utf8"));
    if (reached.length) found[path] = reached;
  }
  return found;
}

test("PG094-06 RAC-250 the web layer never holds Goals' coordinator: no web file imports Goals, and the Goals page reads through actions", () => {
  assert.deepEqual(holders(sourceFiles("apps/local-host/src").filter(path => /\/src\/web-[^/]*\.ts$/.test(path))), {});
});

test("PG094-06 RAC-251 RAC-252 / PG-094 S12 no Host object holds a Goals coordinator or reads its tables: nothing under apps imports Goals but its registration, and the class is gone", () => {
  assert.deepEqual(holders(sourceFiles("apps")), {}, "read Goals through its actions; the Host composes none of its objects");
  assert.equal(existsSync(join(ROOT, "apps/local-host/src/goal-project-application.ts")), false, "the coordinator file stays deleted");
});

test("PG094-06 every way of importing Goals counts and a word does not", () => {
  const file = "apps/local-host/src/example.ts";
  const reaches = {
    static: `import { GoalsModule } from "${GOALS}/module";`,
    type: `import type { GoalsQueryService } from "${GOALS}/module";`,
    root: `import { readMolisWorkSnapshot } from "${GOALS}";`,
    sideEffect: `import "${GOALS}/page";`,
    dynamic: `const { GovernanceCollaborationModule } = await import("${GOALS}/governance");`,
    template: "const entry = await import(`" + GOALS + "/${part}`);",
    templatePrefix: "const entry = await import(`@molis-ai/molis-work-plugin-${name}`);",
    sum: `const entry = await import("${GOALS}/" + part);`,
    reExport: `export { createGoalReadServices } from "${GOALS}/module";`,
    reExportAll: `export * from "${GOALS}/contract";`,
    reExportNamespace: `export * as goals from "${GOALS}/module";`,
    require: `const goals = require("${GOALS}/page");`,
    importRequire: `import goals = require("${GOALS}/module");`,
    typeNode: `let query: import("${GOALS}/module").GoalsQueryService;`,
    folder: `import { GoalsModule } from "../../../${GOALS_FOLDER}/src/module/index.js";`,
    folderBuilt: `import { GoalsModule } from "../../../${GOALS_FOLDER}/dist/module/index.js";`,
    folderAbsolute: `import { GoalsModule } from "/work/repo/${GOALS_FOLDER}";`,
  };
  for (const [way, source] of Object.entries(reaches)) assert.equal(goalsImports(file, source).length, 1, `${way} reaches Goals: ${source}`);
  const words = {
    comment: `// The coordinator of Goals (GoalProjectApplication) is gone; import { GoalsModule } from "${GOALS}/module" is not written here.`,
    block: `/* coordinator: import("${GOALS}") */ export const coordinator = 1;`,
    string: `const message = "the coordinator reads goalsQuery via import('${GOALS}/module') and createGoalReadServices";`,
    template: "const message = `import(\"" + GOALS + "/module\") is not called`;",
    registration: `import { registration } from "${REGISTRATION}";`,
    neighbour: `import { registration } from "${GOALS}-board/registration"; import "../../../${GOALS_FOLDER}-board/src/x.js";`,
    otherDynamic: "const entry = await import(`./pages/${part}.js`);",
  };
  for (const [way, source] of Object.entries(words)) assert.deepEqual(goalsImports(file, source), [], `${way} holds nothing of Goals: ${source}`);
});
