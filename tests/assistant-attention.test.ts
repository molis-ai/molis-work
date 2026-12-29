import { toldNow } from "./fixtures/told-now.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantFollowUp } from "@molis-ai/molis-work-contracts/services/assistant";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { HostAssistantService as AssistantService } from "../apps/local-host/dist/assistant/assistant-host-service.js";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ASSISTANT_FOLLOW_UP_ACTIONS, registerAssistantRuleActions } from "../apps/local-host/dist/assistant/assistant-line-actions.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
function reply(text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a round that finishes while the person is elsewhere raises one notice, once", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-attention-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const modelEndpoint = await loopbackModel(t, async () => { await gate; return reply(); });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-attention-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "整理一下", request_id: "req-attention-1" }, { project_ref: project });
    await service.list();
    assert.deepEqual(toldNow(store.notices), [], "a running round raises nothing");
    release();
    await until(async () => (await service.list()).find(work => work.work_id === sent.work.work_id)?.state === "completed", "completion");
    assert.deepEqual(toldNow(store.notices).map(notice => [notice.channel_id, notice.work_id]), [["done", sent.work.work_id]]);
    await service.list(); await service.list();
    assert.equal(toldNow(store.notices).length, 1, "seeing the same state again raises nothing more");
    assert.equal(store.notices.settle({ work_id: sent.work.work_id }, "seen"), 1);
    await service.list();
    assert.deepEqual(toldNow(store.notices), [], "seen stays seen");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a new work whose round fails at once, before anything looked, still raises its failure", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-attention-fail-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  // The model cannot be reached: the round fails straight away (seen with an unreachable model address).
  const modelEndpoint = await loopbackModel(t, async () => { throw new TypeError("fetch failed"); });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-attention-fail-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "整理一下", request_id: "req-attention-fail" }, { project_ref: project });
    // Nothing reads the list while it runs; the first look finds it already failed.
    // The first look after it started finds it already failed (without a baseline at start, that look would raise nothing).
    await inAssistantPage("zh", async () => {
      await until(async () => (await service.read(sent.work.work_id)).work.state === "failed", "failure");
      await service.list();
    });
    assert.deepEqual(toldNow(store.notices).map(notice => notice.channel_id), ["stuck"]);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("RAC-1602 RAC-1603: adding a timed round outside a work and removing another work's timed round are the Assistant's own refusals, not internal failures", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followup-refusals-"));
  try {
    const actions = new ActionService();
    const store = new AssistantStore(new DatabaseSync(":memory:"));
    const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
    registerAssistantRuleActions(actions, () => service);
    const person = { actor_id: "web-user", project_id: null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
    // RAC-1602: a person, or an MCP client, calls "add a timed round" outside a work; the handler refuses before touching the service.
    const addError = await actions.invoke(person, ASSISTANT_FOLLOW_UP_ACTIONS.add, { text: "提醒我看一眼", at: new Date(Date.now() + 3_600_000).toISOString(), label: "一小时后" })
      .then(() => null, (error: unknown) => error);
    const added = actionErrorResponse(addError);
    assert.equal(added.status, 400, JSON.stringify(added.body));
    assert.equal(added.body.code, "assistant.invalid");
    assert.equal(added.body.text_key, "workbench.assistant.error.schedule-work");
    // RAC-1603: one work's round cannot cancel another work's timed round; both records stay.
    const followUp = (followupId: string, workId: string): AssistantFollowUp => ({ followup_id: followupId, work_id: workId, label: "定时", text: "做点事", repeat: null,
      time_zone: "Asia/Tokyo", enabled: true, created_at: "2026-10-28T00:00:00.000Z" });
    store.followUps.save("web-user", followUp("fu-a", "work-a"));
    store.followUps.save("web-user", followUp("fu-b", "work-b"));
    const worker = { ...person, audit_actor_id: "assistant:work-a" };
    const removeError = await actions.invoke(worker, ASSISTANT_FOLLOW_UP_ACTIONS.remove, { followup_id: "fu-b" }).then(() => null, (error: unknown) => error);
    const removed = actionErrorResponse(removeError);
    assert.equal(removed.status, 404, JSON.stringify(removed.body));
    assert.equal(removed.body.code, "assistant.not_found");
    assert.equal(removed.body.text_key, "workbench.assistant.error.schedule-gone");
    assert.deepEqual(store.followUps.list("web-user").map(item => item.followup_id).sort(), ["fu-a", "fu-b"], "the refused removal keeps both timed rounds");
    // The same round still cancels its own work's timed round.
    const own = await actions.invoke(worker, ASSISTANT_FOLLOW_UP_ACTIONS.remove, { followup_id: "fu-a" }) as { followups: AssistantFollowUp[] };
    assert.deepEqual(own.followups, []);
    assert.deepEqual(store.followUps.list("web-user").map(item => item.followup_id), ["fu-b"]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
