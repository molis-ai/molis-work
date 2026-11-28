import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkPluginBuiltinImports } from "../scripts/gates/plugin-builtin-imports.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = (file, source) => checkPluginBuiltinImports(repositoryRoot, { files: [{ file, source }] });

test("109-2 the real tree passes: Git, Coding and Diff import no child_process, Git imports no fs or module", () => {
  assert.deepEqual(checkPluginBuiltinImports(repositoryRoot), []);
});

test("109-2 a: a static import, a dynamic import and a require of child_process each fail in Git, Coding and Diff", () => {
  for (const directory of ["plugins/native/git", "plugins/native/coding", "plugins/native/diff"]) {
    for (const source of [
      'import { execFile } from "node:child_process";',
      'import * as processes from "child_process";',
      'export { spawn } from "node:child_process";',
      'const { spawn } = await import("node:child_process");',
      'const processes = await import(`child_process`);',
      'const { spawn } = require("child_process");',
      'const { spawn } = process.getBuiltinModule("node:child_process");',
    ]) {
      const errors = check(`${directory}/src/a.ts`, source);
      assert.equal(errors.length, 1, `${directory}: ${source}`);
      assert.match(errors[0], /child_process \(109-2 a: start processes only through the platform's restricted execution service\)/u);
    }
  }
});

test("109-2 b: a static import, a dynamic import and a require of fs, fs/promises or module each fail in Git, with no exception", () => {
  for (const source of [
    'import { readFileSync } from "node:fs";',
    'import fs from "fs";',
    'import { writeFile } from "node:fs/promises";',
    'import type { Stats } from "fs";',
    'import { createRequire } from "node:module";',
    'export * from "fs/promises";',
    'const { readFileSync } = await import("node:fs");',
    'const files = await import("fs/promises");',
    'const { createRequire } = await import("module");',
    'const fs = require("node:fs");',
    'const files = require("fs/promises");',
    'const fs = process.getBuiltinModule("fs");',
  ]) {
    // The client that reads its own bundle is refused like any other file: Git imports its page script as a module.
    for (const file of ["plugins/native/git/src/client.ts", "plugins/native/git/src/actions.ts", "plugins/native/git/tooling/build.mjs"]) {
      const errors = check(file, source);
      assert.equal(errors.length, 1, `${file}: ${source}`);
      assert.match(errors[0], /plugins\/native\/git may not import .*\(109-2 b:/u);
    }
  }
});

test("109-2 a computed import or require in these plugins fails, since the ban could not read it", () => {
  for (const source of ["const m = await import(`node:${name}`);", "const m = require(`${name}`);"]) {
    assert.match(check("plugins/native/diff/src/a.ts", source)[0] ?? "", /may not load a computed module/u, source);
  }
});

test("109-2 the rules stay where they were set: fs only in Git, child_process only in the three, and prose is not an import", () => {
  assert.deepEqual(check("plugins/native/coding/src/a.ts", 'import { readFileSync } from "node:fs";'), [], "Coding's fs is not rule b");
  assert.deepEqual(check("plugins/native/diff/src/a.ts", 'const fs = require("fs");'), [], "Diff's fs is not rule b");
  assert.deepEqual(check("plugins/native/files/src/a.ts", 'import { spawn } from "node:child_process";'), [], "other plugins are not in rule a");
  assert.deepEqual(check("plugins/native/gitlab/src/a.ts", 'import fs from "node:fs";'), [], "a directory that only starts with git is not Git");
  for (const source of ['// import { spawn } from "node:child_process";', 'const note = "require(\\"node:fs\\")";', 'import { path } from "node:path";']) {
    assert.deepEqual(check("plugins/native/git/src/a.ts", source), [], source);
  }
});

test("109-2 the walk reaches every code file of the three packages and skips dist and dependencies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "plugin-builtin-imports-"));
  const put = (file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  try {
    const reached = ["plugins/native/git/src/a.ts", "plugins/native/git/src/browser/b.ts", "plugins/native/git/tooling/c.mjs", "plugins/native/coding/scripts/d.mjs", "plugins/native/diff/src/e.cjs"];
    for (const file of reached) put(file, 'import { spawn } from "node:child_process";\n');
    for (const file of ["plugins/native/git/dist/a.js", "plugins/native/coding/node_modules/x/a.js", "plugins/native/git/README.md", "plugins/native/files/src/a.ts"]) {
      put(file, 'import { spawn } from "node:child_process";\n');
    }
    assert.deepEqual(checkPluginBuiltinImports(root).map((error) => error.split(":")[0]).sort(), [...reached].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
