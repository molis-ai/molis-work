import { compactionAnswer, toolField } from "./fixtures/connector-assistant-model.js";
import { runWithLocale } from "../apps/local-host/dist/web-locale.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { inAssistantPage, noticeText } from "./fixtures/assistant-saved-text.js";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { prologueActionGateway } from "@molis-ai/molis-work-service-agent-host/testing";
import { readReviewNotice, type AgentDelegatedWork, type AgentRunControl, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { homePrompts, installHostUiText, LocalHost, AssistantStore, AssistantService, assistantRoundActions, QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { answeringTitles } from "./fixtures/background-calls.js";
import { roundParts, roundEvent } from "./fixtures/round-parts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
function reply(tool?: { name: string; input: unknown }, text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

// A delegated original over the inline budget remains available by reference (decision 91).
const { materialChars: ONE_TEXT } = DEFAULT_ASSISTANT_BUDGETS;
const INTERVIEW = "用户说每周要手工对账两小时。" + "补".repeat(ONE_TEXT);

test("P1FX3-02 stopping the parent as the child settles still withdraws that child round's pending reviews", async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const service = new AssistantService(store, { personalSpace, host: async () => host, pages: async () => [],
    authority: async () => assert.fail("unexpected dispatch"), projectTitle: async () => "" }, "person");
  t.after(() => { service.continuations.close(); db.close(); });
  const base = { actor_id: "person", scope: personalPartition.project_id, project_ref: personalPartition, origin: null };
  const work = store.create({ ...base, title: "Parent" });
  const parent = store.update("person", work.work_id, null, { session_id: "parent-session", taskboard_id: "board" });
  const child = store.create({ ...base, title: "Child", delegated_by: { taskboard_id: "board", node_id: "child", title: "Parent", acceptance: "Draft" } });
  const run = { session_id: "child-session", run_id: "child-round" };
  store.update("person", child.work_id, null, { session_id: run.session_id });
  for (const run_id of [run.run_id, "other-round"]) {
    host.reviews.request({ review_id: run_id, project_id: "project", plugin_id: ASSISTANT_PLUGIN_ID, run: { ...run, run_id },
      reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, id: run_id, version: "v1" },
      kind: "text-edit", document: { kind: "text-edit", target_path: "draft", exists: false, before_text: "", after_text: "Draft" },
      requested_at: new Date().toISOString() });
  }
  const parentRound = new AbortController();
  let stopped = false;
  t.mock.method(host, "adapter", () => ({
    readSession: async () => ({ latest_run: { ref: run, phase: "awaiting-review" } }),
    observe: () => () => {},
    control: async (ref: AgentRunRef, control: AgentRunControl) => {
      assert.deepEqual(ref, run); assert.equal(control.kind, "stop");
      assert.equal(host.reviews.receipt(run.run_id)?.status, "pending");
      stopped = true;
    },
    read: async () => {
      if (stopped) parentRound.abort();
      return { ref: run, phase: stopped ? "stopped" : "awaiting-review" };
    },
  }));
  const delegate = service.delegation(parent)!;
  await assert.rejects(delegate.stop(child.work_id, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(stopped, false);
  assert.equal(host.reviews.receipt(run.run_id)?.status, "pending");
  await assert.rejects(delegate.stop(child.work_id, parentRound.signal), { name: "AbortError" });
  assert.equal(stopped, true);
  assert.equal(host.reviews.receipt(run.run_id)?.status, "cancelled");
  assert.equal(host.reviews.receipt("other-round")?.status, "pending");
  // The note is the platform's notice, read in the page's language where it is shown.
  const readNotice = () => { const note = host.reviews.receipt(run.run_id)?.note; return note && typeof note !== "string" ? readReviewNotice(note, say.text) : note; };
  assert.equal(inAssistantPage("en", readNotice), "The parent task stopped this delegated task.");
  assert.equal(inAssistantPage("ja", readNotice), "親タスクがこのサブタスクを停止しました。");
  assert.equal(inAssistantPage("zh", readNotice), "主任务已停止这个子任务。");
});

test("P1AH4-01 stopping the parent during a board read creates and dispatches no delegated work", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-delegation-stop-"));
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), storageRoot: root, boardPermission: sameProjectBoards,
    app: { appId: "molis.delegation.stop", appVersion: "1.0.0" },
    modelConfiguration: async () => assert.fail("a child reached model selection"), resolveCredential: () => assert.fail("unexpected credential request") });
  t.after(async () => { try { await adapter.close(); } finally { db.close(); await rm(root, { recursive: true, force: true }); } });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, host: async () => host, pages: async () => [],
    authority: async () => assert.fail("a child reached dispatch"), projectTitle: async () => "" }, "person");
  const work = store.create({ actor_id: "person", scope: personalPartition.project_id, project_ref: personalPartition, title: "Parent", origin: null });
  const parent = store.update("person", work.work_id, null, { session_id: "parent-session", taskboard_id: "parent-board" });
  const create = t.mock.method(store, "create"), start = t.mock.method(host, "start");
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.mock.method(adapter.collaboration!.boards!, "read", async () => { reading.resolve(); await release.promise; return []; });
  const round = new AbortController(), delegate = service.delegation(parent)!;
  let ownerResult: Promise<AgentDelegatedWork> | undefined;
  const gateway = prologueActionGateway({ operate: true, client: {
    discover: async () => [], invoke: async () => assert.fail("unexpected capability call"),
    delegate: { ...delegate, start: (...args) => { ownerResult = delegate.start(...args); return ownerResult; } },
  } }, Number.MAX_SAFE_INTEGER, round.signal);
  const result = gateway.executors["delegate-work"]!({ args: { title: "Child", brief: "Draft", acceptance: "One note" } } as never);
  await reading.promise;
  round.abort();
  try { await assert.rejects(result, { code: "EFFECT_RECONCILE_REQUIRED", message: /Do not submit it again/ }); }
  finally { release.resolve(); }
  await assert.rejects(ownerResult!, { name: "AbortError" });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(start.mock.callCount(), 0);
  assert.deepEqual(store.delegatedBy("person", parent), []);
});

// PWA-127: explicitly handed-off work runs in the background as a work of its own, with nothing proactive switched on in this fixture.
test("a work hands an independent part to a work of its own, waits for it, reads back what it did; one level deep and bounded", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegation-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const parentTools: string[][] = [], childTools: string[][] = [];
  const answer = "三条要点：1. 每周手工对账两小时。2. 希望自动化。3. 愿意试用。";
  let parentStep = 0;
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "整理访谈要点", brief: "把给你的访谈记录整理成三条要点。", acceptance: "恰好三条、每条一句话", materials: [{ title: "访谈记录", text: INTERVIEW }] } }),
    () => reply({ name: "check-delegated-work", input: { wait_seconds: 20 } }),
    (body: any) => {
      assert.ok(JSON.stringify(body.messages).includes(answer), "the parent receives the child's complete reply after compaction");
      return reply(undefined, "子任务已整理出三条要点。"); },
  ];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const selection = compactionAnswer(body, answer);
    if (selection !== undefined) return reply(undefined, selection);
    const names = (body.tools ?? []).map((tool: { name: string }) => tool.name);
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") { childTools.push(names); return reply(undefined, answer); }
    parentTools.push(names);
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))(body);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegation-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  // What each round asked the Host for: a delegated work never gets the person's side panel browser.
  const starts: Array<{ task: string; queued?: unknown; sidePanel?: true }> = [];
  const start = host.start.bind(host);
  host.start = (async (runtime, input, authority) => { starts.push({ ...input, ...(authority?.sidePanel ? { sidePanel: authority.sidePanel } : {}) } as never); return start(runtime, input, authority); }) as typeof host.start;
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "把这次访谈整理一下，分给子任务做", request_id: "req-delegation-1" }, { project_ref: project });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.length ? view : undefined; }, "parent completion");
    assert.equal(done.delegated!.length, 1);
    const child = await service.read(done.delegated![0]!.work_id);
    assert.deepEqual(child.work.delegated_by, { work_id: sent.work.work_id, title: sent.work.title, acceptance: "恰好三条、每条一句话" });
    // WLN-32, WLN-09: the board says when each part was handed out and where it stands on the line: a part of a work that is an
    // event of the line is done for that event unless the round placed it elsewhere.
    assert.deepEqual([done.delegated![0]!.created_at, done.delegated![0]!.serves, done.delegated![0]!.line_event], [child.work.created_at, [{ kind: "assistant_work", id: sent.work.work_id }], undefined]);
    assert.equal(child.work.state, "completed");
    assert.equal(child.rounds[0]!.materials.length, 1, "the child gets only the material handed to it");
    const handed = store.rounds(child.work.work_id)[0]!.materials[0]! as { title: string; text?: string };
    assert.equal(handed.title, "访谈记录", "its title as the round gave it");
    assert.equal(handed.text, INTERVIEW, "a long text goes whole, nothing dropped");
    assert.ok(parentTools[0]!.includes("delegate-work"), "the parent may delegate");
    assert.ok(!childTools[0]!.includes("delegate-work") && !childTools[0]!.includes("check-delegated-work"), "a delegated work does not delegate further");
    // The hand-off fills the context. The SDK compacts before the parent asks for its child's result.
    assert.deepEqual(done.rounds[0]!.activity.map(item => item.verb), ["delegate", "compact", "delegate-check"]);
    // The side panel is a grant the Assistant gives its own conversation's round; a delegated work's round is not given it.
    assert.equal(starts[0]!.sidePanel, true, "the person's own work may use the side panel browser");
    assert.ok(starts.length > 1 && starts.slice(1).every(input => input.sidePanel === undefined), "the delegated work starts without it");
    assert.ok(starts.every(input => input.queued === "carry"), "RC-06: each round takes the words its session kept from a round that had just ended");
    await service.list();
    assert.deepEqual(service.notices.notices(null).filter(notice => notice.work_id === child.work.work_id), [], "a delegated work reports to its parent, not to the person");

    // WG-01: the work's own graph — its root held by its session, the part a step under it held by the part's session,
    // ended as the part's round ended; the part keeps only that step, and which work asked is read from the graph.
    const works = host.adapter("prologue").collaboration!.boards!, parentStored = store.get("web-user", sent.work.work_id), childStored = store.get("web-user", child.work.work_id);
    const graph = () => works.read(parentStored.taskboard_id!);
    assert.deepEqual((await graph()).map(node => [node.node_id, node.parent ?? null, node.session_id, node.state]),
      [["work", null, parentStored.session_id, "running"], [childStored.delegated_by!.node_id, "work", childStored.session_id, "succeeded"]]);
    assert.equal(childStored.taskboard_id, undefined, "a part stands on its delegating work's graph, not one of its own");
    const delegation = service.delegation(store.get("web-user", sent.work.work_id))!;
    const followUps = 3, materialsPerSend = 2;
    store.preferences.set("web-user", "budgets", JSON.stringify({ ...store.preferences.budgets("web-user"), followUps, materialsPerSend }));
    for (let index = 0; index < followUps; index++) {
      // Prologue #248 delivers a settled wait to the parent at its next model boundary before it accepts another hand-out.
      await until(async () => (await graph()).find(node => node.node_id === "work")?.continuation?.state === "started", "parent took up the previous hand-back");
      await delegation.follow_up(child.work.work_id, `修订第 ${index + 1} 段`);
      await until(async () => {
        await service.read(sent.work.work_id);
        const nodes = await graph();
        return nodes.every(node => node.node_id === "work" ? node.continuation?.state === "started" : ["succeeded", "failed", "cancelled"].includes(node.state));
      }, "parent took up the completed follow-up");
    }
    // The parent cannot start another follow-up after using its configured allowance.
    await assert.rejects(delegation.follow_up(child.work.work_id, "再改一次"), (error: unknown) => error instanceof ActionError && error.code === "assistant.limit" && error.kind === "invalid", "follow-ups are bounded");
    // More texts than one Send carries: the part does not start, and the round is told so (nothing is dropped in silence).
    const many = Array.from({ length: materialsPerSend + 1 }, (_, index) => ({ title: `段 ${index + 1}`, text: "x" }));
    await assert.rejects(delegation.start({ title: "太多", brief: "b", acceptance: "a", materials: many }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.limit", "too many texts are refused, not cut");
    // Each follow-up is a step of its own beside the part, named after it: an ended step takes nothing under it.
    const part = childStored.delegated_by!.node_id;
    assert.deepEqual((await graph()).filter(node => node.node_id !== "work").map(node => [node.node_id, node.parent, node.state]),
      [[part, "work", "succeeded"], ...Array.from({ length: followUps }, (_, i) => [`${part}.f${i + 1}`, "work", "succeeded"])]);
    assert.equal((await service.read(sent.work.work_id)).delegated![0]!.follow_ups, followUps, "the board counts the follow-ups from the graph");
    const other = await service.send({ text: "别的事", request_id: "req-delegation-2" }, { project_ref: project });
    await assert.rejects(service.delegation(store.get("web-user", other.work.work_id))!.stop(child.work.work_id), (error: unknown) => error instanceof ActionError && error.code === "assistant.scope" && error.kind === "forbidden");
    assert.equal(service.delegation(store.get("web-user", child.work.work_id)), undefined);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a sub-task reports to the work that handed it over: its report keeps identifiers while the parent's person-facing reply sanitizes them inline (D-61 / D18)", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegation-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  let childRequests = 0, parentStep = 0;
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "查能力", brief: "查一下能用哪些能力，交回结果。", acceptance: "列出能力" } }),
    () => reply({ name: "check-delegated-work", input: { wait_seconds: 20 } }),
    () => reply(undefined, "我用 check-delegated-work 看过了。"),
  ];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") { childRequests++; return reply(undefined, "用 find-capabilities 查过了：这里能新建待办。"); }
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegation-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "分给子任务查一下能用哪些能力", request_id: "req-delegation-ids" }, { project_ref: { project_id: "board", storage_key: "memory:project" } });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.length ? view : undefined; }, "parent completion");
    const child = await service.read(done.delegated![0]!.work_id);
    assert.equal(child.work.state, "completed");
    assert.equal(childRequests, 1, "the sub-task's report went back as it was");
    assert.equal(parentStep, 3, "D-61 / D18: parent reply is sanitized inline without denying or burning a rewrite turn");
    const parentReply = done.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)?.text ?? "";
    assert.doesNotMatch(parentReply, /check-delegated-work/, "leaked tool identifier is redacted inline");
    assert.match(parentReply, /\[redacted\]/);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a sub-task whose session opened under the Assistant's own role carries its next round as the delegated role, on that same session", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegated-role-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const requests: Array<{ system: string; messages: string }> = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push({ system: JSON.stringify(body.system ?? ""), messages: JSON.stringify(body.messages) });
    return reply(undefined, "这一部分做完了。");
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegated-role-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  const delegatedLayer = /You are doing one part delegated by another piece of work/;
  try {
    const parent = await service.send({ text: "主工作", request_id: "req-delegated-role-1" }, { project_ref: project });
    await until(async () => (await service.read(parent.work.work_id)).work.state === "completed", "parent completion");
    assert.doesNotMatch(requests[0]!.system, delegatedLayer, "the person's own work runs as the Assistant");
    assert.match(requests[0]!.system, /## Dividing work[\s\S]*## Long-term content/, "with its own layer on delegating and memory");
    // A sub-task as works were handed out before the delegated role existed: its session was opened under the Assistant's role.
    const child = store.create({ actor_id: "web-user", title: "早先的子任务", scope: parent.work.scope.project_id, origin: { surface: "assistant", title: `「${parent.work.title}」委托` }, project_ref: project,
      delegated_by: { taskboard_id: store.get("web-user", parent.work.work_id).taskboard_id!, node_id: "p-earlier", title: parent.work.title, acceptance: "一段话" } });
    const session = await host.createSession("prologue", { project_id: project.project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: "web-user",
      title: child.title, role_id: "assistant" }, await assistantRoundActions(local, child, () => new Set()));
    store.update("web-user", child.work_id, null, { session_id: session.session_id });
    await service.delegation(store.get("web-user", parent.work.work_id))!.follow_up(child.work_id, "接着把这一部分做完");
    await until(async () => (await service.read(child.work_id)).work.state === "completed", "sub-task completion");
    assert.equal(store.get("web-user", child.work_id).session_id, session.session_id, "it keeps the session it had");
    const run = (await host.adapter("prologue").readSession({ runtime_id: "prologue", session_id: session.session_id })).latest_run!;
    assert.equal(run.frozen.role_id, "assistant-delegated");
    assert.deepEqual(run.frozen.prompts.map(prompt => prompt.prompt_id).filter(id => id.startsWith("assistant-") && id !== "assistant-compaction"), ["assistant-base", "assistant-delegated"]);
    // The sub-task's own round (the delegating work then goes on by itself once it is handed back, as the Assistant).
    const own = requests.filter(request => roundEvent(request.messages)?.brief === "接着把这一部分做完");
    assert.ok(own.length > 0 && own.every(request => delegatedLayer.test(request.system)), "the sub-task's round carries the delegated layer");
    assert.ok(own.every(request => !/## Dividing work|## Long-term content/.test(request.system)), "and not the delegating work's layer: it neither delegates nor keeps memories");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

// PWA-134: stopping a work stops its sub-tasks (the subtree), nothing else.
test("stopping a work also stops the sub-tasks it handed out that are still running, even after its own round ended", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegation-stop-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  let parentStep = 0;
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "起草", brief: "起草一段话。", acceptance: "一段话" } }),
    () => reply(undefined, "已交给子任务，它还在做。"),
  ];
  let releaseChild!: () => void;
  const childHeld = new Promise<void>(resolve => { releaseChild = resolve; });
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") {
      // A model request that takes its time, and gives up when the run is stopped (as a real one does).
      await Promise.race([childHeld, new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))]);
      return reply(undefined, "草稿。");
    }
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegation-stop-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "分给子任务起草", request_id: "req-delegation-stop" }, { project_ref: project });
    // The parent's round is over; its sub-task is still running.
    const parent = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.[0]?.state === "running" ? view : undefined; }, "child running");
    const stopped = await service.control(sent.work.work_id, { kind: "stop" });
    assert.equal(stopped.work.state, "completed", "the parent's finished round stays finished");
    const child = await until(async () => { const view = await service.read(parent.delegated![0]!.work_id); return ["stopped", "failed"].includes(view.work.state) ? view : undefined; }, "child stopped");
    assert.equal(child.work.state, "stopped");
    await assert.rejects(service.control(sent.work.work_id, { kind: "stop" }), { code: "assistant.state", text_key: "workbench.assistant.error.nothing-to-stop" }, "nothing left to stop");
  } finally { releaseChild(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

// PWA-134: taking a sub-task back acts on that sub-task.
test("the person takes a sub-task back: it stops, the board says so, no more follow-ups go to it, and the delegating work finishes that part", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegation-takeback-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  let parentStep = 0, childId = "";
  const parentBodies: string[] = [];
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "起草结论", brief: "起草一段结论。", acceptance: "一段话，不超过三句" } }),
    () => reply(undefined, "已交给子任务，它还在做。"),
    // After the take-back the status is read and a subsequent write is independently refused.
    () => reply({ name: "check-delegated-work", input: { work_ids: [childId] } }),
    () => reply({ name: "follow-up-delegated-work", input: { work_id: childId, text: "再改改" } }),
    () => reply(undefined, "这部分我自己写完了。"),
  ];
  let releaseChild!: () => void;
  const childHeld = new Promise<void>(resolve => { releaseChild = resolve; });
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const text = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(text);
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") {
      await Promise.race([childHeld, new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))]);
      return reply(undefined, "草稿。");
    }
    parentBodies.push(text);
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegation-takeback-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "分给子任务起草结论", request_id: "req-delegation-takeback" }, { project_ref: project });
    const parent = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.[0]?.state === "running" ? view : undefined; }, "child running");
    childId = parent.delegated![0]!.work_id;
    // Taken back from the board: the sub-task stops and the board marks it.
    const { binding } = await service.readSubtask(childId);
    assert.ok(binding);
    const request = { subtask: binding, request_id: "take-back-original" };
    const stale = (error: unknown) => error instanceof ActionError && error.code === "assistant.stale" && error.kind === "conflict";
    await assert.rejects(service.takeBack(childId, { ...request, subtask: { ...binding, run: { ...binding.run, run_id: "stale-attempt" } } }), stale);
    assert.equal((await service.read(childId)).work.state, "running");
    const after = await service.takeBack(childId, request);
    assert.equal(after.work.work_id, sent.work.work_id, "the board shown is the delegating work's");
    assert.equal(after.delegated![0]!.taken_back, true);
    const checked = await service.delegation(store.get("web-user", sent.work.work_id))!.status({ work_ids: [childId] });
    assert.match(checked[0]!.note ?? "", /The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept\./, "a round still checking on it reads that it was taken back");
    await until(async () => ["stopped", "failed"].includes((await service.read(childId)).work.state), "child stopped");
    assert.equal((await service.takeBack(childId, request)).work.work_id, sent.work.work_id);
    const proof = await service.checkSubtaskRequest(childId, request.request_id);
    assert.ok(proof.state === "applied" && proof.result?.outcome === "taken-back" && proof.result.run_id === binding.run.run_id);
    await assert.rejects(service.control(childId, { ...request, kind: "stop" }), (error: unknown) => error instanceof ActionError && error.code === "assistant.conflict");
    await assert.rejects(service.takeBack(childId, { ...request, request_id: "already-back" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.taken-back" });
    await assert.rejects(service.control(childId, { ...request, request_id: "stop-after-return", kind: "stop" }), stale);
    // The delegating work's next round hears it, and a follow-up to the sub-task is refused.
    await service.send({ work_id: sent.work.work_id, text: "结论那部分你自己接着写完", request_id: "req-delegation-takeback-2" }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "second round");
    const told = parentBodies.find(body => roundParts(body).data.includes("taken-back"));
    assert.ok(told && roundParts(told).data.includes("起草结论"), "the round is told the part is back");
    // ADH-12: that it is back is the data; finishing it here is the work layer's, and not handing it out again is the task-board prompt's, each said once.
    assert.doesNotMatch(roundParts(told).data, /不要再委托出去/);
    assert.match(roundParts(told).role, /Finish work the person withdrew from delegation yourself, using outputs already produced when appropriate, and send former delegates no further instructions\./);
    assert.match(roundParts(told).role, /Do not hand out again work that is already done, or that the person took back\./);
    const last = parentBodies.at(-1)!;
    const register = homePrompts(home);
    const notice = register.inForce("system:agent-host", "tool.feedback.delegate-taken-back");
    const responses = parentBodies.slice(-2).map(body => JSON.stringify(JSON.parse(body).messages.at(-1)));
    assert.ok(responses[0]!.includes("taken_back") && responses[0]!.includes(notice.body), "the status tool explains the state");
    assert.ok(responses[1]!.includes("assistant.invalid") && responses[1]!.includes(notice.body), "the follow-up was refused");
    assert.doesNotMatch(last, /The user withdrew this subtask back into this work|用户已把这个子任务收回到这项工作|用户把这个子任务收回到这项工作/);
    assert.equal(register.uses("system:agent-host/tool.feedback.delegate-taken-back").length, 1, "one use in the receiving round");
    assert.equal((await service.read(sent.work.work_id)).delegated![0]!.follow_ups, 0);
    // WG-03: on the graph the person ended what of the part was not done, as theirs; nothing was handed to the delegating
    // work's session, whose rounds still stand on its own root.
    const stored = store.get("web-user", sent.work.work_id), nodes = await host.adapter("prologue").collaboration!.boards!.read(stored.taskboard_id!);
    const step = nodes.find(node => node.node_id === store.get("web-user", childId).delegated_by!.node_id)!;
    assert.equal(step.state, "cancelled");
    assert.equal(step.ended_by_person?.note, "The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept.");
    assert.deepEqual(nodes.filter(node => node.session_id === stored.session_id).map(node => node.node_id), ["work"]);
  } finally { releaseChild(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

/** A delegating work and a runtime whose model can be held or switched off; the parent's model script is the caller's. */
async function delegationFixture(t: import("node:test").TestContext, parentScript: Array<() => Response | Promise<Response>>, child: (round: number, signal: AbortSignal | null | undefined) => Promise<Response>, isChild?: (body: { messages: Array<{ role: string; content?: unknown }> }) => boolean) {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-delegation-fixture-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  let parentStep = 0, childRound = 0; const parentBodies: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    if (isChild ? isChild(body) : roundEvent(JSON.stringify(body.messages))?.source === "delegation") return child(childRound++, init.signal);
    parentBodies.push(JSON.stringify(body));
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))();
  }));
  const flags = { model: true, beforeAuthority: undefined as (() => Promise<void>) | undefined, beforeStart: undefined as (() => Promise<void>) | undefined, assertBeforeStart: undefined as (() => void) | undefined,
    partBeforeStart: undefined as (() => Promise<void>) | undefined };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const openHost = async () => {
    const host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-delegation-fixture-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue, questionTypes: QUESTION_CARD_TYPES,
      modelConfiguration: async () => flags.model ? { protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" } : null, resolveCredential: () => "fixture-only" });
    host.register(adapter); return { host, adapter };
  };
  let { host, adapter } = await openHost();
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  let service: AssistantService;
  const openService = () => new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => {
      const base = assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work));
      if (!work.delegated_by) await flags.beforeAuthority?.();
      return { ...base, beforeStart: async () => { await base.beforeStart?.(); await (work.delegated_by ? flags.partBeforeStart : flags.beforeStart)?.(); }, assertBeforeStart: () => { base.assertBeforeStart?.(); if(!work.delegated_by)flags.assertBeforeStart?.(); } };
    }, projectTitle: async () => "项目" }, "web-user");
  // The fixture holds the work owner's port. The protected grant action is exercised separately by the Pages journey.
  const grantAgain = async (workId: string) => {
    const original = store.get("web-user", workId);
    const subject = { kind: "work" as const, work: { owner_id: ASSISTANT_PLUGIN_ID, id: workId }, actor_id: original.actor_id,
      project_id: project.project_id, executor: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
        installation_generation: ASSISTANT_INSTALL_ID, role_id: original.delegated_by ? "assistant-delegated" : "assistant" } };
    const state = await adapter.delegations.read(subject);
    assert.equal(state?.lifecycle, "ended");
    const assertCurrent = () => assert.equal(store.get("web-user", workId).archived, false);
    const fresh = await adapter.delegations.reopen(subject, { expected_version: state!.storage_version, mode: "confirm", scopes: [], expires_at: null }, {
      beforeEffect: assertCurrent, assertCurrent,
    });
    assert.notEqual(fresh.epoch, state!.epoch);
  };
  // As the Host does when it starts (attachSchedule): the Assistant serves the Home's continuation starter, so a parent whose
  // background subagent comes back after its round ended goes on when the runtime wakes it.
  const open = () => { service = openService(); service.continuations.attach(); };
  open();
  return { get service() { return service; }, restart: () => { service.continuations.close(); open(); service.subtaskReports.attach(); },
    restartHost: async () => { service.continuations.close(); await adapter.close(); ({ host, adapter } = await openHost()); open(); },
    grantAgain, store, project, flags, get adapter() { return adapter; }, queue, home, parentBodies, close: async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); } };
}

test("a sub-task the person put away still counts for the work that handed it out: its tokens and its place among the limit; it takes no follow-up until the person restores it, then the stop reaches it", { timeout: 60_000 }, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await delegationFixture(t, [() => reply({ name: "delegate-work", input: { title: "起草", brief: "起草一段话。", acceptance: "一段话" } }), () => reply(undefined, "已交给子任务。")],
    async (round, signal) => {
      // The first round answers at once; a later one (after a follow-up) takes its time and gives up when stopped.
      if (round > 0) await Promise.race([held, new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      return reply(undefined, "草稿。");
    });
  try {
    const sent = await f.service.send({ text: "分给子任务起草", request_id: "req-delegation-archived" }, { project_ref: f.project });
    // The parent ended without checking on its sub-task, so the result comes back to it in one more round of its own
    // (specs/prologue-adoption §4.6): the parent's round, the sub-task's, and that hand-back round.
    const parent = await until(async () => { const view = await f.service.read(sent.work.work_id); return view.work.state === "completed" && view.rounds.length === 2 && view.delegated?.[0]?.state === "completed" ? view : undefined; }, "child done, handed back");
    const childId = parent.delegated![0]!.work_id;
    const displayed = await Promise.all((["zh", "en", "ja"] as const).map(locale =>
      runWithLocale(locale, async () => (await f.service.read(sent.work.work_id)).rounds[1]!.text)));
    assert.equal(new Set(displayed).size, 3, "a returned result is drawn in the reader's language");
    assert.ok(displayed.every(text => text.includes("起草")));
    assert.ok(displayed.every(text => !JSON.stringify(f.parentBodies).includes(text)));
    assert.equal(f.store.rounds(sent.work.work_id)[1]!.text, "起草");
    const before = (await f.service.read(sent.work.work_id)).usage!;
    assert.ok(before.tokens > 0 && before.rounds === 3, JSON.stringify(before));

    await f.service.archive(childId, true);
    assert.equal((await f.service.read(sent.work.work_id)).delegated, undefined, "the board no longer shows a sub-task put away");
    assert.deepEqual((await f.service.read(sent.work.work_id)).usage, before, "its tokens and rounds still count toward the work's cap");

    // There is no cap on how many a work hands out in all (specs/work-line/contract-design.md §10): with six there already,
    // some put away, a seventh still starts.
    const made = [childId];
    for (let index = 0; index < 5; index++) {
      const extra = f.store.create({ actor_id: "web-user", title: `子任务 ${index}`, scope: "board", origin: null, project_ref: f.project,
        delegated_by: { taskboard_id: f.store.get("web-user", sent.work.work_id).taskboard_id!, node_id: `p-extra-${index}`, title: sent.work.title, acceptance: "完成" } });
      made.push(extra.work_id);
    }
    for (const id of made.slice(1, 3)) await f.service.archive(id, true);
    const delegation = f.service.delegation(f.store.get("web-user", sent.work.work_id))!;
    // (No round of the work runs here, so the hand-out itself may be refused for that; what matters is that the count is not why.)
    await delegation.start({ title: "第七个", brief: "再来一个。", acceptance: "完成" }).then(() => undefined, (error: unknown) => assert.notEqual((error as { code?: string }).code, "assistant.limit"));

    // Put away is the person's decision and archives its execution session with it: the work that handed it out cannot set it going again.
    const rounds = f.store.rounds(childId).length;
    await assert.rejects(delegation.follow_up(childId, "再改改"), (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && error.kind === "invalid"
      && error.text_key === "workbench.assistant.error.subtask-archived" && error.details?.reason === "delegateArchived");
    assert.equal(f.store.rounds(childId).length, rounds, "a refused follow-up starts no round");
    assert.equal((await f.service.read(childId)).work.state, "completed");

    // Putting it back does not grant a new lifetime. After a fresh grant, the parent's stop still reaches it.
    await f.service.archive(childId, false);
    await assert.rejects(delegation.follow_up(childId, "再改改"), { code: "agent.delegation_ended" });
    assert.equal(f.store.rounds(childId).length, rounds);
    await f.grantAgain(childId);
    await delegation.follow_up(childId, "再改改");
    await until(async () => (await f.service.read(childId)).work.state === "running", "the sub-task runs again");
    const stopped = await f.service.control(sent.work.work_id, { kind: "stop" });
    assert.equal(stopped.work.state, "completed", "the parent's own finished round stays finished");
    const child = await until(async () => { const view = await f.service.read(childId); return ["stopped", "failed"].includes(view.work.state) ? view : undefined; }, "the put-away sub-task stopped");
    assert.equal(child.work.state, "stopped");
  } finally { release(); await f.close(); }
});

// PWA-128: no room for another sub-task is said as refused, not shown as running.
test("W2-18-A4-LIMITS-01 the personal active delegation budget counts only open sub-tasks", { timeout: 60_000 }, async t => {
  const f = await delegationFixture(t, [() => reply({ name: "delegate-work", input: { title: "起草", brief: "起草一段话。", acceptance: "一段话" } }), () => reply(undefined, "已交给子任务。")],
    async () => reply(undefined, "草稿。"));
  try {
    const sent = await f.service.send({ text: "分给子任务起草", request_id: "req-delegation-active" }, { project_ref: f.project });
    await until(async () => { const view = await f.service.read(sent.work.work_id); return view.work.state === "completed" && view.rounds.length === 2 && view.delegated?.[0]?.state === "completed" ? view : undefined; }, "child done, handed back");
    const parent = f.store.get("web-user", sent.work.work_id), works = f.adapter.collaboration!.boards!;
    const activeDelegations = 2;
    f.store.preferences.set("web-user", "budgets", JSON.stringify({ ...f.store.preferences.budgets("web-user"), activeDelegations }));
    for (let index = 0; index < activeDelegations; index++) {
      const node_id = `p-going-${index}`;
      await works.add({ taskboard_id: parent.taskboard_id!, node_id, session_id: parent.session_id!, title: `子任务 ${index}` });
      f.store.create({ actor_id: "web-user", title: `子任务 ${index}`, scope: "board", origin: null, project_ref: f.project,
        delegated_by: { taskboard_id: parent.taskboard_id!, node_id, title: parent.title, acceptance: "完成" } });
    }
    await assert.rejects(f.service.delegation(f.store.get("web-user", sent.work.work_id))!.start({ title: "再来一个", brief: "再来一个。", acceptance: "完成" }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.limit");
    assert.equal(f.store.delegatedBy("web-user", parent).length, activeDelegations + 1, "the refused one left no work behind");
  } finally { await f.close(); }
});

// W2-18-DELEGATION-PLACED-01: the person's own round in a finished sub-task stands on a new step under it. A round that
// does not start ends that step again, so the part is not left "still working": its place among the limit is free and
// its delegating work is handed back to again.
test("W2-18-DELEGATION-PLACED-01: a round in a finished sub-task that does not start leaves no open step behind", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "交出去了，等它交回。"),
  ], async round => { if (round > 0) await held.promise; return reply(undefined, `第 ${round + 1} 段文字。`); });
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "req-placed-refused" }, { project_ref: f.project });
    const handedBack = (rounds: number) => until(async () => f.store.rounds(sent.work.work_id).length === rounds && (await f.service.read(sent.work.work_id)).work.state === "completed", `hand-back round ${rounds}`);
    await handedBack(2);
    const parent = f.store.get("web-user", sent.work.work_id), childId = f.store.delegatedBy("web-user", parent)[0]!.work_id;
    f.flags.model = false;
    await assert.rejects(inAssistantPage("zh", () => f.service.send({ work_id: childId, text: "再改一下", request_id: "req-placed-refused-child" }, { project_ref: f.project })), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    f.flags.model = true;
    const nodes = await f.adapter.collaboration!.boards!.read(parent.taskboard_id!);
    assert.deepEqual(nodes.filter(node => node.node_id !== "work" && !["succeeded", "failed", "cancelled"].includes(node.state)).map(node => node.node_id), [], "no step of the part is left open");
    assert.equal(nodes.find(node => /\.r1$/.test(node.node_id))?.state, "cancelled", "the round's own step ended again");
    // Its place is free: the limit's three parts can be handed out, all held running.
    const delegation = f.service.delegation(parent)!;
    for (const title of ["A", "B", "C"]) await delegation.start({ title, brief: "写一段。", acceptance: "一段文字" });
    held.resolve();
    // Its delegating work is handed back to again. A part that lands ahead of the others goes back early (§6.0n), so the
    // three may come back in one round or more; every one of them comes back, and the work ends with all of them back.
    await until(async () => {
      const later = f.store.rounds(sent.work.work_id).slice(2);
      return later.length >= 1 && ["A", "B", "C"].every(title => later.some(one => one.written_by === "host" && one.text.includes(title)))
        && later.at(-1)!.written_by === "host" && (await f.service.read(sent.work.work_id)).work.state === "completed";
    }, "the three parts handed back");
  } finally { held.resolve(); await f.close(); }
});

// W2-18-DELEGATION-PLACED-02 (BL-154): two sends in a finished sub-task at once. The first adds the step both stand on and
// then fails before it starts; the second found the step open and went on with it. The first does not end it under it.
test("W2-18-DELEGATION-PLACED-02: a round that does not start leaves alone the step another round of the same session went on with", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>(), failing = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "交出去了，等它交回。"),
  ], async round => { if (round > 0) await held.promise; return reply(undefined, `第 ${round + 1} 段文字。`); });
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "req-placed-shared" }, { project_ref: f.project });
    await until(async () => f.store.rounds(sent.work.work_id).length === 2 && (await f.service.read(sent.work.work_id)).work.state === "completed", "handed back");
    const parent = f.store.get("web-user", sent.work.work_id), childId = f.store.delegatedBy("web-user", parent)[0]!.work_id;
    const steps = async () => (await f.adapter.collaboration!.boards!.read(parent.taskboard_id!)).filter(node => /\.r\d+$/.test(node.node_id));
    const interrupted = new Error("Temporary turn failure");
    let first = true;
    f.flags.partBeforeStart = async () => { if (!first) return; first = false; stopped.resolve(); await failing.promise; throw interrupted; };
    const a = f.service.send({ work_id: childId, text: "再改一下", request_id: "req-placed-shared-a" }, { project_ref: f.project });
    a.catch(() => undefined);
    await stopped.promise;
    await f.service.send({ work_id: childId, text: "再加一句", request_id: "req-placed-shared-b" }, { project_ref: f.project });
    await until(async () => (await steps())[0]?.state === "running", "the second round runs on the step the first added");
    failing.resolve();
    // The round the second one superseded is no longer the send in charge: its own failure reaches its caller as it was raised.
    await assert.rejects(a, (error: unknown) => error === interrupted);
    assert.deepEqual((await steps()).map(step => [step.node_id.replace(/^.*\./, ""), step.state]), [["r1", "running"]], "one step for both rounds, still the second round's");
    held.resolve();
    await until(async () => (await steps())[0]?.state === "succeeded", "it ends as the second round did");
  } finally { held.resolve(); failing.resolve(); await f.close(); }
});

test("a sub-task whose first round cannot start is not left behind: no idle orphan, and failed starts do not use up the slots", { timeout: 60_000 }, async t => {
  const f = await delegationFixture(t, [], async () => reply(undefined, "草稿。"));
  try {
    // A work's graph is opened before its first round: the round that delegates has one.
    const sent = await f.service.send({ text: "总任务", request_id: "req-delegation-orphan" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "parent's own round");
    const parent = f.store.get("web-user", sent.work.work_id);
    const delegation = f.service.delegation(parent)!;
    f.flags.model = false;
    // Seven failed starts: each says why, none is told the six are used up.
    for (let attempt = 0; attempt < 7; attempt++) {
      await assert.rejects(delegation.start({ title: `子任务 ${attempt}`, brief: "做一点。", acceptance: "完成" }), (error: unknown) => error instanceof ActionError && error.code === "actions.model_required" && error.text_key === "common.error.model-required");
    }
    assert.deepEqual(f.store.delegatedBy("web-user", parent), [], "no orphan is left on the board");
    // WG-04: nor on the graph — a part that never started leaves no step that still has something to do.
    const nodes = await f.adapter.collaboration!.boards!.read(parent.taskboard_id!);
    assert.deepEqual(nodes.filter(node => node.node_id !== "work" && !["succeeded", "failed", "cancelled"].includes(node.state)), []);
    assert.deepEqual(f.store.list("web-user", { archived: true }).concat(f.store.list("web-user")).map(work => work.work_id), [parent.work_id], "nor anywhere else");
    f.flags.model = true;
    const started = await delegation.start({ title: "能开始的", brief: "做一点。", acceptance: "完成" });
    assert.equal(f.store.delegatedBy("web-user", parent).length, 1);
    assert.equal(started.title, "能开始的");
  } finally { await f.close(); }
});


/** A work's root on its own graph: what it waits for, and the continuation its next round takes up (§6.0n). */
const rootOf = async (f: Awaited<ReturnType<typeof delegationFixture>>, workId: string) =>
  (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", workId).taskboard_id!)).find(node => node.node_id === "work")!;

for (const stage of ["authority", "before-start", "sdk-prepared-start"] as const) test(`W2-18-HANDBACK-CURRENT-01: archive during ${stage} prevents an automatic accepted run`, { timeout: 60_000 }, async t => {
  const childWaiting = Promise.withResolvers<void>(), finishChild = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let parentCalls = 0;
  const f = await delegationFixture(t, [
    () => { parentCalls++; return reply({ name: "delegate-work", input: { title: "Draft", brief: "写出一段交回的文字。", acceptance: "一段文字" } }); },
    () => { parentCalls++; return reply(undefined, "子任务正在写。等它交回。" ); },
    () => { parentCalls++; return reply(undefined, "恢复后已核对交回的完整文字。"); },
  ], async () => { childWaiting.resolve(); await finishChild.promise; return reply(undefined, "已交回的一段完整文字。"); });
  try {
    const sent = await f.service.send({ text: "委托起草并等它交回", request_id: "handback-archive-" + stage }, { project_ref: f.project });
    await childWaiting.promise;
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "parent finishes before child");
    const before = f.store.get("web-user", sent.work.work_id); assert.ok(before.session_id);
    const beforeSession = await f.adapter.readSession({ runtime_id: "prologue", session_id: before.session_id }); assert.equal(beforeSession.runs.length, 1);
    if (stage === "authority") f.flags.beforeAuthority = async () => { entered.resolve(); await release.promise; };
    else if (stage === "before-start") f.flags.beforeStart = async () => { entered.resolve(); await release.promise; };
    else {
      const inspector = createNodeHost({ storageRoot: join(f.home, "sdk") });
      const indexKind = "molis-agent-index-" + createHash("sha256").update("system.assistant-delegation-fixture-test").digest("hex").slice(0, 24);
      let armed = false, held = false;
      f.flags.assertBeforeStart = () => {
        // The SDK's commit frame can sit deeper than V8's default ten frames (the SDK's own run journal sits between), so read the whole stack.
        const limit = Error.stackTraceLimit; Error.stackTraceLimit = Infinity;
        const stack = new Error().stack ?? ""; Error.stackTraceLimit = limit;
        if(!armed || !/[\\/]session[\\/]core[\\/]session\.js/.test(stack))return;
        armed=false;
        // The real SDK Session commit calls this original authority checker synchronously.
        // Archive in that checker; the hand-back's final guard must reject before SDK acceptance.
        f.store.update("web-user",sent.work.work_id,null,{archived:true});
      };
      f.flags.beforeStart = async () => {
        const bytes = await inspector.storage.readSecure({ kind: indexKind, id: before.session_id! });
        const prepared = JSON.parse(new TextDecoder().decode(bytes)); bytes.fill(0);
        if (!held && prepared.attempts.length > beforeSession.runs.length && !prepared.attempts.at(-1).run_id) {
          held = true; entered.resolve(); await release.promise; armed = true;
        }
      };
    }
    finishChild.resolve(); await entered.promise;
    if (stage !== "sdk-prepared-start") await f.service.archive(sent.work.work_id, true);
    release.resolve();
    await until(() => f.service.notices.notices(null).some(notice => notice.kind === "needs-decision" && noticeText(notice).includes("没有自动接着做")), "cancelled hand-back settles");
    const after = await f.adapter.readSession({ runtime_id: "prologue", session_id: before.session_id });
    assert.deepEqual(after.runs, beforeSession.runs, "the actual SDK accepted no hand-back run");
    assert.equal(f.store.rounds(sent.work.work_id).length, 1); assert.equal(f.store.get("web-user", sent.work.work_id).archived, true);
    assert.equal(parentCalls, 2, "no automatic model inference was dispatched");
    // Archiving ends the conversation (§5.9 #32): its open cells, the work's root among them, are cancelled with what they waited for.
    // A hand-back refused only at the SDK's commit (no archive through the service) leaves the continuation for the work's next round.
    assert.equal((await rootOf(f, sent.work.work_id)).continuation?.state, stage === "sdk-prepared-start" ? "eligible" : "cancelled", "a rejected hand-back starts nothing by itself");
    f.flags.beforeAuthority = undefined; f.flags.beforeStart = undefined; f.flags.assertBeforeStart = undefined;
    await f.service.archive(sent.work.work_id, false);
    if (stage !== "sdk-prepared-start") {
      await assert.rejects(f.service.send({ work_id: sent.work.work_id, text: "尝试继续", request_id: "handback-without-grant-" + stage }, { project_ref: f.project }), { code: "agent.delegation_ended" });
      assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id: before.session_id })).runs.length, 1);
      await f.grantAgain(sent.work.work_id);
    }
    await f.service.send({ work_id: sent.work.work_id, text: "恢复后核对子任务交回的结果", request_id: "handback-resume-" + stage }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "explicit resumed round completes");
    assert.equal(f.store.rounds(sent.work.work_id).length, 2);
    // Refused once the SDK had committed the start, the continuation's key starts nothing else: set aside, the round goes on without it.
    // Archived and restored, the work's round goes on without the hand-back the archive ended; what it brought is already in the session.
    assert.equal((await rootOf(f, sent.work.work_id)).continuation?.state, "cancelled", "the person's round goes on without the refused hand-back");
    assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id: before.session_id })).runs.length, 2);
    assert.equal(parentCalls, 3);
  } finally { finishChild.resolve(); release.resolve(); await f.close(); }
});


for (const change of ["stop", "new-round"] as const) test(`W2-18-HANDBACK-CURRENT-02: ${change} invalidates an older prepared hand-back`, { timeout: 60_000 }, async t => {
  const waiting = Promise.withResolvers<void>(), childRelease = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段交回。", acceptance: "一段文字" } }),
    () => reply(undefined, "主任务先收工，等子任务交回。"),
    () => reply(undefined, "按用户的新要求核对子任务并完成。"),
  ], async () => { waiting.resolve(); await childRelease.promise; return reply(undefined, "子任务的固定交回文字。"); });
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "handback-current-" + change }, { project_ref: f.project });
    await waiting.promise; await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed");
    const parent = f.store.get("web-user", sent.work.work_id); assert.ok(parent.session_id);
    f.flags.beforeAuthority = async () => { entered.resolve(); await release.promise; };
    childRelease.resolve(); await entered.promise; f.flags.beforeAuthority = undefined;
    if (change === "stop") await f.service.control(parent.work_id, { kind: "stop" });
    else {
      await f.service.send({ work_id: parent.work_id, text: "按我这次新要求继续核对", request_id: "new-parent-round" }, { project_ref: f.project });
      await until(async () => (await f.service.read(parent.work_id)).work.state === "completed");
    }
    release.resolve();
    await until(() => f.service.notices.notices(null).some(notice => noticeText(notice).includes("没有自动接着做")), "old hand-back refused");
    assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id: parent.session_id })).runs.length, change === "stop" ? 1 : 2);
    if (change === "stop") {
      // The person's stop takes what came back off the work's next round (cancelled: the SDK's board has no hold the Host can set).
      assert.equal((await rootOf(f, parent.work_id)).continuation?.state, "cancelled", "the person's stop takes the hand-back off");
      await assert.rejects(f.service.send({ work_id: parent.work_id, text: "尝试继续", request_id: "stopped-handback-without-grant" }, { project_ref: f.project }), { code: "agent.delegation_ended" });
      assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id: parent.session_id })).runs.length, 1);
      await f.grantAgain(parent.work_id);
      await f.service.send({ work_id: parent.work_id, text: "现在由我明确要求继续核对交回结果", request_id: "resume-stopped-handback" }, { project_ref: f.project });
      await until(async () => (await f.service.read(parent.work_id)).work.state === "completed");
    }
    assert.equal(f.store.rounds(parent.work_id).length, 2);
    assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id: parent.session_id })).runs.length, 2, "only the person's current continuation was accepted");
    // The new round took the continuation up; one the stop took off stays off (a new wait replaces it).
    assert.equal((await rootOf(f, parent.work_id)).continuation?.state, change === "stop" ? "cancelled" : "started");
  } finally { childRelease.resolve(); release.resolve(); await f.close(); }
});

// The current caller refuses the hand-back only once it holds the continuation (§6.0n): the continuation is given back,
// the person is told, and the hand-back is not started again by itself; the work's next round takes it up.
test("W2-18-HANDBACK-CURRENT-03: a hand-back refused after it took the continuation up is told once and not started again by itself", { timeout: 60_000 }, async t => {
  const childWaiting = Promise.withResolvers<void>(), finishChild = Promise.withResolvers<void>();
  let parentCalls = 0, refused = 0;
  const f = await delegationFixture(t, [
    () => { parentCalls++; return reply({ name: "delegate-work", input: { title: "Draft", brief: "写出一段交回的文字。", acceptance: "一段文字" } }); },
    () => { parentCalls++; return reply(undefined, "子任务正在写。等它交回。"); },
    () => { parentCalls++; return reply(undefined, "已核对交回的文字。"); },
  ], async () => { childWaiting.resolve(); await finishChild.promise; return reply(undefined, "已交回的一段完整文字。"); });
  try {
    const sent = await f.service.send({ text: "委托起草并等它交回", request_id: "handback-refused-once" }, { project_ref: f.project });
    await childWaiting.promise;
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "parent finishes before child");
    f.flags.beforeStart = async () => { if (!refused && (await rootOf(f, sent.work.work_id)).continuation?.state === "claimed") { refused++; throw new Error("这一刻不能开始"); } };
    finishChild.resolve();
    await until(() => f.service.notices.notices(null).some(notice => noticeText(notice).includes("没有自动接着做")), "the refused hand-back is told");
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(refused, 1);
    assert.equal(f.store.rounds(sent.work.work_id).length, 1, "not started again by itself");
    assert.equal(parentCalls, 2);
    assert.equal((await rootOf(f, sent.work.work_id)).continuation?.state, "eligible", "given back for the work's next round");
    f.flags.beforeStart = undefined;
    await f.service.send({ work_id: sent.work.work_id, text: "核对子任务交回的结果", request_id: "handback-refused-once-next" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed" && f.store.rounds(sent.work.work_id).length === 2, "the person's round");
    assert.equal((await rootOf(f, sent.work.work_id)).continuation?.state, "started", "the person's round took it up");
    assert.equal(parentCalls, 3);
  } finally { finishChild.resolve(); await f.close(); }
});

test("a long child report reaches the parent with a readable reference bound to its accepted run", { timeout: 60_000 }, async t => {
  const report = "追加説明\n" + "段落🟢\n".repeat(1_200) + "原稿の終わり";
  const script = [
    () => reply({ name: "delegate-work", input: { title: "起草", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "等待。"),
  ];
  const f = await delegationFixture(t, script, async round => reply(undefined, round ? report : "初稿"));
  try {
    const parent = await f.service.send({ text: "委托起草", request_id: "long-report-parent" }, { project_ref: f.project });
    await until(async () => { const view = await f.service.read(parent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "first hand-back");
    const root = f.store.get("web-user", parent.work.work_id);
    const child = f.store.delegatedBy("web-user", root)[0]!;
    const binding = (await f.service.readSubtask(child.work_id)).binding!;
    const notices: string[] = [];
    const notify = f.adapter.inputs.notify!.bind(f.adapter.inputs);
    t.mock.method(f.adapter.inputs as Required<Pick<typeof f.adapter.inputs, "notify">>, "notify", async (...args: Parameters<typeof notify>) => {
      const receipt = await notify(...args);
      notices.push(args[0].text);
      return receipt;
    });
    const request_id = "long-report-child", text = "请展开论证。";
    const continued = await f.service.send({ work_id: child.work_id, request_id, text, subtask: { binding, operation: "continue" } },
      { project_ref: f.project, original_input: { input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
    await until(async () => (await f.adapter.read({ session_id: binding.run.session_id, run_id: continued.run_id! })).phase === "completed", "child's final report");
    f.service.subtaskReports.kick(child.work_id);
    await f.service.subtaskReports.idle();
    const range = { work_id: child.work_id, request_id, run_id: continued.run_id!, offset: 0 };
    const before = f.parentBodies.length;
    const requestReport = (report: typeof range) => () => reply({ name: "check-delegated-work", input: { report } });
    script[before] = requestReport({ ...range, run_id: binding.run.run_id });
    script[before + 1] = requestReport({ ...range, request_id: "long-report-parent" });
    script[before + 2] = requestReport({ ...range, offset: report.length + 1 });
    const offset = "追加説明\n".length;
    script[before + 3] = requestReport({ ...range, offset });
    await f.service.send({ work_id: root.work_id, text: "核对更新", request_id: "long-report-read" }, { project_ref: f.project });
    await until(() => f.parentBodies.length >= before + 5, "the parent reads the tail through the report tool");
    const first = roundParts(f.parentBodies[before]!).data;
    assert.ok(notices.some(notice => notice.includes(report)), "the whole report goes with the notice");
    assert.ok(first.includes(range.run_id) && first.includes("追加説明") && first.includes("原稿の終わり"));
    const registry = homePrompts(f.home);
    for (const [index, code, id] of [
      [1, "assistant.not_found", "no-report"], [2, "assistant.scope", "delegate-scope"], [3, "assistant.invalid", "report-range"],
    ] as const) {
      const result = JSON.stringify(JSON.parse(f.parentBodies[before + index]!).messages.at(-1));
      const prompt = registry.inForce("system:agent-host", `tool.feedback.${id}`);
      assert.ok(result.includes(code), code);
      assert.ok(result.includes(prompt.body), id);
      assert.ok(!result.includes("原稿の終わり"));
      assert.equal(registry.uses(`system:agent-host/tool.feedback.${id}`).length, 1);
    }
    const messages = JSON.parse(f.parentBodies[before + 4]!).messages;
    assert.equal(toolField(messages, "text"), report.slice(offset));
    assert.equal(toolField(messages, "next"), null);
    const read = f.service.delegation(root)!.readReport!;
    assert.deepEqual(await read(range), { text: report, next: null });
    const length = report.length - "原稿の終わり".length;
    assert.deepEqual(await read({ ...range, length }), { text: report.slice(0, length), next: length });
    await assert.rejects(read({ ...range, run_id: binding.run.run_id }), { code: "assistant.not_found" });
    const other = f.store.create({ actor_id: "web-user", title: "他の仕事", scope: root.scope.project_id, project_ref: f.project, origin: null });
    await assert.rejects(f.service.delegation(other)!.readReport!({ ...range }), { code: "assistant.scope" });
  } finally { await f.close(); }
});

test("SAI-03/04/05/07/08/10: Work child input binds the original execution; a lost receipt is queried without resending and a completed continuation replays", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(); let childCalls = 0;
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "起草", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "等待子任务。"),
  ], async (round, signal) => {
    childCalls++;
    if (round > 0) await Promise.race([held.promise, new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
    return reply(undefined, `草稿 ${round + 1}`);
  });
  const caller = (id: string, text: string) => ({ project_ref: f.project, original_input: {
    input_id: id, text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
  } });
  try {
    const parent = await f.service.send({ text: "委托起草", request_id: "req-b59-work-parent" }, { project_ref: f.project });
    await until(async () => { const view = await f.service.read(parent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" && view.delegated?.[0]?.state === "completed"; }, "first child and hand-back completed");
    const child = f.store.delegatedBy("web-user", f.store.get("web-user", parent.work.work_id))[0]!;
    const original = (await f.service.readSubtask(child.work_id)).binding!;
    const notify = f.adapter.inputs.notify!.bind(f.adapter.inputs), notices: Array<{ text: string; notification_id: string }> = [];
    const faults = ["before", "after"];
    t.mock.method(f.adapter.inputs as Required<Pick<typeof f.adapter.inputs, "notify">>, "notify", async (...args: Parameters<typeof notify>) => {
      const fault = faults.shift();
      if (fault === "before") throw new Error("notification transport unavailable before acceptance");
      const result = await notify(...args); notices.push({ text: args[0].text, ...result });
      if (fault === "after") throw new Error("notification response lost after acceptance");
      return result;
    });
    const request_id = "req-b59-work-continue", text = "只继续这项子任务";
    const input = { work_id: child.work_id, request_id, text, subtask: { binding: original, operation: "continue" as const } };
    const continued = await f.service.send(input, caller(request_id, text));
    assert.equal(continued.work.session_id, original.run.session_id);
    assert.notEqual(continued.run_id, original.run.run_id);
    await f.service.subtaskReports.idle();
    assert.equal(notices.length, 0, "a failed report does not roll back or repeat the accepted child input");
    f.restart(); await f.service.subtaskReports.idle();
    assert.equal(notices.length, 1, "a fresh service finds the accepted input from its original owner");
    f.restart(); await f.service.subtaskReports.idle();
    assert.equal(new Set(notices.map(one => one.notification_id)).size, 1, "recovery after a lost report receipt keeps its original envelope");
    await until(() => childCalls === 2, "the second child attempt is running");
    const active = (await f.service.readSubtask(child.work_id)).binding!;
    await assert.rejects(f.service.control(child.work_id, { kind: "stop", request_id: "req-b59-stale-stop", subtask: original }), (error: unknown) => error instanceof ActionError && error.code === "assistant.stale");
    assert.equal((await f.adapter.read(active.run)).phase, "running", "an old stop never targets the new Run");
    const send = f.adapter.inputs.send.bind(f.adapter.inputs);
    let sends = 0;
    t.mock.method(f.adapter.inputs, "send", async (...args: Parameters<typeof send>) => { sends++; await send(...args); throw new Error("response lost after owner accepted"); });
    const supplementId = "req-b59-work-supplement", supplement = "保留这句原话";
    await assert.rejects(f.service.send({ work_id: child.work_id, request_id: supplementId, text: supplement, subtask: { binding: active, operation: "send" } }, caller(supplementId, supplement)),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.pending_request");
    assert.equal((await f.service.checkSubtaskRequest(child.work_id, supplementId)).state, "applied");
    await assert.rejects(f.service.send({ work_id: child.work_id, request_id: supplementId, text: supplement, subtask: { binding: active, operation: "send" } }, caller(supplementId, supplement)),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.pending_request");
    assert.equal(sends, 1, "checking and repeating the pending request never resends");
    const originalInput = await f.adapter.inputs.findByKey!(active.run.session_id, `send.${supplementId}`);
    assert.equal(originalInput?.state, "run");
    assert.equal(originalInput?.state === "run" ? originalInput.receipt.original?.text ?? originalInput.text : undefined, supplement);
    await f.service.control(child.work_id, { kind: "stop", request_id: "req-b59-current-stop", subtask: active });
    assert.equal((await f.service.checkSubtaskRequest(child.work_id, "req-b59-current-stop")).state, "applied");
    await f.service.control(child.work_id, { kind: "stop", request_id: "req-b59-current-stop", subtask: active });
    const replay = await f.service.send(input, caller(request_id, text));
    assert.equal(replay.run_id, continued.run_id); assert.equal(childCalls, 2, "replaying the old accepted continue starts nothing");
    await until(() => notices.some(one => one.text.includes("ended with status") && one.text.includes(active.run.run_id)), "the original child result was reported");
    await f.service.subtaskReports.idle();
    assert.equal(new Set(notices.map(one => one.notification_id)).size, 3, "original start, supplement and result each keep one envelope");
    assert.equal(f.store.rounds(parent.work.work_id).length, 2, "human continuation and stop never start the parent");
    const results = f.service.notices.notices(null).filter(one => one.work_id === parent.work.work_id && one.kind === "result");
    assert.equal(results.length, 1, "the closed parent entry retains the child's new result");
    assert.match(noticeText(results[0]!), /起草.*新进展/u);
    f.service.notices.settleNotices({ notice_id: results[0]!.notice_id }, "seen");
    f.restart(); await f.service.subtaskReports.idle();
    assert.equal(f.service.notices.notices(null).filter(one => one.work_id === parent.work.work_id && one.kind === "result").length, 0, "replaying original reports does not replay read news");
    assert.equal(f.store.rounds(parent.work.work_id).length, 2, "restoring the result notice never restarts the parent");
    const parentNext = await f.service.send({ work_id: parent.work.work_id, text: "现在核对子任务更新", request_id: "req-b59-parent-explicit" }, { project_ref: f.project });
    await until(async () => (await f.service.read(parent.work.work_id)).rounds.some(round => round.run_id === parentNext.run_id && round.phase === "completed"), "explicit parent round completed");
    assert.match(f.parentBodies.at(-1)!, new RegExp(active.run.run_id));
    assert.match(f.parentBodies.at(-1)!, new RegExp(request_id));
    assert.match(f.parentBodies.at(-1)!, new RegExp(originalInput!.ref.input_id));
  } finally { held.resolve(); await f.close(); }
});

for (const scenario of ["live observer", "restore read fails", "natural finish after disconnect", "permission commit disconnected"]) test(`a delayed stop receipt stays checkable across a restart and never stops the next child run (${scenario})`, { timeout: 60_000 }, async t => {
  const outage = scenario === "restore read fails";
  const release = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => reply({ name: "delegate-work", input: { title: "起草", brief: "写一段。", acceptance: "一段文字" } }), () => reply(undefined, "等待子任务。")],
    async (round, signal) => {
      if (round > 0) await Promise.race([release.promise, new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      return reply(undefined, `草稿 ${round}`);
    });
  try {
    const parent = await f.service.send({ text: "委托起草", request_id: "stop-late-parent" }, { project_ref: f.project });
    const child = await until(async () => {
      const view = await f.service.read(parent.work.work_id);
      return view.rounds.length === 2 && view.work.state === "completed" && view.delegated?.[0]?.state === "completed" ? view.delegated[0] : undefined;
    });
    const work_id = child.work_id;
    const more = async (id: string) => {
      const binding = (await f.service.readSubtask(work_id)).binding!;
      return f.service.send({ work_id, request_id: id, text: id, subtask: { binding, operation: "continue" } }, { project_ref: f.project,
        original_input: { input_id: id, text: id, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
    };
    await more("stop-late-first");
    const subtask = (await f.service.readSubtask(work_id)).binding!;
    const { run } = subtask, request_id = "stop-late-request";
    const request = { kind: "stop" as const, request_id, subtask };
    const read = f.adapter.read.bind(f.adapter), observe = f.adapter.observe.bind(f.adapter), control = f.adapter.control.bind(f.adapter);
    const running = await read(run);
    assert.equal(running.phase, "running");
    if (scenario === "live observer") {
      const check = (id: string) => f.service.subtaskReports.checkStop(work_id, id, { beforeEffect() {}, assertCurrent() {} });
      assert.equal((await check("unseen-request")).state, "unknown");
      for (const stage of ["before", "read", "commit", "busy"]) {
        const page = new AbortController(), request_id = `stop-cut-${stage}`;
        const current = () => page.signal.throwIfAborted();
        if (stage === "before") page.abort();
        let inside = false;
        const enter = t.mock.method(f.adapter, "control", async (ref: AgentRunRef, command: AgentRunControl) => {
          inside = true;
          if (stage === "commit") page.abort();
          return control(ref, command);
        });
        const interrupt = t.mock.method(f.adapter, "read", async (ref: AgentRunRef) => {
          if (inside && stage === "read") throw new Error("The original run is unavailable");
          return read(ref);
        });
        const unlock = stage === "busy" ? f.store.permissionTransitions.holdWorkPermissions([work_id]) : undefined;
        try {
          const expected = stage === "before" ? { name: "AbortError" }
            : { code: stage === "busy" ? "assistant.state" : "assistant.pending_request" };
          await assert.rejects(f.service.control(work_id, { ...request, request_id }, { beforeEffect: current, assertCurrent: current }), expected);
          assert.equal((await check(request_id)).state, "not-applied", stage);
        } finally { unlock?.(); enter.mock.restore(); interrupt.mock.restore(); }
        assert.equal(inside, stage === "read" || stage === "commit");
        assert.equal((await read(run)).phase, "running");
        assert.equal((await f.service.read(work_id)).work.state, "running", stage);
        assert.equal((await check(request_id)).state, "not-applied", stage);
      }
    }
    let hidden = false, stops = 0;
    const delayed = new Set<Parameters<typeof observe>[1]>();
    let acknowledged = false, heldAtReceipt = false, failRestore = false;
    t.mock.method(f.adapter, "read", async (ref: AgentRunRef) => {
      if (ref.run_id !== run.run_id) return read(ref);
      if (failRestore) { failRestore = false; throw new Error("Original run temporarily unavailable"); }
      if (acknowledged) {
        acknowledged = false;
        heldAtReceipt = f.store.requests.pendingStops("web-user", work_id).some(stop => stop.run.run_id === ref.run_id && !!stop.epoch);
      }
      return hidden ? running : read(ref);
    });
    t.mock.method(f.adapter, "observe", (ref: AgentRunRef, listener: Parameters<typeof observe>[1]) => {
      const unsubscribe = observe(ref, view => {
        if (hidden && ref.run_id === run.run_id) delayed.add(listener);
        else listener(view);
      });
      return () => { delayed.delete(listener); unsubscribe(); };
    });
    t.mock.method(f.adapter, "control", async (ref: AgentRunRef, command: AgentRunControl) => {
      if (command.kind === "stop") { stops++; hidden = true; }
      const result = await control(ref, command);
      if (command.kind === "stop") acknowledged = true;
      return result;
    });
    if (!outage) {
      const page = new AbortController(), left = "stop-before-dispatch";
      const effect = f.adapter.withEffect.bind(f.adapter);
      const begin = f.adapter.delegations.beginEnd.bind(f.adapter.delegations);
      const beforeCommit = scenario === "permission commit disconnected";
      const interrupt = beforeCommit
        ? t.mock.method(f.adapter.delegations, "beginEnd", (...[subject, epoch, reason, guard]: Parameters<typeof begin>) =>
          begin(subject, epoch, reason, { ...guard, beforeEffect: () => { page.abort(); return guard.beforeEffect(); } }))
        : t.mock.method(f.adapter, "withEffect", async <T>(fence: Parameters<typeof effect>[0], operation: () => Promise<T>) => {
          page.abort();
          return effect(fence, operation);
        });
      const current = () => page.signal.throwIfAborted();
      await assert.rejects(f.service.control(work_id, { ...request, request_id: left }, { beforeEffect: current, assertCurrent: current }),
        { code: "assistant.pending_request" });
      interrupt.mock.restore();
      assert.equal(page.signal.aborted, true);
      assert.equal(stops, 0);
      assert.equal((await f.service.read(work_id)).work.state, "running", "the work is still running when stop never reached the executor");
      if (beforeCommit) {
        const refused = new ActionError("assistant.scope", "The page lost permission", { text_key: "" });
        await assert.rejects(f.service.subtaskReports.checkStop(work_id, left, {
          beforeEffect() { throw refused; }, assertCurrent() {},
        }), error => error === refused);
        assert.equal((await f.service.checkSubtaskRequest(work_id, left)).state, "unknown", "the read alone cannot close an interrupted permission change");
        assert.equal(stops, 0);
      }
      const result = await f.service.subtaskReports.checkStop(work_id, left, { beforeEffect() {}, assertCurrent() {} });
      assert.equal(result.state, "not-applied", "a verified non-dispatch permits a fresh stop");
      if (scenario === "natural finish after disconnect" || beforeCommit) {
        if (!beforeCommit) { failRestore = true; f.restart(); }
        await f.service.subtaskReports.idle();
        assert.equal(failRestore, false);
        release.resolve();
        await until(async () => (await read(run)).phase === "completed");
        assert.equal((await f.service.subtaskReports.checkStop(work_id, left, { beforeEffect() {}, assertCurrent() {} })).state, "not-applied");
        await f.service.subtaskReports.idle();
        await f.grantAgain(work_id);
        assert.equal((await f.service.subtaskReports.checkStop(work_id, left, { beforeEffect() {}, assertCurrent() {} })).state, "not-applied");
        assert.equal((await f.service.read(work_id)).work.state, "completed");
        const next = await more("after-checked-nondispatch");
        assert.equal((await f.service.subtaskReports.checkStop(work_id, left, { beforeEffect() {}, assertCurrent() {} })).state, "not-applied");
        assert.equal((await f.service.readSubtask(work_id)).binding!.run.run_id, next.run_id);
        assert.equal(stops, 0);
        return;
      }
    }
    await assert.rejects(f.service.control(work_id, request), { code: "assistant.pending_request" });
    assert.equal(heldAtReceipt, true, "the accepted stop is durable before waiting for its terminal event");
    assert.equal((await f.service.checkSubtaskRequest(work_id, request_id)).state, "unknown");
    await assert.rejects(f.service.control(work_id, request), { code: "assistant.pending_request" });
    // Lose the page and its subscriptions before the original terminal receipt becomes visible.
    await f.service.subtaskReports.idle();
    failRestore = outage;
    f.restart();
    await f.service.subtaskReports.idle();
    assert.equal(failRestore, false);
    assert.equal((await f.service.checkSubtaskRequest(work_id, request_id)).state, "unknown");
    assert.equal((await f.service.read(work_id)).work.state, "needs-check");
    const settled = await until(async () => {
      const view = await read(run);
      return view.phase === "stopped" || view.phase === "cancelled" ? view : undefined;
    });
    hidden = false;
    if (outage) {
      const guard = { beforeEffect() {}, assertCurrent() {} };
      assert.equal((await f.service.checkSubtaskRequest(work_id, request_id)).state, "unknown", "a GET does not mutate or notify");
      await assert.rejects(f.service.dispatcher.handover(work_id, { to: { kind: "plugin", plugin_id: "test-executor" } }), { code: "assistant.state" });
      assert.equal(f.store.get("web-user", work_id).executor.kind, "assistant");
      assert.equal((await f.service.subtaskReports.checkStop(parent.work.work_id, request_id, guard)).state, "unknown");
      const revoked = new ActionError("assistant.scope", "Permission was withdrawn", { text_key: "" });
      await assert.rejects(f.service.subtaskReports.checkStop(work_id, request_id, { ...guard, assertCurrent() { throw revoked; } }), error => error === revoked);
      assert.equal(f.store.requests.read("web-user", request_id).state, "unknown");
      assert.equal((await f.service.subtaskReports.checkStop(work_id, request_id, guard)).state, "applied");
    } else {
      assert.ok(delayed.size);
      for (const listener of delayed) listener(settled);
    }
    assert.equal((await f.service.checkSubtaskRequest(parent.work.work_id, request_id)).state, "unknown");
    await until(async () => (await f.service.checkSubtaskRequest(work_id, request_id)).state === "applied", "late stop applied");
    await f.grantAgain(work_id);
    f.restart();
    const next = await more("stop-late-next");
    assert.equal((await f.service.checkSubtaskRequest(work_id, request_id)).state, "applied");
    assert.equal((await f.service.readSubtask(work_id)).binding!.run.run_id, next.run_id);
    assert.equal((await f.adapter.read((await f.service.readSubtask(work_id)).binding!.run)).phase, "running");
    assert.equal(stops, 1);
  } finally { release.resolve(); await f.close(); }
});

test("SAI-05/08: an admitted stop fences new input; its replay cannot stop a newly authorized child Run", { timeout: 60_000 }, async t => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => reply({ name: "delegate-work", input: { title: "起草", brief: "写一段。", acceptance: "一段文字" } }), () => reply(undefined, "等待子任务。")],
    async (round, signal) => {
      if (round > 0) await Promise.race([(round === 1 ? first : second).promise, new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      return reply(undefined, `草稿 ${round}`);
    });
  try {
    const parent = await f.service.send({ text: "委托起草", request_id: "sai-stale-parent" }, { project_ref: f.project });
    await until(async () => { const view = await f.service.read(parent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" && view.delegated?.[0]?.state === "completed"; });
    const child = f.store.delegatedBy("web-user", f.store.get("web-user", parent.work.work_id))[0]!;
    const more = async (id: string) => {
      const binding = (await f.service.readSubtask(child.work_id)).binding!;
      return f.service.send({ work_id: child.work_id, request_id: id, text: id, subtask: { binding, operation: "continue" } }, { project_ref: f.project,
        original_input: { input_id: id, text: id, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
    };
    await more("sai-stale-first");
    const binding = (await f.service.readSubtask(child.work_id)).binding!;
    const effect = f.adapter.withEffect.bind(f.adapter); let held = false;
    t.mock.method(f.adapter, "withEffect", async <T>(fence: Parameters<typeof effect>[0], operation: () => Promise<T>) => {
      if (!held) { held = true; entered.resolve(); await release.promise; }
      return effect(fence, operation);
    });
    const stopped = f.service.control(child.work_id, { kind: "stop", request_id: "sai-stale-stop", subtask: binding });

    await entered.promise;
    first.resolve(); await until(async () => (await f.adapter.read(binding.run)).phase === "completed");
    await assert.rejects(more("sai-during-stop"), { code: "assistant.state" });
    release.resolve(); await stopped;
    await f.grantAgain(child.work_id);
    const next = await more("sai-stale-next");
    await f.service.control(child.work_id, { kind: "stop", request_id: "sai-stale-stop", subtask: binding });
    await assert.rejects(f.service.control(child.work_id, { kind: "stop", request_id: "sai-old-binding-stop", subtask: binding }), { code: "assistant.stale" });
    const now = (await f.service.readSubtask(child.work_id)).binding!;
    assert.equal(now.run.run_id, next.run_id);
    assert.equal((await f.adapter.read(now.run)).phase, "running");
    assert.equal(f.store.get("web-user", child.work_id).continuation_hold, undefined);
    assert.equal((await f.service.checkSubtaskRequest(child.work_id, "sai-stale-stop")).state, "applied");
    for (let i = 0; i < 501; i++) f.store.create({ actor_id: "web-user", title: `Later ${i}`, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    assert.equal((await f.service.readSubtask(child.work_id)).binding!.parent_work_id, parent.work.work_id, "original parent lookup is not a recent-Work window");
    const done = await f.service.control(child.work_id, { kind: "stop", request_id: "sai-current-stop", subtask: now });
    const receipt = await f.service.checkSubtaskRequest(child.work_id, "sai-current-stop");
    assert.equal(receipt.state, "applied");
    assert.equal(done.work.state, "stopped");
    assert.equal(receipt.result?.work.state, done.work.state, "the durable receipt must match the confirmed termination");
  } finally { first.resolve(); second.resolve(); release.resolve(); await f.close(); }
});

test("SAI-01/02/04/09: the actual Assistant role dispatches SDK children and continues only its owned child", { timeout: 60_000 }, async t => {
  const childBodies: string[] = [];
  const f = await delegationFixture(t, [() => {
    const character = f.parentBodies.at(-1)!.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0]; assert.ok(character);
    return reply({ name: "dispatch-subagent", input: { instruction: "SAI_SDK_CHILD: draft one sentence.", tools: [], character, idempotencyKey: "assistant-sdk-child" } });
  }, () => reply(undefined, "等待子代理结果。")], async round => reply(undefined, `SDK child answer ${round}`), body => {
    const first = body.messages.find((one: { role: string }) => one.role === "user");
    const child = JSON.stringify(first?.content).includes("SAI_SDK_CHILD");
    if (child) childBodies.push(JSON.stringify(body.messages));
    return child;
  });
  try {
    const parent = await f.service.send({ text: "派一个 SDK 子代理起草", request_id: "sai-sdk-parent" }, { project_ref: f.project });
    const [child] = await until(async () => { for (const review of f.queue.list("board", "pending")) await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" }); const children = await f.service.sdkSubtasks.list(parent.work.work_id); return children.length && children.every(one => one.state === "completed") ? children : undefined; }, "Assistant SDK child completion");
    assert.ok(child?.child_run);
    const view = await f.service.sdkSubtasks.read(parent.work.work_id, child.parent_run.run_id, child.subagent_id);
    assert.ok(view.conversation.messages.some(one => one.text.includes("SDK child answer 0")));
    const readBoard = () => f.adapter.conversationBoard!.read({ runtime_id: "prologue", session_id: child.parent_run.session_id });
    const original = (await readBoard()).tasks.find(task => task.id === child.node_id);
    assert.ok(original && original.holder?.kind === "session" && original.holder.relation === "self");
    assert.deepEqual(original.returned_by, { subagent_id: child.subagent_id, session_id: child.child_run.session_id });
    assert.equal(original.attempt, undefined, "a handback never presents the previous child attempt as running");
    const text = "Make that exact sentence shorter.", command = { kind: "continue" as const, child_run: child.child_run, request_id: "sai-sdk-continue", text };
    const caller = { beforeEffect: async () => {}, assertCurrent: () => {}, original: { input_id: command.request_id, text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } };
    await assert.rejects(f.service.sdkSubtasks.command(parent.work.work_id, child.parent_run.run_id, child.subagent_id, command, { ...caller, original: undefined }), { code: "assistant.scope", text_key: "common.error.forbidden" });
    const result = await f.service.sdkSubtasks.command(parent.work.work_id, child.parent_run.run_id, child.subagent_id, command, caller);
    assert.equal(result.state, "applied");
    await until(async () => {
      for (const review of f.queue.list("board", "pending")) await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
      return (await f.service.sdkSubtasks.list(parent.work.work_id))[0]?.state === "completed" && childBodies.length === 2;
    });
    const returned = (await readBoard()).tasks.find(task => task.id === child.node_id);
    assert.ok(returned && returned.generation > original.generation);
    assert.deepEqual(returned.returned_by, original.returned_by);
    assert.match(childBodies.at(-1)!, /Make that exact sentence shorter/);
    assert.deepEqual(await f.service.sdkSubtasks.check(parent.work.work_id, child.parent_run.run_id, child.subagent_id, command.request_id), result);
    assert.deepEqual(await f.service.sdkSubtasks.command(parent.work.work_id, child.parent_run.run_id, child.subagent_id, command, caller), result);
    assert.equal(childBodies.length, 2);
    const other = f.store.create({ actor_id: "web-user", title: "Other", scope: "board", project_ref: f.project, origin: null });
    await assert.rejects(f.service.sdkSubtasks.read(other.work_id, child.parent_run.run_id, child.subagent_id),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.scope" && error.kind === "forbidden" && error.text_key === "workbench.assistant.error.session-unreadable");
    // A parent that ended before its background child reported goes on once the runtime wakes it (the wait fails "back with you
    // unfinished" and continues anyway): let that round finish before putting the work away.
    await until(async () => (await f.service.read(parent.work.work_id)).work.state === "completed", "parent settled");
    await f.service.archive(parent.work.work_id, true);
    assert.ok((await f.service.sdkSubtasks.read(parent.work.work_id, child.parent_run.run_id, child.subagent_id)).conversation.input_unavailable);
  } finally { await f.close(); }
});

for (const parked of [false, true]) test(`SAI-06/08/09/15: delegated Work answers its original ${parked ? 'parked' : 'live'} question once and resumes separately`, { timeout: 90_000 }, async t => {
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Confirm duration", brief: "问清时长再交回。", acceptance: "给出确认的时长" } }),
    () => reply(undefined, "主任务等子任务的结果。"),
  ], async round => round === 1 ? reply({ name: "ask-user", input: { why: "确认时长", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true }] } }) : reply(undefined, "确认时长为 45 分钟。"));
  try {
    const parent = await f.service.send({ text: "委托确认时长", request_id: `sai-question-parent-${parked}` }, { project_ref: f.project });
    const child = await until(async () => (await f.service.read(parent.work.work_id)).delegated?.[0], "delegated child");
    await until(async () => { const view = await f.service.read(parent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "original parent wait and hand-back finish");
    const first = (await f.service.readSubtask(child.work_id)).binding!;
    await f.service.send({ work_id: child.work_id, text: "重新问清时长", request_id: `sai-question-child-again-${parked}`, subtask: { binding: first, operation: "continue" } }, { project_ref: f.project });
    await until(async () => (await f.service.read(child.work_id)).rounds.at(-1)?.awaiting_input.length, "original question");
    if (parked) await f.restartHost();
    const original = await f.service.readSubtask(child.work_id), binding = original.binding!;
    const question = original.view.rounds.at(-1)!.awaiting_input[0]!;
    assert.equal(Boolean(question.parked), parked);
    const input = { request_id: `sai-original-answer-${parked}`, subtask: binding, pending_id: question.pending_id, pending_revision: question.pending_revision!, answers: [{ question: 0, value: 45 }] };
    if (!parked) {
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), control = f.adapter.control.bind(f.adapter);
      const intercepted = t.mock.method(f.adapter, "control", async (...args: Parameters<typeof control>) => { entered.resolve(); await release.promise; return control(...args); });
      const attempt = { ...input, request_id: "sai-answer-final-revision-fence" }, waiting = f.service.workSubtasks.answer(child.work_id, attempt);
      await entered.promise;
      f.store.update("web-user", child.work_id, null, { title: "Changed while answering" }, false);
      release.resolve(); await assert.rejects(waiting, { code: "assistant.pending_request" });
      intercepted.mock.restore();
      assert.equal((await f.service.read(child.work_id)).rounds.at(-1)!.awaiting_input[0]!.pending_id, question.pending_id, "final refusal writes no answer");
      await assert.rejects(f.service.workSubtasks.answer(child.work_id, attempt), { code: "assistant.pending_request" });
      assert.equal((await f.service.checkSubtaskRequest(child.work_id, attempt.request_id)).state, "unknown", "a failed handoff is never inferred accepted");
    }
    await assert.rejects(f.service.workSubtasks.answer(child.work_id, { ...input, request_id: `sai-invalid-answer-${parked}`, answers: [{ question: 0, value: 400 }] }), { code: "agent.answer_invalid" });
    assert.equal((await f.service.read(child.work_id)).rounds.at(-1)!.awaiting_input[0]!.pending_id, question.pending_id);
    const beforeParent = (await f.service.read(parent.work.work_id)).rounds.length;
    // Fail only the view read after the actual owner has acknowledged the request.
    const loseRefresh = async (requestId: string, action: () => Promise<unknown>) => {
      const read = f.service.read.bind(f.service), outage = new Error("child page unavailable");
      const down = t.mock.method(f.service, "read", async (id: string) => {
        if (id === child.work_id && f.store.requests.read("web-user", requestId).state === "sent") throw outage;
        return read(id);
      });
      try {
        for (const attempt of ["first", "replay"]) {
          await assert.rejects(action(), (error: unknown) => error instanceof ActionError
            && error.code === "assistant.pending_request" && error.cause === outage, attempt);
        }
        const evidence = await f.service.checkSubtaskRequest(child.work_id, requestId);
        assert.equal(evidence.state, "applied");
      } finally { down.mock.restore(); }
    };
    await loseRefresh(input.request_id, () => f.service.workSubtasks.answer(child.work_id, input));
    const answered = await f.service.workSubtasks.answer(child.work_id, input);
    const receipt = f.store.requests.read("web-user", input.request_id);
    assert.equal(receipt.state, "sent");
    if (receipt.state === "sent") assert.equal(receipt.result.outcome, "answered");
    await f.service.workSubtasks.answer(child.work_id, input);
    await assert.rejects(f.service.workSubtasks.answer(child.work_id, { ...input, answers: [{ question: 0, value: 60 }] }), { code: "assistant.conflict" });
    await assert.rejects(f.service.send({ work_id: child.work_id, request_id: input.request_id, text: "same key is not a Send" }, { project_ref: f.project }), { code: "assistant.conflict" });
    await assert.rejects(f.service.control(child.work_id, { kind: "stop", request_id: input.request_id, subtask: binding }),
      { code: "assistant.conflict", text_key: "workbench.assistant-send.other-request" });
    if (parked) {
      assert.equal(answered.rounds.length, original.view.rounds.length, "answer-only starts no replacement Run");
      const queued = answered.queued_inputs!.find(item => item.key === `answer.${question.pending_id}`)!;
      assert.equal(queued.left_by?.run_id, binding.run.run_id);
      f.store.update("web-user", child.work_id, null, { draft: "keep the independent composer" }, false);
      const extra = await f.adapter.inputs!.send(binding.run, { text: "UNRELATED_QUEUE_47", key: "send.unrelated-47", mode: "after-run" });
      const resume = { request_id: "sai-resume-original-answer", subtask: binding, pending_id: question.pending_id, queued_input_id: queued.input_id };
      await loseRefresh(resume.request_id, () => f.service.workSubtasks.resume(child.work_id, resume));
      await f.service.workSubtasks.resume(child.work_id, resume);
      await f.service.workSubtasks.resume(child.work_id, resume);
      await until(async () => (await f.service.read(child.work_id)).rounds.at(-1)?.phase === "completed", "resumed child");
      const after = await f.service.read(child.work_id);
      assert.equal(after.rounds.length, original.view.rounds.length + 1);
      assert.equal(after.work.draft, "keep the independent composer");
      assert.deepEqual(after.queued_inputs?.map(item => item.input_id), [extra.input_id]);
      assert.ok(!after.rounds.at(-1)!.turns.some(turn => turn.text.includes("UNRELATED_QUEUE_47")));
      assert.ok(after.rounds.at(-1)!.turns.some(turn => turn.text.includes("45")));
    } else await until(async () => (await f.service.read(child.work_id)).rounds.at(-1)?.phase === "completed", "answered live child");
    assert.equal((await f.service.read(parent.work.work_id)).rounds.length, beforeParent, "the answer and explicit child continuation never start the parent");
    assert.equal((await f.service.checkSubtaskRequest(child.work_id, input.request_id)).state, "applied");
  } finally { await f.close(); }
});

for (const takenBack of [false, true]) test(`SAI-06/08/09: scoped Work next-step review ${takenBack ? 'refuses a take-back at its final write' : 'uses the original step owner'}`, { timeout: 90_000 }, async t => {
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Read the note", brief: "整理记录", acceptance: "一句话" } }),
    () => reply(undefined, "收到。"),
  ], async () => reply(undefined, "整理完成。"));
  try {
    const parent = await f.service.send({ text: "委托整理记录", request_id: `sai-review-parent-${takenBack}` }, { project_ref: f.project });
    const view = await until(async () => { const current = await f.service.read(parent.work.work_id); return current.rounds.length === 2 && current.work.state === "completed" ? current : undefined; });
    const childId = view.delegated![0]!.work_id, binding = (await f.service.readSubtask(childId)).binding!;
    await f.service.continuations.stepGate.set(childId, true);
    assert.equal(f.service.continuations.stepGate.pass(f.store.get("web-user", childId), "continuation", "sai-original-step", binding.run.run_id), false);
    const gate = f.store.get("web-user", childId).step_gate!;
    const answer = f.service.continuations.stepGate.answer.bind(f.service.continuations.stepGate);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    if (takenBack) t.mock.method(f.service.continuations.stepGate, "answer", async (...args: Parameters<typeof answer>) => { entered.resolve(); await release.promise; return answer(...args); });
    const deciding = f.service.workSubtasks.review(childId, { subtask: binding, review_id: gate.id, version: gate.request_key, decision: "reject" }, {});
    if (takenBack) {
      await entered.promise;
      const work = f.store.get("web-user", childId);
      f.store.update("web-user", childId, null, { delegated_by: { ...work.delegated_by!, taken_back_at: new Date().toISOString() } }, false);
      release.resolve(); await assert.rejects(deciding, { code: "assistant.stale" });
      assert.equal(f.store.get("web-user", childId).step_gate?.id, gate.id);
      assert.equal(f.store.get("web-user", childId).step_answer, undefined, "a refused original decision leaves no answer record");
    } else {
      await deciding;
      assert.equal(f.store.get("web-user", childId).step_gate, undefined);
      assert.deepEqual(f.store.get("web-user", childId).step_answer, { request_key: "sai-original-step", decision: "reject" });
    }
    assert.equal((await f.service.read(parent.work.work_id)).rounds.length, view.rounds.length);
  } finally { await f.close(); }
});

for (const archived of [false, true]) test(`SAI-06/08/09: Assistant SDK child review ${archived ? 'refuses parent archival inside the original decision handler' : 'keeps exact child ownership'}`, { timeout: 60_000 }, async t => {
  const childHeld = Promise.withResolvers<void>(), deciding = Promise.withResolvers<void>(), releaseDecision = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => {
    const character = f.parentBodies.at(-1)!.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0]; assert.ok(character);
    return reply({ name: "dispatch-subagent", input: { instruction: "SAI_REVIEW_CHILD: wait for the review.", tools: [], character, idempotencyKey: "sai-review-sdk-child" } });
  }, () => reply(undefined, "子任务处理中。")], async () => { await childHeld.promise; return reply(undefined, "完成。"); }, body => JSON.stringify(body.messages.find((one: { role: string }) => one.role === "user")?.content).includes("SAI_REVIEW_CHILD"));
  try {
    const parent = await f.service.send({ text: "派子任务核对", request_id: `sai-review-sdk-parent-${archived}` }, { project_ref: f.project });
    const child = await until(async () => {
      for (const review of f.queue.list("board", "pending")) if (review.run?.session_id === parent.work.session_id)
        await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
      return (await f.service.sdkSubtasks.list(parent.work.work_id)).find(one => one.child_run);
    }, "actual SDK child binding");
    const reviewId = `sai-original-owner-${archived}`;
    f.queue.request({ review_id: reviewId, reference: { owner: { kind: "agent-review", project_id: "board", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, id: reviewId, version: "sai-original-v1" }, project_id: "board", plugin_id: ASSISTANT_PLUGIN_ID, run: child.child_run!, kind: "text-edit",
      document: { kind: "text-edit", target_path: "fixture", exists: false, before_text: null, after_text: "one" }, requested_at: new Date().toISOString() });
    let accepted = 0;
    // A delayed original execution owner tests propagation; SDK pending/bridge behavior has separate original-owner tests.
    f.queue.registerDecisionHandler(reviewId, async (_input, commit) => { deciding.resolve(); await releaseDecision.promise; const receipt = await commit(); accepted++; return receipt; });
    const input = { child_run: child.child_run!, review_id: reviewId, version: "sai-original-v1", decision: "approve" as const }, caller = { beforeEffect: async () => {}, assertCurrent() {} };
    await assert.rejects(f.service.sdkSubtasks.review(parent.work.work_id, child.parent_run.run_id, child.subagent_id,
      { ...input, child_run: { ...input.child_run, run_id: "another-run" } }, caller), { code: "assistant.stale" });
    assert.equal(accepted, 0);
    const pending = f.service.sdkSubtasks.review(parent.work.work_id, child.parent_run.run_id, child.subagent_id, input, caller);
    await deciding.promise;
    if (archived) f.store.update("web-user", parent.work.work_id, null, { archived: true }, false);
    releaseDecision.resolve();
    if (archived) { await assert.rejects(pending, { code: "assistant.stale" }); assert.equal(accepted, 0); assert.equal(f.queue.receipt(reviewId)!.status, "pending"); }
    else { assert.equal((await pending).status, "approved"); assert.equal(accepted, 1); }
  } finally { childHeld.resolve(); releaseDecision.resolve(); await f.close(); }
});

// SAI-07/09: real parent turn boundaries consume child input/report without an extra parent Run.
for (const waiting of [false, true]) test(`SAI-07: ${waiting ? "waiting" : "running"} parent receives the original child supplement and result once`, { timeout: 60_000 }, async t => {
  const parentAtBoundary = Promise.withResolvers<void>(), releaseParent = Promise.withResolvers<void>();
  const childStarted = Promise.withResolvers<void>(), releaseChild = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Child report", brief: "SAI_LIVE_CHILD", acceptance: "one result" } }),
    async () => {
      parentAtBoundary.resolve();
      if (waiting) return reply({ name: "check-delegated-work", input: { wait_seconds: 20 } });
      await releaseParent.promise;
      return reply({ name: "check-delegated-work", input: { wait_seconds: 0 } });
    },
    () => reply(undefined, "Parent consumed its child's update."),
  ], async round => {
    if (round === 0) { childStarted.resolve(); await releaseChild.promise; return reply({ name: "context-remaining", input: {} }); }
    return reply(undefined, "SAI_RESULT_AFTER_ORIGINAL_SUPPLEMENT");
  });
  const waitEntered = Promise.withResolvers<void>(), delegation = f.service.delegation.bind(f.service);
  t.mock.method(f.service, "delegation", (...args: Parameters<typeof delegation>) => {
    const original = delegation(...args);
    return original && { ...original, status: (...input: Parameters<typeof original.status>) => { waitEntered.resolve(); return original.status(...input); } };
  });
  try {
    const sent = await f.service.send({ text: "Dispatch the child", request_id: `sai-active-parent-${waiting}` }, { project_ref: f.project });
    await Promise.all([parentAtBoundary.promise, childStarted.promise]);
    if (waiting) await waitEntered.promise;
    const child = f.store.delegatedBy("web-user", f.store.get("web-user", sent.work.work_id))[0]!;
    const binding = (await f.service.readSubtask(child.work_id)).binding!;
    const text = "SAI_DIRECT_PERSON_SUPPLEMENT", request_id = `sai-live-input-${waiting}`;
    const caller = { project_ref: f.project, original_input: { input_id: request_id, text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } };
    await f.service.send({ work_id: child.work_id, text, request_id, subtask: { binding, operation: "send" } }, caller);
    await f.service.subtaskReports.idle();
    const input = await f.adapter.inputs.findByKey!(binding.run.session_id, `send.${request_id}`); assert.ok(input);
    await f.service.subtaskReports.kick(child.work_id); await f.service.subtaskReports.idle();
    releaseChild.resolve();
    await until(async () => (await f.service.read(child.work_id)).work.state === "completed", "original child completed");
    releaseParent.resolve();
    const parent = await until(async () => { const view=await f.service.read(sent.work.work_id);return view.work.state === "completed" ? view : undefined; }, "original parent completed");
    assert.equal(parent.rounds.length,1,"the running or waiting parent continues its original Run");
    const last = f.parentBodies.at(-1)!;
    assert.ok(last.includes(input.ref.input_id),"the parent receives the exact original child input reference");
    assert.equal(last.split("The user added follow-up instructions to the subtask").length-1,1,"reconciliation delivers one parent notification");
    assert.match(last,/SAI_RESULT_AFTER_ORIGINAL_SUPPLEMENT/u);
    const original = await f.adapter.read(binding.run);
    assert.equal(original.turns.filter(turn=>turn.kind === "user" && turn.text.includes(text)).length,1);
  } finally { releaseParent.resolve(); releaseChild.resolve(); await f.close(); }
});

test("CUI-22: a subtask read crossing a new attempt cannot address the new run from the old reply", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "核对", brief: "核对初稿", acceptance: "写明结果" } }),
    () => reply(undefined, "已交办。"),
  ], async round => { if (round) await held.promise; return reply(undefined, "初稿"); });
  const read = f.service.read.bind(f.service), resume = Promise.withResolvers<void>();
  try {
    const parent = await f.service.send({ text: "委托核对", request_id: "read-across-parent" }, { project_ref: f.project });
    const child = await until(async () => {
      const view = await read(parent.work.work_id);
      return view.rounds.length === 2 && view.work.state === "completed" && view.delegated?.[0]?.state === "completed" ? view.delegated[0] : undefined;
    });
    const original = await f.service.readSubtask(child.work_id);
    const reached = Promise.withResolvers<void>();
    t.mock.method(f.service, "read", async (id: string) => {
      const view = await read(id);
      if (id === child.work_id) { reached.resolve(); await resume.promise; }
      return view;
    }, { times: 1 });
    const opening = f.service.readSubtask(child.work_id);
    await reached.promise;
    const key = "read-across-continue", text = "再核对一次";
    const next = await f.service.send({ work_id: child.work_id, request_id: key, text, subtask: { binding: original.binding!, operation: "continue" } }, {
      project_ref: f.project, original_input: { input_id: key, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID },
    });
    assert.notEqual(next.run_id, original.binding!.run.run_id);
    resume.resolve();
    const opened = await opening;
    assert.ok(opened.input_unavailable || opened.binding?.run.run_id === opened.view.rounds.at(-1)?.run_id,
      "a reply from before Continue must never enable a control bound to the later attempt");
    const fresh = await f.service.readSubtask(child.work_id);
    assert.equal(fresh.binding?.run.run_id, next.run_id);
    assert.equal(fresh.input_unavailable, undefined);
  } finally { resume.resolve(); held.resolve(); await f.close(); }
});

test("CUI-22: taking a child back has an authoritative receipt even if the next view fails", { timeout: 60_000 }, async t => {
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "汇总", brief: "写一句", acceptance: "一小段" } }),
    () => reply(undefined, "已交办。"),
  ], async () => reply(undefined, "待确认。"));
  try {
    const parent = await f.service.send({ text: "委托汇总", request_id: "proof-parent" }, { project_ref: f.project });
    const child = await until(async () => {
      const view = await f.service.read(parent.work.work_id);
      return view.rounds.length === 2 && view.work.state === "completed" && view.delegated?.[0]?.state === "completed" ? view.delegated[0] : undefined;
    });
    const request = { subtask: (await f.service.readSubtask(child.work_id)).binding!, request_id: "proof-take-back" };
    const outage = new Error("failed to render the view");
    const read = f.service.read.bind(f.service);
    const down = t.mock.method(f.service, "read", async (id: string) => {
      if (f.store.get("web-user", child.work_id).delegated_by?.taken_back_at) throw outage;
      return read(id);
    });
    await assert.rejects(f.service.takeBack(child.work_id, request), (error: unknown) =>
      error instanceof ActionError && error.code === "assistant.pending_request" && error.cause === outage);
    down.mock.restore();
    const taken = f.store.get("web-user", child.work_id).delegated_by!.taken_back_at;
    assert.ok(taken);
    const evidence = await f.service.checkSubtaskRequest(child.work_id, request.request_id);
    assert.equal(evidence.state, "applied");
    assert.ok(evidence.state === "applied" && evidence.result?.outcome === "taken-back");
    assert.equal(evidence.result.work.delegated_by?.taken_back_at, taken);
    assert.equal((await f.service.takeBack(child.work_id, request)).work.work_id, parent.work.work_id);
    assert.equal(f.store.get("web-user", child.work_id).delegated_by!.taken_back_at, taken);
  } finally { await f.close(); }
});

for (const operation of ["take-back", "stop", "send"] as const) {
  test(`CUI-22: a reassignment during ${operation} invalidates the open child even if its old holder returns`, { timeout: 60_000 }, async t => {
    const held = Promise.withResolvers<void>();
    const f = await delegationFixture(t, [
      () => reply({ name: "delegate-work", input: { title: "整理", brief: "整理材料", acceptance: "按时间排列" } }),
      () => reply(undefined, "已交办。"),
    ], async (_, signal) => {
      await Promise.race([held.promise, new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      return reply(undefined, "整理完了。");
    });
    try {
      const parent = await f.service.send({ text: "委托整理", request_id: "owner-change-parent" }, { project_ref: f.project });
      const child = await until(async () => {
        const view = await f.service.read(parent.work.work_id);
        return view.work.state === "completed" && view.delegated?.[0]?.state === "running" ? view.delegated[0] : undefined;
      });
      const { binding } = await f.service.readSubtask(child.work_id);
      assert.ok(binding);
      const boards = f.adapter.collaboration!.boards!, watch = boards.watch.bind(boards);
      const observers = new Set<Parameters<typeof watch>[1]>(), cells = await boards.read(binding.taskboard_id);
      t.mock.method(boards, "watch", (id: string, listener: Parameters<typeof watch>[1]) => {
        const release = watch(id, listener);
        if (id === binding.taskboard_id) observers.add(listener);
        return () => { observers.delete(listener); release(); };
      });
      let changed = false;
      // Simulate two assignment events at the board boundary. A final read
      // alone would see the original owner and miss the intervening change.
      const change = () => {
        changed = true;
        for (const listener of observers) {
          listener(cells.map(cell => cell.node_id === binding.node_id ? { ...cell, session_id: "next-assignee" } : cell));
          listener(cells);
        }
      };
      const request_id = "old-assignment-" + operation;
      if (operation === "send") {
        const text = "再核一次";
        await assert.rejects(f.service.send({ work_id: child.work_id, request_id, text, subtask: { binding, operation } }, {
          project_ref: f.project, beforeStart: async () => change(),
          original_input: { input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID },
        }), { code: "assistant.stale" });
        assert.equal(await f.adapter.inputs?.findByKey?.(binding.run.session_id, "send." + request_id), undefined);
      } else {
        const begin = f.adapter.delegations.beginEnd.bind(f.adapter.delegations);
        t.mock.method(f.adapter.delegations, "beginEnd", (...args: Parameters<typeof begin>) => { change(); return begin(...args); }, { times: 1 });
        const request = { request_id, subtask: binding };
        await assert.rejects(operation === "stop" ? f.service.control(child.work_id, { ...request, kind: "stop" })
          : f.service.takeBack(child.work_id, request), { code: "assistant.stale" });
      }
      assert.ok(changed);
      assert.equal(observers.size, 0, "the board observation ends with this operation");
      assert.equal((await f.adapter.read(binding.run)).phase, "running");
      assert.equal(f.store.get("web-user", child.work_id).delegated_by!.taken_back_at, undefined);
      assert.deepEqual(await boards.read(binding.taskboard_id), cells);
    } finally { held.resolve(); await f.close(); }
  });
}

test("CUI-23: a child question wakes the parent without claiming the child ended", { timeout: 60_000 }, async t => {
  const ask = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => {
    const character = f.parentBodies.at(-1)!.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0]; assert.ok(character);
    return reply({ name: "dispatch-subagent", input: { instruction: "CHECK_REFUNDS: 核对退款。", tools: ["ask-user"], character, idempotencyKey: "refunds", background: true } });
  }, () => reply(undefined, "正在核对明细。"), () => reply(undefined, "日期口径会影响本周的笔数。")],
  async round => {
    await ask.promise;
    return round === 0 ? reply({ name: "ask-user", input: { why: "统一退款范围", questions: [{ id: "date", type: "text", prompt: "按签收日还是付款日统计？" }] } })
      : reply(undefined, "已依照回答复核。");
  }, body => JSON.stringify(body.messages.find(one => one.role === "user")?.content).includes("CHECK_REFUNDS"));
  try {
    const { work } = await f.service.send({ text: "核对本周退款", request_id: "week-requests" }, { project_ref: f.project });
    const during = await until(async () => {
      for (const review of f.queue.list("board", "pending")) await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
      const view = await f.service.read(work.work_id);
      return view.rounds[0]?.phase === "completed" && view.sdk_subtasks && "children" in view.sdk_subtasks && view.sdk_subtasks.children[0]?.state === "running" ? view : undefined;
    }, "parent waiting for an active child");
    const listed = async () => (await f.service.list()).find(item => item.work_id === work.work_id)?.state;
    assert.equal(during.work.state, "running", "waiting for a background result is not a question for the person");
    assert.equal(await listed(), "running");
    const unavailable = t.mock.method(f.adapter.conversationBoard!, "read", async () => { throw new Error("Board is unavailable"); });
    try {
      assert.equal((await f.service.read(work.work_id)).work.state, "unreadable", "a failed read proves neither a question nor completion");
    } finally { unavailable.mock.restore(); }
    assert.equal(await listed(), "running");
    ask.resolve();
    const again = await until(async () => {
      const view = await f.service.read(work.work_id);
      return view.rounds[1]?.phase === "completed" ? view : undefined;
    }, "question wakes the parent");
    assert.equal(again.work.state, "waiting-input", "the open child question now needs the person");
    assert.equal(await listed(), "waiting-input");
    const resumed = again.rounds[1]!;
    const event = roundEvent(f.parentBodies.at(-1)!);
    assert.equal(event.source, "wait");
    assert.equal(event.reason, f.store.rounds(work.work_id)[1]!.text, "the registered wait reaches the model intact");
    const openings = await Promise.all((["zh", "en", "ja"] as const).map(locale =>
      runWithLocale(locale, async () => (await f.service.read(work.work_id)).rounds[1]!.text)));
    assert.equal(new Set(openings).size, 3);
    assert.ok(openings.every(text => text && !event.reason.includes(text) && !text.includes(event.reason)));
    assert.deepEqual(resumed.turns.map(turn => turn.kind), ["user", "assistant"], "one automatic opening per update");
    assert.equal(resumed.written_by, "host");
    assert.equal(resumed.turns.find(one => one.kind === "user")?.text, resumed.text);
    assert.equal(resumed.turns.find(one => one.kind === "assistant")?.text, "日期口径会影响本周的笔数。");
    for (const snapshot of [during, again]) {
      const step = snapshot.rounds[0]!.activity.find(one => one.verb === "child");
      assert.equal(step?.state, "started");
      assert.equal(step.target, "CHECK_REFUNDS: 核对退款。");
      assert.deepEqual(step.child_run, snapshot.sdk_subtasks && "children" in snapshot.sdk_subtasks && snapshot.sdk_subtasks.children[0]?.child_run);
    }
  } finally { ask.resolve(); await f.close(); }
});
