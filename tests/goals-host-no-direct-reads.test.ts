import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// PG-094 S4 (PG094-06): the Host reads Goals' facts through Goals' actions, not through the objects Goals composes (its coordinator,
// its query service, its governance, its snapshot reader) or readers of its tables. S12 emptied the lists of what still held them:
// Goals composes its own application inside its plugin. What platform code imports of a plugin, by any spelling (a static or dynamic
// import, a re-export, `require`, a type import, a template or `+` sum, a relative or absolute path into the plugin's folder), is
// PEQ-03's (scripts/gates/platform-plugin-imports.mjs, held by tests/builtin-plugin-assembly-gate.test.ts): only the generated
// registries import a plugin, and only its registration. This file checks the other half, on the syntax tree and never a word: whether
// the code names one of Goals' objects (an identifier, a property, a destructured name, a type member, or a string that is exactly the
// name, as in `runtime["coordinator"]`), which catches an object reached without an import, through what the registration hands back.
// A comment, or a string that only contains the word, holds nothing.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOALS = "@molis-ai/molis-work-plugin-goals";
/** The objects Goals composes and the readers of its tables, by name: none of them is the Host's to hold. */
const GOALS_OBJECTS = new Set(["coordinator", "GoalProjectApplication", "goalsQuery", "createGoalReadServices", "readMolisWorkSnapshot"]);

function sourceFiles(directory: string): string[] {
  return execFileSync("git", ["ls-files", directory], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(path => /\.(?:[cm]?ts|tsx|[cm]?js)$/.test(path));
}

/** The names of Goals' objects that the code of a file at `path` uses. Comments and the contents of strings are not code. */
function goalsNames(path: string, source: string): string[] {
  const kind = /\.tsx$/.test(path) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind), names: string[] = [];
  const visit = (node: ts.Node) => {
    // An identifier covers a variable, a call, a property read or written, a shorthand or destructured name and a type member; a string
    // or a private name equal to the name covers an element access, an indexed access type and a quoted key.
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && GOALS_OBJECTS.has(node.text)) names.push(node.text);
    else if (ts.isPrivateIdentifier(node) && GOALS_OBJECTS.has(node.text.slice(1))) names.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/**
 * Every source file (`/src/`) of `files` whose code names one of Goals' objects, with the names: the Host's holders of Goals' objects. The
 * apps' own tests may build a Goals application from the shared test fixture (`tests/fixtures/goal-application.ts`, as
 * `apps/sync-worker/test.mjs` does), which the Host does not hold.
 */
function holders(files: string[]): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const path of files.filter(path => /\/src\//.test(path))) {
    const names = goalsNames(path, readFileSync(join(ROOT, path), "utf8"));
    if (names.length) found[path] = names;
  }
  return found;
}

test("PG094-06 RAC-250 the web layer never holds Goals' coordinator: no web file names its objects (its imports are PEQ-03's), and the Goals page reads through actions", () => {
  assert.deepEqual(holders(sourceFiles("apps/local-host/src").filter(path => /\/src\/web-[^/]*\.ts$/.test(path))), {});
});

test("PG094-06 RAC-251 RAC-252 / PG-094 S12 no Host object holds a Goals coordinator or reads its tables: no source under apps names its objects (its imports are PEQ-03's), and the class is gone", () => {
  assert.deepEqual(holders(sourceFiles("apps")), {}, "read Goals through its actions; the Host composes none of its objects");
  assert.equal(existsSync(join(ROOT, "apps/local-host/src/goal-project-application.ts")), false, "the coordinator file stays deleted");
});

test("PG094-06 every way of naming a Goals object counts and a word does not", () => {
  const file = "apps/local-host/src/example.ts";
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
  for (const [way, source] of Object.entries(names)) assert.ok(goalsNames(file, source).length >= 1, `${way} names a Goals object: ${source}`);
  const words = {
    comment: `// The coordinator of Goals (GoalProjectApplication) is gone; import { GoalsModule } from "${GOALS}/module" is not written here.`,
    block: `/* coordinator: import("${GOALS}") */ export const held = 1;`,
    jsDoc: "/** Reads goalsQuery no more: the coordinator is gone. */ export function read() {}",
    string: `const message = "the coordinator reads goalsQuery via import('${GOALS}/module') and createGoalReadServices";`,
    template: "const message = `import(\"" + GOALS + "/module\") is not called by the coordinator`;",
    longer: "const coordinatorCount = 0, goalsQueryText = \"\"; const key = \"coordinator.label\";",
  };
  for (const [way, source] of Object.entries(words)) assert.deepEqual(goalsNames(file, source), [], `${way} holds nothing of Goals: ${source}`);
});
