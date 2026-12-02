import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { extractImportSpecifiers } from "@molis-ai/molis-work-test-kit";

// PG-094 S4 (PG094-06): the Host reads Goals' facts through Goals' actions, not through the objects Goals composes (its module, its
// query service, its governance) or readers of its tables. S12 emptied the lists of what still held them: Goals composes its own
// application inside its plugin. What is checked is what a file imports, however it is written (a static or dynamic import, a
// re-export, `require`, or a path into the plugin's folder), never a word: a comment or a string that says "coordinator" is not a holder.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOALS = "@molis-ai/molis-work-plugin-goals", GOALS_FOLDER = "plugins/native/goals";
/** The one entry the Host imports, from its generated plugin registries (PEQ-03): the registration, which composes nothing. */
const REGISTRATION = `${GOALS}/registration`;

function sourceFiles(directory: string): string[] {
  return execFileSync("git", ["ls-files", directory], { cwd: ROOT, encoding: "utf8" }).split("\n")
    .filter(path => /\.(ts|mjs|js)$/.test(path) && /\/src\//.test(path));
}

/** The specifiers in `source` (a file at `path`) that reach Goals' package other than its registration. */
function goalsImports(path: string, source: string): string[] {
  return extractImportSpecifiers(source).filter(specifier => {
    if (specifier === REGISTRATION) return false;
    if (specifier === GOALS || specifier.startsWith(`${GOALS}/`)) return true;
    const target = specifier.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), specifier)) : specifier;
    return target === GOALS_FOLDER || target.startsWith(`${GOALS_FOLDER}/`) || target.includes(`/${GOALS_FOLDER}/`);
  });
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
  assert.deepEqual(holders(sourceFiles("apps/local-host").filter(path => /\/src\/web-[^/]*\.ts$/.test(path))), {});
});

test("PG094-06 RAC-251 RAC-252 / PG-094 S12 no Host object holds a Goals coordinator or reads its tables: nothing under apps imports Goals but its registration, and the class is gone", () => {
  assert.deepEqual(holders(sourceFiles("apps")), {}, "read Goals through its actions; the Host composes none of its objects");
  assert.equal(existsSync(join(ROOT, "apps/local-host/src/goal-project-application.ts")), false, "the coordinator file stays deleted");
});

test("PG094-06 every way of importing Goals counts and a word does not: static, dynamic, re-export, require and a path into its folder", () => {
  const file = "apps/local-host/src/example.ts";
  const reaches = {
    static: `import { GoalsModule } from "${GOALS}/module";`,
    type: `import type { GoalsQueryService } from "${GOALS}/module";`,
    root: `import { createGoalsPlugin } from "${GOALS}";`,
    dynamic: `const { GovernanceCollaborationModule } = await import("${GOALS}/governance");`,
    reExport: `export { GoalsQueryService } from "${GOALS}/module";`,
    reExportAll: `export * from "${GOALS}/contract";`,
    require: `const goals = require("${GOALS}/page");`,
    folder: `import { GoalsModule } from "../../../${GOALS_FOLDER}/src/module/index.js";`,
    folderBuilt: `import { GoalsModule } from "../../../${GOALS_FOLDER}/dist/module/index.js";`,
  };
  for (const [way, source] of Object.entries(reaches)) assert.equal(goalsImports(file, source).length, 1, `${way} reaches Goals: ${source}`);
  const words = {
    comment: `// The coordinator of Goals (GoalProjectApplication) is gone; import { GoalsModule } from "${GOALS}/module" is not written here.`,
    block: `/* coordinator: import("${GOALS}") */ export const coordinator = 1;`,
    string: `const message = "the coordinator reads goalsQuery and createGoalReadServices";`,
    registration: `import { registration } from "${REGISTRATION}";`,
    neighbour: `import { registration } from "@molis-ai/molis-work-plugin-goals-board/registration"; import "../../../plugins/native/goals-board/src/x.js";`,
  };
  for (const [way, source] of Object.entries(words)) assert.deepEqual(goalsImports(file, source), [], `${way} holds nothing of Goals: ${source}`);
});
