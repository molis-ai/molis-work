// What a sub-task changed, and the person's checks of it: asked about in the conversation the person looks at (115-3). And what the round that
// sent a sub-task hears when the person stops it.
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
  // The page asks about them once the round is over, and that is after another AI has looked over its work (115-8).
  await until(async () => { const view = await adapter.read(ref); return view.phase === "completed" && view.checks?.unseen === 1; });
  const shown = (await checks.read(at)).checks.map(row => row.check_id);
  await checks.change(at, PERSON, { decide: shown, shown });
  await checks.catchUp(ref, shown);
  const main = (await adapter.read(ref)).checks;
  assert.deepEqual([main?.unseen, main?.runs.map(one => [one.state, one.files]), await text(join(project, "ran.txt"))], [undefined, [["passed", ["a.txt"]]], "ran\n"]);
});

test("the round that sent a sub-task hears that it was the person who stopped it, and nothing of the person when it was not", LIMIT, async t => {
  for (const by_person of [true, false]) await t.test(by_person ? "the person" : "the Host", LIMIT, async t => {
    const { project, adapter, ref, helper, heard } = await handedOut(t, { checks: [{ display_name: "Guard", when: "before-step", steps: "edit", command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done" }] });
    await until(async () => (await text(join(project, "guard.log"))) === "start\n");
    const { subagent_id, child_run } = (await helper())!;
    await adapter.subagents!.command!(ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop" }, { actor_id: "user", ...(by_person ? { by_person } : {}), execution: {} } as never);
    await until(async () => (await adapter.read(ref)).phase === "completed");
    const last = heard.at(-1)!;
    assert.match(last, /cancelled/);
    const at = last.indexOf("The person themselves stopped the subtasks");
    assert.equal(at >= 0, by_person);
    if (by_person) assert.ok(last.slice(at).includes(subagent_id), "with which one it was");
  });
});

test("a sub-task stopped after the round that sent it was over is told to the next round as it opens, and once", LIMIT, async t => {
  const guard = { display_name: "Guard", when: "before-step" as const, steps: "edit" as const, command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done" };
  const { project, adapter, ref, session, helper, heard, next } = await handedOut(t, { checks: [guard], background: true });
  await until(async () => (await adapter.read(ref)).phase === "completed" && (await text(join(project, "guard.log"))) === "start\n");
  const { subagent_id, child_run } = (await helper())!, said = () => heard.at(-1)!.split("The person themselves stopped the subtasks").length - 1;
  assert.equal(said(), 0);
  await adapter.subagents!.command!(ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop" }, { actor_id: "user", by_person: true, execution: {} } as never);
  await until(async () => (await helper())?.state === "cancelled");
  assert.deepEqual((await adapter.subagents!.stoppedByPerson!([session.session_id]))?.subtasks.map(one => one.subagent), [subagent_id]);
  for (const _ of ["the next", "the one after"]) {
    const run = await next("What is left?");
    await until(async () => (await adapter.read(run)).phase === "completed");
    assert.equal(said(), 1);
  }
  assert.equal(await adapter.subagents!.stoppedByPerson!([session.session_id]), undefined);
});
