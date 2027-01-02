import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { conversationActions, CONVERSATIONS_READ_PERMISSION, type ConversationSearchRequest, type ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { MAINLINE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/mainline";
import { elsewhereActions } from "@molis-ai/molis-work-contracts/services/project-line";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { SESSIONS_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/sessions";
import { memoryInputSource } from "@molis-ai/molis-work-service-memory";
import { discussionActions } from "../apps/local-host/dist/discussion-actions.js";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { untilPasses } from "./fixtures/until-passes.js";

// Searching earlier conversations (116-4, decision 136): the person's own Assistant finds what was said in this project, with it and with any plugin's
// AI, and is never shown what the person kept out of its sight. Real Host, runtime and store; only the model is given.
const CODING = builtinPluginUuid("coding"), actor_id = LOCAL_PERSON_ACTOR_ID;

async function talks(t: TestContext) {
  // Answered by what this round was asked, not by what the conversation said before it.
  let asked = "";
  const slow = Promise.withResolvers<void>(), going: AgentRunRef[] = [];
  t.after(() => slow.resolve());
  const f = await codingProductHost(t, async () => { if (asked.includes("慢慢")) await slow.promise; return cogniaModelResponse(asked.includes("东门") ? "东门六点开，密钥是 sk-ant-api03-" + "a".repeat(40) : "好的。"); }, { memoryExtractAside: true });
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
    if (task.includes("慢慢")) going.push(started.body.run.ref);
    else assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
    return { item: session.session_id, ...started.body.run.ref };
  };
  const reference = (project: string) => testProjectReference(f.host, f.home)(project);
  /** The Assistant asking from one of its conversations, as its round's tools do. */
  const from = async (asking: { work_id: string; session_id: string }, project = f.project.project_id, change: Partial<ActionCallContext> = {}) => bindActionClient(f.host.actionClient(await reference(project)), () => ({ actor_id, project_id: project, audience: "agent" as const,
    principal: { kind: "assistant" as const }, audit_actor_id: "assistant:" + asking.work_id, runtime_session_id: asking.session_id, permissions: [CONVERSATIONS_READ_PERMISSION, ...SESSIONS_PERMISSIONS], ...change }));
  /** The person at their page. */
  const mine = async (project = f.project.project_id) => bindActionClient(f.host.actionClient(await reference(project)), () => ({ actor_id, project_id: project, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [CONVERSATIONS_READ_PERMISSION, ...SESSIONS_PERMISSIONS] }));
  /** What goes on (「慢慢」) comes to its end. */
  const settle = async () => { slow.resolve(); for (const run of going) await f.ended(run); };
  return { f, send, coding, from, mine, settle };
}
const adapterOf = (f: Awaited<ReturnType<typeof codingProductHost>>) => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
/** What happens while the first conversation is being looked through. */
const meanwhile = (t: TestContext, f: Awaited<ReturnType<typeof codingProductHost>>, happens: () => Promise<unknown>) => {
  const adapter = adapterOf(f) as { searchSession: NonNullable<ReturnType<typeof adapterOf>["searchSession"]> }, look = adapter.searchSession;
  const held = t.mock.method(adapter, "searchSession", async (...given: Parameters<typeof look>) => { const found = await look(...given); held.mock.restore(); await happens(); return found; });
};
const said = (result: ConversationSearchResult) => result.conversations.map(one => [one.with, one.passages.map(({ who, text }) => [who, text])]);
const search = async (client: Awaited<ReturnType<Awaited<ReturnType<typeof talks>>["from"]>>, request: ConversationSearchRequest) => client.invoke(conversationActions.search, request);

test("S-conversations-search the Assistant finds what was said in this project, with it and with a plugin's AI, not in the one it asks from nor in another project; keys are taken out", { timeout: 120_000 }, async t => {
  const { f, send, coding, from } = await talks(t), asking = await send("上次放映会怎么定的"), old = await send("东门几点开"), code = await coding("东门的门禁代码在哪");
  await send("东门在别的项目里", {}, f.other.project_id);
  const client = await from(asking), found = await search(client, { query: "东门" });
  assert.deepEqual(said(found), [["Coding", [["ai", "东门六点开，密钥是 " + found.conversations[0]!.passages[0]!.text.split("密钥是 ")[1]], ["person", "东门的门禁代码在哪"]]], ["Assistant", [["ai", found.conversations[1]!.passages[0]!.text], ["person", "东门几点开"]]]]);
  assert.ok(!JSON.stringify(found).includes("sk-ant-api03"), "a key said there is not handed on");
  assert.deepEqual(found.conversations.map(one => [one.conversation, one.subject]), [[code.session_id, { kind: "coding_session", id: code.item }], [old.session_id, { kind: "assistant_work", id: old.work_id }]]);
  assert.deepEqual([found.trust, found.next_cursor, found.sources.map(one => [one.name, one.looked, one.reason])], ["untrusted", null, [["Assistant", "all", undefined], ["Coding", "all", undefined], ["External tools", "not", "not_allowed"]]], "the person has not let this project's AI read those");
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
  const { f, send, from, mine } = await talks(t), project = f.project.project_id, asking = await send("上次放映会怎么定的");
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
  const { passages } = await adapterOf(f).searchSession!({ project_id: project, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id }, { text: "东门几点开", session_id: plain.session_id });
  const { event_id, version } = memoryInputSource({ actor_id, ...passages[0]!.inputs[0]! }), text = "东门几点开", person = { actor_id, project_id: project, consumer: "ui" as const, person: true };
  const { memory } = await service.write(person, { spaces: [project], text, kind: "preference" }, { originals: [text], sources: [{ event_id, version }] });
  await send("东门还要贴海报", { work_id: plain.work_id });
  const titled = async () => [(await search(client, { query: "贴海报" })).conversations[0]!.title, (await client.invoke(conversationActions.read, { conversation: plain.session_id })).title];
  assert.ok((await titled()).every(Boolean));
  // Kept out of the conversation that asks, it is not found there in the words it came from either, and is once it is let back in.
  const theirs = async () => (await search(client, { query: "几点开" })).conversations.flatMap(one => one.passages.map(p => p.text));
  service.skipInSession(person, asking.session_id, memory!.memory_id, true);
  assert.deepEqual([await theirs(), await titled()], [[], ["", ""]]);
  service.skipInSession(person, asking.session_id, memory!.memory_id, false);
  assert.deepEqual([await theirs(), (await titled()).every(Boolean)], [["东门几点开"], true]);
  await service.forget(person, [memory!.memory_id]);
  assert.deepEqual(await titled(), ["", ""], "a title is found from what was said there");
  assert.deepEqual((await search(client, { query: "东门" })).conversations.map(one => one.passages.filter(p => p.who === "person").map(p => p.text)), [["东门还要贴海报"]]);
  assert.deepEqual((await search(client, { query: "六点" })).conversations.map(one => one.passages.length), [1], "of the two answers, the one to the message that stays");

  const own = await mine();
  assert.deepEqual((await own.invoke(conversationActions.search, { query: "东门" })).conversations.map(one => one.conversation), [plain.session_id, quiet.session_id], "their own words are all theirs to find");
});

test("S-49 S-conversations-search the names of the conversations the person goes on with follow the search's rules, and no other way to the line tells one that was in 无痕", { timeout: 120_000 }, async t => {
  const { f, send, from, mine } = await talks(t), project = f.project.project_id, asking = await send("上次放映会怎么定的"), incognito = { incognito: true, no_earlier: false };
  const open = await send("给读书会找场地"), quiet = await send("要不要离职", { remembering: incognito }), later = await send("换个供应商"), alone = await send("从头想一件事", { remembering: { incognito: true, no_earlier: true } });
  const own = await mine(), rules = "system.assistant.rules", works = [open, quiet, later];
  for (const { work_id } of works) await own.invoke({ capability_id: "assistant.conversation.set-finished", provider_id: rules } as never, { work_id, finished: false } as never);
  const names = async (asker: typeof asking, change: Partial<ActionCallContext> = {}) => ((await (await from(asker, project, { skill_round: { consumer: "assistant", named: [] }, ...change })).invoke({ capability_id: "assistant.background.read", provider_id: rules } as never, {} as never)) as { line: { resting: { subject: { id: string } }[] } }).line.resting.map(one => one.subject.id).sort();
  assert.deepEqual(await names(asking), [open.work_id, later.work_id].sort());
  assert.deepEqual(await names(alone), [], "one that is to use nothing from before is told none");
  assert.deepEqual(await names(asking, { answers_plugins: [CODING] }), []);
  // Made so afterwards, and turned off again: its name may be from then.
  for (const on of [true, false]) {
    assert.equal((await f.call(project, `/api/assistant/works/${later.work_id}/remembering`, { incognito: on })).status, 200);
    assert.deepEqual(await names(asking), [open.work_id], String(on));
  }
  // The line itself, asked for a time as an Agent or an outside tool may, has no such name either, and says of none that it was left open.
  const now = Date.now(), window = { from: new Date(now - 3_600_000).toISOString(), to: new Date(now + 3_600_000).toISOString(), now: new Date(now).toISOString() };
  const titleOf = new Map((await own.invoke({ capability_id: "assistant.events", provider_id: rules } as never, window as never) as { events: { subject: { id: string }; title: string; left_open?: boolean }[] }).events.map(one => [one.subject.id, one]));
  assert.deepEqual(works.map(({ work_id }) => titleOf.get(work_id)?.left_open), [true, true, true], "the person's own line tells them everything");
  const seen = (await (await from(asking)).invoke({ capability_id: "assistant.events", provider_id: rules } as never, window as never) as { events: { subject: { id: string }; title: string; open: { title: string } | null; left_open?: boolean }[] }).events;
  for (const { work_id } of [quiet, later]) { const one = seen.find(event => event.subject.id === work_id)!; assert.ok(one.title !== titleOf.get(work_id)!.title && one.open?.title !== titleOf.get(work_id)!.title, "its name is not told"); }
  assert.equal(seen.find(event => event.subject.id === open.work_id)!.title, titleOf.get(open.work_id)!.title);
  assert.ok(seen.every(event => event.left_open === undefined));
});

test("S-mainline-own-line S-conversations-search the line of a joined project names to the personal space's Assistant only the conversations a search would name to it", { timeout: 120_000 }, async t => {
  const { f, send, from, mine } = await talks(t), project = f.project.project_id, rules = "system.assistant.rules", permissions = [CONVERSATIONS_READ_PERMISSION, MAINLINE_READ_PERMISSION, ...SESSIONS_PERMISSIONS];
  const open = await send("给读书会找场地"), quiet = await send("要不要离职", { remembering: { incognito: true, no_earlier: false } }), later = await send("换个供应商"), own = await mine();
  for (const { work_id } of [open, quiet, later]) await own.invoke({ capability_id: "assistant.conversation.set-finished", provider_id: rules } as never, { work_id, finished: false } as never);
  const asking = await send("手上还有什么", {}, PERSONAL_SPACE_PROJECT_ID), alone = await send("从头想一件事", { remembering: { incognito: true, no_earlier: true } }, PERSONAL_SPACE_PROJECT_ID);
  await f.web.post("/api/settings/personal/cross-space", { enabled: true, project_id: project, project_enabled: true });
  const line = async (client: BoundActionClient) => (await client.invoke(elsewhereActions.read, { fresh: true })).projects.find(one => one.project_id === project)!.line!, ids = (its: Awaited<ReturnType<typeof line>>) => its.rows.map(row => row.subjects[0]!.id).toSorted();
  const told = async (asker = asking) => await line(await from(asker, PERSONAL_SPACE_PROJECT_ID, { permissions }));
  const person = bindActionClient(f.host.actionClient(await testProjectReference(f.host, f.home)(PERSONAL_SPACE_PROJECT_ID)), () => ({ actor_id, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions }));
  assert.deepEqual(ids(await line(person)), [open, quiet, later].map(one => one.work_id).toSorted(), "the person sees every one of theirs");
  const first = await told();
  assert.deepEqual([ids(first), first.partial], [[open.work_id, later.work_id].toSorted(), undefined], "one in 无痕 is not told of, nor that there is one");
  assert.ok(!JSON.stringify(first).includes(quiet.work_id));
  assert.deepEqual(ids(await told(alone)), [], "one that is to use nothing from before is told of none");
  // Made so afterwards, and turned off again: its name may be from then.
  for (const on of [true, false]) {
    assert.equal((await f.call(project, `/api/assistant/works/${later.work_id}/remembering`, { incognito: on })).status, 200);
    assert.deepEqual(ids(await told()), [open.work_id], String(on));
  }
});

test("S-mainline-own-line S-conversations-search nor does it name a conversation with a plugin's AI that is or was in 无痕, also while it goes on", { timeout: 120_000 }, async t => {
  const { f, send, coding, from, settle } = await talks(t), project = f.project.project_id, permissions = [CONVERSATIONS_READ_PERMISSION, MAINLINE_READ_PERMISSION, ...SESSIONS_PERMISSIONS];
  const asking = await send("手上还有什么", {}, PERSONAL_SPACE_PROJECT_ID), open = await coding("慢慢核对 src/login.ts 的格式"), quiet = await coding("慢慢写辞职信");
  const choose = (incognito: boolean) => memoryHostFor(f.host)!.service.saveConversation({ actor_id, project_id: null, consumer: "ui", person: true }, quiet.session_id, { incognito, no_earlier: false, ...(incognito ? {} : { ended_at: new Date().toISOString() }) });
  await f.web.post("/api/settings/personal/cross-space", { enabled: true, project_id: project, project_enabled: true });
  const client = await from(asking, PERSONAL_SPACE_PROJECT_ID, { permissions });
  const told = async () => { const line = (await client.invoke(elsewhereActions.read, { fresh: true })).projects.find(one => one.project_id === project)!.line!; return [...(line.now ? [line.now] : []), ...line.rows].filter(step => step.subjects[0]!.kind === "coding_session").map(step => [step.subjects[0]!.id, step.title, step.open?.title]).toSorted(); };
  // One that waits for another, at the same file, has no round yet.
  const path = `/api/plugins/${CODING}/sessions`, { body: { session: next } } = await f.call<{ session: { session_id: string } }>(project, path, { title: "登录重试" });
  const queued = await f.call(project, `${path}/${next.session_id}/runs`, { task: "再核对 src/login.ts 的说明", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", wait_for: open.session_id });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  const rows = (...ids: string[]) => ids.map(id => [id, "登录重试", "登录重试"]).toSorted();
  assert.deepEqual(await told(), rows(open.item, quiet.item, next.session_id), "what goes on there is told");
  for (const on of [true, false]) {
    choose(on);
    assert.deepEqual(await told(), rows(open.item, next.session_id), String(on));
  }
  await settle();
  const over = async () => (await f.call<{ runs: { phase: string }[] }>(project, `${path}/${next.session_id}`)).body.runs.map(run => run.phase);
  await untilPasses(async () => assert.deepEqual(await over(), ["completed"]), { timeout: 30_000 });
  // Asleep, its line stands as it was kept, with both going on. Coding turned off in another project makes neither of them something else than a conversation.
  await f.host.closeProject(await testProjectReference(f.host, f.home)(project));
  assert.equal((await f.call(f.other.project_id, "/api/plugin-trust/installed/disable", { plugin_id: CODING })).status, 200);
  const kept = (await client.invoke(elsewhereActions.read, {})).projects.find(one => one.project_id === project)!;
  assert.equal(kept.live, false);
  assert.ok(!JSON.stringify(kept.line).includes(quiet.item));
});

test("S-conversations-search a conversation that is to use nothing from before finds nothing; no plugin, outside tool or handed-on call reads here", { timeout: 120_000 }, async t => {
  const { f, send, from } = await talks(t), old = await send("东门几点开"), asking = await send("上次放映会怎么定的", { remembering: { incognito: true, no_earlier: true } }), other = await send("换个话题");
  const refused = async (change: Partial<ActionCallContext>, who = other) => { for (const ask of [(client: BoundActionClient) => search(client, { query: "东门" }), (client: BoundActionClient) => client.invoke(discussionActions.search, { query: "东门", project_ids: [f.other.project_id] }),
    (client: BoundActionClient) => client.invoke(discussionActions.around, { project_id: f.other.project_id, thread_id: null })])
    await assert.rejects((async () => ask(await from(who, f.project.project_id, change)))(), (error: { code?: string }) => /^actions\.(?:forbidden|plugin_permission)$/u.test(error.code ?? ""), JSON.stringify(change)); };
  await refused({}, asking);
  // Put in 无痕 while it is looked through, it is not told of.
  const late = await send("东门谁来开"), found = async () => (await search(await from(other), { query: "东门" })).conversations.map(one => one.conversation);
  meanwhile(t, f, () => f.call(f.project.project_id, `/api/assistant/works/${late.work_id}/remembering`, { incognito: true }));
  assert.deepEqual([await found(), await found()], [[old.session_id], [old.session_id]]);
  assert.deepEqual((await search(await from(other), { query: "东门" })).conversations.map(one => one.conversation), [old.session_id]);
  await refused({ answers_plugins: [CODING] });
  await refused({ enclosing_plugins: [CODING] } as never);
  await refused({ judgment_use: { use_id: "a-judgment" } } as never);
  await refused({ delegated_by: "another-actor" } as never);
  // The person's own access, put to use for a model's materials, is not the person reading.
  await refused({ audience: "user", principal: { kind: "human", entry: "workbench" }, audit_actor_id: undefined, runtime_session_id: undefined, for_model: true } as never);
  // Nor is a plugin asking in the person's own name, from inside an action they pressed.
  const own = { audience: "user", principal: { kind: "human", entry: "workbench" }, audit_actor_id: undefined, runtime_session_id: undefined } as const;
  for (const behind of [{ delegated_by: CODING }, { enclosing_plugins: [CODING] }, { answers_plugins: [CODING] }]) await refused({ ...own, ...behind } as never);
  await refused({ audit_actor_id: "agent:prologue:" + other.session_id, principal: { kind: "plugin", plugin_id: CODING } as never });
  await refused({ audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" }, audit_actor_id: undefined } as never);
  await refused({ audience: "workflow", principal: { kind: "system" } } as never);
});

test("S-conversations-search in the personal space the projects the person joined to it are found too, by that one switch", { timeout: 120_000 }, async t => {
  const { f, send, from, mine } = await talks(t), there = await send("东门几点开"), asking = await send("上次放映会怎么定的", {}, PERSONAL_SPACE_PROJECT_ID), client = await from(asking, PERSONAL_SPACE_PROJECT_ID);
  const ids = async () => (await search(client, { query: "东门" })).conversations.map(one => [one.conversation, one.project_id]), SWITCH = "/api/settings/personal/cross-space";
  assert.deepEqual(await ids(), []);
  await f.web.post(SWITCH, { enabled: true, project_id: f.project.project_id, project_enabled: true });
  assert.deepEqual(await ids(), [[there.session_id, f.project.project_id]]);
  const tool = { entry_id: "codex", display_name: "Codex", state: "complete" as const, reason: null, session_count: 1, completed_at: null, next_step: null, unread: 0, unreadable: 0 };
  t.mock.method(f.host.sessions!.service.texts, "search", async () => ({ hits: [], unread: 0, next_cursor: null, sources: [tool], trust: "untrusted" as const }));
  const outside = async (project: string) => (await (await mine(project)).invoke(conversationActions.search, { query: "东门" })).sources.filter(one => one.outside).map(one => [one.outside, one.looked]);
  assert.deepEqual([await outside(PERSONAL_SPACE_PROJECT_ID), await outside(f.project.project_id)], [[["codex", "partly"]], [["codex", "all"]]], "those of the project joined are looked through there alone");
  assert.equal((await client.invoke(conversationActions.read, { conversation: there.session_id })).said[0]!.text, "东门几点开");
  // Taken out while it is looked through, it is not told of.
  const off = { enabled: true, project_id: f.project.project_id, project_enabled: false };
  meanwhile(t, f, () => f.web.post(SWITCH, off));
  assert.deepEqual([await ids(), await ids()], [[], []]);
  await assert.rejects(client.invoke(conversationActions.read, { conversation: there.session_id }), { code: "conversations.not_found" });
});

test("S-conversations-search the person alone asks for every project at once and finds what was said in discussions; the Assistant is refused both", { timeout: 120_000 }, async t => {
  const { f, send, from, mine } = await talks(t), here = await send("东门几点开"), there = await send("东门在别的项目里", {}, f.other.project_id), asking = await send("上次放映会怎么定的");
  const post = async <T>(path: string, body: object, cookie = "") => { const answer = await fetch(f.origin + path, { method: "POST", headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID(), cookie }, body: JSON.stringify(body) }); assert.equal(answer.status, 200, await answer.clone().text()); return await answer.json() as T; };
  const cookie = (await fetch(f.origin + "/im/api/session")).headers.get("set-cookie")!.split(";")[0]!;
  await post("/im/api/session", { display_name: "我", client_id: randomUUID() }, cookie);
  await post(`/projects/${f.other.project_id}/api/im/connect`, {}, cookie);
  const { room } = (await post<{ room: { id: string } }>(`/im/api/projects/${f.other.project_id}/room`, {}, cookie));
  const said = async (body: string, thread_id?: string) => (await post<{ message: { id: string } }>(`/im/api/rooms/${room.id}${thread_id ? "/threads/" + thread_id : ""}/messages`, { client_id: randomUUID(), body }, cookie)).message.id;
  const { thread } = await post<{ thread: { id: string } }>(`/im/api/rooms/${room.id}/threads`, { client_id: randomUUID(), title: "入场路线", source_message_id: await said("大家好") }, cookie), ids: string[] = [];
  for (const body of ["先看路线", "地铁 C 口到东门八分钟", "好，就走东门"]) ids.push(await said(body, thread.id));
  const own = await mine(), all = await own.invoke(conversationActions.search, { query: "东门", all: true });
  assert.deepEqual(all.conversations.map(one => one.conversation), [`discussion:${f.other.project_id}:${thread.id}`, there.session_id, here.session_id]);
  const talk = all.conversations[0]!;
  assert.deepEqual([talk.discussion, talk.title, talk.passages.map(one => [one.who, one.by, one.text, one.round]), talk.more, talk.subject], [true, "入场路线", [["person", undefined, "好，就走东门", ids[2]], ["person", undefined, "地铁 C 口到东门八分钟", ids[1]]], 0, { kind: "discussion_message", id: ids[2] }]);
  assert.deepEqual((await own.invoke(conversationActions.search, { query: "东门" })).conversations.map(one => one.conversation), [here.session_id], "asked from a page without it, that project's");
  const read = await own.invoke(conversationActions.read, { conversation: talk.conversation, discussion: true, around: ids[1]!, limit: 3 });
  assert.deepEqual([read.said.map(one => one.text), read.earlier, read.later], [["先看路线", "地铁 C 口到东门八分钟", "好，就走东门"], null, null]);

  const client = await from(asking);
  assert.ok(!JSON.stringify(await search(client, { query: "东门" })).includes("地铁"), "what people said to each other is not the Assistant's to find");
  for (const ask of [() => search(client, { query: "东门", all: true }), () => client.invoke(conversationActions.read, { conversation: talk.conversation, discussion: true }), () => client.invoke(discussionActions.search, { project_ids: [f.other.project_id] }), () => client.invoke(discussionActions.around, { project_id: f.other.project_id, thread_id: thread.id })])
    await assert.rejects(ask(), { code: "actions.forbidden" });

  // Others may read the work records: they have that the person looked, here and in the discussions, and never for what.
  const records = async () => (await client.invoke(observationActions.recordsQuery, { use: "assistant", fact: "action.call", limit: 200 })).records, before = new Set((await records()).map(record => record.record_id));
  await own.invoke(conversationActions.search, { query: "没说出口的词", all: true });
  const kept = (await records()).filter(record => !before.has(record.record_id) && !String(record.detail.action).startsWith("observation."));
  assert.ok(["conversations.search", "discussion.talks.search"].every(name => kept.some(record => record.detail.action === name)), JSON.stringify(kept.map(record => record.detail.action)));
  assert.ok(!JSON.stringify(kept).includes("没说出口的词") && kept.every(record => record.evidence.every(one => one.ref.kind === "missing" && one.ref.reason === "by_rule")));
});
