/** What a conversation waits for is the person's to end and to have back (120-4): by their own press, at once whatever is under way, and nothing that is learnt of it after that is kept. */
import assert from "node:assert/strict";
import test from "node:test";
import type { Call } from "./fixtures/assistant-conversation.js";
import { keyOf } from "./fixtures/assistant-service-waits.js";
import { TODO, waits, watch, world } from "./fixtures/assistant-waits-in-hand.js";

test("S-continuation-start 120-4 a wait is ended and had back by the person's own press only", { timeout: 180_000 }, async t => {
  const c = await world(t, [watch("小王的报价"), waits("小王的报价"), "等报价。"]);
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const [wait] = await c.shown(), person = await c.f.host.localPersonContext(c.project.reference), client = c.f.host.actionClient(c.project.reference), input = { work_id: c.id(), wait_id: wait!.wait_id };
  const as = (caller: object, name: string) => client.invoke({ ...person, ...caller } as never, { capability_id: `assistant.waits.${name}`, provider_id: "system.assistant.rules" }, input);
  // A workflow by itself, and a plugin that hands in what an AI asked it for.
  const others = [{ audience: "workflow" }, { audience: "workflow", delegated_by: TODO, delegated_audience: "agent" }];
  for (const caller of others) await assert.rejects(as(caller, "stop"), { code: "actions.person_required" });
  assert.equal((await c.shown()).length, 1);
  await as({}, "stop");
  for (const caller of others) await assert.rejects(as(caller, "again"), { code: "actions.person_required" });
  await as({ audience: "workflow", delegated_by: TODO, delegated_audience: "user" }, "again");
  assert.equal((await c.shown()).length, 1);
});

test("S-continuation-start 120-4 one that nothing can lay down again is ended for good, and is not offered back", { timeout: 180_000 }, async t => {
  const file: Call = { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "report.txt" } }], onFailure: "block", reason: "周报", onEarlyContinue: "keep" } };
  const d = await world(t, [file, "等周报。"]);
  await d.say("周报写好了就告诉我。");
  await d.stands(1, "waiting");
  const [there] = await d.shown();
  assert.deepEqual([there!.reason, there!.returns], ["周报", undefined]);
  assert.deepEqual(await d.f.host.actionClient(d.project.reference).invoke(await d.f.host.localPersonContext(d.project.reference), { capability_id: "assistant.waits.stop", provider_id: "system.assistant.rules" }, { work_id: d.id(), wait_id: there!.wait_id }), { stopped: true });
  await assert.rejects(d.change(there!.wait_id, { change: "again" }), { status: 404 });
});

test("C-09 120-4 while a model is being asked whether that is it, the person's press ends the wait at once and has it back at once, and what the model says of a wait that was given up is not kept", { timeout: 180_000 }, async t => {
  const asked = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
  t.after(() => answer.resolve());
  const c = await world(t, [watch("小王的报价，写明总价"), waits("小王的报价"), "等报价。", "报价到了。"], async said => { asked.resolve(); await answer.promise; return { w1: keyOf(said, "三万") ?? "none" }; });
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const [wait] = await c.shown();
  await c.add("小王的报价：总价三万");
  const quiet = c.quiet();
  await asked.promise;
  // The model answers only after all of these.
  assert.deepEqual((await c.change(wait!.wait_id, { change: "stop" })).waits ?? [], []);
  const [anew] = (await c.change(wait!.wait_id, { change: "again" })).waits!;
  assert.deepEqual([anew!.stands, anew!.returns], ["waiting", true]);
  assert.deepEqual((await c.change(anew!.wait_id, { change: "stop" })).waits ?? [], []);
  answer.resolve();
  await quiet; await c.quiet();
  const view = await c.read();
  assert.deepEqual([view.rounds.length, view.waits ?? [], view.work.state], [1, [], "completed"]);
  // What came is still news to the wait that is had back.
  await c.change(anew!.wait_id, { change: "again" });
  await c.quiet();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "报价到了。");
});
