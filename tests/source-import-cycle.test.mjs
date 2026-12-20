// 62-4B-2b: the files of apps/local-host may not import each other in a circle.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { sourceImportCycleProblems } from "../scripts/gates/source-import-cycle.mjs";

function problems(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "molis-import-cycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, "src", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return sourceImportCycleProblems(root, "src");
}

test("a circle of files is refused, named by its shortest way round, with the files it holds together", t => {
  const found = problems(t, {
    "a.ts": 'import { b } from "./b.js"; import "./leaf.js"; export const a = b;',
    "b.ts": 'import { c } from "./deep/c.js"; export const b = c;',
    "deep/c.ts": 'export { a as c } from "../a.js"; import { d } from "./d.js"; export const e = d;',
    "deep/d.ts": 'import "./c.js"; export const d = 1;',
    "leaf.ts": "export const leaf = 1;",
    "entry.ts": 'import "./a.js";',
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /^\[source-import-cycle\] src\/deep\/(c\.ts -> src\/deep\/d\.ts -> src\/deep\/c|d\.ts -> src\/deep\/c\.ts -> src\/deep\/d)\.ts \(4 files of src /u);
});

test("a folder that moved away is reported, not passed over", t => {
  const root = mkdtempSync(path.join(tmpdir(), "molis-import-cycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(sourceImportCycleProblems(root, "src")[0], /src is not there/u);
});

test("a file that loads itself is a circle", t => {
  assert.match(problems(t, { "a.ts": 'export * from "./a.js";' })[0], /src\/a\.ts -> src\/a\.ts \(1 files/u);
});

test("what is gone from the JavaScript, or runs later, closes no circle", t => {
  const back = {
    type: 'import type { A } from "./a.js"; export type B = A;',
    "type names": 'import { type A, type C } from "./a.js"; export type B = A | C;',
    "type re-export": 'export type { A } from "./a.js";',
    "type names re-exported": 'export { type A } from "./a.js";',
    "import()": 'export const later = () => import("./a.js");',
  };
  for (const [name, text] of Object.entries(back)) {
    assert.deepEqual(problems(t, { "a.ts": 'import "./b.js"; export type A = 1; export type C = 2;', "b.ts": text }), [], name);
  }
  assert.equal(problems(t, { "a.ts": 'import "./b.js"; export type A = 1; export const x = 1;', "b.ts": 'import { type A, x } from "./a.js"; export type B = A; export const y = x;' }).length, 1, "one value among the types counts");
});
