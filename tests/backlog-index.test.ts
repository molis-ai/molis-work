import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("backlog totals follow the same filter as the rows and JSON", t => {
  const root = mkdtempSync(join(tmpdir(), "backlog-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backlog = join(root, "specs/backlog");
  mkdirSync(backlog, { recursive: true });
  mkdirSync(join(root, "scripts"));
  const cli = join(root, "scripts/backlog-index.mjs");
  copyFileSync(new URL("../scripts/backlog-index.mjs", import.meta.url), cli);
  const add = (id: string, group: string, priority: string) => writeFileSync(join(backlog, id + ".md"),
    `分组：${group}\n| ${id} | Task | Source | 已知缺口 | Reason | Dependency | ${priority} | Editor |\n`);
  add("BL-a", "Alpha", "高");
  add("BL-b", "Beta", "中");
  add("BL-c", "Beta", "高");
  const read = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  const selected = ["--group", "Be", "--priority", "高"];
  const rows = JSON.parse(read(...selected, "--json")) as { id: string }[];
  assert.deepEqual(rows.map(row => row.id), ["BL-c"]);
  const counts = (args: string[]) => Array.from(read(...args, "--quiet").matchAll(/=(\d+)/g), match => Number(match[1]));
  assert.equal(counts([]).reduce((a, b) => a + b, 0), 9);
  assert.deepEqual(counts(selected), [1, 1, 1]);
  assert.deepEqual(counts(["--owner", "absent"]), []);
});
