import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantUnderWay } from "@molis-ai/molis-work-contracts/services/assistant";
import { reply } from "./fixtures/fixture-replies.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

// User decision 2026-12-01 (specs/slimming-and-unified-permissions §5.9 items 30–31): there is no main conversation. Said with no
// conversation named, the words start a new one; every conversation is named, carried and renamed the same way.

async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

async function fixture(t: TestContext, line: Array<{ kind: string; id: string }> = [], modelSet = true) {
  const home = await mkdtemp(join(tmpdir(), "molis-conversations-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async () => reply(undefined, "好的。")));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work.conversations", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => modelSet ? { protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" } : null, resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目",
    // What the work line shows this person in the project: the only thing the service reads through this port here.
    scopeActions: async () => ({ discover: async () => [], invoke: async () => ({ events: line.map(subject => ({ subject })), issues: [] }) }) }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const done = (workId: string, rounds: number) => until(async () => { const view = await service.read(workId); return view.work.state === "completed" && view.rounds.length === rounds ? view : undefined; }, `round ${rounds} of ${workId}`);
  return { service, store, done };
}

test("WLN-15: said with no conversation named, the words start a new conversation each time; every conversation is named by its first words and can be renamed", { timeout: 90_000 }, async t => {
  const { service, store, done } = await fixture(t);
  const board = { project_id: "board", storage_key: "memory:board" };
  const first = await service.send({ text: "帮我看看今天有什么要办", request_id: "req-conv-0001" }, { project_ref: board });
  assert.equal(first.work.title, "帮我看看今天有什么要办");
  assert.equal("main" in first.work, false, "no conversation is marked as standing");
  await done(first.work.work_id, 1);
  // Said again without naming a conversation: a new one, not the earlier one found again.
  const second = await service.send({ text: "再帮我查一下汇率", request_id: "req-conv-0002" }, { project_ref: board });
  assert.notEqual(second.work.work_id, first.work.work_id);
  await done(second.work.work_id, 1);
  // Said in a conversation: that conversation goes on.
  const more = await service.send({ text: "换成美元", work_id: second.work.work_id, request_id: "req-conv-0003" }, { project_ref: board });
  assert.equal(more.work.work_id, second.work.work_id);
  await done(second.work.work_id, 2);
  // Any conversation takes the person's name for it.
  const renamed = await service.rename(first.work.work_id, "今天的安排");
  assert.equal(renamed.title, "今天的安排");
  assert.equal(store.list("web-user").length, 2);
});

test("WLN-12 WLN-33: what is said in an event's tab starts one work done for that event; an event the line does not show is refused and opens nothing", { timeout: 90_000 }, async t => {
  const todo = { kind: "todo_item", id: "t1" };
  const { service, store, done } = await fixture(t, [todo]);
  const board = { project_id: "board", storage_key: "memory:board" };
  const first = await service.send({ text: "先问预算", for_event: todo, request_id: "req-event-0001" }, { project_ref: board });
  assert.deepEqual([first.work.serves, first.work.line_event], [[todo], undefined], "done for the event: not an event of its own");
  await done(first.work.work_id, 1);
  // Said again in the same tab, the page names the work: nothing about the event is read or changed.
  const again = await service.send({ text: "顺便问交期", work_id: first.work.work_id, for_event: { kind: "todo_item", id: "gone" }, request_id: "req-event-0002" }, { project_ref: board });
  assert.deepEqual([again.work.work_id, again.work.serves], [first.work.work_id, [todo]]);
  await done(first.work.work_id, 2);
  const count = store.list("web-user").length;
  const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;
  await assert.rejects(service.send({ text: "为别的事", for_event: { kind: "todo_item", id: "not-on-the-line" }, request_id: "req-event-0003" }, { project_ref: board }), refused("assistant.not_found"));
  await assert.rejects(service.send({ text: "写错了", for_event: { kind: "todo_item" } as never, request_id: "req-event-0005" }, { project_ref: board }), refused("assistant.invalid"));
  assert.equal(store.list("web-user").length, count, "a refused send opens no work");
});

test("a first Send that fails before any round (no model set up) leaves its conversation as it was, keeping the words, and not on the line", { timeout: 90_000 }, async t => {
  const { service, store } = await fixture(t, [], false);
  const board = { project_id: "board", storage_key: "memory:board" };
  await assert.rejects(service.send({ text: "帮我起草周报", request_id: "req-fail-0001" }, { project_ref: board }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.model_required" && error.text_key === "common.error.model-required" && error.recovery === "open_model_settings");
  const [kept] = store.list("web-user");
  assert.ok(kept, "the conversation keeps the words");
  assert.equal(kept.draft, "帮我起草周报");
  assert.equal(kept.continuation_hold, undefined, "not held for an input that never ran");
  const view = await service.read(kept.work_id);
  assert.equal(view.rounds.length, 0);
  assert.equal(assistantUnderWay(view.work.state), false, `not under way, so not on the line (${view.work.state})`);
});

test("104-2 a Send again to a conversation none of whose words ever ran (still no model) reads as not started, not paused or running", { timeout: 90_000 }, async t => {
  const { service, store } = await fixture(t, [], false);
  const board = { project_id: "board", storage_key: "memory:board" };
  const noModel = (error: unknown) => error instanceof ActionError && error.code === "actions.model_required" && error.recovery === "open_model_settings";
  await assert.rejects(service.send({ text: "帮我起草周报", request_id: "req-again-0001" }, { project_ref: board }), noModel);
  const [first] = store.list("web-user");
  assert.ok(first);
  // The person sends again in the same conversation, which may by now hold a session its first start never ran in.
  await assert.rejects(service.send({ text: "帮我起草周报，再试一次", work_id: first.work_id, request_id: "req-again-0002" }, { project_ref: board }), noModel);
  const kept = store.get("web-user", first.work_id);
  // With a session the newer words still stand over any wait in it, so the hold stays (ASC-34); it is what the person sees that changes.
  assert.equal(kept.continuation_hold, kept.session_id ? "input" : undefined);
  assert.equal(kept.draft, "帮我起草周报，再试一次", "the newer words are kept as its draft");
  const view = await service.read(kept.work_id);
  assert.equal(view.rounds.length, 0);
  assert.equal(view.work.state, "idle", "no round ever ran under the hold");
  assert.equal(assistantUnderWay(view.work.state), false, `no round is open, so nothing shows it as running (${view.work.state})`);
});
