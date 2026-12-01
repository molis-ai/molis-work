import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantAuthority, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { reply } from "./fixtures/fixture-replies.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";

installHostUiText();

// User decision 2026-12-01 (specs/slimming-and-unified-permissions §5.9 items 30–31): there is no main conversation. Said with no
// conversation named, the words start a new one; every conversation is named, carried and renamed the same way.

async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

async function fixture(t: TestContext, line: Array<{ kind: string; id: string }> = []) {
  const home = await mkdtemp(join(tmpdir(), "molis-conversations-"));
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  t.mock.method(globalThis, "fetch", answeringEndingReviews(text => reply(undefined, text), async () => reply(undefined, "好的。")));
  const queue = new AgentReviewQueue(), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ app: { appId: "io.molis.work.conversations", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://1.1.1.1/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { pages: async () => ["home"], host: async () => host,
    authority: async work => assistantAuthority(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目",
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
  const renamed = await service.rename(first.work.work_id, store.get("web-user", first.work.work_id).revision, "今天的安排");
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
