import { toldNow } from "./fixtures/told-now.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { roundCatalogResult, roundEvent, roundMaterial, roundPointers } from "./fixtures/round-parts.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterRoleCatalog, CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { homePrompts, AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { answeringTitles } from "./fixtures/background-calls.js";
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

// The person's original 「严格的编辑」 and its member in this project (role-service-design §2): a round names the stable choice and the
// Host captures its content at startup. A second member, 旧编辑, is turned off.
const EDITOR_REF = { kind: "project" as const, member_id: "m-editor", original: { kind: "personal" as const, character_id: "editor" } };
const EDITOR: AgentFrozenCharacter = { ref: EDITOR_REF, character_id: "editor", title: "严格的编辑", instructions: "你是严格的编辑：每次回答先列出三处可改进的地方。", host_tools: null,
  project_id: "project", owner_actor_id: "web-user", saved_at: "2026-09-28T00:00:00.000Z" };
const ORIGINAL: AgentFrozenCharacter = { ...EDITOR, ref: EDITOR_REF.original, project_id: null };
const editorRef = { kind: "project" as const, member_id: "m-editor" }, oldRef = { kind: "project" as const, member_id: "m-old" };
const editorChoice = { ref: editorRef, title: "严格的编辑", character_id: "editor" };
type MemberState = "active" | "disabled" | "removed";

/** What Characters answers for the person: the original, and in the project its members (旧编辑 turned off). */
function roleCatalog(project: unknown, editor: MemberState): CharacterRoleCatalog {
  const original = { ref: { kind: "personal" as const, character_id: "editor" }, title: EDITOR.title, state: "active" as const, origin: null,
    use: { projects: 1, changed: 0 }, host_tools: null, availability: { available: true as const } };
  const member = (member_id: string, state: "active" | "disabled", title: string) => ({ title, host_tools: null,
    role: { layer: "project" as const, state, current: { ...EDITOR_REF, member_id }, origin: null, sections: { work_style: { mode: "follow" as const }, capabilities: { mode: "follow" as const } } },
    availability: state === "active" ? { available: true as const } : { available: false as const, reason: "disabled" as const } });
  return { in_project: Boolean(project), originals: [original], plugin_roles: [],
    members: project ? [...(editor === "removed" ? [] : [member("m-editor", editor, EDITOR.title)]), member("m-old", "disabled", "旧编辑")] : [],
    defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" } };
}

/** Characters resolves a new selection and checks whether the running round's member still exists. */
function roleAuthority(state: () => MemberState, tools: () => string[] | null = () => null) {
  return {
    resolveCharacter: (choice: CharacterTaskSelection) => {
      if (choice.kind === "personal" && choice.character_id === "editor") return structuredClone(ORIGINAL);
      if (choice.kind !== "project" || choice.member_id !== "m-editor" || state() === "removed") throw new ActionError("characters.disabled", "角色已移出", { text_key: "" });
      if (state() === "disabled") throw new Error("所选角色已停用");
      return { ...structuredClone(EDITOR), host_tools: tools() };
    },
    readCharacter: (ref: AgentFrozenCharacter["ref"]) => {
      if (ref.kind === "personal") return structuredClone(ORIGINAL);
      if (state() === "removed") throw new ActionError("characters.disabled", "角色已移出", { text_key: "" });
      return { ...structuredClone(EDITOR), host_tools: tools() };
    },
  };
}

async function fixture(t: import("node:test").TestContext, respond?: (body: { messages: unknown }) => Promise<Response>) {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-character-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  const requests: any[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return respond ? respond(requests.at(-1)) : reply();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-character-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  host.register(adapter);
  let editor: MemberState = "active", editorTools: string[] | null = null;
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, undefined, undefined, respond ? service.delegation(work) : undefined), ...roleAuthority(() => editor, () => editorTools) }),
    characters: async scope => roleCatalog(scope, editor), projectTitle: async () => "项目", timeZone: "Asia/Shanghai" }, "web-user");
  return { service, store, db, requests, project, set: (state: MemberState) => { editor = state; }, tools: (tools: string[] | null) => { editorTools = tools; }, async close() { service.continuations.close(); db.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); } };
}

test("B36F-02 a persisted artifact selection refuses sending and keeps the draft until the person chooses again", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    const first = await f.service.send({ text: "保留这一轮", request_id: "legacy-first", character: editorRef }, { project_ref: f.project });
    const id = first.work.work_id;
    await until(async () => (await f.service.read(id)).work.state === "completed", "first round");
    const old = JSON.stringify({ artifact_id: "published-old-role", version: 1, title: "旧角色" });
    f.db.prepare("UPDATE assistant_works SET body = json_set(body, '$.character', json(?)) WHERE work_id = ?").run(old, id);
    f.db.prepare("UPDATE assistant_rounds SET body = json_set(body, '$.character', json(?)) WHERE work_id = ?").run(old, id);
    f.db.prepare("UPDATE assistant_requests SET result = json_set(result, '$.work.character', json(?)) WHERE work_id = ?").run(old, id);
    const before = await f.service.read(id);
    assert.equal(before.work.character, undefined);
    assert.equal(before.rounds[0]?.character, undefined);
    assert.equal(before.rounds[0]?.text, "保留这一轮");
    const receipt = f.store.requests.read("web-user", "legacy-first");
    assert.equal(receipt.state, "sent");
    assert.equal(receipt.result.work.character, undefined);
    const calls = f.requests.length;
    await assert.rejects(f.service.send({ work_id: id, request_id: "legacy-refused", text: "下一轮原话" }, {}),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.character_unavailable" && error.text_key === "workbench.assistant.error.character-unavailable");
    assert.equal(f.requests.length, calls);
    assert.equal((await f.service.read(id)).work.draft, "下一轮原话");
    const resumed = await f.service.send({ work_id: id, request_id: "legacy-cleared", text: "下一轮原话", character: null }, {});
    assert.equal(resumed.work.work_id, id);
    assert.equal(resumed.work.character, undefined);
    await until(async () => { const view = await f.service.read(id); return view.rounds.length === 2 && view.work.state === "completed"; }, "resumed round");

    const incomplete = JSON.stringify({ ref: editorRef, title: editorChoice.title });
    f.db.prepare("UPDATE assistant_works SET body = json_set(body, '$.character', json(?)) WHERE work_id = ?").run(incomplete, id);
    assert.equal((await f.service.read(id)).work.character, undefined);
    const corrected = await f.service.send({ work_id: id, request_id: "legacy-reselected", text: "还是请原来的编辑", character: editorRef }, {});
    assert.deepEqual(corrected.work.character, editorChoice);
    const last = await until(async () => {
      const view = await f.service.read(id);
      return view.rounds.length === 3 && view.work.state === "completed" ? view : undefined;
    }, "the same role resumed");
    assert.deepEqual(last.rounds.map(round => round.text), ["保留这一轮", "下一轮原话", "还是请原来的编辑"]);
    assert.deepEqual(last.rounds[2]?.character, editorChoice);
  } finally { await f.close(); }
});

test("a Character the person chose really carries the round: its instructions reach the model and the round says who carried it", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    const choices = await f.service.characters(undefined, f.project);
    assert.deepEqual(choices!.members.map(entry => [entry.role.current.member_id, entry.availability.available]), [["m-editor", true], ["m-old", false]]);
    const sent = await f.service.send({ text: "帮我看看这段说明", request_id: "req-character-1", character: editorRef }, { project_ref: f.project });
    assert.deepEqual(sent.work.character, editorChoice, "the work keeps the stable choice, never a version");
    const done = await until(async () => { const view = await f.service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "completion");
    assert.ok(JSON.stringify(f.requests[0]).includes("每次回答先列出三处可改进的地方"), "the Character's instructions are part of the role the model runs");
    assert.deepEqual(done.rounds[0]!.character, editorChoice, "the round identifies the role it ran with");

    // The choice stays with the work; clearing it hands the next round back to the Assistant itself.
    const again = await f.service.send({ text: "继续", request_id: "req-character-2", work_id: sent.work.work_id, character: null }, {});
    assert.equal(again.work.character, undefined);
    const second = await until(async () => { const view = await f.service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "second round");
    assert.equal(second.rounds[1]!.character, undefined);
    assert.ok(!JSON.stringify(f.requests.at(-1)).includes("每次回答先列出三处可改进的地方"), "without a Character, its instructions are not in the role");
  } finally { await f.close(); }
});

test("ROLE-08 ROLE-11 an unavailable role is refused with why, never swapped for another; personal work has roles too; turning off or removing the role stops the next round", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    await assert.rejects(f.service.send({ text: "用旧编辑", request_id: "req-character-3", character: oldRef }, { project_ref: f.project }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.character_unavailable" && error.kind === "invalid" && error.text_key === "common.error.character-disabled");
    // Plan C: personal work takes the person's own roles.
    const personal = await f.service.send({ text: "个人事", request_id: "req-character-4", scope: PERSONAL_SPACE_PROJECT_ID, character: { kind: "personal", character_id: "editor" } }, {});
    assert.deepEqual(personal.work.character, { ref: { kind: "personal", character_id: "editor" }, title: "严格的编辑", character_id: "editor" });
    await until(async () => (await f.service.read(personal.work.work_id)).work.state === "completed", "personal round");
    const sent = await f.service.send({ text: "第一轮", request_id: "req-character-5", character: editorRef }, { project_ref: f.project });
    const first = await until(async () => { const view = await f.service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "first round");
    assert.deepEqual(first.rounds[0]!.character, editorChoice);
    f.set("disabled");
    const calls = f.requests.length;
    await assert.rejects(f.service.send({ text: "第二轮", request_id: "req-character-6", work_id: sent.work.work_id }, {}), { code: "actions.execution_failed" });
    assert.equal(f.requests.length, calls);
    // Removing the member prevents the next round from starting under it.
    f.set("removed");
    const before = f.requests.length;
    await assert.rejects(f.service.send({ text: "第三轮", request_id: "req-character-7", work_id: sent.work.work_id }, {}), { code: "characters.disabled", text_key: "common.error.invalid" });
    assert.equal(f.requests.length, before, "no model call ran under the removed role");
    assert.equal((await f.service.read(sent.work.work_id)).work.draft, "第三轮", "what the person typed is kept");
  } finally { await f.close(); }
});


test("a plugin handing a result back links it to the work as a result; a reply without an object or source is refused", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    const sent = await f.service.send({ text: "起草一份说明", request_id: "req-reply-1" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "round");
    await f.service.outcomes.receiveResult(sent.work.work_id, { object: { kind: "pages_document", id: "doc-7", title: "说明", version: 3 }, source: { surface: builtinPluginUuid("pages"), title: "Pages" } });
    const relations = f.store.relations.forWork({ work_id: sent.work.work_id, project_id: "project" });
    const result = relations.find(row => row.relation === "result");
    assert.deepEqual([result?.object.kind, result?.object.id, result?.object.revision, result?.cause], ["pages_document", "doc-7", "3", `assistant.returned:${builtinPluginUuid("pages")}`]);
    await assert.rejects(f.service.outcomes.receiveResult(sent.work.work_id, { object: { kind: "pages_document" }, source: { surface: builtinPluginUuid("pages") } }), { code: "assistant.invalid", text_key: "common.error.invalid" });
    await assert.rejects(f.service.outcomes.receiveResult(sent.work.work_id, { object: { kind: "pages_document", id: "x" } }), { code: "assistant.invalid", text_key: "common.error.invalid" });
    assert.equal((await f.service.read(sent.work.work_id)).work.state, "completed", "receiving a result does not reopen or finish the work by itself");
    // Another round is no reason to take away news the person has not seen: only the last round's own end is old.
    const told = () => toldNow(f.store.notices).filter(notice => notice.work_id === sent.work.work_id).map(notice => "key" in notice.text ? notice.text.key : null);
    assert.ok(told().includes("workbench.assistant-notice.result"));
    f.service.notices.notice(f.store.get("web-user", sent.work.work_id), "running");
    assert.deepEqual(told(), ["workbench.assistant-notice.result"]);
    // One round may ask twice: the second question is told as the first was, and an approval in the queue is not the conversation's to end.
    const now = f.store.get("web-user", sent.work.work_id), asks = () => toldNow(f.store.notices).filter(notice => notice.channel_id === "confirm").length;
    f.store.notices.raise("confirm", "project", { work_id: now.work_id, place: "session", text: { literal: "Approve" } }, "review:session:r1");
    f.service.reads.phases.set(now.work_id, "awaiting-input");
    for (const wanted of [2, 2]) {
      f.service.notices.notice(now, "waiting-input");
      assert.equal(asks(), wanted);
      await new Promise(resolve => setTimeout(resolve, 2));
      f.service.notices.notice(now, "running");
      assert.equal(asks(), 1);
    }
    for (const state of ["waiting-input", "waiting-review", "waiting-input"] as const) { f.service.notices.notice(now, state); await new Promise(resolve => setTimeout(resolve, 2)); }
    assert.equal(asks(), 2, "one question is one notice, whatever was asked in between");
  } finally { await f.close(); }
});

function toolReply(name: string, input: unknown, opening?: string): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  if (opening) {
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: opening } });
    emit("content_block_stop", { index: 0 });
  }
  const index = opening ? 1 : 0;
  emit("content_block_start", { index, content_block: { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name, input: {} } });
  emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
  emit("content_block_stop", { index });
  emit("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a queued part whose role is disabled before a slot opens never runs: it ends, the person is told why, and the work that handed it out is told once", { timeout: 60_000 }, async t => {
  let calls = 0;
  const told: unknown[] = [];
  const f = await fixture(t, async body => {
    const messages = body.messages as { role: string }[], raw = JSON.stringify(messages.slice(messages.findLastIndex(message => message.role === "assistant") + 1));
    if (roundEvent(raw)?.source === "handback") { told.push(roundMaterial(raw, "handed-back").results); return reply("这一份没能开始，我自己来。"); }
    return ++calls === 1 ? toolReply("delegate-work", { role: "project:m-editor", title: "润色", brief: "润色开头", acceptance: "一版" }) : reply("后台任务排队中。");
  });
  try {
    const budget = (activeDelegations: number) => f.store.preferences.set("web-user", "budgets", JSON.stringify({ ...f.store.preferences.budgets("web-user"), activeDelegations }));
    budget(0);
    const parent = (await f.service.send({ text: "请编辑润色", request_id: "req-disabled-delegate" }, { project_ref: f.project })).work.work_id;
    const id = await until(async () => {
      const view = await f.service.read(parent);
      return view.work.state === "completed" && view.delegated?.[0]?.state === "queued" ? view.delegated[0].work_id : undefined;
    }, "editor queued");
    f.set("disabled");
    budget(1);
    await until(async () => f.store.rounds(parent).length === 2 && (await f.service.read(parent)).work.state === "completed", "the work goes on");
    assert.deepEqual(told, [[{ title: "润色", state: "not-started", reason: "agent.handout_invalid" }]]);
    assert.equal((await f.service.read(id)).work.state, "stopped");
    assert.deepEqual(toldNow(f.store.notices).filter(notice => notice.work_id === id).map(({ text }) => "key" in text && [text.key, text.failure?.key]), [["workbench.assistant-notice.handoff-blocked", "workbench.agent-host.error.handout-role"]]);
    // On again, nothing of it starts by itself, and the next turn is not told a second time.
    f.set("active");
    await f.service.send({ work_id: parent, text: "继续", request_id: "req-after-disabled" }, {});
    await until(async () => f.store.rounds(parent).length === 3 && (await f.service.read(parent)).work.state === "completed", "the next turn");
    assert.deepEqual([told.length, calls, f.store.rounds(id).length], [1, 3, 0]);
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1).messages.slice(-2)), /not-started/u);
  } finally { await f.close(); }
});

for (const state of ["disabled", "removed"] as const) test(`a ${state} role cannot block a sibling's hand-back or a new Send`, { timeout: 60_000 }, async t => {
  const finish = Promise.withResolvers<void>(), chat = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
  let turn = 0;
  const reports: string[][] = [];
  const f = await fixture(t, async body => {
    // Historical hand-back notes survive in the conversation. Only this turn can carry a new result.
    const messages = body.messages as { role: string }[];
    const raw = JSON.stringify(messages.slice(messages.findLastIndex(message => message.role === "assistant") + 1));
    const event = roundEvent(raw);
    if (event?.source === "delegation") { await finish.promise; return reply("核验完成。"); }
    if (event?.source === "handback") {
      reports.push(roundMaterial(raw, "handed-back").results.map((item: { title: string }) => item.title));
      return reply("已收到另一份结果。");
    }
    turn++;
    if (turn === 1) return toolReply("delegate-work", { role: "project:m-editor", title: "校对", brief: "查错字", acceptance: "一版" });
    if (turn === 2) return toolReply("delegate-work", { title: "核实报价", brief: "查报价", acceptance: "附出处" });
    if (turn === 4) { chat.resolve(); await proceed.promise; }
    return reply("正在处理。");
  });
  try {
    const id = (await f.service.send({ text: "检查两项内容", request_id: "req-both-" + state }, { project_ref: f.project })).work.work_id;
    await until(async () => { const view = await f.service.read(id); return view.work.state === "completed" && view.delegated?.length === 2; });
    await f.service.send({ work_id: id, text: "同时聊个别的", request_id: "req-busy-" + state }, {});
    await chat.promise;
    finish.resolve();
    await until(async () => (await f.service.read(id)).delegated?.every(item => item.state === "completed"), "both results available");
    f.set(state);
    proceed.resolve();
    await until(async () => (await f.service.read(id)).work.state === "completed" && f.store.rounds(id).length === 3, "sibling delivered");
    assert.deepEqual(reports, [["核实报价"]]);
    const next = await f.service.send({ work_id: id, text: "继续", request_id: "req-keep-chatting-" + state }, {});
    assert.equal(next.outcome, "started");
    await until(async () => (await f.service.read(id)).work.state !== "running" && f.store.rounds(id).length >= 4);
    const done = await f.service.read(id);
    assert.equal(done.work.state, "completed", JSON.stringify({ calls: f.requests.length, last: done.rounds.at(-1)?.turns.at(-1)?.text, reports }));
    assert.equal(f.store.rounds(id).length, 4);
    assert.equal(reports.length, 1);
  } finally { proceed.resolve(); finish.resolve(); await f.close(); }
});

for (const carrier of ["personal", "character"] as const) test(`survey hand-back keeps the ${carrier} conversation available and combines results that arrive during a reply`, { timeout: 60_000 }, async t => {
  const children = Promise.withResolvers<void>(), chatting = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
  const initial = "我会分别核对华东和华北的公开报价，再把差异和缺口汇总给你。";
  const conclusion = "华东报价为 30 元，见华东调查记录。华北未取得公开报价，需要补充来源。";
  const started: string[] = [], reports: string[] = [];
  let step = 0;
  const f = await fixture(t, async body => {
    const event = roundEvent(JSON.stringify(body.messages));
    if (event?.source === "delegation") {
      const index = started.push(new Date().toISOString());
      await children.promise;
      if (index === 2) return Response.json({ type: "error", error: { type: "invalid_request_error", message: "Source unavailable" } }, { status: 400 });
      return reply("华东公开报价为 30 元。");
    }
    if (event?.source === "handback") { reports.push(JSON.stringify(body)); return reply(conclusion); }
    if (++step < 3) {
      const place = step === 1 ? "华东" : "华北";
      return toolReply("delegate-work", { title: place + "调查记录", brief: "核实" + place + "公开报价", acceptance: "给出报价和依据" }, step === 1 ? initial : undefined);
    }
    if (step === 3) return reply("两地的报价都已交给后台核查。");
    chatting.resolve();
    await answer.promise;
    if (carrier === "character" && step === 4) return toolReply("find-capabilities", { query: "计算" });
    return reply("七乘八等于五十六。");
  });
  try {
    const sent = await f.service.send({ text: "分别调研华东和华北报价", character: carrier === "character" ? editorRef : undefined, request_id: "req-survey-" + carrier }, { project_ref: f.project });
    const id = sent.work.work_id;
    const first = await until(async () => { const view = await f.service.read(id); return started.length === 2 && view.work.state === "completed" ? view.rounds[0] : undefined; }, "foreground returned");
    const tools = f.requests[0]!.tools.map((item: { name: string }) => item.name);
    assert.equal(tools.filter((name: string) => name === "delegate-work").length, 1);
    assert.ok(!tools.includes("dispatch-subagent"));
    const replyAt = first.turns.find(turn => turn.kind === "assistant" && turn.text.includes(initial))?.at;
    assert.ok(replyAt && first.started_at <= replyAt && replyAt <= started[0]!, "substantive reply visible before the first background model request");
    await f.service.send({ text: "七乘八是多少", work_id: id, request_id: "req-other-" + carrier }, {});
    await chatting.promise;
    children.resolve();
    const busy = await until(async () => { const view = await f.service.read(id); return view.delegated?.every(row => ["completed", "failed"].includes(row.state)) ? view : undefined; }, "both results arrived");
    assert.equal(busy.work.state, "running");
    assert.equal(reports.length, 0);
    assert.deepEqual(busy.delegated!.map(row => row.state).sort(), ["completed", "failed"]);
    answer.resolve();
    const done = await until(async () => { const view = await f.service.read(id); return view.rounds.length === 3 && view.work.state === "completed" ? view : undefined; }, "combined handback");
    assert.equal(reports.length, 1);
    for (const expected of ["华东公开报价为 30 元", "华北调查记录", "failed"]) assert.ok(reports[0]!.includes(expected), expected);
    assert.ok(done.rounds[1]!.turns.some(turn => turn.kind === "assistant" && turn.text.includes("五十六")));
    const delivered = done.rounds[2]!.turns.find(turn => turn.kind === "assistant" && turn.text.includes(conclusion));
    assert.ok(delivered?.at && delivered.at >= started[1]!);
    assert.equal(done.rounds[2]!.character?.character_id, carrier === "character" ? "editor" : undefined);
    assert.equal(f.store.rounds(id).at(-1)!.written_by, "host");
    t.diagnostic(JSON.stringify({ carrier, received: first.started_at, replyAt, started, delivered: delivered.at }));
  } finally { children.resolve(); answer.resolve(); await f.close(); }
});

test("with no role chosen, the Assistant hands a part to a professional role by id: the sub-task runs as exactly that role; a role not on offer is refused, never swapped", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-role-delegation-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  const parentRequests: any[] = [], childRequests: any[] = [];
  let step = 0;
  const assertMissingRole = (messages: Array<{ content: string | { type: string }[] }>) => {
    // A board update can follow the tool result in this turn.
    const result = messages.flatMap(m => typeof m.content === "string" ? [] : m.content).findLast(part => part.type === "tool_result");
    assert.ok(result);
    const reply = JSON.stringify(result);
    assert.ok(reply.includes("agent.handout_unknown") && reply.includes("exact ID"));
  };
  const script: Array<(body: any) => Response> = [
    body => {
      assert.ok(roundPointers(JSON.stringify(body)).has("roles"));
      return toolReply("read-round-text", { id: "roles", offset: 0 });
    },
    body => {
      const editor = JSON.parse(roundCatalogResult(JSON.stringify(body), "roles")).find((entry: { id: string }) => entry.id === "project:m-editor");
      assert.deepEqual(editor, { id: "project:m-editor", title: "严格的编辑", works: "here" });
      return toolReply("delegate-work", { title: "润色开头", brief: "把这句周报开头改得更精炼。", acceptance: "给出一版改写", role: editor.id });
    },
    () => toolReply("delegate-work", { title: "法务审阅", brief: "审一下。", acceptance: "有结论", role: "法务专员" }),
    body => {
      assertMissingRole(body.messages);
      return toolReply("delegate-work", { title: "同名测试", brief: "不应交给译名匹配的角色。", acceptance: "未启动", role: "严格的编辑" });
    },
    body => {
      assertMissingRole(body.messages);
      return reply("一部分交给了严格的编辑；没有法务角色，法务那部分没有委托。");
    },
    body => {
      assert.equal(roundEvent(JSON.stringify(body.messages))?.source, "handback");
      assert.ok(JSON.stringify(body.messages).includes("本周完成三项交付"));
      return reply("编辑给出的改写是「本周完成三项交付」。");
    },
  ];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") { childRequests.push(body); return reply("改写：本周完成三项交付。"); }
    parentRequests.push(body);
    return (script[step++] ?? (() => reply()))(body);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-role-delegation-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, undefined, undefined, service.delegation(work)), ...roleAuthority(() => "active") }),
    characters: async scope => roleCatalog(scope, "active"),
    projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "帮我改改周报开头，再找法务看一下", request_id: "req-role-delegation" }, { project_ref: project });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.rounds.length === 2 && view.delegated?.[0]?.state === "completed" ? view : undefined; }, "parent and child");
    assert.equal(done.work.character, undefined, "the parent itself carries no role");
    const child = await service.read(done.delegated![0]!.work_id);
    assert.deepEqual(child.work.character, editorChoice);
    assert.deepEqual(child.rounds[0]!.character, editorChoice, "the sub-task's round says who carried it");
    assert.ok(JSON.stringify(childRequests[0]).includes("每次回答先列出三处可改进的地方"), "the role's instructions reach the sub-task's model");
    assert.deepEqual(child.work.delegated_by?.work_id, sent.work.work_id, "where it came from stays visible");
    assert.equal(done.delegated!.length, 1, "neither an unknown role nor an exact display name can start another task");
    assert.equal(step, script.length);
    assert.equal(homePrompts(home).uses("system:agent-host/tool.feedback.delegate-role-missing").length, 1, "two denials in the same round");
    assert.ok(parentRequests.every(body => !JSON.stringify(body.messages).includes("没有「法务专员」这个专业角色")));
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("WLN-40 PWA-158: said to a Character, a new conversation is carried by it; a task it hands to the background is done by it and comes back to it; changing who carries a conversation keeps it the same conversation", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-character-main-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  const childRequests: Array<{ messages: unknown }> = [];
  let step = 0;
  const script: Array<() => Response> = [
    () => toolReply("delegate-work", { title: "润色开头", brief: "把这句周报开头改得更精炼。", acceptance: "给出一版改写" }),
    () => reply("已经放到后台改，改好告诉你。"),
  ];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { messages: unknown };
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") { childRequests.push(body); return reply("改写：本周完成三项交付。"); }
    return (script[step++] ?? (() => reply()))();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-character-main-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, undefined, undefined, service.delegation(work)), ...roleAuthority(() => "active") }),
    characters: async scope => roleCatalog(scope, "active"),
    projectTitle: async () => "项目" }, "web-user");
  const editor = editorRef;
  try {
    const sent = await service.send({ text: "帮我改改周报开头", character: editor, request_id: "req-character-main-1" }, { project_ref: project });
    assert.deepEqual([sent.work.character?.title, sent.work.title], ["严格的编辑", "帮我改改周报开头"], "named by its first words, like any conversation");
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.[0]?.state === "completed" && view.rounds.length === 2 ? view : undefined; }, "the Character's conversation and its task hand-back");
    // Decision 107 (3C #22): without an explicit `character`, the subtask belongs to the project/partition work line
    // and keeps only the originating Character's label; it still reports back to the Character's conversation.
    const child = await service.read(done.delegated![0]!.work_id);
    assert.equal(child.work.character, undefined, "the subtask is not owned by the conversation's Character");
    assert.equal(child.rounds[0]!.character, undefined, "the subtask's round runs on the work line without inheriting the Character");
    assert.ok(!JSON.stringify(childRequests[0]).includes("每次回答先列出三处可改进的地方"), "the Character's instructions are not injected into an unassigned subtask");
    assert.deepEqual(child.work.delegated_by?.origin_character, { character_id: editorChoice.character_id, title: editorChoice.title }, "the originating Character label stays visible");
    assert.ok(child.work.origin?.title?.includes(editorChoice.title), "origin.title names the originating Character");
    assert.equal(child.work.delegated_by?.work_id, sent.work.work_id, "it reports back to the Character's conversation");
    // Said with no conversation named: a new one, with nothing of the Character's (there is no standing conversation to find).
    const own = await service.send({ text: "今天有什么要办", request_id: "req-character-main-2" }, { project_ref: project });
    assert.notEqual(own.work.work_id, sent.work.work_id);
    assert.equal(own.work.character, undefined);
    assert.equal((await service.read(own.work.work_id)).delegated?.length ?? 0, 0, "the Character's task is not on the Assistant's board");
    // Handed back to the Assistant in the same conversation (user decision 2026-12-01): still that conversation, carried by the Assistant from this round.
    const again = await service.send({ text: "再短一点", work_id: sent.work.work_id, character: null, request_id: "req-character-main-3" }, { project_ref: project });
    assert.deepEqual([again.work.work_id, again.work.character], [sent.work.work_id, undefined]);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

for (const restricted of [true, false]) test("a Work-only Character keeps the delegation boundary after removing native roles: " + restricted, { timeout: 60_000 }, async t => {
  let calls = 0, started = 0;
  const f = await fixture(t, async body => {
    const event = roundEvent(JSON.stringify(body.messages));
    if (event?.source === "delegation") { started++; return reply("核实完成。"); }
    if (calls++ === 0) return toolReply("delegate-work", { title: "核对附件", brief: "核实修订版", acceptance: "列出改动",
      ...(restricted ? { tools: ["read"], network: { web: false } } : {}) });
    return reply();
  });
  try {
    f.tools([]);
    const sent = await f.service.send({ text: "核实修订版", request_id: "work-only-" + restricted, character: editorRef }, { project_ref: f.project });
    const id = sent.work.work_id;
    const view = await until(async () => {
      const read = await f.service.read(id);
      return read.rounds[0]?.phase === "completed" ? read : undefined;
    }, "Work-only parent");
    const tools = f.requests[0].tools.map((tool: { name: string }) => tool.name);
    assert.equal(tools.filter((name: string) => name === "delegate-work").length, 1);
    assert.ok(!tools.includes("dispatch-subagent"));
    assert.equal(view.delegated?.length ?? 0, restricted ? 0 : 1);
    if (restricted) assert.ok(view.rounds[0]!.activity.some(item => item.verb === "delegate" && item.state === "failed"));
    else await until(async () => (await f.service.read(id)).rounds[1]?.phase === "completed", "valid Work result");
    assert.equal(started, restricted ? 0 : 1);
  } finally { await f.close(); }
});

test("a Character that leaves out the tools a delegated part needs still runs its round, handing nothing out (a project default with no tools)", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    // The project member keeps no built-in tools: the Assistant's delegated part (business tools) does not fit under it.
    f.tools([]);
    const sent = await f.service.send({ text: "看看这份稿子的结构", request_id: "narrow-character", character: editorRef }, { project_ref: f.project });
    const view = await until(async () => { const read = await f.service.read(sent.work.work_id); return read.work.state === "completed" && read.rounds.length === 1 ? read : undefined; }, "the round");
    assert.equal(view.rounds[0]?.character?.title, "严格的编辑");
    const tools = (f.requests.at(-1)?.tools ?? []).map((tool: { name: string }) => tool.name);
    assert.equal(tools.includes("dispatch-subagent"), false, "nothing to hand out");
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)?.system ?? ""), /可分派的固定子角色/, "no child role is listed");
  } finally { await f.close(); }
});

test("a Character narrows what the round's helper holds, as it narrows the round", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    // It keeps asking the person and the three hand-out tools, and nothing else.
    f.tools(["ask-user", "dispatch-subagent", "await-subagents", "steer-subagent"]);
    const sent = await f.service.send({ text: "看看这份稿子的结构", request_id: "half-narrow-character", character: editorRef }, { project_ref: f.project });
    const view = await until(async () => { const read = await f.service.read(sent.work.work_id); return read.work.state === "completed" && read.rounds.length === 1 ? read : undefined; }, "the round");
    assert.equal(view.rounds[0]?.character?.title, "严格的编辑");
    const tools = (f.requests.at(-1)?.tools ?? []).map((tool: { name: string }) => tool.name);
    assert.ok(tools.includes("ask-user") && tools.includes("delegate-work"), "what the Character keeps and the round can use is offered");
    const row = JSON.stringify(f.requests.at(-1)?.system ?? "").match(/\{\\+"helper\\+":true.*?\]/u)?.[0].replaceAll("\\", "");
    assert.match(row ?? "", /"tools":\["ask-user"\]/u, "the helper gets no tool the Character left out");
  } finally { await f.close(); }
});

test("handoff retains the chosen Character, its tool restrictions on the successor's first run and that the person goes on with it", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  try {
    f.tools(["ask-user"]);
    const { work } = await f.service.send({ text: "Check this", request_id: "editor-handoff", character: editorRef }, { project_ref: f.project });
    await until(async () => (await f.service.read(work.work_id)).work.state === "completed");
    const project = f.project.project_id;
    f.store.update("web-user", work.work_id, null, { goes_on: true }, false);
    const { revision } = await f.service.handoff.preview(work.work_id, project);
    const next = await f.service.handoff.start(work.work_id, project, { revision, omit: [] }, { beforeEffect() {}, assertCurrent() {} });
    assert.deepEqual((await f.service.read(next.work_id)).work.character, editorChoice);
    assert.equal(f.store.get("web-user", next.work_id).goes_on, true);
    await f.service.send({ work_id: next.work_id, request_id: "editor-next", text: "Continue" }, { project_ref: f.project });
    const done = await until(async () => { const view = await f.service.read(next.work_id); return view.work.state === "completed" ? view : undefined; });
    assert.deepEqual(done.rounds[0]?.character, editorChoice);
    assert.ok(!f.requests.at(-1).tools.some((tool: { name: string }) => tool.name === "dispatch-subagent"));
    assert.ok(f.requests.at(-1).tools.some((tool: { name: string }) => tool.name === "ask-user"));
  } finally { await f.close(); }
});
