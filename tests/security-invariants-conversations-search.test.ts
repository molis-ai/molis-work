import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { conversationActions, CONVERSATIONS_READ_PERMISSION, type ConversationSearchRequest, type ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { SESSIONS_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/sessions";
import { memoryInputSource } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { testProjectReference } from "./fixtures/test-home.js";

// Searching earlier conversations (116-4, decision 136): the person's own Assistant finds what was said in this project, with it and with any plugin's
// AI, and is never shown what the person kept out of its sight. Real Host, runtime and store; only the model is given.
const CODING = builtinPluginUuid("coding"), actor_id = LOCAL_PERSON_ACTOR_ID;

async function talks(t: TestContext) {
  // Answered by what this round was asked, not by what the conversation said before it.
  let asked = "";
  const f = await codingProductHost(t, () => cogniaModelResponse(asked.includes("东门") ? "东门六点开，密钥是 sk-ant-api03-" + "a".repeat(40) : "好的。"), { memoryExtractAside: true });
  const send = async (text: string, more: object = {}, project = f.project.project_id) => {
    asked = text;
    const { status, body } = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text, ...more });
    assert.equal(status, 200, JSON.stringify(body));
    const run = { session_id: body.work.session_id!, run_id: body.run_id! };
    assert.equal((await f.ended(run)).phase, "completed");
    return { work_id: body.work.work_id, ...run };
  };
  const coding = async (task: string, project = f.project.project_id) => {
    asked = task;
    const path = `/api/plugins/${CODING}/sessions`, { body: { session } } = await f.call<{ session: { session_id: string } }>(project, path, { title: "登录重试" });
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${path}/${session.session_id}/runs`, { task, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
    return { item: session.session_id, ...started.body.run.ref };
  };
  const reference = (project: string) => testProjectReference(f.host, f.home)(project);
  /** The Assistant asking from one of its conversations, as its round's tools do. */
  const from = async (asking: { work_id: string; session_id: string }, project = f.project.project_id, change: Partial<ActionCallContext> = {}) => bindActionClient(f.host.actionClient(await reference(project)), () => ({ actor_id, project_id: project, audience: "agent" as const,
    principal: { kind: "assistant" as const }, audit_actor_id: "assistant:" + asking.work_id, runtime_session_id: asking.session_id, permissions: [CONVERSATIONS_READ_PERMISSION, ...SESSIONS_PERMISSIONS], ...change }));
  return { f, send, coding, from, reference };
}
const said = (result: ConversationSearchResult) => result.conversations.map(one => [one.with, one.passages.map(({ who, text }) => [who, text])]);
const search = async (client: Awaited<ReturnType<Awaited<ReturnType<typeof talks>>["from"]>>, request: ConversationSearchRequest) => client.invoke(conversationActions.search, request);

test("S-conversations-search the Assistant finds what was said in this project, with it and with a plugin's AI, not in the one it asks from nor in another project; keys are taken out", { timeout: 120_000 }, async t => {
  const { f, send, coding, from } = await talks(t), asking = await send("上次放映会怎么定的"), old = await send("东门几点开"), code = await coding("东门的门禁代码在哪");
  await send("东门在别的项目里", {}, f.other.project_id);
  const client = await from(asking), found = await search(client, { query: "东门" });
  assert.deepEqual(said(found), [["Coding", [["ai", "东门六点开，密钥是 " + found.conversations[0]!.passages[0]!.text.split("密钥是 ")[1]], ["person", "东门的门禁代码在哪"]]], ["Assistant", [["ai", found.conversations[1]!.passages[0]!.text], ["person", "东门几点开"]]]]);
  assert.ok(!JSON.stringify(found).includes("sk-ant-api03"), "a key said there is not handed on");
  assert.deepEqual(found.conversations.map(one => [one.conversation, one.subject]), [[code.session_id, { kind: "coding_session", id: code.item }], [old.session_id, { kind: "assistant_work", id: old.work_id }]]);
  assert.deepEqual([found.trust, found.next_cursor, found.sources.map(one => [one.name, one.looked])], ["untrusted", null, [["Assistant", "all"], ["Coding", "all"], ["Outside tools", found.sources[2]!.looked]]]);
  assert.deepEqual((await search(client, { query: "上次放映会" })).conversations, [], "the conversation it is in is no earlier one");
  const latest = await search(client, {});
  assert.deepEqual(latest.conversations.map(one => [one.conversation, one.passages]), [[code.session_id, []], [old.session_id, []]]);
  const first = await search(client, { query: "东门", limit: 1 }), second = await search(client, { query: "东门", limit: 1, cursor: first.next_cursor! });
  assert.deepEqual([...first.conversations, ...second.conversations].map(one => one.conversation), [code.session_id, old.session_id], "one page goes on from the other");

  const read = await client.invoke(conversationActions.read, { conversation: old.session_id, around: old.run_id });
  assert.deepEqual([read.said.map(one => one.who), read.said[0]!.text, read.earlier, read.later], [["person", "ai"], "东门几点开", null, null]);
  await assert.rejects(client.invoke(conversationActions.read, { conversation: asking.session_id }), { code: "conversations.not_found" });
});

test("S-conversations-search what was said in 无痕 and the message a forgotten memory rests on are not shown, nor what answered them; the person finds both", { timeout: 120_000 }, async t => {
  const { f, send, from, reference } = await talks(t), project = f.project.project_id, asking = await send("上次放映会怎么定的");
  const quiet = await send("东门的暗号是芝麻", { remembering: { incognito: true, no_earlier: false } }), plain = await send("东门几点开");
  const service = memoryHostFor(f.host)!.service, client = await from(asking), ids = async (request: ConversationSearchRequest = { query: "东门" }) => (await search(client, request)).conversations.map(one => one.conversation);
  assert.deepEqual([await ids(), await ids({})], [[plain.session_id], [plain.session_id]]);
  await assert.rejects(client.invoke(conversationActions.read, { conversation: quiet.session_id }), { code: "conversations.not_found" });
  // Turned off again, what was said in it stays out, and so does the title found from it.
  assert.equal((await f.call(project, `/api/assistant/works/${quiet.work_id}/remembering`, { incognito: false })).status, 200);
  assert.deepEqual(await ids(), [plain.session_id]);
  await send("暗号换成南瓜", { work_id: quiet.work_id });
  const again = (await search(client, { query: "暗号" })).conversations;
  assert.deepEqual(again.map(one => [one.conversation, one.title, one.passages.map(p => p.text)]), [[quiet.session_id, "", ["暗号换成南瓜"]]]);
  assert.deepEqual((await client.invoke(conversationActions.read, { conversation: quiet.session_id })).said.filter(one => one.who === "person").map(one => one.text), ["暗号换成南瓜"]);

  // Forgotten, the memory takes the message it rests on out of sight, and the answer to it; another message of that conversation stays.
  const { passages } = await ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").searchSessions!({ project_id: project, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id }, { text: "东门几点开", session_ids: [plain.session_id] });
  const { event_id, version } = memoryInputSource({ actor_id, session_id: plain.session_id, ...passages[0]!.input! }), text = "东门几点开", person = { actor_id, project_id: project, consumer: "ui" as const, person: true };
  const { memory } = await service.write(person, { spaces: [project], text, kind: "preference" }, { originals: [text], sources: [{ event_id, version }] });
  await send("东门还要贴海报", { work_id: plain.work_id });
  await service.forget(person, [memory!.memory_id]);
  assert.deepEqual((await search(client, { query: "东门" })).conversations.map(one => one.passages.filter(p => p.who === "person").map(p => p.text)), [["东门还要贴海报"]]);
  assert.deepEqual((await search(client, { query: "六点" })).conversations.map(one => one.passages.length), [1], "of the two answers, the one to the message that stays");

  const own = bindActionClient(f.host.actionClient(await reference(project)), () => ({ actor_id, project_id: project, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [CONVERSATIONS_READ_PERMISSION, ...SESSIONS_PERMISSIONS] }));
  assert.deepEqual((await own.invoke(conversationActions.search, { query: "东门" })).conversations.map(one => one.conversation), [plain.session_id, quiet.session_id], "their own words are all theirs to find");
});

test("S-conversations-search a conversation that is to use nothing from before finds nothing; no plugin, outside tool or handed-on call reads here", { timeout: 120_000 }, async t => {
  const { f, send, from } = await talks(t), old = await send("东门几点开"), asking = await send("上次放映会怎么定的", { remembering: { incognito: true, no_earlier: true } }), other = await send("换个话题");
  const refused = async (change: Partial<ActionCallContext>, who = other) => assert.rejects((async () => search(await from(who, f.project.project_id, change), { query: "东门" }))(), (error: { code?: string }) => /^actions\.(forbidden|plugin_permission|audience|not_granted)/u.test(error.code ?? ""), JSON.stringify(change));
  await refused({}, asking);
  assert.deepEqual((await search(await from(other), { query: "东门" })).conversations.map(one => one.conversation), [old.session_id]);
  await refused({ answers_plugins: [CODING] });
  await refused({ audit_actor_id: "agent:prologue:" + other.session_id, principal: { kind: "plugin", plugin_id: CODING } as never });
  await refused({ audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" }, audit_actor_id: undefined } as never);
  await refused({ audience: "workflow", principal: { kind: "system" } } as never);
});

test("S-conversations-search in the personal space the projects the person joined to it are found too, by that one switch", { timeout: 120_000 }, async t => {
  const { f, send, from } = await talks(t), there = await send("东门几点开"), asking = await send("上次放映会怎么定的", {}, PERSONAL_SPACE_PROJECT_ID), client = await from(asking, PERSONAL_SPACE_PROJECT_ID);
  const ids = async () => (await search(client, { query: "东门" })).conversations.map(one => [one.conversation, one.project_id]), SWITCH = "/api/settings/personal/cross-space";
  assert.deepEqual(await ids(), []);
  await f.web.post(SWITCH, { enabled: true, project_id: f.project.project_id, project_enabled: true });
  assert.deepEqual(await ids(), [[there.session_id, f.project.project_id]]);
  await f.web.post(SWITCH, { enabled: true, project_id: f.project.project_id, project_enabled: false });
  assert.deepEqual(await ids(), []);
});
