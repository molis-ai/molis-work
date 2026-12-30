// What a sub-task changed, and the person's checks of it: asked about in the conversation the person looks at (115-3).
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LIMIT, PERSON } from "./fixtures/after-write-round.ts";
import { handedOut } from "./fixtures/handed-out-round.ts";
import { until } from "./fixtures/prologue-reviewed-tool.js";

const text = (path: string) => readFile(path, "utf8").catch(() => undefined);

test("what a sub-task changed while the repository's checks wait to be seen is asked about by the round that handed it out, and made up for there", LIMIT, async t => {
  const hooks = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "echo ran >> ran.txt", pace: "batch" }] }] } });
  const { project, adapter, checks, at, ref, helper } = await handedOut(t, { files: { ".molis/hooks.json": hooks } });
  await until(async () => (await helper())?.state === "completed");
  await until(async () => (await adapter.read(ref)).checks?.unseen === 1);
  const shown = (await checks.read(at)).checks.map(row => row.check_id);
  await checks.change(at, PERSON, { decide: shown, shown });
  await checks.catchUp(ref, shown);
  const main = (await adapter.read(ref)).checks;
  assert.deepEqual([main?.unseen, main?.runs.map(one => [one.state, one.files]), await text(join(project, "ran.txt"))], [undefined, [["passed", ["a.txt"]]], "ran\n"]);
});
