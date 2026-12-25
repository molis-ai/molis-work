import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantHandedActions, type AssistantHandedWork } from "@molis-ai/molis-work-contracts/services/assistant-handed";
import { AssistantStore, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { executorInputActions } from "../apps/local-host/dist/assistant/assistant-action-policy.js";
import type { HostPersonEntry } from "../apps/local-host/dist/project-host-ports.js";
import { asHanded, AssistantHandedWorks, assistantHandedRegistration } from "../apps/local-host/dist/assistant/assistant-handed.js";
import { assistantActionContext } from "../apps/local-host/dist/assistant/assistant-round-actions.js";

const FLOWS = "4bf2ba62-9fbf-4992-afb8-a439d8224336", OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8", PROJECT = "project-a";
const EDITOR = { kind: "personal", character_id: "editor" } as const;

/** The three actions over a real conversation store; the model runtime and the person's roles are the test's. */
function bench() {
  const store = new AssistantStore(new DatabaseSync(":memory:")), started: { text: string; role: unknown; materials: unknown; byHost?: boolean }[] = [], stopped: string[] = [];
  const world = { state: "running" as AssistantWorkState, rounds: new Map<string, { phase: string; turns: unknown[] }>(), roles: ["editor"] };
  let role: unknown;
  const works = new AssistantHandedWorks({ actorId: "person", store, projectTitle: async () => "甲项目", state: async () => world.state,
    round: async (_work, runId) => { const round = world.rounds.get(runId); if (!round) throw new Error("unreadable"); return round as never; },
    asRole: async (work, selection) => { if (selection && !world.roles.includes((selection as { character_id: string }).character_id)) throw new ActionError("actions.not_found", "No such role", { text_key: "common.error.not-found" }); role = selection; return work; },
    stop: async work => { stopped.push(work.work_id); },
    start: async (work, text, materials, _context, intent, caller) => {
      await caller.beforeStart();
      intent.handed?.();
      started.push({ text, role, materials, byHost: intent.byHost });
      store.addRound(work.work_id, { run_id: "run-1", text: "", materials: [], context: null, started_at: "2026-12-22T01:00:00.000Z" } as never);
      return { work, run_id: "run-1" } as never;
    } });
  const { handlers } = assistantHandedRegistration(() => works, async id => molisWorkHostProjectReference({ databasePath: `/tmp/${id}.db`, projectId: id }), () => undefined);
  const call = async <O>(definition: { capability_id: string }, input: unknown, caller: Partial<ActionExecutionContext> = {}): Promise<O> =>
    await handlers.find(entry => entry.capability_id === definition.capability_id)!.handle({ actor_id: "person", project_id: PROJECT, audience: "workflow", principal: { kind: "human", actor_id: "person" },
      delegated_by: FLOWS, permissions: ["agent:run"], beforeEffect: async () => {}, ...caller } as unknown as ActionExecutionContext, input) as O;
  return { store, world, started, stopped, count: () => store.list("person", { archived: "any", limit: -1 }).length,
    run: (caller: Partial<ActionExecutionContext> = {}, more: Record<string, unknown> = {}) => call<{ work_id: string }>(assistantHandedActions.run, { request_id: "run-1:step-1", title: "写提醒", text: "写三句话。", character: EDITOR, materials: [{ title: "名单", text: "三个人" }], ...more }, caller),
    read: (work_id: string, caller: Partial<ActionExecutionContext> = {}) => call<AssistantHandedWork>(assistantHandedActions.read, { work_id }, caller),
    stop: (work_id: string, caller: Partial<ActionExecutionContext> = {}) => call(assistantHandedActions.stop, { work_id }, caller) };
}
const forbidden = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.text_key === "common.error.forbidden";

test("C-11 only what the person started hands work over, and only through a plugin", async () => {
  const b = bench();
  for (const caller of [{ principal: { kind: "external_mcp" } }, { principal: { kind: "plugin", plugin_uuid: FLOWS } }, { principal: { kind: "system" } }, { delegated_by: undefined }, { judgment_use: { use_id: "use-1" } }] as unknown as Partial<ActionExecutionContext>[])
    await assert.rejects(b.run(caller), forbidden, JSON.stringify(caller));
  assert.deepEqual([b.started.length, b.count()], [0, 0], "a refusal leaves nothing");
});

test("handed work is one conversation of the role it names, in a round the Host started, with the materials beside the person's words", async () => {
  const b = bench(), first = await b.run();
  assert.equal((await b.run()).work_id, first.work_id, "asking again finds it");
  assert.equal(b.started.length, 1);
  const { materials, ...round } = b.started[0]!;
  assert.deepEqual(round, { text: "写三句话。", role: EDITOR, byHost: true });
  assert.deepEqual((materials as { title: string; text: string; explicit: boolean }[]).map(one => [one.title, one.text, one.explicit]), [["名单", "三个人", false]]);
  assert.notEqual((await b.run({ delegated_by: OTHER })).work_id, first.work_id, "the same request from another plugin is another one");
  await assert.rejects(b.run({}, { request_id: "run-1:step-2", character: { kind: "personal", character_id: "gone" } }), (error: unknown) => error instanceof ActionError && error.code === "actions.not_found");
  assert.equal(b.started.length, 2, "a role that is gone starts nothing");
});

test("124-8 what the handed round changes was changed for the work it was handed over for; what the person goes on to ask for there is their own", async () => {
  const b = bench(), pieces_of_work = [{ plugin_uuid: FLOWS, work: "run-1" }], { work_id } = await b.run({ pieces_of_work }), work = () => b.store.get("person", work_id);
  const behind = (hostStarted: boolean) => assistantActionContext(asHanded(b.store, work(), hostStarted)).pieces_of_work;
  assert.deepEqual([behind(true), behind(false)], [pieces_of_work, undefined], "its answer to a question goes on with the same round");
  b.store.addRound(work_id, { run_id: "run-host", text: "", materials: [], context: null, written_by: "host", started_at: "2026-12-22T01:30:00.000Z" } as never);
  assert.deepEqual([behind(true), behind(false)], [pieces_of_work, undefined], "however often the Host goes on with it");
  b.store.addRound(work_id, { run_id: "run-part", text: "", materials: [], context: null, written_by: "assistant", started_at: "2026-12-22T01:40:00.000Z" } as never);
  assert.deepEqual(behind(true), pieces_of_work, "or the Assistant asks a part of it again");
  // Done in another plugin, it is that work's there too: the plugin that takes a part is told with the call, as the person's.
  let there: ActionCallContext | undefined;
  const host = { inspectPreparedActionMetadata: async () => [], withProject: async () => undefined, actionClient: () => ({ discover: async (caller: ActionCallContext) => { there = caller; return []; } }) } as unknown as HostPersonEntry;
  const { handed_for } = asHanded(b.store, work(), true);
  await executorInputActions(host, work().project_ref, [], { ...(handed_for ? { pieces_of_work: handed_for } : {}) }, OTHER).discover();
  assert.deepEqual([there?.principal, there?.pieces_of_work], [{ kind: "human", entry: "workbench" }, pieces_of_work]);
  b.store.addRound(work_id, { run_id: "run-2", text: "再改一处", materials: [], context: null, started_at: "2026-12-22T02:00:00.000Z" } as never);
  assert.deepEqual([behind(true), behind(false)], [undefined, undefined]);
  assert.equal(work().handed_by, FLOWS);
});

test("a plugin asks about, and stops, only what it handed over", async () => {
  const b = bench(), { work_id } = await b.run(), gone = { state: "gone", reply: null };
  b.world.state = "waiting-input";
  assert.equal((await b.read(work_id)).state, "waiting");
  assert.deepEqual(await b.read(work_id, { delegated_by: OTHER }), gone);
  assert.deepEqual(await b.read(work_id, { project_id: "project-b" }), gone);
  await b.stop(work_id, { delegated_by: OTHER });
  assert.deepEqual(b.stopped, []);
  await b.stop(work_id);
  assert.deepEqual(b.stopped, [work_id]);
  b.world.state = "completed";
  b.world.rounds.set("run-1", { phase: "completed", turns: [{ kind: "assistant", text: "办完了。" }] });
  assert.deepEqual(await b.read(work_id), { state: "succeeded", reply: "办完了。" });
});

test("handed work is over with the last round the Host went on with by itself, not with the first, and what the person says there later changes nothing of it", async () => {
  const b = bench(), { work_id } = await b.run(), said = (text: string) => ({ phase: "completed", turns: [{ kind: "assistant", text }] });
  b.world.rounds.set("run-1", said("我先派人去查。")); b.world.rounds.set("run-2", said("查完了，写好了。")); b.world.rounds.set("run-3", said("又改了一版。"));
  const round = (run_id: string, written_by?: "host") => b.store.addRound(work_id, { run_id, text: "", materials: [], context: null, ...(written_by ? { written_by } : {}), started_at: "2026-12-22T02:00:00.000Z" } as never);
  round("run-2", "host");
  assert.equal((await b.read(work_id)).state, "running", "a part came back and it goes on");
  b.world.state = "completed";
  assert.deepEqual(await b.read(work_id), { state: "succeeded", reply: "查完了，写好了。" });
  round("run-3");
  assert.deepEqual(await b.read(work_id), { state: "succeeded", reply: "查完了，写好了。" });
});
