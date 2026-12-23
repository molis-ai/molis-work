import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantScheduledActions, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { AssistantStore, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { AssistantScheduledWorks, assistantScheduledRegistration } from "../apps/local-host/dist/assistant/assistant-scheduled.js";

const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336", OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8", PROJECT = "project-a";

/** The two actions over a real conversation store; what the model runtime would say of a round is the test's. */
function bench() {
  const store = new AssistantStore(new DatabaseSync(":memory:")), started: string[] = [];
  const world = { state: "running" as AssistantWorkState, rounds: new Map<string, { phase: string; turns: unknown[] }>() };
  const works = new AssistantScheduledWorks({ actorId: "person", store, projectTitle: async () => "甲项目", state: async () => world.state,
    round: async (_work, runId) => { const round = world.rounds.get(runId); if (!round) throw new Error("unreadable"); return round as never; },
    start: async (work, text, _materials, _context, intent, caller) => {
      await caller.beforeStart();
      intent.handed?.();
      started.push(text);
      addRound(work.work_id, "run-1");
      return { work, run_id: "run-1" } as never;
    } });
  const addRound = (workId: string, runId: string) => store.addRound(workId, { run_id: runId, text: "", materials: [], context: null, started_at: "2026-12-14T01:00:00.000Z" } as never);
  const { handlers } = assistantScheduledRegistration(() => works, async id => molisWorkHostProjectReference({ databasePath: `/tmp/${id}.db`, projectId: id }), () => undefined);
  const call = async <O>(definition: { capability_id: string }, input: unknown, plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}): Promise<O> =>
    await handlers.find(entry => entry.capability_id === definition.capability_id)!.handle({ actor_id: "person", project_id: PROJECT, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin },
      host_plugin: { plugin_id: plugin }, permissions: ["agent:run"], beforeEffect: async () => {}, ...caller } as unknown as ActionExecutionContext, input) as O;
  return { store, world, started, addRound, call,
    run: (request_id = "one", plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}) => call<{ work_id: string }>(assistantScheduledActions.run, { request_id, title: "周报", text: "写三句话。" }, plugin, caller),
    read: async (work_id: string, plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}) => (await call<{ works: AssistantScheduledWork[] }>(assistantScheduledActions.read, { work_ids: [work_id], with_reply: true }, plugin, caller)).works[0]! };
}
const forbidden = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.text_key === "common.error.forbidden";
const said = (text: string) => ({ kind: "assistant", text });

test("125-4b running the Assistant at a time takes the plugin's own declaration; one request opens one conversation, each plugin's its own", async () => {
  const b = bench();
  await assert.rejects(b.run("one", OTHER, { permissions: ["schedule:write"] }), forbidden);
  await assert.rejects(b.run("one", KEEPER, { host_plugin: undefined }), forbidden);
  await assert.rejects(b.run("one", KEEPER, { beforeEffect: async () => { throw new ActionError("actions.forbidden", "Withdrawn", { text_key: "common.error.forbidden" }); } }), forbidden);
  assert.deepEqual([b.started, b.store.list("person", { archived: "any", limit: -1 }).length], [[], 0], "a refusal leaves nothing");
  const first = await b.run("one");
  assert.equal((await b.run("one")).work_id, first.work_id);
  assert.notEqual((await b.run("one", OTHER)).work_id, first.work_id, "the same words from another plugin are another request");
  assert.equal(b.started.length, 2);
});

test("125-4b a plugin hears only of the conversations its own times opened", async () => {
  const b = bench(), { work_id } = await b.run();
  b.world.state = "completed";
  b.world.rounds.set("run-1", { phase: "completed", turns: [said("办完了。")] });
  assert.deepEqual(await b.read(work_id), { work_id, state: "succeeded", reply: "办完了。" });
  const gone = { work_id, state: "gone", reply: null };
  assert.deepEqual(await b.read(work_id, OTHER), gone, "another plugin that may run the Assistant too");
  assert.deepEqual(await b.read(work_id, KEEPER, { host_plugin: undefined }), gone);
  assert.deepEqual(await b.read(work_id, KEEPER, { project_id: "project-b" }), gone, "from another project");
  // One the person opened on the plugin's own page carries the plugin as its origin, and is still the person's.
  const own = b.store.create({ actor_id: "person", title: "我的对话", scope: PROJECT, origin: { surface: KEEPER, plugin_id: KEEPER }, project_ref: molisWorkHostProjectReference({ databasePath: "/tmp/a.db", projectId: PROJECT }) });
  b.addRound(own.work_id, "run-1");
  assert.deepEqual(await b.read(own.work_id), { ...gone, work_id: own.work_id });
});

test("125-4b how a time went is its own round's answer, whatever the person goes on to ask there", async () => {
  const b = bench(), { work_id } = await b.run();
  assert.deepEqual(await b.read(work_id), { work_id, state: "running", reply: null });
  b.world.rounds.set("run-1", { phase: "completed", turns: [said("三件事都办完了。")] });
  b.addRound(work_id, "run-2");
  for (const state of ["running", "stopped", "failed"] as const) {
    b.world.state = state;
    assert.deepEqual(await b.read(work_id), { work_id, state: "succeeded", reply: "三件事都办完了。" }, state);
  }
  b.world.rounds.delete("run-1");
  assert.deepEqual(await b.read(work_id), { work_id, state: "running", reply: null }, "one that cannot be read now is not called over");
});
