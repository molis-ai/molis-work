// What the settings' form asks to keep of a hook taken over from a file, and how a folder's files are told apart from a folder without Git (115-3).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { folderState } from "@molis-ai/molis-work-app-local-host/testing";
import { checkFromForm, formOf } from "@molis-ai/molis-work-app-workbench/testing";
import type { AgentCheckRow } from "@molis-ai/molis-work-contracts/services/agent-host";

test("a hook keeps the tools its file named only while it is about the same steps", () => {
  const row: AgentCheckRow = { check_id: "guard", display_name: "Guard", when: "before-step", steps: "command", matcher: "Bash", command: "exit 2", origin: "own", on: true }, form = formOf(row);
  assert.equal(checkFromForm({ ...form, command: "exit 1" }).matcher, "Bash");
  for (const other of [{ steps: "edit" }, { steps: "all" }, { when: "after-changes" }] as const) assert.equal(checkFromForm({ ...form, ...other }).matcher, undefined, JSON.stringify(other));
  assert.equal(checkFromForm({ ...form, steps: "command" }).matcher, "Bash", "back where it was, it is what it was");
  const after = formOf({ ...row, when: "after-changes", matcher: "Write" });
  assert.deepEqual([checkFromForm(after).matcher, checkFromForm({ ...after, when: "before-step" }).matcher], ["Write", undefined]);
  // An ending without its dot gets one; a whole file name is kept as written, for whoever keeps it to refuse.
  assert.deepEqual(checkFromForm({ ...after, files: "ts, *.tsx package.json" }).files, [".ts", ".tsx", "package.json"]);
});

test("a folder in no Git repository is told apart from one whose files could not be listed", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "folder-state-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["plain", "repository/inner", "broken/.git"]) await mkdir(join(root, name), { recursive: true });
  await writeFile(join(root, "repository/inner/a.ts"), "1;\n");
  execFileSync("git", ["init", "-q"], { cwd: join(root, "repository") });
  assert.equal(await folderState(join(root, "plain")), "no-git");
  const listed = await folderState(join(root, "repository/inner"));
  assert.deepEqual(listed instanceof Map && [...listed.keys()], ["a.ts"]);
  assert.equal(await folderState(join(root, "broken")), undefined);
});
