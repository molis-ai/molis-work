import { toldNow } from "./fixtures/told-now.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { compactionAnswer, toolField } from "./fixtures/connector-assistant-model.js";
import { currentWebRequest, runWithLocale, withWebSessionRequest } from "@molis-ai/molis-work-host-base";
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
import { cp, mkdtemp, rm } from "node:fs/promises";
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
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, LocalHost, AssistantStore, AssistantService, assistantRoundActions, QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { answeringTitles } from "./fixtures/background-calls.js";
import { roundMaterial, roundParts, roundEvent } from "./fixtures/round-parts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { write as noteWrite } from "./fixtures/assistant-gateway.js";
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
  const service = new AssistantService(store, { personalSpace, host: async () => host,     authority: async () => assert.fail("unexpected dispatch"), projectTitle: async () => "" }, "person");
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
  const handout = { node_id: "child", part_id: child.work_id, title: "Child", acceptance: "Draft", role: null, parent_version: "", child_version: "" };
  t.mock.method(host, "adapter", () => ({
    collaboration: { boards: { handouts: { load: async () => {}, of: () => [handout] }, read: async () => [] } },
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
  assert.equal(inAssistantPage("en", readNotice), "The parent task stopped this sub-task.");
  assert.equal(inAssistantPage("ja", readNotice), "親タスクがこのサブタスクを停止しました。");
  assert.equal(inAssistantPage("zh", readNotice), "主任务已停止此子任务。");
});

test("P1AH4-01 stopping the parent during a board read creates and dispatches no delegated work", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-delegation-stop-"));
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), storageRoot: root, boardPermission: sameProjectBoards,
    app: { appId: "molis.delegation.stop", appVersion: "1.0.0" },
    modelConfiguration: async () => assert.fail("a child reached model selection"), resolveCredential: () => assert.fail("unexpected credential request") });
  t.after(async () => { try { await adapter.close(); } finally { db.close(); await rm(root, { recursive: true, force: true }); } });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, host: async () => host,     authority: async () => assert.fail("a child reached dispatch"), projectTitle: async () => "" }, "person");
  const work = store.create({ actor_id: "person", scope: personalPartition.project_id, project_ref: personalPartition, title: "Parent", origin: null });
  const parent = store.update("person", work.work_id, null, { session_id: "parent-session", taskboard_id: "parent-board" });
  await adapter.delegations.ensureWork({ kind: "work", work: { owner_id: ASSISTANT_PLUGIN_ID, id: work.work_id }, actor_id: work.actor_id,
    project_id: personalPartition.project_id, executor: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
      installation_generation: ASSISTANT_INSTALL_ID, role_id: "assistant" } }, { beforeEffect() {}, assertCurrent() {} });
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
    // A window the hand-off's own text fills.
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", context_tokens: 80_000 }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  // What each round asked the Host for: a delegated work never gets the person's side panel browser.
  const starts: Array<{ task: string; queued?: unknown; sidePanel?: () => boolean }> = [];
  const start = host.start.bind(host);
  host.start = (async (runtime, input, authority) => { starts.push({ ...input, ...(authority?.sidePanel ? { sidePanel: authority.sidePanel } : {}) } as never); return start(runtime, input, authority); }) as typeof host.start;
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "把这次访谈整理一下，分给子任务做", request_id: "req-delegation-1" }, { project_ref: project });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.length ? view : undefined; }, "parent completion");
    assert.equal(done.delegated!.length, 1);
    const child = await service.read(done.delegated![0]!.work_id);
    assert.deepEqual(child.work.delegated_by, { work_id: sent.work.work_id, title: sent.work.title, acceptance: "恰好三条、每条一句话" });
    const { tasks } = await adapter.conversationBoard!.read({ session_id: done.work.session_id!, runtime_id: "prologue" }), childOf = assistantModule("work-stream").childOf as (task: unknown, view: unknown) => string[] | undefined;
    assert.deepEqual(tasks.flatMap(task => [...childOf(task, done) ?? []]), [child.work.work_id], "its step on the board opens that work");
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
    // The hand-off fills the context. The SDK compacts it once the parent has been sent it, and leaves the child's result, which it has not, whole.
    assert.deepEqual(done.rounds[0]!.activity.map(item => item.verb), ["delegate", "delegate-check", "compact"]);
    // The side panel is a grant the Assistant gives its own conversation's round; a delegated work's round is not given it.
    assert.equal(starts[0]!.sidePanel?.(), true, "the person's own work may use the side panel browser");
    assert.ok(starts.length > 1 && starts.slice(1).every(input => input.sidePanel === undefined), "the delegated work starts without it");
    assert.equal(starts[0]!.queued, "carry", "RC-06: the person's Send carries words kept by that session");
    assert.ok(starts.slice(1).every(input => input.queued === "leave"), "automatic assignments cannot send the person's queued words");
    await service.list();
    assert.deepEqual(toldNow(store.notices).filter(notice => notice.work_id === child.work.work_id), [], "a delegated work reports to its parent, not to the person");

    // S-agent-network: its session has no switch of its own that anyone sees, so it follows the work that handed it out, both ways.
    const at = (view: typeof child) => ({ runtime_id: "prologue", session_id: store.get("web-user", view.work.work_id).session_id! });
    for (const network of ["off", "on"] as const) {
      await adapter.conversation!.setNetwork(at(done), network);
      assert.equal((await adapter.conversation!.read(at(child))).network, network);
    }
    await assert.rejects(adapter.conversation!.setNetwork(at(child), "off"), { code: "agent.session_unknown" });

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
    await assert.rejects(delegation.follow_up(child.work.work_id, "再改一次"), (error: unknown) => error instanceof ActionError && error.code === "agent.handout_limit" && error.kind === "invalid", "follow-ups are bounded");
    // More texts than one Send carries: the part does not start, and the round is told so (nothing is dropped in silence).
    const many = Array.from({ length: materialsPerSend + 1 }, (_, index) => ({ title: `段 ${index + 1}`, text: "x" }));
    await assert.rejects(delegation.start({ title: "太多", brief: "b", acceptance: "a", materials: many }),
      (error: unknown) => error instanceof ActionError && error.code === "agent.handout_limit", "too many texts are refused, not cut");
    // Each follow-up is a step of its own beside the part, named after it: an ended step takes nothing under it.
    const part = childStored.delegated_by!.node_id;
    assert.deepEqual((await graph()).filter(node => node.node_id !== "work").map(node => [node.node_id, node.parent, node.state]),
      [[part, "work", "succeeded"], ...Array.from({ length: followUps }, (_, i) => [`${part}.f${i + 1}`, "work", "succeeded"])]);
    assert.equal((await service.read(sent.work.work_id)).delegated![0]!.follow_ups, followUps, "the board counts the follow-ups from the graph");
    const other = await service.send({ text: "别的事", request_id: "req-delegation-2" }, { project_ref: project });
    await assert.rejects(service.delegation(store.get("web-user", other.work.work_id))!.stop(child.work.work_id), (error: unknown) => error instanceof ActionError && error.code === "agent.handout_scope" && error.kind === "forbidden");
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
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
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
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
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
    await adapter.collaboration!.boards!.handouts.write(parent.work.session_id!, child.work_id, () => ({ node_id: "p-earlier", part_id: child.work_id, title: child.title,
      acceptance: "一段话", role: null, parent_version: "", child_version: "" }));
    await service.delegation(store.get("web-user", parent.work.work_id))!.follow_up(child.work_id, "接着把这一部分做完");
    await until(async () => (await service.read(child.work_id)).work.state === "completed", "sub-task completion");
    assert.equal(store.get("web-user", child.work_id).session_id, session.session_id, "it keeps the session it had");
    const run = (await host.adapter("prologue").readSession({ runtime_id: "prologue", session_id: session.session_id })).latest_run!;
    assert.equal(run.frozen.role_id, "assistant-delegated");
    assert.deepEqual(run.frozen.prompts.map(prompt => prompt.prompt_id).filter(id => id.startsWith("assistant-") && id !== "assistant-compaction"), ["assistant-base", "assistant-round", "assistant-delegated"]);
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
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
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
  // The wall clock is corrected between the handout and its return.
  let skew = 60_000;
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
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user",
    () => new Date(Date.now() + skew));
  try {
    const sent = await service.send({ text: "分给子任务起草结论", request_id: "req-delegation-takeback" }, { project_ref: project });
    const parent = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.[0]?.state === "running" ? view : undefined; }, "child running");
    childId = parent.delegated![0]!.work_id;
    // Taken back from the board: the sub-task stops and the board marks it.
    const { binding } = await service.readSubtask(childId);
    assert.ok(binding);
    skew = 0;
    const request = { subtask: binding, request_id: "take-back-original" };
    const stale = (error: unknown) => error instanceof ActionError && error.code === "assistant.stale" && error.kind === "conflict";
    await assert.rejects(service.takeBack(childId, { ...request, subtask: { ...binding, run: { ...binding.run, run_id: "stale-attempt" } } }), stale);
    assert.equal((await service.read(childId)).work.state, "running");
    const after = await service.takeBack(childId, request);
    assert.equal(after.work.work_id, sent.work.work_id, "the board shown is the delegating work's");
    assert.equal(after.delegated![0]!.taken_back, true);
    const checked = await service.delegation(store.get("web-user", sent.work.work_id))!.status({ work_ids: [childId] });
    assert.equal(checked[0]!.taken_back, true, "a round still checking on it reads that it was taken back");
    await until(async () => ["stopped", "failed"].includes((await service.read(childId)).work.state), "child stopped");
    assert.equal((await service.takeBack(childId, request)).work.work_id, sent.work.work_id);
    const proof = await service.checkSubtaskRequest(childId, request.request_id);
    assert.ok(proof.state === "applied" && proof.result?.outcome === "taken-back" && proof.result.run_id === binding.run.run_id);
    await assert.rejects(service.control(childId, { ...request, kind: "stop" }), (error: unknown) => error instanceof ActionError && error.code === "assistant.conflict");
    await assert.rejects(service.takeBack(childId, { ...request, request_id: "already-back" }), { code: "assistant.invalid", text_key: "workbench.agent-host.error.handout-taken-back" });
    await assert.rejects(service.control(childId, { ...request, request_id: "stop-after-return", kind: "stop" }), stale);
    // The delegating work's next round hears it, and a follow-up to the sub-task is refused.
    const second = await service.send({ work_id: sent.work.work_id, text: "结论那部分你自己接着写完", request_id: "req-delegation-takeback-2" }, {});
    const complete = (runId: string, count: number) => until(async () => {
      const view = await service.read(sent.work.work_id);
      return view.rounds.length === count && view.work.state === "completed"
        && view.rounds.some(round => round.run_id === runId && round.phase === "completed");
    }, "completed parent round");
    await complete(second.run_id!, 2);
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
    assert.ok(responses[1]!.includes("agent.handout_invalid") && responses[1]!.includes(notice.body), "the follow-up was refused");
    assert.doesNotMatch(last, /The user withdrew this subtask back into this work|用户已把这个子任务收回到这项工作|用户把这个子任务收回到这项工作/);
    assert.equal(register.uses("system:agent-host/tool.feedback.delegate-taken-back").length, 1, "one use in the receiving round");
    assert.equal((await service.read(sent.work.work_id)).delegated![0]!.follow_ups, 0);
    // WG-03: on the graph the person ended what of the part was not done, as theirs; nothing was handed to the delegating
    // work's session, whose rounds still stand on its own root.
    const stored = store.get("web-user", sent.work.work_id), nodes = await host.adapter("prologue").collaboration!.boards!.read(stored.taskboard_id!);
    const step = nodes.find(node => node.node_id === store.get("web-user", childId).delegated_by!.node_id)!;
    assert.equal(step.state, "cancelled");
    assert.equal(step.ended_by_person?.note, "The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept.");
    const next = await service.send({ work_id: sent.work.work_id, text: "再核对一次", request_id: "req-delegation-takeback-3" }, {});
    await complete(next.run_id!, 3);
    const third = await adapter.read({ session_id: stored.session_id!, run_id: next.run_id! });
    assert.equal(third.frozen.text_materials.some(item => item.material_id === "taken-back"), false);
    assert.deepEqual(nodes.filter(node => node.session_id === stored.session_id).map(node => node.node_id), ["work"]);
  } finally { releaseChild(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

/** A delegating work and a runtime whose model can be held or switched off; the parent's model script is the caller's. */
/** What waits for its turn to start, oldest first, as the conversations that handed it out keep it. */
const waitingParts = (f: Awaited<ReturnType<typeof delegationFixture>>) => [...f.adapter.collaboration!.boards!.handouts.pending()]
  .sort((a, b) => a.handout.pending.accepted_at.localeCompare(b.handout.pending.accepted_at));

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
  const openService = () => new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => {
      const base = assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work));
      if (!work.delegated_by) await flags.beforeAuthority?.();
      return { ...base, beforeStart: async () => { await base.beforeStart?.(); await (work.delegated_by ? flags.partBeforeStart : flags.beforeStart)?.(); }, assertBeforeStart: () => { base.assertBeforeStart?.(); if(!work.delegated_by)flags.assertBeforeStart?.(); } };
    }, projectTitle: async () => "项目" }, "web-user");
  // The fixture holds the work owner's port. The protected grant action is exercised separately by the Pages journey.
  const subjectOf = (workId: string) => {
    const original = store.get("web-user", workId);
    return { kind: "work" as const, work: { owner_id: ASSISTANT_PLUGIN_ID, id: workId }, actor_id: original.actor_id,
      project_id: project.project_id, executor: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
        installation_generation: ASSISTANT_INSTALL_ID, role_id: original.delegated_by ? "assistant-delegated" : "assistant" } };
  };
  const grantAgain = async (workId: string) => {
    const subject = subjectOf(workId);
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
    subjectOf, grantAgain, store, project, flags, local, get adapter() { return adapter; }, queue, home, parentBodies, close: async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); } };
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
    await assert.rejects(delegation.follow_up(childId, "再改改"), (error: unknown) => error instanceof ActionError && error.code === "agent.handout_invalid" && error.kind === "invalid"
      && error.text_key === "workbench.agent-host.error.handout-archived" && error.details?.reason === "delegateArchived");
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

async function replaceDelegation(f: Awaited<ReturnType<typeof delegationFixture>>, work: string) {
  const owner = f.adapter.delegations, subject = f.subjectOf(work);
  const control = { assertCurrent() {}, beforeEffect() {} };
  const change = { mode: "confirm" as const, scopes: [], expires_at: null };
  const current = (await owner.read(subject))!;
  const grant = await owner.grant(subject, { ...change, expected_version: current.storage_version }, control);
  const revoked = await owner.revoke(subject, { id: grant.selection_id!, expected_version: grant.storage_version }, control);
  await owner.grant(subject, { ...change, expected_version: revoked.storage_version }, control);
}

function delegationLimit(f: Awaited<ReturnType<typeof delegationFixture>>, activeDelegations: number) {
  f.store.preferences.set("web-user", "budgets", JSON.stringify({ ...f.store.preferences.budgets("web-user"), activeDelegations }));
}
/** The person paused the work: what its sub-tasks bring back is held until they let it go on. */
const holdWork = (f: Awaited<ReturnType<typeof delegationFixture>>, id: string) => { f.store.update("web-user", id, null, { continuation_hold: "paused" }); };
const letGoOn = async (f: Awaited<ReturnType<typeof delegationFixture>>, id: string) => {
  const work = f.store.update("web-user", id, null, { continuation_hold: undefined });
  await f.service.continuations.again(work); await f.service.delegations.roundEnded(work);
};
/** A native child's question as its own conversation shows it, whether or not the work may take it up now. */
const childAsks = async (f: Awaited<ReturnType<typeof delegationFixture>>, id: string) => {
  const [child] = await f.service.sdkSubtasks.list(id);
  return child?.child_run ? (await f.service.sdkSubtasks.read(id, child.parent_run.run_id, child.subagent_id)).conversation.questions.length : 0;
};
/** What the Assistant answers when the Home's one starter asks for the work a part came back to: each start that was called off, as `later`. */
const calledOff = (t: import("node:test").TestContext, f: { service: AssistantService }) => {
  const starts = t.mock.method(f.service.continuations, "startFor");
  return async () => { const [first] = starts.mock.calls; return first?.result ? "later" in await first.result : false; };
};

const survey = (title: string) => () => reply({ name: "delegate-work", input: { title, brief: "核查" + title, acceptance: "给出结论和依据" } });

/** `everything`: it names no tools, so it works with all the helper has. */
const sdkSurvey = (id: string, background = true, everything = false) => () =>
  reply({ name: "delegate-work", input: { subagent: { instruction: "NATIVE_SURVEY: 核对" + id, ...(everything ? {} : { tools: ["ask-user"] }), idempotencyKey: id, background } } });

const surveyChild = (body: { messages: Array<{ role: string; content?: unknown }> }) =>
  roundEvent(JSON.stringify(body.messages))?.source === "delegation" || JSON.stringify(body.messages.find(one => one.role === "user")?.content).includes("NATIVE_SURVEY");

test("the shared dispatch rejects misplaced child restrictions before accepting a Work assignment", { timeout: 60_000 }, async t => {
  let executions = 0;
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "查报价", brief: "核对报价", acceptance: "给出依据", tools: ["read"], network: { web: false } } }),
    () => reply(undefined, "尚未派出。"),
  ], async () => { executions++; return reply(undefined, "不应执行"); }, surveyChild);
  try {
    delegationLimit(f, 0);
    const { work } = await f.service.send({ text: "核对报价", request_id: "invalid-mixed-fields" }, { project_ref: f.project });
    const first = await until(async () => {
      const view = await f.service.read(work.work_id);
      return view.rounds[0]?.phase === "completed" ? view.rounds[0] : undefined;
    }, "dispatch rejected");
    assert.deepEqual(f.store.delegatedBy("web-user", f.store.get("web-user", work.work_id)).map(one => one.work_id), []);
    assert.deepEqual(await f.service.sdkSubtasks.list(work.work_id), []);
    assert.ok(first.activity.some(item => item.verb === "delegate" && item.state === "failed"), JSON.stringify(first.activity));
    assert.equal(executions, 0);
  } finally { await f.close(); }
});

test("native slot: a Work assignment and a synchronous native dispatch wait together at zero and share the same slot", { timeout: 60_000 }, async t => {
  const calls: number[] = [], held = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("甲"), sdkSurvey("second", false), () => reply(undefined, "已安排核对两份报价。")],
    async num => { calls.push(num); if (num === 0) await held.promise; return reply(undefined, num === 0 ? "甲 1250" : "乙 1280"); }, surveyChild);
  try {
    delegationLimit(f, 0);
    const { work } = await f.service.send({ text: "请核查两份报价", request_id: "native-work-shared" }, { project_ref: f.project });
    const first = await until(async () => { const view = await f.service.read(work.work_id); return view.rounds[0]?.phase === "completed" ? view : undefined; }, "parent returned");
    assert.equal(first.delegated?.[0]?.state, "queued");
    const child = async () => (await f.service.sdkSubtasks.list(work.work_id))[0];
    assert.equal((await child())?.queued, true);
    assert.deepEqual(calls, []);
    delegationLimit(f, 1);
    await until(() => calls.length === 1, "first dispatch");
    assert.equal((await child())?.queued, true);
    assert.equal((await f.service.read(first.delegated![0]!.work_id)).work.state, "running");
    held.resolve();
    await until(async () => (await child())?.state === "completed", "native dispatch after the Work result");
    assert.equal((await child())?.queued, undefined);
    assert.deepEqual(calls, [0, 1]);
  } finally { held.resolve(); await f.close(); }
});

test("native slot: nine queued children in separate conversations do not exhaust the SDK default concurrency", { timeout: 60_000 }, async t => {
  let calls = 0;
  const f = await delegationFixture(t, Array.from({ length: 9 }, (_, i) =>
    [sdkSurvey("held-" + i), () => reply(undefined, "等有名额再核对。")]).flat(),
  async () => { calls++; return reply(undefined, "结果"); }, surveyChild);
  try {
    delegationLimit(f, 0);
    const jobs = [];
    for (let i = 0; i < 9; i++) {
      const { work } = await f.service.send({ text: "核对单号 " + i, request_id: "sdk-limit-" + i }, { project_ref: f.project });
      await until(async () => (await f.service.read(work.work_id)).rounds[0]?.phase === "completed", "queued receipt");
      const first = (await f.service.sdkSubtasks.list(work.work_id))[0]!;
      assert.equal(first?.queued, true);
      jobs.push({ work, first });
    }
    for (const { work, first } of jobs) {
      const result = await f.service.sdkSubtasks.command(work.work_id, first.parent_run.run_id, first.subagent_id,
        { kind: "stop", child_run: first.child_run!, request_id: "cancel-" + first.subagent_id }, { async beforeEffect() {}, assertCurrent() {} });
      assert.equal(result.state, "applied");
    }
    delegationLimit(f, 999);
    assert.equal(calls, 0);
  } finally { await f.close(); }
});

test("native slot: five mixed assignments across projects share a live 2 to 3 to 2 budget", { timeout: 60_000 }, async t => {
  const holds = Array.from({ length: 4 }, () => Promise.withResolvers<void>()), calls: number[] = [];
  const f = await delegationFixture(t, [survey("甲"), sdkSurvey("second"), () => reply(undefined, "正在核查甲乙。"),
    sdkSurvey("third"), survey("丁"), survey("戊"), () => reply(undefined, "还要核查丙丁戊。")],
  async i => { calls.push(i); await holds[i]!.promise; return reply(undefined, "完成 " + i); }, surveyChild);
  try {
    delegationLimit(f, 2);
    const send = async (title: string, project_ref: typeof f.project) => {
      const { work } = await f.service.send({ text: title, request_id: "five-" + title }, { project_ref });
      return until(async () => {
        const result = await f.service.read(work.work_id);
        return result.rounds[0]?.phase === "completed" ? result : undefined;
      }, "foreground returned");
    };
    const first = await send("first", f.project);
    await until(() => calls.length === 2, "both in use");
    const other = await send("other", { project_id: "other", storage_key: "memory:other" });
    const native = async (id: string) => (await f.service.sdkSubtasks.list(id))[0]!;
    const part = (name: string) => other.delegated!.find(row => row.title === name)!.work_id;
    const last = async () => (await f.service.read(part("戊"))).work.state;
    assert.equal((await native(other.work.work_id)).queued, true);
    assert.deepEqual(other.delegated!.map(one => one.state), ["queued", "queued"]);
    const third = await native(other.work.work_id);
    await assert.rejects(f.service.sdkSubtasks.read(first.work.work_id, third.parent_run.run_id, third.subagent_id), { code: "assistant.scope" });
    await f.service.control(part("丁"), { kind: "stop" });
    delegationLimit(f, 3);
    await until(() => calls.length === 3, "oldest eligible child admitted");
    assert.equal((await native(other.work.work_id)).queued, undefined);
    delegationLimit(f, 2);
    assert.equal(await last(), "queued");
    holds[0]!.resolve();
    await until(async () => (await f.service.read(first.delegated![0]!.work_id)).work.state === "completed" ||
      (await native(first.work.work_id)).state === "completed", "one finished");
    assert.equal(await last(), "queued");
    holds[1]!.resolve();
    await until(async () => calls.length === 4 && await last() === "running", "slot refilled");
    holds[2]!.resolve(); holds[3]!.resolve();
    await until(async () => await last() === "completed" && (await native(other.work.work_id)).state === "completed", "all four results");
    assert.equal(f.store.rounds(part("丁")).length, 0);
    assert.equal(calls.length, 4);
  } finally { for (const hold of holds) hold.resolve(); await f.close(); }
});

for (const narrower of [false, true]) {
  test("native slot: an earlier stop and a narrower grant guard a queued retry " + narrower, { timeout: 60_000 }, async t => {
    let calls = 0;
    const f = await delegationFixture(t, [sdkSurvey("fresh", true, narrower), () => reply(undefined, "已排队核价。")],
      async () => { calls++; return reply({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } }); }, surveyChild);
    try {
      delegationLimit(f, 0);
      const { work } = await f.service.send({ text: "核对乙", request_id: "native-replay-stop" }, { project_ref: f.project });
      const id = work.work_id, child = async () => (await f.service.sdkSubtasks.list(id))[0]!;
      await until(async () => (await f.service.read(id)).rounds[0]?.phase === "completed", "parent finished");
      const initial = await child();
      assert.ok(initial.queued && initial.child_run);
      const caller = { assertCurrent() {}, async beforeEffect() {} };
      const stop = () => f.service.sdkSubtasks.command(id, initial.parent_run.run_id, initial.subagent_id,
        { kind: "stop", request_id: "native-initial-stop", child_run: initial.child_run! }, caller);
      assert.equal((await stop()).state, "applied");
      await until(async () => (await child()).state === "cancelled", "first attempt stopped");
      const retry = () => f.service.sdkSubtasks.command(id, initial.parent_run.run_id, initial.subagent_id,
        { kind: "retry", request_id: "native-retry", child_run: initial.child_run! }, caller);
      if (narrower) {
        await replaceDelegation(f, id);
        await assert.rejects(retry(), { code: "agent.role_execution_exceeded" });
        assert.equal((await child()).state, "cancelled");
        assert.equal(f.service.delegations.slots.reserved("subagent:" + initial.child_run.session_id), false);
        assert.equal(calls, 0);
        return;
      }
      const again = await retry();
      assert.equal(again.state, "applied");
      const next = await child();
      assert.notEqual(next.child_run!.run_id, initial.child_run.run_id);
      assert.equal((await stop()).state, "applied");
      assert.equal(f.service.delegations.slots.waiting("subagent:" + next.child_run!.session_id), true);
      assert.equal(calls, 0);
      delegationLimit(f, 1);
      const question = await until(async () => (await f.service.sdkSubtasks.questions(f.store.get("web-user", id)))[0], "question from successor");
      assert.equal(question.child.run_id, next.child_run!.run_id);
      assert.equal(calls, 1);
    } finally { await f.close(); }
  });
}

for (const action of ["complete", "stop", "stop-restart"] as const) {
  test("native slot: reply stop keeps a newly queued child and returns its result once " + action, { timeout: 60_000 }, async t => {
    const stop = action !== "complete";
    const hold = Promise.withResolvers<void>(), calls: number[] = [];
    const f = await delegationFixture(t, [sdkSurvey("foreground"),
      async () => { await hold.promise; return reply(undefined, "已安排核对乙。"); },
      () => reply(undefined, "查到乙 1280。")], async i => { calls.push(i); return reply(undefined, "乙 1280"); }, surveyChild);
    try {
      delegationLimit(f, 0);
      const { work } = await f.service.send({ text: "核对乙", request_id: "stop-native-reply" }, { project_ref: f.project });
      const read = () => f.service.read(work.work_id);
      const child = async () => (await f.service.sdkSubtasks.list(work.work_id))[0]!;
      await until(() => f.parentBodies.length === 2, "foreground response");
      if (stop) await f.service.control(work.work_id, { kind: "stop", reply_run_id: (await read()).rounds[0]!.run_id });
      else await f.service.send({ work_id: work.work_id, text: "这一条由我下轮亲自发", delivery: "after-run", request_id: "manual-after-native" }, {});
      hold.resolve();
      if (!stop) await until(async () => (await read()).rounds[0]?.phase === "completed", "parent finished");
      if (action === "stop-restart") {
        await f.restartHost();
        await f.service.notices.attachSchedule();
      }
      assert.equal((await child()).queued, true);
      delegationLimit(f, 1);
      await until(async () => {
        const row = await child();
        if (row.state !== "running") assert.equal(row.state, "completed", JSON.stringify({ row, calls }));
        return row.state === "completed";
      }, "native child finished");
      await until(async () => (await read()).rounds[1]?.phase === "completed", "native result in original conversation");
      assert.deepEqual(calls, [0]);
      assert.equal(f.parentBodies.length, 3);
      assert.ok(f.parentBodies[2]!.includes("乙 1280"));
      if (!stop) {
        assert.deepEqual((await read()).queued_inputs?.map(one => one.text), ["这一条由我下轮亲自发"]);
        assert.ok(!f.parentBodies[2]!.includes("这一条由我下轮亲自发"));
      }
    } finally { hold.resolve(); await f.close(); }
  });
}

test("native slot: a synchronous result already delivered during mixed dispatch does not start another parent turn", { timeout: 60_000 }, async t => {
  const slow = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("甲"), sdkSurvey("sync", false),
    () => reply(undefined, "乙的报价是 1280，甲还在核对。"), () => reply(undefined, "甲乙均已核对。")], async i => {
    if (i === 0) { await slow.promise; return reply(undefined, "甲 1250"); }
    return reply(undefined, "乙 1280");
  }, surveyChild);
  try {
    delegationLimit(f, 2);
    const { work } = await f.service.send({ text: "核对甲乙", request_id: "native-mixed-sync" }, { project_ref: f.project });
    const read = () => f.service.read(work.work_id);
    await until(async () => (await read()).rounds[0]?.phase === "completed", "parent got synchronous result");
    assert.ok(f.parentBodies[2]!.includes("乙 1280"));
    assert.equal((await read()).delegated![0]!.state, "running");
    slow.resolve();
    await until(async () => (await read()).rounds[1]?.phase === "completed", "Work result wakes parent");
    assert.ok(f.parentBodies[3]!.includes("甲 1250"));
    assert.equal(f.parentBodies.length, 4);
  } finally { slow.resolve(); await f.close(); }
});

for (const mixed of [false, true]) for (const replaced of [false, true]) {
  test(`native slot: restart with a finished report held for the person, mixed=${mixed} replaced=${replaced}`, { timeout: 60_000 }, async t => {
    const end = Promise.withResolvers<void>();
    const f = await delegationFixture(t, [sdkSurvey("held-result"), ...(mixed ? [survey("甲")] : []),
      () => reply(undefined, "我会汇总报价。")], async () => { await end.promise; return reply(undefined, "乙 1280"); }, surveyChild);
    try {
      delegationLimit(f, 1);
      const { work } = await f.service.send({ text: "核对报价", request_id: "sdk-revoke-finished" }, { project_ref: f.project });
      const id = work.work_id, read = () => f.service.read(id);
      await until(async () => (await read()).rounds[0]?.phase === "completed", "parent finished");
      delegationLimit(f, 0);
      holdWork(f, id);
      end.resolve();
      await until(async () => (await f.service.sdkSubtasks.list(id))[0]?.state === "completed", "result held for the person");
      if (replaced) await replaceDelegation(f, id);
      await f.restartHost();
      await f.service.notices.attachSchedule();
      assert.equal((await read()).rounds.length, 1, "a held result starts nothing, after a restart either");
      // What was handed out with it comes back with it, so that has its turn first.
      if (mixed && !replaced) delegationLimit(f, 1);
      await letGoOn(f, id);
      if (!replaced) {
        await until(async () => (await read()).rounds[1]?.phase === "completed", "original parent received the held result");
        assert.ok(f.parentBodies.at(-1)!.includes("乙 1280"));
        await f.restartHost();
        await f.service.notices.attachSchedule();
      }
      const other = await f.service.send({ text: "现在几点？", request_id: "unrelated-foreground" }, { project_ref: f.project });
      await until(async () => (await f.service.read(other.work.work_id)).rounds[0]?.phase === "completed" && !f.service.continuations.starting(id), "foreground finished");
      assert.equal((await read()).rounds.length, replaced ? 1 : 2);
      assert.equal(f.parentBodies.length, (mixed ? 4 : 3) + (replaced ? 0 : 1));
    } finally { end.resolve(); await f.close(); }
  });
}

test("native slot: a mixed work held for the person still surfaces the pending question after restart", { timeout: 60_000 }, async t => {
  const ask = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [sdkSurvey("region"), survey("甲"),
    () => reply(undefined, "正在核对甲乙。"), () => reply(undefined, "需要确认地区。")], async () => {
    await ask.promise;
    return reply({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } });
  }, surveyChild);
  try {
    delegationLimit(f, 1);
    const { work } = await f.service.send({ text: "核对甲乙", request_id: "native-mixed-parked" }, { project_ref: f.project });
    const id = work.work_id, read = () => f.service.read(id);
    await until(async () => (await read()).rounds[0]?.phase === "completed", "parent finished");
    delegationLimit(f, 0);
    holdWork(f, id);
    ask.resolve();
    await until(() => childAsks(f, id), "the question");
    await f.restartHost();
    await f.service.notices.attachSchedule();
    assert.equal((await read()).delegated![0]!.state, "queued");
    await letGoOn(f, id);
    await until(async () => (await read()).rounds[1]?.phase === "completed", "parent considers parked question");
    assert.equal(f.parentBodies.length, 4);
    assert.ok(f.parentBodies[3]!.includes("核对哪个地区"));
    assert.equal((await read()).rounds[1]!.awaiting_input.length, 1);
  } finally { ask.resolve(); await f.close(); }
});

for (const restart of [false, true]) {
  test("native slot: a question still open when the person writes goes with their round, then to them " + (restart ? "after a restart" : "live"), { timeout: 60_000 }, async t => {
    const ask = Promise.withResolvers<void>();
    const f = await delegationFixture(t, [sdkSurvey("region"), () => reply(undefined, "正在核对。"), () => reply(undefined, "需要确认地区。")],
      async () => { await ask.promise; return reply({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } }); }, surveyChild);
    try {
      const { work } = await f.service.send({ text: "核对乙", request_id: "native-person-" + restart }, { project_ref: f.project });
      const id = work.work_id, read = () => f.service.read(id);
      await until(async () => (await read()).rounds[0]?.phase === "completed", "parent finished");
      holdWork(f, id);
      ask.resolve();
      // Held: no round of the Host's has taken the question to the parent.
      await until(() => childAsks(f, id), "the question");
      if (restart) { await f.restartHost(); await f.service.notices.attachSchedule(); }
      assert.equal((await read()).rounds.at(-1)!.awaiting_input.length, 0, "the parent has not had its turn");
      await f.service.send({ text: "怎么样了？", work_id: id, request_id: "native-person-asks-" + restart }, {});
      const shown = await until(async () => (await read()).rounds[1]?.awaiting_input[0], "the person sees the question");
      assert.equal(f.parentBodies.length, 3);
      assert.ok(f.parentBodies[2]!.includes("核对哪个地区"), "their round took it to the parent");
      assert.equal(shown.prompt, "核对哪个地区？");
      const question = await f.service.sdkSubtasks.questionForPerson(id, shown.delegated_from!.run_id, shown.pending_id, shown.pending_revision!);
      assert.equal(question.pending.pending_id, shown.pending_id, "and may answer it");
    } finally { ask.resolve(); await f.close(); }
  });
}

for (const fact of [false, true]) {
  test(`native slot: ${fact ? "a question wakes the parent while a Work sibling is still at work" : "a result waits for the Work sibling handed out with it, and both wake the parent once"}`, { timeout: 60_000 }, async t => {
    const slow = Promise.withResolvers<void>(), fast = Promise.withResolvers<void>();
    const f = await delegationFixture(t, [survey("甲"), sdkSurvey("fast"), () => reply(undefined, "正在核对甲乙。"),
      () => reply(undefined, "先汇报乙。")], async i => {
      if (i === 0) { await slow.promise; return reply(undefined, "甲 1250"); }
      await fast.promise;
      return fact ? reply({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } }) : reply(undefined, "乙 1280");
    }, surveyChild);
    try {
      delegationLimit(f, 1);
      const { work } = await f.service.send({ text: "核对甲乙", request_id: "native-mixed" }, { project_ref: f.project });
      const read = () => f.service.read(work.work_id);
      const child = async () => (await f.service.sdkSubtasks.list(work.work_id))[0]!;
      await until(async () => (await read()).rounds[0]?.phase === "completed", "parent finished");
      delegationLimit(f, 2);
      fast.resolve();
      await until(async () => fact ? (await f.service.sdkSubtasks.questions(f.store.get("web-user", work.work_id))).length : (await child()).state === "completed", "fast child returned");
      if (!fact) {
        assert.equal((await read()).delegated![0]?.state, "running");
        assert.equal((await read()).rounds.length, 1);
        slow.resolve();
      }
      await until(async () => (await read()).rounds[1]?.phase === "completed", "native handback");
      assert.ok(f.parentBodies[3]!.includes(fact ? "核对哪个地区" : "乙 1280"));
      if (!fact) { assert.ok(f.parentBodies[3]!.includes("甲 1250")); assert.equal(f.parentBodies.length, 4); return; }
      {
        const shown = (await read()).rounds[1]!.awaiting_input;
        assert.equal(shown.length, 1);
        assert.equal(shown[0]!.delegated_from?.run_id, (await child()).child_run!.run_id);
      }
      assert.equal((await read()).delegated![0]?.state, "running");
      slow.resolve();
      await until(async () => (await read()).rounds[2]?.phase === "completed", "second Work handback");
      assert.equal(f.parentBodies.length, 5);
      assert.ok(f.parentBodies[4]!.includes("甲 1250"));
    } finally { slow.resolve(); fast.resolve(); await f.close(); }
  });
}

for (const action of ["release", "cancel", "replace", "cancel-before-restart"] as const) {
  test("native slot: held dispatch survives restart and rechecks authority before " + action, { timeout: 60_000 }, async t => {
    const calls: number[] = [];
    const f = await delegationFixture(t, [sdkSurvey("restart"), () => reply(undefined, "已安排核价。")],
      async num => { calls.push(num); return reply(undefined, "乙 1280"); }, surveyChild);
    try {
      delegationLimit(f, 0);
      const { work } = await f.service.send({ text: "核对乙", request_id: "native-restart-" + action }, { project_ref: f.project });
      const child = async () => (await f.service.sdkSubtasks.list(work.work_id))[0]!;
      await until(async () => (await f.service.read(work.work_id)).rounds[0]?.phase === "completed", "dispatch returned");
      const initial = await child();
      assert.equal(initial.queued, true);
      const stop = async () => {
        const outcome = await f.service.sdkSubtasks.command(work.work_id, initial.parent_run.run_id, initial.subagent_id,
          { kind: "stop", request_id: "stop-native-" + action, child_run: initial.child_run! }, { assertCurrent() {}, async beforeEffect() {} });
        assert.equal(outcome.state, "applied");
      };
      if (action === "cancel-before-restart") await stop();
      if (action === "replace") await replaceDelegation(f, work.work_id);
      await f.restartHost();
      await f.service.notices.attachSchedule();
      await f.service.notices.attachSchedule();
      assert.deepEqual(calls, []);
      const restored = await child();
      assert.deepEqual(restored.child_run, initial.child_run);
      if (action !== "cancel-before-restart") assert.equal(restored.queued, true);
      if (action === "cancel") await stop();
      delegationLimit(f, 1);
      if (action === "release") {
        await until(async () => (await child()).state === "completed", "recovered native child");
        assert.equal((await child()).budget?.attempt, 1);
        assert.deepEqual(calls, [0]);
        await until(async () => (await f.service.read(work.work_id)).rounds[1]?.phase === "completed", "recovered result reaches parent");
        assert.equal(f.parentBodies.length, 3);
        assert.ok(f.parentBodies[2]!.includes("乙 1280"));
      } else {
        await until(() => !f.service.delegations.slots.reserved("subagent:" + initial.child_run!.session_id), "no held capacity");
        if (action === "replace") {
          await until(async () => (await child()).queue_unconfirmed, "revoked reservation cannot run");
          assert.equal((await child()).state, "reconcile-required");
          assert.equal((await child()).queued, undefined);
          await stop();
        }
        assert.equal((await child()).state, "cancelled");
        assert.deepEqual(calls, []);
      }
    } finally { await f.close(); }
  });
}

for (const source of ["known", "missing", "missing-restart", "personal", "parked", "revoked"] as const) {
  test("native slot: scoped question releases capacity and only facts can go back from the parent " + source, { timeout: 60_000 }, async t => {
    const ask = Promise.withResolvers<void>();
    const restart = source === "parked" || source === "revoked";
    const calls: number[] = [];
    let pending: { work_id: string; information: { pending_id: string } } | undefined;
    const f = await delegationFixture(t, [sdkSurvey("quote"), () => reply(undefined, "我会核对报价和适用范围。"),
      () => {
        pending = roundMaterial(f.parentBodies.at(-1)!, "handed-back")?.results[0];
        if ((source === "known" || restart) && pending) return reply({ name: "follow-up-delegated-work", input: {
          work_id: pending.work_id, pending_id: pending.information.pending_id, facts: ["华东"] } });
        return reply(undefined, "还需要你确认。");
      }, () => reply(undefined, "已补充华东。"), () => reply(undefined, "已核对，华东报价 1280。")],
    async num => {
      calls.push(num);
      if (num === 0) { await ask.promise; return reply({ name: "ask-user", input: source === "personal"
        ? { why: "是否购买？" } : { purpose: "information", why: "核对哪个地区？" } }); }
      return reply(undefined, "华东报价 1280");
    }, surveyChild);
    try {
      delegationLimit(f, 1);
      const { work } = await f.service.send({ text: source === "known" || restart ? "核查华东的报价" : "核查乙的报价", request_id: "sdk-ask-" + source }, { project_ref: f.project });
      await until(async () => (await f.service.read(work.work_id)).rounds[0]?.phase === "completed" && calls.length === 1, "initial parent complete");
      delegationLimit(f, 0);
      if (restart) holdWork(f, work.work_id);
      ask.resolve();
      const child = async () => (await f.service.sdkSubtasks.list(work.work_id))[0]!;
      if (restart) {
        await until(() => childAsks(f, work.work_id), "the held question");
        if (source === "revoked") await replaceDelegation(f, work.work_id);
        await f.restartHost();
        await f.service.notices.attachSchedule();
        const saved = await child(), held = f.store.get("web-user", work.work_id);
        const q = (await f.service.sdkSubtasks.read(work.work_id, saved.parent_run.run_id, saved.subagent_id)).conversation.questions;
        assert.equal(q.length, 1);
        assert.ok(q[0]?.parked && q[0].answerable);
        assert.equal((await f.service.delegations.dispatches.helperSlot(f.service.delegations.dispatches.scene.conversation(held.work_id)!, saved.child_run!.session_id, () => {})).reservation
          === await f.adapter.subagents!.admission!(saved.parent_run, saved.child_run!), source !== "revoked");
        if (source === "revoked") {
          assert.equal((await f.service.sdkSubtasks.questions(f.store.get("web-user", work.work_id))).length, 0);
          assert.deepEqual(calls, [0]);
          return;
        }
        await letGoOn(f, work.work_id);
      }
      const view = await until(async () => {
        const result = await f.service.read(work.work_id);
        assert.notEqual(result.rounds[1]?.phase, "failed");
        return result.rounds[1]?.phase === "completed" ? result : undefined;
      }, "parent handles original child question");
      assert.equal(Boolean(pending), source !== "personal");
      assert.deepEqual(calls, [0]);
      const shown = view.rounds.at(-1)!.awaiting_input;
      if (source === "personal") {
        assert.equal((await f.service.sdkSubtasks.read(work.work_id, (await child()).parent_run.run_id, (await child()).subagent_id)).conversation.questions.length, 1);
        return;
      }
      assert.equal(pending!.work_id, (await child()).subagent_id);
      if (source === "missing" || source === "missing-restart") {
        if (source === "missing-restart") {
          await f.restartHost();
          await f.service.notices.attachSchedule();
          const restored = await f.service.read(work.work_id);
          assert.equal(restored.rounds.at(-1)!.awaiting_input[0]?.pending_id, pending!.information.pending_id);
        }
        assert.equal(shown[0]?.pending_id, pending!.information.pending_id);
        assert.equal(shown.length, 1);
        const input = { ...shown[0]!.delegated_from!, pending_id: shown[0]!.pending_id, pending_revision: shown[0]!.pending_revision, text: "华东" };
        const caller = { assertCurrent() {}, async beforeEffect() {} };
        const answer = () => f.service.sdkSubtasks.answerFromChat(work.work_id, input, caller);
        await answer();
        await assert.rejects(answer(), { code: "assistant.stale" });
      } else assert.equal(shown.length, 0);
      assert.ok((await child()).queued);
      assert.ok(f.service.delegations.slots.waiting("subagent:" + (await child()).child_run!.session_id));
      delegationLimit(f, 1);
      await until(async () => (await child()).state === "completed", "native answer consumed");
      assert.deepEqual(calls, [0, 1]);
    } finally { ask.resolve(); await f.close(); }
  });
}

test("W2-18-A4-LIMITS-01 five real assignments across projects share slots and refill in order after a stop and live budget changes", { timeout: 60_000 }, async t => {
  const holds = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
  const calls: number[] = [];
  const f = await delegationFixture(t, [
    survey("甲"), survey("乙"), () => reply(undefined, "正在核查甲乙。"),
    survey("丙"), survey("丁"), survey("戊"), () => reply(undefined, "丙丁戊正在等空位。"),
  ], async index => { calls.push(index); await holds[index]!.promise; return reply(undefined, "调研完成"); });
  try {
    delegationLimit(f, 2);
    const send = async (key: string, project_ref: typeof f.project, count: number) => {
      const sent = await f.service.send({ text: "调研" + key, request_id: "req-budget-" + key }, { project_ref });
      return until(async () => {
        const view = await f.service.read(sent.work.work_id);
        return view.delegated?.length === count && view.work.state === "completed" ? view : undefined;
      }, "parent returned while children are busy");
    };
    const first = await send("first", f.project, 2);
    await until(() => calls.length === 2, "two slots in use");
    const second = await send("second", { project_id: "second", storage_key: "memory:second" }, 3);
    const id = (title: string) => [...first.delegated!, ...second.delegated!].find(row => row.title === title)!.work_id;
    const state = async (title: string) => (await f.service.read(id(title))).work.state;
    assert.deepEqual(second.delegated!.map(item => item.state), ["queued", "queued", "queued"]);
    assert.deepEqual(waitingParts(f).map(item => item.handout.title), ["丙", "丁", "戊"]);
    assert.equal(calls.length, 2);
    assert.equal(f.store.get("web-user", id("丙")).scope.project_id, "second");
    await assert.rejects(f.service.delegation(f.store.get("web-user", first.work.work_id))!.stop(id("丙")), { code: "agent.handout_scope" });
    await f.service.control(id("丁"), { kind: "stop" });
    assert.equal(await state("丁"), "stopped");
    delegationLimit(f, 3);
    await until(async () => calls.length === 3 && await state("丙") === "running", "oldest eligible work started after increase");
    assert.equal(await state("戊"), "queued");
    delegationLimit(f, 2);
    assert.deepEqual(await Promise.all(["甲", "乙", "丙"].map(state)), ["running", "running", "running"]);
    holds[0]!.resolve();
    await until(async () => await state("甲") === "completed", "first finished");
    assert.equal(await state("戊"), "queued");
    holds[1]!.resolve();
    await until(async () => calls.length === 4 && await state("戊") === "running", "free slot refilled");
    assert.equal(f.store.rounds(id("丁")).length, 0);
    assert.equal(waitingParts(f).length, 0);
    holds[2]!.resolve(); holds[3]!.resolve();
    await until(async () => await state("丙") === "completed" && await state("戊") === "completed", "all finished");
    assert.equal(calls.length, 4);
  } finally { for (const held of holds) held.resolve(); await f.close(); }
});

test("queued work survives a Host restart and duplicate attachment, without starting at zero or after cancellation", { timeout: 60_000 }, async t => {
  let starts = 0;
  const f = await delegationFixture(t, [survey("甲"), survey("乙"), () => reply(undefined, "排队等空位。")],
    async () => { starts++; return reply(undefined, "唯一交付"); });
  try {
    delegationLimit(f, 0);
    const parent = (await f.service.send({ text: "调研两个对象", request_id: "req-budget-reopen" }, { project_ref: f.project })).work.work_id;
    await until(async () => (await f.service.read(parent)).work.state === "completed" && waitingParts(f).length === 2, "queued");
    const [first, second] = waitingParts(f);
    await f.service.delegation(f.store.get("web-user", parent))!.stop(first!.handout.part_id);
    await f.restartHost();
    await f.service.notices.attachSchedule();
    await f.service.notices.attachSchedule();
    assert.equal(starts, 0);
    assert.equal((await f.service.read(second!.handout.part_id)).work.state, "queued");
    delegationLimit(f, 1);
    await until(async () => (await f.service.read(second!.handout.part_id)).work.state === "completed", "restored assignment delivered");
    assert.equal(starts, 1);
    assert.equal(f.store.rounds(first!.handout.part_id).length, 0);
    assert.equal(f.store.rounds(second!.handout.part_id).length, 1);
    assert.equal(waitingParts(f).length, 0);
  } finally { await f.close(); }
});

test("two conversations compete for the same last slot before either model returns", { timeout: 60_000 }, async t => {
  const both = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0, live = 0, peak = 0;
  const f = await delegationFixture(t, [
    async () => { await both.promise; return survey("甲")(); },
    () => { both.resolve(); return survey("乙")(); },
  ], async () => {
    calls++;
    peak = Math.max(peak, ++live);
    await release.promise;
    live--;
    return reply(undefined, "独立调研完成");
  });
  try {
    delegationLimit(f, 1);
    const sent = await Promise.all(["first", "second"].map(key => f.service.send({ text: key, request_id: "req-race-" + key },
      { project_ref: { project_id: key, storage_key: "memory:" + key } })));
    const parents = () => Promise.all(sent.map(item => f.service.read(item.work.work_id)));
    await until(async () => calls === 1 && (await parents()).every(view => view.work.state === "completed" && view.delegated?.length === 1), "both accepted");
    assert.deepEqual((await parents()).map(view => view.delegated![0]!.state).sort(), ["queued", "running"]);
    release.resolve();
    await until(async () => (await parents()).every(view => view.delegated?.[0]?.state === "completed" && view.rounds.length === 2 && view.work.state === "completed"), "both reports");
    assert.deepEqual([calls, peak], [2, 1]);
  } finally { both.resolve(); release.resolve(); await f.close(); }
});

for (const reason of ["parent", "child", "unknown", "committed"] as const) test(`queued recovery checks the original authority and Send before dispatch (${reason})`, { timeout: 60_000 }, async t => {
  let calls = 0;
  const f = await delegationFixture(t, [survey("甲"), () => reply(undefined, "排队中。")], async () => { calls++; return reply(undefined, "完成"); });
  try {
    delegationLimit(f, 0);
    const parent = (await f.service.send({ text: "调研", request_id: "req-recover-" + reason }, { project_ref: f.project })).work.work_id;
    await until(async () => (await f.service.read(parent)).work.state === "completed" && waitingParts(f).length, "queued");
    const { session_id, handout } = waitingParts(f)[0]!, child = handout.part_id, { pending } = handout;
    if (reason === "committed") {
      delegationLimit(f, 1);
      await until(async () => (await f.service.read(parent)).work.state === "completed" && f.store.rounds(parent).length === 2, "report");
      // Simulate interruption after the Send committed but before its pending input was removed.
      await f.adapter.collaboration!.boards!.handouts.write(session_id, child, now => ({ ...now!, pending }));
    } else if (reason === "unknown") {
      const claim = f.store.requests.claimRequest("web-user", "delegated-" + pending.node_id.replaceAll(".", "-"), child);
      assert.ok(claim.claimed);
    } else {
      await replaceDelegation(f, reason === "parent" ? parent : child);
    }
    delegationLimit(f, 0);
    const before = f.store.get("web-user", child), notices = toldNow(f.store.notices);
    await f.restartHost();
    await f.service.notices.attachSchedule();
    if (reason === "parent" || reason === "child") delegationLimit(f, 1);
    if (reason === "committed") {
      await until(() => !waitingParts(f).length, "existing attempt reconciled");
      assert.equal(calls, 1);
      assert.equal(f.store.rounds(child).length, 1);
      assert.equal(f.store.rounds(parent).length, 2);
    } else {
      await until(async () => (await f.service.read(child)).work.state === "needs-check", "uncertain assignment stopped");
      assert.deepEqual(f.store.get("web-user", child), before);
      assert.equal(calls, 0);
      assert.equal(f.store.rounds(child).length, 0);
      const step = (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", child).delegated_by!.taskboard_id)).find(cell => cell.node_id === pending.node_id)!;
      assert.equal(step.state, "ready");
      assert.ok(!step.attempted);
    }
    assert.deepEqual(toldNow(f.store.notices), notices);
  } finally { await f.close(); }
});

// The person stops the work at the moment its queued part starts, or after a start whose outcome was lost. Either way the part
// may already have run, which is no reason to refuse: the stop ends what runs, and the assignment is never sent a second time.
for (const start of ["accepted", "lost"] as const) test(`a queued part that may have started never keeps its work from being stopped and put away (${start})`, { timeout: 60_000 }, async t => {
  let calls = 0;
  const f = await delegationFixture(t, [survey("甲"), () => reply(undefined, "排队中。")], async (_round, signal) => {
    calls++;
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  try {
    delegationLimit(f, 0);
    const parent = (await f.service.send({ text: "调研", request_id: "req-stop-start-" + start }, { project_ref: f.project })).work.work_id;
    await until(async () => (await f.service.read(parent)).work.state === "completed" && waitingParts(f).length, "queued");
    const queued = waitingParts(f)[0]!.handout, child = queued.part_id;
    if (start === "accepted") {
      const stopping = Promise.withResolvers<unknown>();
      const dispatch = f.service.dispatcher.dispatch;
      t.mock.method(f.service.dispatcher, "dispatch", async (...args: Parameters<typeof dispatch>) => {
        const result = await dispatch.apply(f.service.dispatcher, args);
        if (args[0].work_id === child) {
          stopping.resolve(f.service.control(parent, { kind: "stop" }));
          await until(() => { try { f.store.permissionTransitions.assertWorkPermissionTransitionFree(child); return false; } catch { return true; } }, "the stop holds the work");
        }
        return result;
      });
      delegationLimit(f, 1);
      await stopping.promise;
    } else {
      assert.ok(f.store.requests.claimRequest("web-user", "delegated-" + queued.pending.node_id.replaceAll(".", "-"), child).claimed);
      await f.restartHost();
      await f.service.notices.attachSchedule();
      await until(async () => (await f.service.read(child)).work.state === "needs-check", "an uncertain start is shown");
      await f.service.control(parent, { kind: "stop" });
    }
    await until(async () => (await f.service.read(child)).work.state === "stopped", "the part is stopped");
    assert.equal(waitingParts(f).length, 0);
    delegationLimit(f, 2);
    await f.service.archive(parent, true);
    assert.equal(f.store.get("web-user", parent).archived, true);
    assert.equal(calls, start === "accepted" ? calls : 0, "a lost start is not repeated");
    assert.ok(calls <= 1);
  } finally { await f.close(); }
});

test("putting a finished sub-task away does not end the reply that is reporting its result", { timeout: 60_000 }, async t => {
  const reporting = Promise.withResolvers<void>(), archived = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("甲"), () => reply(undefined, "已派出。"),
    async () => { reporting.resolve(); await archived.promise; return reply({ name: "check-delegated-work", input: {} }); },
    () => reply(undefined, "甲的结论可用。")], async () => reply(undefined, "甲的数据。"));
  try {
    const parent = (await f.service.send({ text: "调研", request_id: "req-archive-reported" }, { project_ref: f.project })).work.work_id;
    await reporting.promise;
    await f.service.archive((await f.service.read(parent)).delegated![0]!.work_id, true);
    archived.resolve();
    const view = await until(async () => { const now = await f.service.read(parent); return now.rounds.length === 2 && ["completed", "failed"].includes(now.work.state) ? now : undefined; }, "the report");
    assert.equal(view.work.state, "completed");
    assert.match(view.rounds[1]!.turns.map(turn => turn.text).join("\n"), /甲的结论可用/);
  } finally { archived.resolve(); await f.close(); }
});

for (const stage of ["before-material", "unreadable", "after-material", "starting"] as const) test(`a child settles while the previous return is being prepared (${stage})`, { timeout: 30_000 }, async t => {
  const signals = Array.from({ length: stage === "before-material" ? 3 : 2 }, () => Promise.withResolvers<void>());
  const blocked = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("区域0"), () => reply(undefined, "分区核实。"), ...signals.slice(1).map((_, i) => survey("区域" + (i + 1))), () => reply(undefined, "其余的也派了。"),
    async () => { await answer.promise; return reply(undefined, "已核实首批数据。"); }, () => reply(undefined, "已核实剩余数据。"),
  ], async index => { await signals[index]!.promise; return reply(undefined, "数据" + index); });
  try {
    const id = (await f.service.send({ text: "分区调研", request_id: "req-overlap-" + stage }, { project_ref: f.project })).work.work_id;
    const read = () => f.service.read(id);
    // The rest is another order of the person's, so the first is not waited for with it.
    await until(async () => (await read()).work.state === "completed", "the first handed out");
    await f.service.send({ work_id: id, text: "其余的也调研", request_id: "req-overlap-rest-" + stage }, { project_ref: f.project });
    await until(async () => { const v = await read(); return v.work.state === "completed" && v.delegated?.filter(c => c.state === "running").length === signals.length; }, "children running");
    const hold = async () => { blocked.resolve(); await proceed.promise; };
    if (stage === "starting") {
      const summary = f.service.reads.summary.bind(f.service.reads);
      t.mock.method(f.service.reads, "summary", async (...args: Parameters<typeof summary>) => {
        if (args[0].work_id === id && f.store.rounds(id).length === 3) await hold();
        return summary(...args);
      });
    } else {
      const { returns } = f.service.delegations.dispatches, material = returns.material.bind(returns);
      t.mock.method(returns, "material", async (...args: Parameters<typeof material>) => {
        if (args[0].id === id && (stage === "before-material" || stage === "unreadable")) await hold();
        const result = await material(...args);
        if (args[0].id === id && stage === "after-material") await hold();
        return result;
      });
    }
    const board = f.store.get("web-user", id).taskboard_id!;
    const done = async (count: number) => (await f.adapter.collaboration!.boards!.read(board))
      .filter(cell => cell.parent === "work" && cell.state === "succeeded" && cell.ended_at).length === count;
    signals[0]!.resolve();
    await blocked.promise;
    signals[1]!.resolve();
    await until(() => done(2), "second result ready");
    if (stage === "unreadable") {
      const original = f.service.reads.assistantPart.bind(f.service.reads);
      let failed = false;
      t.mock.method(f.service.reads, "assistantPart", async (...args: Parameters<typeof original>) => {
        if (!failed && args[0].title === "区域1") { failed = true; throw new Error("Reply temporarily unavailable"); }
        return original(...args);
      });
    }
    answer.resolve();
    if (stage === "starting") await until(async () => (await read()).rounds[2]?.phase === "completed", "return finished before Send receipt");
    proceed.resolve();
    if (signals[2]) {
      await until(async () => (await read()).rounds[2]?.phase === "completed", "combined round");
      signals[2].resolve();
    }
    await until(async () => (await read()).rounds[3]?.phase === "completed", "remaining round");
    const returned = (round: number) => roundMaterial(f.parentBodies[signals.length + 1 + round]!, "handed-back").results
      .map((row: { delegate_reply: string }) => row.delegate_reply).sort();
    assert.deepEqual(returned(1), signals[2] ? ["数据0", "数据1"] : stage === "unreadable" ? ["数据0", undefined] : ["数据0"]);
    assert.deepEqual(returned(2), [signals[2] ? "数据2" : "数据1"]);
    await f.restartHost();
    await f.service.notices.attachSchedule();
    assert.equal(f.store.rounds(id).length, 4);
    assert.equal(f.parentBodies.length, signals.length + 4);
  } finally { for (const signal of signals) signal.resolve(); proceed.resolve(); answer.resolve(); await f.close(); }
});

test("a second result arriving across a tool during the first hand-back is reported exactly once", { timeout: 60_000 }, async t => {
  const a = Promise.withResolvers<void>(), b = Promise.withResolvers<void>(), tool = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("华东"), () => reply(undefined, "先核实华东。"), survey("华北"), () => reply(undefined, "华北也派了。"),
    async () => { tool.resolve(); await proceed.promise; return reply({ name: "context-remaining", input: {} }); },
    () => reply(undefined, "华东已核实。"), () => reply(undefined, "华北也核实了。"),
  ], async index => { await (index ? b : a).promise; return reply(undefined, index ? "华北样本" : "华东样本"); });
  try {
    const id = (await f.service.send({ text: "两地调研", request_id: "req-concurrent-results" }, { project_ref: f.project })).work.work_id;
    await until(async () => (await f.service.read(id)).work.state === "completed" && f.store.rounds(id).length === 1, "initial turn");
    await f.service.send({ work_id: id, text: "华北也调研", request_id: "req-concurrent-more" }, { project_ref: f.project });
    await until(async () => (await f.service.read(id)).work.state === "completed" && f.store.rounds(id).length === 2, "the person's next order");
    a.resolve();
    await until(() => f.parentBodies.length === 5, "first result");
    await tool.promise;
    b.resolve();
    await until(async () => (await f.service.read(id)).delegated?.every(child => child.state === "completed"), "both complete");
    proceed.resolve();
    await until(async () => (await f.service.read(id)).work.state === "completed" && f.store.rounds(id).length === 4, "second result");
    const results = (index: number) => roundMaterial(f.parentBodies[index]!, "handed-back").results.map((item: { delegate_reply: string }) => item.delegate_reply);
    assert.deepEqual(results(4), ["华东样本"]);
    assert.deepEqual(results(6), ["华北样本"]);
    assert.equal(f.parentBodies.length, 7);
    assert.deepEqual(f.store.rounds(id).map(row => row.written_by), [undefined, undefined, "host", "host"]);
  } finally { a.resolve(); b.resolve(); proceed.resolve(); await f.close(); }
});

test("a later foreground turn that explicitly read this result does not receive a duplicate report", { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(), checking = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("华东"), () => reply(undefined, "调研中。"),
    () => { checking.resolve(); return reply({ name: "check-delegated-work", input: { wait_seconds: 20 } }); },
    () => reply(undefined, "华东二十份。"),
  ], async () => { await release.promise; return reply(undefined, "华东二十份。"); });
  try {
    const id = (await f.service.send({ text: "调查华东", request_id: "req-read-later" }, { project_ref: f.project })).work.work_id;
    await until(async () => (await f.service.read(id)).work.state === "completed", "initial turn");
    await f.service.send({ work_id: id, text: "现在进展如何？", request_id: "req-check-later" }, {});
    await checking.promise;
    release.resolve();
    await until(async () => (await f.service.read(id)).work.state === "completed" && (await rootOf(f, id)).continuation?.state === "started", "result read");
    assert.ok(f.parentBodies[3]!.includes("华东二十份"));
    await f.restartHost();
    await f.service.notices.attachSchedule();
    assert.equal((await f.service.read(id)).rounds.length, 2);
    assert.equal(f.parentBodies.length, 4);
  } finally { release.resolve(); await f.close(); }
});

test("an unavailable status read cannot consume the child's eventual text result", { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(), held = Promise.withResolvers<void>(), check = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("华东"), () => reply(undefined, "已派出。"),
    async () => { held.resolve(); await check.promise; return reply({ name: "check-delegated-work", input: { wait_seconds: 0 } }); },
    () => reply(undefined, "还要核实结果。"), () => reply(undefined, "收到原始数据。"),
  ], async () => { await release.promise; return reply(undefined, "原始样本二十份"); });
  try {
    const id = (await f.service.send({ text: "调查华东", request_id: "req-read-unavailable" }, { project_ref: f.project })).work.work_id;
    const child = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" ? view.delegated?.[0]?.work_id : undefined; });
    await f.service.send({ work_id: id, text: "进展如何？", request_id: "req-unavailable-status" }, {});
    await held.promise;
    release.resolve();
    await until(async () => (await f.service.read(child)).work.state === "completed", "child ready");
    const read = f.service.reads.assistantPart.bind(f.service.reads);
    let failed = false;
    t.mock.method(f.service.reads, "assistantPart", async (...args: Parameters<typeof read>) => {
      if (!failed && args[0].work_id === child) { failed = true; throw new Error("Result storage unavailable"); }
      return read(...args);
    });
    check.resolve();
    await until(async () => f.parentBodies.length === 5 && (await f.service.read(id)).work.state === "completed", "result after failed read");
    assert.ok(failed);
    assert.ok(f.parentBodies[3]!.includes("needs-check"));
    assert.ok(!f.parentBodies[3]!.includes("原始样本二十份"));
    assert.equal(roundMaterial(f.parentBodies[4]!, "handed-back").results[0].delegate_reply, "原始样本二十份");
    assert.equal(f.store.rounds(id).length, 3);
  } finally { release.resolve(); check.resolve(); await f.close(); }
});

for (const target of ["child", "parent"]) test("a replaced issuer grant cannot record a late stop of the old assignment via " + target, { timeout: 60_000 }, async t => {
  const running = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("华东"), () => reply(undefined, "核对后会给你结论。")],
    async (_round, signal) => {
      running.resolve();
      await Promise.race([finish.promise, new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), { once: true }))]);
      return reply(undefined, "原授权的晚到结果。");
    });
  try {
    const id = (await f.service.send({ text: "调研华东", request_id: "req-old-issuer-" + target }, { project_ref: f.project })).work.work_id;
    await running.promise;
    const child = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" ? view.delegated?.[0]?.work_id : undefined; });
    const board = f.store.get("web-user", id).taskboard_id!;
    const parts = async () => (await f.adapter.collaboration!.boards!.read(board)).filter(cell => cell.parent === "work");
    const before = await parts();
    assert.equal(before[0]?.state, "running");
    await replaceDelegation(f, id);
    await f.service.control(target === "child" ? child : id, { kind: "stop" });
    await until(async () => (await f.service.read(child)).work.state === "stopped", "old child stopped");
    await f.service.subtaskReports.idle();
    assert.deepEqual(await parts(), before);
    assert.equal(f.store.rounds(id).length, 1);
    finish.resolve();
    await f.restartHost();
    assert.equal(await f.service.notices.attachSchedule(), true);
    const [restored] = await parts();
    assert.ok(restored);
    assert.equal(restored.ended_at, undefined);
    assert.equal(f.store.rounds(id).length, 1);
  } finally { finish.resolve(); await f.close(); }
});

test("a second result read while the status snapshot is in flight carries its own delivery receipt", { timeout: 20_000 }, async t => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), checking = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("甲"), survey("乙"), () => reply({ name: "check-delegated-work", input: { wait_seconds: 50 } }),
    () => reply(undefined, "两份核价都已完成。"),
  ], async index => { await (index ? second : first).promise; return reply(undefined, index ? "核价乙" : "核价甲"); });
  const delegation = f.service.delegation.bind(f.service);
  t.mock.method(f.service, "delegation", (...args: Parameters<typeof delegation>) => {
    const original = delegation(...args);
    return original && { ...original, status: (...input: Parameters<typeof original.status>) => {
      checking.resolve(); return original.status(...input);
    } };
  });
  try {
    const id = (await f.service.send({ text: "核价", request_id: "req-status-overlap" }, { project_ref: f.project })).work.work_id;
    await checking.promise;
    const board = f.store.get("web-user", id).taskboard_id!;
    const done = async () => (await f.adapter.collaboration!.boards!.read(board)).filter(cell => cell.parent === "work" && cell.state === "succeeded");
    const stateFor = f.service.reads.stateFor.bind(f.service.reads);
    let crossed = false;
    t.mock.method(f.service.reads, "stateFor", async (...args: Parameters<typeof stateFor>) => {
      if (!crossed && args[1].title === "乙" && !args[2] && (await done()).length === 1) {
        crossed = true;
        second.resolve();
        await until(async () => (await done()).length === 2, "second result while reading status");
      }
      return stateFor(...args);
    });
    first.resolve();
    await until(async () => f.parentBodies.length >= 4 && (await f.service.read(id)).work.state === "completed", "both results read");
    assert.ok(crossed);
    const body = f.parentBodies[3]!;
    for (const cell of await done()) assert.ok(cell.attempt_run && body.includes(cell.attempt_run));
    assert.ok(body.includes("核价甲") && body.includes("核价乙"));
    await f.restartHost();
    await f.service.notices.attachSchedule();
    assert.equal(f.parentBodies.length, 4);
    assert.equal(f.store.rounds(id).length, 1);
  } finally { first.resolve(); second.resolve(); await f.close(); }
});

test("a status wait yields the first returned result and the remaining child later wakes the parent once", { timeout: 20_000 }, async t => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), checking = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("华东"), survey("华北"),
    () => reply({ name: "check-delegated-work", input: { wait_seconds: 50 } }),
    () => reply(undefined, "第一份已核实。"), () => reply(undefined, "第二份已核实。"),
  ], async index => { await (index ? second : first).promise; return reply(undefined, index ? "第二份样本" : "第一份样本"); });
  const delegation = f.service.delegation.bind(f.service);
  t.mock.method(f.service, "delegation", (...args: Parameters<typeof delegation>) => {
    const original = delegation(...args);
    return original && { ...original, status: (...input: Parameters<typeof original.status>) => {
      const result = original.status(...input);
      checking.resolve();
      return result;
    } };
  });
  try {
    const id = (await f.service.send({ text: "两地调研", request_id: "req-first-return" }, { project_ref: f.project })).work.work_id;
    await checking.promise;
    first.resolve();
    await until(async () => (await f.service.read(id)).work.state === "completed", "parent returned with one result");
    assert.ok(f.parentBodies[3]?.includes("第一份样本"));
    assert.equal(f.store.rounds(id).length, 1);
    second.resolve();
    await until(async () => f.store.rounds(id).length === 2 && (await f.service.read(id)).work.state === "completed", "remaining result");
    assert.deepEqual(roundMaterial(f.parentBodies[4]!, "handed-back").results.map((row: { delegate_reply: string }) => row.delegate_reply), ["第二份样本"]);
    await f.restartHost();
    await f.service.notices.attachSchedule();
    assert.equal(f.store.rounds(id).length, 2);
    assert.equal(f.parentBodies.length, 5);
  } finally { first.resolve(); second.resolve(); await f.close(); }
});

test("a status wait yields to a queued assignment or its pending question before the step ends", { timeout: 20_000 }, async t => {
  const ask = Promise.withResolvers<void>(), executing = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("核价"), () => reply(undefined, "等核实后再汇报。")], async () => {
    executing.resolve();
    await ask.promise;
    return reply({ name: "ask-user", input: { purpose: "information", why: "送货地区是哪里？" } });
  });
  try {
    delegationLimit(f, 0);
    const id = (await f.service.send({ text: "核价，送货地区华东", request_id: "req-status-question" }, { project_ref: f.project })).work.work_id;
    const child = await until(async () => { const v = await f.service.read(id); return v.work.state === "completed" ? v.delegated?.[0] : undefined; });
    holdWork(f, id);
    const delegate = f.service.delegation(f.store.get("web-user", id))!;
    const status = () => delegate.status({ work_ids: [child.work_id], wait_ms: 50_000 }, t.signal);
    assert.equal((await status())[0]?.state, "queued");
    delegationLimit(f, 1);
    await executing.promise;
    const inspecting = Promise.withResolvers<void>(), original = f.service.reads.stateFor.bind(f.service.reads);
    t.mock.method(f.service.reads, "stateFor", async (...args: Parameters<typeof original>) => {
      const state = await original(...args);
      if (args[1].work_id === child.work_id && state === "running") inspecting.resolve();
      return state;
    });
    const checking = status();
    await inspecting.promise;
    ask.resolve();
    const [pending] = await checking;
    assert.equal(pending?.state, "waiting-input");
    assert.ok(pending.information?.pending_id);
    const [again] = await status();
    assert.equal(again?.information?.pending_id, pending.information.pending_id);
    assert.equal(f.store.rounds(id).length, 1);
  } finally { ask.resolve(); await f.close(); }
});

test("stopping one foreground reply preserves a running assignment and its automatic result", { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(), speaking = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [survey("华东"), () => reply(undefined, "核对后会给你结论。"),
    async () => { speaking.resolve(); await finish.promise; return reply(undefined, "这是另一轮。"); },
    () => reply(undefined, "华东样本比上周多五个。")],
    async () => { await release.promise; return reply(undefined, "华东样本比上周多五个。"); });
  try {
    const id = (await f.service.send({ text: "帮我调研华东地区", request_id: "req-survey-start" }, { project_ref: f.project })).work.work_id;
    const parent = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" && view.delegated?.[0]?.state === "running" ? view : undefined; });
    const ask = await f.service.send({ text: "再给我讲个故事", work_id: id, request_id: "req-foreground-chat" }, {});
    await speaking.promise;
    const queued = await f.service.send({ work_id: id, text: "手动下一轮再发的消息", delivery: "after-run", request_id: "req-manual-next-turn" }, {});
    assert.equal(queued.outcome, "queued");
    await assert.rejects(f.service.control(id, { kind: "stop", reply_run_id: parent.rounds[0]!.run_id }), { code: "assistant.stale" });
    await f.service.control(id, { kind: "stop", reply_run_id: ask.run_id! });
    assert.equal((await f.service.read(parent.delegated![0]!.work_id)).work.state, "running");
    finish.resolve();
    release.resolve();
    const report = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" && view.rounds.length === 3 ? view.rounds.at(-1) : undefined; }, "automatic report after a foreground cancellation");
    assert.ok(report.turns.some(t => t.kind === "assistant" && t.text?.includes("华东样本")));
    assert.equal(f.store.rounds(id).at(-1)!.written_by, "host");
    assert.deepEqual((await f.service.read(id)).queued_inputs?.map(input => input.text), ["手动下一轮再发的消息"]);
    assert.ok(!f.parentBodies.at(-1)!.includes("手动下一轮再发的消息"));
  } finally { finish.resolve(); release.resolve(); await f.close(); }
});

for (const reason of ["pause", "question", "cancel-resume", "revoke-parent"] as const) test(`a delegated ${reason} yields its slot, rejoining behind ready work only when execution resumes`, { timeout: 60_000 }, async t => {
  const firstTurn = Promise.withResolvers<void>(), other = Promise.withResolvers<void>();
  let calls = 0;
  const f = await delegationFixture(t, [survey("甲"), survey("乙"), () => reply(undefined, "我会在原对话汇总结果。")],
    async index => {
      calls++;
      if (index === 0) {
        await firstTurn.promise;
        return reason === "pause" ? reply({ name: "find-capabilities", input: { query: "查找公开信息" } }) : reply({ name: "ask-user", input: { why: "需要几天的数据？" } });
      }
      if (index === 1) await other.promise;
      return reply(undefined, "已整理。");
    });
  try {
    delegationLimit(f, 1);
    const parent = (await f.service.send({ text: "安排两项调研", request_id: "req-return-" + reason }, { project_ref: f.project })).work.work_id;
    const view = await until(async () => {
      const view = await f.service.read(parent);
      return view.work.state === "completed" && view.delegated?.length === 2 && calls === 1 ? view : undefined;
    }, "two assignments");
    const first = view.delegated!.find(row => row.title === "甲")!.work_id;
    const next = view.delegated!.find(row => row.title === "乙")!.work_id;
    assert.equal((await f.service.read(next)).work.state, "queued");
    if (reason === "pause") await f.service.control(first, { kind: "pause" });
    firstTurn.resolve();
    await until(async () => calls === 2 && (await f.service.read(next)).work.state === "running", "second child began");
    const paused = await f.service.read(first);
    assert.equal(paused.work.state, reason === "pause" ? "paused" : "waiting-input");
    if (reason === "pause") await f.service.control(first, { kind: "resume" });
    else {
      const round = paused.rounds.at(-1)!, pending = round.awaiting_input[0]!;
      await f.service.outcomes.answer(first, { run_id: round.run_id, pending_id: pending.pending_id, pending_revision: pending.pending_revision, text: "三天" });
    }
    await until(async () => (await f.service.read(first)).work.state === "queued", "resume waiting for another slot");
    assert.equal(calls, 2);
    if (reason === "cancel-resume") await f.service.control(first, { kind: "stop" });
    if (reason === "revoke-parent") await replaceDelegation(f, parent);
    other.resolve();
    await until(async () => (await f.service.read(next)).work.state === "completed", "other completed");
    if (reason === "revoke-parent") {
      await until(async () => ["failed", "stopped", "needs-check"].includes((await f.service.read(first)).work.state), "no resume under a replaced parent grant");
      assert.equal(calls, 2);
      assert.equal(f.store.rounds(parent).length, 1);
      return;
    }
    const expected = reason === "cancel-resume" ? "stopped" : "completed";
    await until(async () => (await f.service.read(first)).work.state === expected, expected);
    assert.equal(calls, reason === "cancel-resume" ? 2 : 3);
  } finally { firstTurn.resolve(); other.resolve(); await f.close(); }
});

for (const scenario of ["approve", "reject", "approve-then-cancel", "approve-then-revoke"] as const) test(`a child waiting for a real review yields its slot (${scenario})`, { timeout: 90_000 }, async t => {
  const request = Promise.withResolvers<void>(), other = Promise.withResolvers<void>();
  let calls = 0, writes = 0;
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const f = await delegationFixture(t, [survey("需确认"), survey("独立任务"), () => reply(undefined, "分别处理。")], async index => {
    calls++;
    if (index === 0) {
      await request.promise;
      return reply({ name: "change-capability", input: { provider_id, capability_id: noteWrite.capability_id, input: { text: "隔离测试笔记" } } });
    }
    if (index === 1) await other.promise;
    return reply(undefined, "已核对。");
  });
  const unregister = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id, kind: "plugin", title: "笔记" }, definitions: [noteWrite],
    handlers: [{ ...noteWrite, handle() { writes++; return { saved: true }; } }] });
  try {
    delegationLimit(f, 1);
    const parent = (await f.service.send({ text: "核对两件事", request_id: "req-review-slot-" + scenario }, { project_ref: f.project })).work.work_id;
    const items = await until(async () => {
      const view = await f.service.read(parent);
      return view.work.state === "completed" && view.delegated?.length === 2 ? view.delegated : undefined;
    });
    const first = items.find(item => item.title === "需确认")!.work_id;
    assert.equal(calls, 1);
    request.resolve();
    const pending = await until(async () => (await f.service.read(first)).reviews[0], "original review");
    await until(() => calls === 2, "other child took slot");
    assert.equal(writes, 0);
    assert.equal(f.store.rounds(parent).length, 1);
    const decision = scenario === "reject" ? "reject" : "approve";
    const accepted = f.service.outcomes.decide(first, { review_id: pending.review_id, version: pending.version, decision });
    try {
      await until(async () => (await f.service.read(first)).work.state === "queued", "reviewed work waits for capacity");
      assert.equal(writes, 0, "an approval is not another execution slot");
      assert.equal(calls, 2);
      await accepted;
      if (scenario === "approve-then-cancel") await f.service.control(first, { kind: "stop" });
      if (scenario === "approve-then-revoke") await replaceDelegation(f, parent);
    } finally { other.resolve(); await accepted; }
    if (scenario === "approve-then-cancel" || scenario === "approve-then-revoke") {
      await until(async () => ["failed", "stopped", "needs-check"].includes((await f.service.read(first)).work.state), "withdrawn action stopped");
      assert.equal(writes, 0);
      assert.equal(calls, 2);
      return;
    }
    await until(async () => (await f.service.read(first)).work.state === "completed", "decision applied");
    assert.equal(writes, scenario === "approve" ? 1 : 0);
    assert.equal(calls, 3);
  } finally { request.resolve(); other.resolve(); unregister(); await f.close(); }
});

for (const [fact, accepted] of [
  ["9007199254740993", false], ["1.0000000000000001", false], ["0.10000000000000001", false], ["100000000000000.01", false],
  ["3.25", true], ["0.1", true], ["1.00", true], ["-0.0000000120", true],
] as const) test("numeric evidence never rounds the parent's answer " + fact, { timeout: 30_000 }, async t => {
  const ask = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let childCalls = 0;
  const f = await delegationFixture(t, [
    survey("核对重量"), () => reply(undefined, "检查中。"),
    () => {
      const item = roundMaterial(f.parentBodies.at(-1)!, "handed-back").results[0];
      return reply({ name: "follow-up-delegated-work", input: { work_id: item.work_id, pending_id: item.information.pending_id, facts: [fact] } });
    }, () => reply(undefined, "已核对原文。"), () => reply(undefined, "完成。"),
  ], async () => {
    if (childCalls++ === 0) {
      await ask.promise;
      return reply({ name: "ask-user", input: { purpose: "information", why: "需要原始重量", questions: [{ type: "number", id: "weight", prompt: "重量是多少？" }] } });
    }
    await finish.promise;
    return reply(undefined, "核实完毕。");
  });
  try {
    const id = (await f.service.send({ text: "核实重量 " + fact, request_id: "req-authorized-weight" }, { project_ref: f.project })).work.work_id;
    const child = await until(async () => { const v = await f.service.read(id); return v.work.state === "completed" ? v.delegated?.[0]?.work_id : undefined; });
    ask.resolve();
    const parent = await until(async () => { const v = await f.service.read(id); return v.rounds[1]?.phase === "completed" ? v : undefined; });
    const view = await f.service.read(child);
    if (accepted) {
      await until(() => childCalls === 2, "exact number accepted");
      assert.ok(view.rounds.at(-1)!.activity.some(item => item.answered_by_parent));
      finish.resolve();
      await until(async () => (await f.service.read(id)).rounds[2]?.phase === "completed", "child returned");
    } else {
      assert.equal(childCalls, 1);
      assert.equal(view.work.state, "waiting-input");
      assert.ok(parent.rounds[1]!.awaiting_input[0]?.pending_id);
      assert.equal(parent.rounds[1]!.awaiting_input[0]!.pending_id, view.rounds.at(-1)!.awaiting_input[0]!.pending_id);
    }
  } finally { ask.resolve(); finish.resolve(); await f.close(); }
});

for (const path of ["brief", "material", "choice", "open-choice", "closed-choice", "missing", "paid", "limit", "restart"] as const) test(`assigned question follows its original board and authority (${path})`, { timeout: 60_000 }, async t => {
  const ask = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const childBodies: string[] = [];
  const known = path !== "missing" && path !== "material", region = "华东";
  let requested: { work_id: string; information: { pending_id: string; prompt: string; choices?: { allow_other: boolean }[] } } | undefined;
  const decorated = path === "open-choice" || path === "closed-choice";
  const respond = (fact: string) => reply({ name: "follow-up-delegated-work", input: { work_id: requested!.work_id, pending_id: requested!.information.pending_id, facts: [fact] } });
  const deciding = Promise.withResolvers<void>();
  const script: Array<() => Response | Promise<Response>> = [
    () => reply({ name: "delegate-work", input: { title: "核对价格", brief: "查公开报价", acceptance: "附出处",
      ...(path === "material" ? { materials: [{ title: "范围", text: "地区为华东。" }] } : {}) } }),
    () => reply(undefined, "我会汇总公开报价。"),
    () => {
      if (path === "paid") { deciding.resolve(); return finish.promise.then(() => reply(undefined, "购买数据需要你本人确认。")); }
      requested = roundMaterial(f.parentBodies.at(-1)!, "handed-back")?.results[0];
      if (path === "missing") return reply(undefined, "还缺调研地区，填好下方的问题就可以继续。");
      return respond("未经交办的内容");
    },
    () => respond(region),
    () => reply(undefined, path === "closed-choice" ? "还有一项选择需要你确认。" : "已把地区补给调研任务。"),
    () => reply(undefined, "华东公开报价为三十元。"),
  ];
  const f = await delegationFixture(t, script, async index => {
    if (index === 0) {
      await ask.promise;
      return reply({ name: "ask-user", input: path === "paid" ? { purpose: "person", why: "是否同意购买这份付费数据？" } : { purpose: "information", why: "调研地区是哪里？",
        ...((path === "choice" || decorated) && { questions: [{ id: "region", type: "choice", prompt: "调研地区",
          ...(path === "closed-choice" && { allowOther: false }), options: [{ label: "华北" }, { label: decorated ? "华东（运费 50 元）" : region }] }] }) } });
    }
    await finish.promise;
    return reply(undefined, "华东公开报价为三十元。");
  }, body => {
    if (!["delegation", "parked-answer"].includes(roundEvent(JSON.stringify(body.messages))?.source)) return false;
    childBodies.push(JSON.stringify(body));
    return true;
  });
  try {
    const id = (await f.service.send({ text: known ? "调研华东公开报价" : "调研公开报价", request_id: "req-delegated-" + path }, { project_ref: f.project })).work.work_id;
    const child = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" ? view.delegated?.[0]?.work_id : undefined; }, "assignment");
    if (path === "restart") holdWork(f, id);
    if (path === "limit") f.store.preferences.set("web-user", "budgets", JSON.stringify({ ...f.store.preferences.budgets("web-user"), autoRounds: 0 }));
    ask.resolve();
    if (path === "paid" || path === "limit") {
      const pending = await until(async () => (await f.service.read(child)).rounds.at(-1)?.awaiting_input[0], "child question");
      assert.equal(Boolean(pending.information), path === "limit");
      if (path === "limit") await until(() => toldNow(f.store.notices).length, "budget notice");
      assert.equal(f.store.rounds(id).length, 1);
      if (path === "paid") {
        await f.service.send({ text: "这份报告怎么样了？", work_id: id, request_id: "req-paid-status" }, {});
        await deciding.promise;
        assert.equal((await f.service.read(id)).work.state, "running");
      }
      await assert.rejects(f.service.delegation(f.store.get("web-user", id))!.inform!(child, pending.pending_id, ["华东"]), { code: "agent.handout_changed" });
      assert.equal(childBodies.length, 1);
      assert.equal((await f.service.read(child)).rounds.at(-1)?.awaiting_input[0]?.pending_id, pending.pending_id);
      return;
    }
    if (path === "restart") {
      await until(async () => (await f.service.read(child)).rounds.at(-1)?.awaiting_input[0], "the held question");
      assert.equal(f.store.rounds(id).length, 1);
      await f.restartHost();
      await f.service.notices.attachSchedule();
      await letGoOn(f, id);
    }
    if (path === "missing") {
      script[3] = () => reply(undefined, "华东公开报价为三十元。");
      const question = await until(async () => (await f.service.read(id)).rounds.at(-1)?.awaiting_input[0], "parent asks the person");
      assert.equal(question.prompt, "调研地区是哪里？");
      const same = (await f.service.read(child)).rounds.at(-1)!;
      assert.deepEqual(question.delegated_from, { work_id: child, run_id: same.run_id });
      assert.equal(question.pending_id, same.awaiting_input[0]!.pending_id);
      assert.equal(question.pending_revision, same.awaiting_input[0]!.pending_revision);
      assert.equal(f.store.rounds(id).length, 2);
      assert.equal(childBodies.length, 1);
      await f.service.outcomes.answer(child, { run_id: same.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, text: region });
    }
    if (path === "closed-choice") {
      const question = await until(async () => (await f.service.read(id)).rounds.at(-1)?.awaiting_input[0], "only exact labels are valid");
      assert.equal(requested?.information.choices?.[0]?.allow_other, false);
      assert.equal(question.pending_id, requested?.information.pending_id);
      assert.equal(question.delegated_from?.work_id, child);
      assert.equal(childBodies.length, 1);
      return;
    }
    await until(() => childBodies.length === 2, "child resumed with the missing fact");
    if (path === "open-choice") {
      assert.equal(requested?.information.choices?.[0]?.allow_other, true);
      const answer = (await f.service.read(child)).rounds.at(-1)?.activity.find(item => item.answered_by_parent)?.answer;
      assert.equal(answer, region);
    }
    assert.equal(requested?.work_id, child);
    assert.equal(requested?.information.prompt, "调研地区是哪里？");
    assert.ok(childBodies[1]!.includes(region));
    assert.equal(childBodies[1]!.includes("answeredBy"), path !== "missing", "answer attributed to the actual responder");
    assert.equal((await f.service.read(id)).rounds.at(-1)?.awaiting_input.length, 0);
    if (path !== "missing" && path !== "restart") assert.ok((await f.service.read(child)).rounds.at(-1)?.activity.some(step => step.answered_by_parent));
    assert.ok(!childBodies[1]!.includes("未经交办的内容"));
    await until(async () => (await f.service.read(id)).work.state === "completed", "parent finished clarification");
    finish.resolve();
    await until(async () => (await f.service.read(id)).rounds.at(-1)?.turns.some(turn => turn.kind === "assistant" && turn.text.includes("三十元")), "final report");
    assert.equal(f.store.rounds(id).length, 3);
    assert.equal(childBodies.length, 2);
  } finally { ask.resolve(); finish.resolve(); await f.close(); }
});

test("a question asked while the next round is being prepared reaches the parent once", { timeout: 60_000 }, async t => {
  const ask = Promise.withResolvers<void>(), preparing = Promise.withResolvers<void>(), launch = Promise.withResolvers<void>();
  const questionsIn = (body: string) => (roundMaterial(body, "handed-back")?.results as { information?: { prompt: string } }[] | undefined)?.flatMap(one => one.information?.prompt ?? []) ?? [];
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "核对价格", brief: "查公开报价", acceptance: "附出处" } }),
    () => reply(undefined, "我会汇总公开报价。"),
    () => reply(undefined, "还缺调研地区。"),
  ], async () => { await ask.promise; return reply({ name: "ask-user", input: { purpose: "information", why: "调研地区是哪里？" } }); },
  body => roundEvent(JSON.stringify(body.messages))?.source === "delegation");
  try {
    const id = (await f.service.send({ text: "调研公开报价", request_id: "req-question-once" }, { project_ref: f.project })).work.work_id;
    const child = await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" ? view.delegated?.[0]?.work_id : undefined; }, "assignment");
    // The person's round has its start time but has not read its materials yet: no clock says whether the question went with it.
    let checks = 0;
    f.flags.beforeAuthority = async () => { if (++checks === 2) { preparing.resolve(); await launch.promise; } };
    const sent = f.service.send({ text: "查得怎么样了？", work_id: id, request_id: "req-question-once-2" }, {});
    await preparing.promise;
    ask.resolve();
    await until(async () => (await f.service.read(child)).rounds.at(-1)?.awaiting_input[0], "child question");
    launch.resolve();
    await sent;
    const shown = await until(async () => (await f.service.read(id)).rounds.at(-1)?.awaiting_input[0], "the parent had its turn, so the person is asked");
    assert.equal(shown.delegated_from?.work_id, child);
    const round = f.store.rounds(id)[1]!, { asked_at } = (await f.service.read(child)).rounds.at(-1)!.awaiting_input[0]!.information!;
    assert.ok(round.started_at < asked_at, "asked after the round's start time was taken");
    // Heard again, as after a restart: the board looks once more, and there is nothing left to hand over.
    await f.restartHost();
    await f.service.notices.attachSchedule();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(f.parentBodies.map(questionsIn), [[], [], ["调研地区是哪里？"]], "handed over once");
    assert.equal(f.store.rounds(id).length, 2);
  } finally { ask.resolve(); launch.resolve(); await f.close(); }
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

// Results that come close together are gathered for a moment before the work goes on, so the person can get in between.
test("WLN-RETURN-02: what the person says to a part that just came back does not keep its result from the work", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "交出去了，等它交回。"),
  ], async round => { if (round > 0) await held.promise; return reply(undefined, `第 ${round + 1} 段文字。`); });
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "req-said-between" }, { project_ref: f.project }), id = sent.work.work_id;
    const part = async (suffix: RegExp) => (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", id).taskboard_id!)).find(node => node.parent === "work" && suffix.test(node.node_id));
    const settled = (rounds: number) => until(async () => f.store.rounds(id).length === rounds && (await f.service.read(id)).work.state === "completed", `round ${rounds}`);
    await until(async () => (await part(/^p-[\w-]+$/))?.state === "succeeded", "the part came back");
    const childId = f.store.delegatedBy("web-user", f.store.get("web-user", id))[0]!.work_id;
    await f.service.send({ work_id: childId, text: "再改一下", request_id: "req-said-between-child" }, { project_ref: f.project });
    await settled(2);
    assert.equal(f.store.rounds(id)[1]!.written_by, "host", "the work goes on with what the part was given to do");
    assert.match(JSON.stringify(f.parentBodies.at(-1)), /第 1 段文字。/u);
    held.resolve();
    await until(async () => (await part(/\.r1$/))?.state === "succeeded", "the part answered the person");
    await f.service.send({ work_id: id, text: "现在怎么样了", request_id: "req-said-between-next" }, { project_ref: f.project });
    await settled(3);
    assert.equal(f.store.rounds(id)[2]!.written_by, undefined, "what it told the person started no round of the work");
    assert.match(JSON.stringify(f.parentBodies.at(-1)), /第 2 段文字。/u, "and is there for the person's next one");
  } finally { held.resolve(); await f.close(); }
});

test("WLN-RETURN-02: a part that did its work is told as done, though what the person said to it afterwards failed", { timeout: 60_000 }, async t => {
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "交出去了，等它交回。"),
  ], async round => round > 0 ? new Response("refused", { status: 400 }) : reply(undefined, "第 1 段文字。"));
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "req-said-failed" }, { project_ref: f.project }), id = sent.work.work_id;
    const part = async (suffix: RegExp) => (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", id).taskboard_id!)).find(node => node.parent === "work" && suffix.test(node.node_id));
    await until(async () => (await part(/^p-[\w-]+$/))?.state === "succeeded", "the part came back");
    const childId = f.store.delegatedBy("web-user", f.store.get("web-user", id))[0]!.work_id;
    await f.service.send({ work_id: childId, text: "再改一下", request_id: "req-said-failed-child" }, { project_ref: f.project });
    await until(async () => (await part(/\.r1$/))?.state === "failed", "the person's own exchange failed");
    await until(async () => f.store.rounds(id).length === 2 && (await f.service.read(id)).work.state === "completed", "the work goes on");
    const told = roundMaterial(f.parentBodies.at(-1)!, "handed-back").results as { state: string; acceptance?: string; asked_by?: string }[];
    assert.deepEqual(told.map(result => [result.state, result.acceptance, result.asked_by]), [["completed", "一段文字", undefined], ["failed", undefined, "person"]],
      "each exchange is told by its own ending, and which one the person asked for");
  } finally { await f.close(); }
});

test("WLN-RETURN-02: a question a part asks is told as a question, though the person had said something to it before", { timeout: 60_000 }, async t => {
  const answered = Promise.withResolvers<void>();
  let childId = "";
  const f: Awaited<ReturnType<typeof delegationFixture>> = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Draft", brief: "写一段。", acceptance: "一段文字" } }),
    () => reply(undefined, "交出去了，等它交回。"),
    async () => { await answered.promise; return reply({ name: "follow-up-delegated-work", input: { work_id: childId, text: "补上地区。" } }); },
    () => reply(undefined, "让它补上地区了。"),
    () => reply(undefined, "还缺调研地区。"),
  ], async round => round < 2 ? reply(undefined, `第 ${round + 1} 段文字。`) : reply({ name: "ask-user", input: { purpose: "information", why: "调研地区是哪里？" } }));
  try {
    const sent = await f.service.send({ text: "委托起草", request_id: "req-said-asked" }, { project_ref: f.project }), id = sent.work.work_id;
    const part = async (suffix: RegExp) => (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", id).taskboard_id!)).find(node => node.parent === "work" && suffix.test(node.node_id));
    await until(async () => (await part(/^p-[\w-]+$/))?.state === "succeeded", "the part came back");
    childId = f.store.delegatedBy("web-user", f.store.get("web-user", id))[0]!.work_id;
    await f.service.send({ work_id: childId, text: "再改一下", request_id: "req-said-asked-child" }, { project_ref: f.project });
    await until(async () => (await part(/\.r1$/))?.state === "succeeded", "the part answered the person");
    answered.resolve();
    await until(async () => f.store.rounds(id).length === 3 && (await f.service.read(id)).work.state === "completed", "the question reached the work");
    const told = roundMaterial(f.parentBodies.at(-1)!, "handed-back").results as { state: string; information?: { prompt: string } }[];
    assert.deepEqual(told.filter(result => result.information).map(result => [result.state, result.information!.prompt]), [["waiting-input", "调研地区是哪里？"]]);
  } finally { answered.resolve(); await f.close(); }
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
    const off = calledOff(t, f);
    finishChild.resolve(); await entered.promise;
    if (stage !== "sdk-prepared-start") await f.service.archive(sent.work.work_id, true);
    const notices = toldNow(f.store.notices);
    release.resolve();
    if (stage === "sdk-prepared-start") await until(() => f.store.get("web-user", sent.work.work_id).archived, "archive at commit");
    else await until(off, "the archived work's hand-back is called off");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(toldNow(f.store.notices), notices, "no new notice after archive");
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
    const off = calledOff(t, f);
    childRelease.resolve(); await entered.promise; f.flags.beforeAuthority = undefined;
    if (change === "stop") await f.service.control(parent.work_id, { kind: "stop" });
    else {
      await f.service.send({ work_id: parent.work_id, text: "按我这次新要求继续核对", request_id: "new-parent-round" }, { project_ref: f.project });
      await until(async () => (await f.service.read(parent.work_id)).work.state === "completed");
    }
    const notices = toldNow(f.store.notices);
    release.resolve();
    await until(off, "the superseded hand-back is called off");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(toldNow(f.store.notices), notices, "no stale notice after stop or supersession");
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
    await until(() => toldNow(f.store.notices).some(notice => noticeText(notice).includes("未能自动继续")), "the refused hand-back is told");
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
    const results = toldNow(f.store.notices).filter(one => one.work_id === parent.work.work_id && "key" in one.text && one.text.key === "workbench.assistant-notice.subtask-result");
    assert.equal(results.length, 1, "the closed parent entry retains the child's new result");
    assert.match(noticeText(results[0]!), /起草.*新进展/u);
    f.store.notices.settle({ notice_id: results[0]!.notification_id }, "seen");
    f.restart(); await f.service.subtaskReports.idle();
    assert.equal(toldNow(f.store.notices).filter(one => one.work_id === parent.work.work_id && "key" in one.text && one.text.key === "workbench.assistant-notice.subtask-result").length, 0, "replaying original reports does not replay read news");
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
    return reply({ name: "delegate-work", input: { subagent: { instruction: "SAI_SDK_CHILD: draft one sentence.", tools: [], idempotencyKey: "assistant-sdk-child" } } });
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

for (const takenBack of [false, true]) test(`SAI-06/08/09: scoped Work review ${takenBack ? 'refuses a take-back at its final write' : 'uses the original step owner'}`, { timeout: 90_000 }, async t => {
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "Read the note", brief: "整理记录", acceptance: "一句话" } }),
    () => reply(undefined, "收到。"),
  ], async () => reply(undefined, "整理完成。"));
  try {
    const parent = await f.service.send({ text: "委托整理记录", request_id: `sai-review-parent-${takenBack}` }, { project_ref: f.project });
    const view = await until(async () => { const current = await f.service.read(parent.work.work_id); return current.rounds.length === 2 && current.work.state === "completed" ? current : undefined; });
    const childId = view.delegated![0]!.work_id, binding = (await f.service.readSubtask(childId)).binding!;
    const reviewId = `sai-original-step-${takenBack}`, entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    f.queue.request({ review_id: reviewId, reference: { owner: { kind: "agent-review", project_id: "board", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, id: reviewId, version: "sai-step-v1" }, project_id: "board", plugin_id: ASSISTANT_PLUGIN_ID, run: binding.run, kind: "step-continuation",
      document: { kind: "step-continuation", next: { cell_id: "polish", title: "Polish it" } }, requested_at: new Date().toISOString() });
    f.queue.registerDecisionHandler(reviewId, async (_input, commit) => { entered.resolve(); await release.promise; return commit(); });
    const deciding = f.service.workSubtasks.review(childId, { subtask: binding, review_id: reviewId, version: "sai-step-v1", decision: "reject" }, {});
    await entered.promise;
    const work = f.store.get("web-user", childId);
    if (takenBack) f.store.update("web-user", childId, null, { delegated_by: { ...work.delegated_by!, taken_back_at: new Date().toISOString() } }, false);
    release.resolve();
    if (takenBack) await assert.rejects(deciding, { code: "assistant.stale" }); else await deciding;
    assert.equal(f.queue.receipt(reviewId)!.status, takenBack ? "pending" : "rejected", "a refused decision leaves no answer record");
    assert.equal((await f.service.read(parent.work.work_id)).rounds.length, view.rounds.length);
  } finally { await f.close(); }
});

for (const archived of [false, true]) test(`SAI-06/08/09: Assistant SDK child review ${archived ? 'refuses parent archival inside the original decision handler' : 'keeps exact child ownership'}`, { timeout: 60_000 }, async t => {
  const childHeld = Promise.withResolvers<void>(), deciding = Promise.withResolvers<void>(), releaseDecision = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => {
    return reply({ name: "delegate-work", input: { subagent: { instruction: "SAI_REVIEW_CHILD: wait for the review.", tools: [], idempotencyKey: "sai-review-sdk-child" } } });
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

test("the work calls back a helper that falls short: the same one, told what is missing, and once only", { timeout: 60_000 }, async t => {
  const children: string[] = [];
  const again = (text: string) => () => reply({ name: "follow-up-delegated-work", input: { work_id: /sub-[a-z0-9]+-\w+/u.exec(f.parentBodies.at(-1)!)![0], text } });
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { subagent: { instruction: "CHECK_REFUNDS: 核对退款。", idempotencyKey: "refunds", background: true } } }),
    () => reply(undefined, "正在核对。"), again("少了四月。"), () => reply(undefined, "让它补四月。"), again("少了五月。"), () => reply(undefined, "五月我自己补。"),
  ], async round => reply(undefined, round ? "四月也对。" : "三月是对的。"), body => {
    const mine = JSON.stringify(body.messages.find(one => one.role === "user")?.content).includes("CHECK_REFUNDS");
    if (mine) children.push(JSON.stringify(body.messages));
    return mine;
  });
  try {
    const { work } = await f.service.send({ text: "核对本周退款", request_id: "call-back" }, { project_ref: f.project });
    const view = await until(async () => { const now = await f.service.read(work.work_id); return now.rounds.length === 3 && now.rounds[2]!.phase === "completed" ? now : undefined; }, "called back once and reported twice");
    assert.equal(children.length, 2);
    assert.match(children[1]!, /三月是对的.*少了四月/u, "it goes on where it was");
    assert.match(f.parentBodies.at(-1)!, /agent\.handout_limit/u);
    const [helper, ...others] = await f.service.sdkSubtasks.list(work.work_id);
    assert.deepEqual([helper!.state, helper!.budget?.attempt, others.length], ["completed", 2, 0]);
    assert.equal(view.rounds[1]!.turns.at(-1)!.text, "让它补四月。");
  } finally { await f.close(); }
});

test("AEG-04: what one round of the work handed out comes back together, and what another round did is not waited for", { timeout: 60_000 }, async t => {
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()], hand = (title: string) => () => reply({ name: "delegate-work", input: { title, brief: "写一段。", acceptance: "一段文字" } });
  t.after(() => { for (const one of held) one.resolve(); });
  const f = await delegationFixture(t, [hand("三月"), hand("四月"), () => reply(undefined, "都交出去了。"), hand("五月"), () => reply(undefined, "五月也交了。")],
    async round => { await held[round]!.promise; return reply(undefined, `第 ${round + 1} 段文字。`); });
  const told = () => (roundMaterial(f.parentBodies.at(-1)!, "handed-back").results as { delegate_reply?: string }[]).map(result => result.delegate_reply);
  try {
    const { work: { work_id } } = await f.service.send({ text: "三月和四月各写一段", request_id: "batch-one" }, { project_ref: f.project });
    const rounds = async (n: number) => until(async () => f.store.rounds(work_id).length === n && (await f.service.read(work_id)).rounds[n - 1]!.phase === "completed", `round ${n}`);
    const done = async (n: number) => until(async () => (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", work_id).taskboard_id!)).filter(node => node.parent === "work" && node.state === "succeeded").length === n, `${n} done`);
    await rounds(1);
    await f.service.send({ work_id, text: "五月也写一段", request_id: "batch-two" }, { project_ref: f.project });
    await rounds(2);
    held[0]!.resolve(); await done(1);
    held[2]!.resolve(); await rounds(3);
    assert.deepEqual(told().sort(), ["第 1 段文字。", "第 3 段文字。"], "May comes back by itself, and brings along what is there by then");
    held[1]!.resolve(); await rounds(4);
    assert.deepEqual(told(), ["第 2 段文字。"]);
  } finally { for (const one of held) one.resolve(); await f.close(); }
});

test("AEG-04: the work goes on with the helper that is back, while the other still waits for the answer to what the work was told it asks", { timeout: 60_000 }, async t => {
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  t.after(() => { for (const one of held) one.resolve(); });
  const f = await delegationFixture(t, [sdkSurvey("三月"), sdkSurvey("五月"), () => reply(undefined, "都在核对。"), () => reply(undefined, "五月的口径要你定。")], async round => {
    await held[round]!.promise;
    return round ? reply({ name: "ask-user", input: { why: "统一范围", questions: [{ id: "date", type: "text", prompt: "按签收日还是付款日统计？" }] } }) : reply(undefined, "三月是对的。");
  }, surveyChild);
  try {
    const { work: { work_id } } = await f.service.send({ text: "核对三月和五月", request_id: "one-asks" }, { project_ref: f.project });
    const rounds = async (n: number) => until(async () => f.store.rounds(work_id).length === n && (await f.service.read(work_id)).rounds[n - 1]!.phase === "completed", `round ${n}`);
    await rounds(1);
    held[1]!.resolve();
    await rounds(2);
    assert.match(f.parentBodies.at(-1)!, /asks question/u);
    held[0]!.resolve();
    await rounds(3);
    assert.match(f.parentBodies.at(-1)!, /三月是对的/u);
    assert.doesNotMatch(f.parentBodies.at(-1)!, /continued_by_person/u, "nobody pressed anything");
  } finally { for (const one of held) one.resolve(); await f.close(); }
});

/**
 * Two helpers of the work: the first fails, so the work goes on early, and while that round runs the other asks something the work may answer. `ends` has that round
 * end without its last words; then the question is all there is to go on from.
 */
async function asksInTheEarlyRound(t: import("node:test").TestContext) {
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], words = Promise.withResolvers<void>(), early = Promise.withResolvers<void>();
  const failed = () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }), { status: 400, headers: { "content-type": "application/json" } });
  const f = await delegationFixture(t, [sdkSurvey("三月"), sdkSurvey("五月"), () => reply(undefined, "都在核对。"), async () => { early.resolve(); await words.promise; return failed(); }], async round => {
    if (round > 1) return reply(undefined, "五月是对的。");
    await held[round]!.promise;
    return round ? reply({ name: "ask-user", input: { purpose: "information", why: "哪个五月？" } }) : failed();
  }, surveyChild);
  const starts = t.mock.method(f.service.continuations, "startFor"), { work: { work_id } } = await f.service.send({ text: "核对三月和五月", request_id: "asks-early" }, { project_ref: f.project });
  const read = () => f.service.read(work_id), may = async () => (await f.service.sdkSubtasks.list(work_id))[1]!;
  await until(async () => (await read()).rounds[0]?.phase === "completed", "both sent off");
  held[0]!.resolve();
  await early.promise;
  held[1]!.resolve();
  const question = await until(async () => { const { parent_run, subagent_id } = await may(); return (await f.service.sdkSubtasks.read(work_id, parent_run.run_id, subagent_id)).conversation.questions[0]; }, "the question");
  return { f, work_id, read, starts, ends: () => words.resolve(),
    answers: async () => (await Promise.all(starts.mock.calls.slice(1).map(call => call.result))).map(answer => "run" in answer! ? "run" : "later" in answer! ? answer.later.code : answer!.refused.code),
    waits: async () => (await f.adapter.collaboration!.read("board", f.store.get("web-user", work_id).session_id!))[0],
    async answered() {
      const { parent_run, subagent_id, child_run } = await may();
      await f.service.sdkSubtasks.command(work_id, parent_run.run_id, subagent_id, { kind: "answer", child_run: child_run!, request_id: "says", pending_id: question.pending_id, pending_revision: question.pending_revision!, text: "今年的" }, { async beforeEffect() {}, assertCurrent() {} } as never);
    },
    async close() { for (const one of held) one.resolve(); words.resolve(); await f.close(); } };
}

test("a helper asks the work something while the round that went on early runs, and that round fails: the work is told of the question at once, and goes on again with what the helper brings", { timeout: 60_000 }, async t => {
  const w = await asksInTheEarlyRound(t);
  try {
    w.ends();
    await until(async () => (await w.read()).rounds[2]?.phase === "completed", "the round told of the question");
    assert.match(w.f.parentBodies.at(-1)!, /哪个五月/u);
    assert.deepEqual(await w.answers(), ["run"], "as it was asked about, and not put off first");
    await w.answered();
    await until(async () => (await w.read()).rounds[3]?.phase === "completed", "the round with May");
    assert.match(w.f.parentBodies.at(-1)!, /五月是对的/u);
    assert.deepEqual((await w.read()).rounds.map(round => round.phase), ["completed", "failed", "completed", "completed"]);
  } finally { await w.close(); }
});

for (const [what, code] of [["the person stops the work", "assistant.work_held"], ["they are sending it something", "assistant.send_in_progress"], ["it went on by itself as often as it may", "assistant.auto_round_cap"],
  ["what the helper was given is taken back", "assistant.work_changed"], ["the person gives the waiting up", undefined]] as const)
  test(`a helper asks the work something as the round that went on early ends, but ${what}: no round starts`, { timeout: 60_000 }, async t => {
    const w = await asksInTheEarlyRound(t), { f, work_id } = w, { continuations } = f.service;
    const sending = what === "they are sending it something" || what === "the person gives the waiting up" ? continuations.blockStart(work_id) : undefined;
    try {
      if (what === "it went on by itself as often as it may") f.store.preferences.set("web-user", "budgets", JSON.stringify({ ...f.store.preferences.budgets("web-user"), autoRounds: 1 }));
      if (what === "what the helper was given is taken back") await replaceDelegation(f, work_id);
      if (what === "the person stops the work") await f.service.control(work_id, { kind: "stop", request_id: "stops" } as never);
      w.ends();
      await until(async () => (await w.answers()).length, "it to be asked about");
      if (what === "the person gives the waiting up") {
        const { wait } = (await w.waits())!;
        await f.adapter.collaboration!.control("board", { kind: "cancel-wait", wait_id: wait!.wait_id }, "web-user");
        assert.equal((await w.waits())?.continuation, undefined, "nothing is left to go on from");
        const asked = w.starts.mock.calls.at(-1)!.arguments[0];
        sending!();
        assert.deepEqual(await continuations.startFor(asked), { later: { code: "assistant.work_changed" } }, "nor would one asked about just before begin");
      } else assert.equal((await w.answers())[0], code);
      assert.equal((await w.read()).rounds.length, 2);
    } finally { sending?.(); await w.close(); }
  });

test("what a part brings still has the work go on after the person stopped the one handed out before it: that one brought nothing, and the wait stays for the other", { timeout: 60_000 }, async t => {
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], hand = (title: string) => () => reply({ name: "delegate-work", input: { title, brief: "写一段。", acceptance: "一段文字" } });
  t.after(() => { for (const one of held) one.resolve(); });
  const f = await delegationFixture(t, [hand("三月"), () => reply(undefined, "交出去了。"), hand("五月"), () => reply(undefined, "五月也交了。")],
    async round => { await held[round]!.promise; return reply(undefined, `第 ${round + 1} 段文字。`); });
  try {
    const { work: { work_id } } = await f.service.send({ text: "三月写一段", request_id: "stopped-first" }, { project_ref: f.project });
    const rounds = async (n: number) => until(async () => f.store.rounds(work_id).length === n && (await f.service.read(work_id)).rounds[n - 1]!.phase === "completed", `round ${n}`);
    await rounds(1);
    await f.service.send({ work_id, text: "五月也写一段", request_id: "stopped-second" }, { project_ref: f.project });
    await rounds(2);
    const [first] = f.store.delegatedBy("web-user", f.store.get("web-user", work_id)).sort((a, b) => a.title === "三月" ? -1 : b.title === "三月" ? 1 : 0);
    await f.service.control(first!.work_id, { kind: "stop" });
    await until(async () => (await f.adapter.collaboration!.boards!.read(f.store.get("web-user", work_id).taskboard_id!)).some(node => node.parent === "work" && node.state === "cancelled"), "the stop on its step");
    assert.deepEqual([f.store.rounds(work_id).length, (await rootOf(f, work_id)).continuation?.state], [2, "armed"]);
    held[1]!.resolve();
    await rounds(3);
    assert.match(f.parentBodies.at(-1)!, /第 2 段文字/u);
  } finally { for (const one of held) one.resolve(); await f.close(); }
});

test("a part the person gave to someone else is no longer the work's to call back", { timeout: 60_000 }, async t => {
  let part = "";
  const f = await delegationFixture(t, [
    () => reply({ name: "delegate-work", input: { title: "起草结论", brief: "起草一段结论。", acceptance: "一段话" } }), () => reply(undefined, "交出去了。"),
    () => {
      f.store.update("web-user", part, null, { executor: { kind: "plugin", plugin_id: "test-executor", title: "对方", session_id: null } }, false);
      return reply({ name: "follow-up-delegated-work", input: { work_id: part, text: "再改改" } });
    }, () => reply(undefined, "那就等对方。"),
  ], async () => reply(undefined, "草稿。"));
  try {
    const { work } = await f.service.send({ text: "起草结论", request_id: "given-away" }, { project_ref: f.project });
    part = (await until(async () => (await f.service.read(work.work_id)).delegated?.[0], "handed out")).work_id;
    await until(async () => { const { rounds } = await f.service.read(work.work_id); return rounds.length === 2 && rounds[1]!.phase === "completed"; }, "told it is not its own any more");
    assert.match(f.parentBodies.at(-1)!, /agent\.handout_invalid.*The person gave this task to someone else/u);
    assert.equal(f.store.rounds(part).length, 1);
  } finally { await f.close(); }
});

test("CUI-23: a child question wakes the parent without claiming the child ended", { timeout: 60_000 }, async t => {
  const ask = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [() => {
    return reply({ name: "delegate-work", input: { subagent: { instruction: "CHECK_REFUNDS: 核对退款。", tools: ["ask-user"], idempotencyKey: "refunds", background: true } } });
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

test("P1-6: a native child question prepared after material() and before startAgentRun still wakes the parent and is delivered once without looping", { timeout: 60_000 }, async t => {
  const slow = Promise.withResolvers<void>(), ask = Promise.withResolvers<void>();
  const f = await delegationFixture(t, [
    survey("甲"),
    sdkSurvey("racy-question"),
    () => reply(undefined, "正在核对甲乙。"),
    () => reply(undefined, "收到你的催促，继续等子任务。"),
    () => reply(undefined, "子任务需要确认地区。"),
    () => reply(undefined, "收到，等待确认地区。"),
    () => reply(undefined, "甲乙都处理好了。"),
  ], async i => {
    if (i === 0) { await slow.promise; return reply(undefined, "甲 1250"); }
    await ask.promise;
    return reply({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } });
  }, surveyChild);
  try {
    delegationLimit(f, 2);
    const { work } = await f.service.send({ text: "核对甲乙", request_id: "p1-6-race" }, { project_ref: f.project });
    const id = work.work_id, read = () => f.service.read(id);
    await until(async () => (await read()).rounds[0]?.phase === "completed", "round 1 finished");
    // Intercept adapter.start on the person's Round 2 AFTER material() already ran without seeing the question:
    // release the child question now so its preparedAtMs <= Round 2's startedAtMs.
    const originalStart = f.adapter.start.bind(f.adapter);
    let intercepted = false;
    t.mock.method(f.adapter, "start", async (...args: Parameters<typeof originalStart>) => {
      const [request] = args;
      if (!intercepted && request.session.session_id === f.store.get("web-user", id).session_id && request.task === "进度如何？") {
        intercepted = true;
        ask.resolve();
        await until(() => childAsks(f, id), "child asks before Round 2 starts");
      }
      return originalStart(...args);
    });
    await f.service.send({ work_id: id, text: "进度如何？", request_id: "p1-6-person-r2" }, {});
    assert.equal(intercepted, true, "Round 2 started after the child question was already open");
    // Round 2 did NOT receive the question in handed-back, so Round 3 MUST wake automatically and deliver it once.
    await until(async () => (await read()).rounds[2]?.phase === "completed", "Round 3 handback delivers the missed question");
    assert.ok(!f.parentBodies[3]!.includes("核对哪个地区"), "Round 2 had not received the question");
    assert.ok(f.parentBodies[4]!.includes("核对哪个地区"), "Round 3 received the question via delivery-receipt check");
    assert.equal((await read()).rounds[2]!.awaiting_input.length, 1);
    // Sending another person turn while the question stays open and Work sibling 甲 is still running must NOT loop.
    await f.service.send({ work_id: id, text: "我稍后确认", request_id: "p1-6-person-r4" }, {});
    await until(async () => (await read()).rounds[3]?.phase === "completed", "Round 4 finished");
    // Resolve Work sibling 甲 -> triggers Round 5 (and only Round 5).
    slow.resolve();
    await until(async () => (await read()).rounds[4]?.phase === "completed", "Round 5 Work handback finished");
    assert.equal((await read()).rounds.length, 5);
    assert.ok(f.parentBodies.at(-1)!.includes("甲 1250"));
  } finally { slow.resolve(); ask.resolve(); await f.close(); }
});

for (const speaks of [false, true]) test(`S-agent-handout a part of the Assistant's that the app was killed over is held for the person, and once they close it it did not get done: the work goes on, told so${speaks ? ", whatever they said there meanwhile" : ""}`, { timeout: 60_000 }, async t => {
  const hold = Promise.withResolvers<void>(), told: string[] = [];
  const f = await delegationFixture(t, [survey("报价"), () => reply(undefined, "已安排。"), ...(speaks ? [() => reply(undefined, "还没回来。")] : []), ...Array.from({ length: 6 }, () => () => { told.push(f.parentBodies.at(-1)!); return reply(undefined, "报价没核成，我换个办法。"); })], async () => { await hold.promise; return reply(undefined, "太晚了"); });
  try {
    const { work } = await f.service.send({ text: "核对报价", request_id: "killed-over-a-part" }, { project_ref: f.project }), parent = () => f.service.read(work.work_id);
    await until(async () => (await parent()).rounds[0]?.phase === "completed" && (await parent()).delegated?.[0]?.state === "running", "the part at work");
    // What is on disk as the power goes.
    const runtime = join(f.home, "sdk"), then = join(f.home, "then"), close = f.adapter.close.bind(f.adapter);
    await cp(runtime, then, { recursive: true });
    t.mock.method(f.adapter, "close", async () => { await close(); await rm(runtime, { recursive: true, force: true }); await cp(then, runtime, { recursive: true }); });
    await f.restartHost();
    const asking = t.mock.method(f.service.continuations, "startFor");
    await f.service.notices.attachSchedule();
    const child = (await parent()).delegated![0]!.work_id, session_id = f.store.get("web-user", child).session_id!;
    const cut = await until(async () => (await f.adapter.recovery!.inspect({ runtime_id: "prologue", session_id })).runs[0], "the round to close");
    // The runtime asks whether the work may go on: not yet, and nobody stopped anything.
    assert.deepEqual(await (await until(() => asking.mock.calls[0], "it to be asked about")).result, { later: { code: "agent.handout_changed" } }, "nobody can say yet what it did");
    if (speaks) await f.service.send({ work_id: work.work_id, text: "怎么样了？", request_id: "speaks-meanwhile" }, {});
    const before = speaks ? 2 : 1;
    await until(async () => (await parent()).rounds[before - 1]?.phase === "completed", "their round");
    assert.deepEqual([(await parent()).rounds.length, told.length], [before, 0]);
    await f.service.closeInterrupted(child, { run_id: cut.run_id, version: cut.version });
    await until(async () => (await parent()).rounds[before]?.phase === "completed", "the work to go on");
    assert.match(told[0]!.replaceAll("\\", ""), /"title":"报价","state":"failed"/u);
    const nodes = await f.adapter.collaboration!.boards!.read(f.store.get("web-user", work.work_id).taskboard_id!);
    assert.deepEqual(nodes.filter(({ node_id }) => node_id.startsWith("p-")).map(({ state }) => state), ["failed"]);
  } finally { hold.resolve(); await f.close(); }
});

for (const queued of [false, true]) {
  test("full stop reaches a background child after the parent replied, " + (queued ? "queued" : "running"), { timeout: 60_000 }, async t => {
    const held = Promise.withResolvers<void>();
    let starts = 0;
    const f = await delegationFixture(t, [sdkSurvey("stop-bg"), () => reply(undefined, "后台核对已开始。")], async (_, signal) => {
      starts++;
      signal?.addEventListener("abort", () => held.resolve(), { once: true });
      await held.promise;
      return reply(undefined, "核对完成。");
    }, surveyChild);
    try {
      delegationLimit(f, queued ? 0 : 1);
      const { work } = await f.service.send({ text: "启动后台核对", request_id: "req-stop-sdk-subagent" }, { project_ref: f.project });
      const id = work.work_id, child = async () => (await f.service.sdkSubtasks.list(id))[0]!;
      await until(async () => (await f.service.read(id)).rounds[0]?.phase === "completed", "parent finished");
      const before = await child();
      assert.ok(before.child_run);
      assert.equal(!!before.queued, queued);
      if (!queued) await until(async () => starts === 1, "child running");
      await assert.rejects(f.service.archive(id, true), { code: "assistant.state", text_key: "workbench.assistant.error.archive-running" });
      await f.service.control(id, { kind: "stop" });
      await until(async () => (await child()).state === "cancelled", "SDK subagent stopped");
      assert.equal(f.service.delegations.slots.waiting("subagent:" + before.child_run.session_id), false);
      delegationLimit(f, 1);
      await f.service.archive(id, true);
      assert.equal((await f.service.read(id)).work.archived, true);
      assert.equal(starts, queued ? 0 : 1);
    } finally { held.resolve(); await f.close(); }
  });
}

test("a queued dispatch wakes without the web request that released the previous slot", async t => {
  const f = await delegationFixture(t, [], async () => assert.fail("no child should start"));
  const slots = f.service.delegations.slots;
  try {
    delegationLimit(f, 1);
    assert.ok(slots.reserve("previous"));
    const seen: unknown[] = [];
    slots.wait("waiting", { grant() { seen.push(currentWebRequest()); } });
    const request = { headers: {} } as import("node:http").IncomingMessage;
    withWebSessionRequest(request, () => {
      slots.forget("previous");
      assert.equal(currentWebRequest(), request);
    });
    assert.deepEqual(seen, [undefined]);
  } finally { slots.forget("waiting"); await f.close(); }
});

test("a delegated work shows its original parent title in the reader's language", { timeout: 60_000 }, async t => {
  const f = await delegationFixture(t, [survey("甲"), () => reply(undefined, "已分派。")], async () => reply(undefined, "甲完成"));
  try {
    const { work } = await f.service.send({ text: "分派核查事项", request_id: "req-locale" }, { project_ref: f.project });
    const child = await until(async () => (await f.service.read(work.work_id)).delegated?.[0], "delegated work created");
    const stored = f.store.get("web-user", child.work_id);
    const title = stored.delegated_by!.title;
    assert.equal(stored.origin?.title, title);
    const origin = async () => (await f.service.read(child.work_id)).work.origin?.title;
    const zh = await runWithLocale("zh", origin), en = await runWithLocale("en", origin);
    assert.notEqual(zh, en);
    assert.ok(zh?.includes(title) && en?.includes(title));
  } finally { await f.close(); }
});
