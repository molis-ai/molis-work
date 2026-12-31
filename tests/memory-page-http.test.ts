import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryBoard, MemoryCardChangeResult, MemoryCandidate, MemoryForgetting, MemoryItem, MemoryKeptHere, MemoryPrefs, MemoryReaderCards, MemoryReadersView, MemoryRound, MemoryTidied, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { memoryPrefsRequest } from "./fixtures/memory-prefs.js";
import { openTestHome } from "./fixtures/test-home.js";

// What the 「记忆」 page, the block beside a conversation and 「设置 › 记忆」 read, over the page's own door (116-3).
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", TALK = "system.assistant/conversation", NOTICES = `${TALK}/notices`;
const write = (f: Awaited<ReturnType<typeof openTestHome>>, text: string, extra: object = {}) => f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "convention", ...extra }).then(one => one.memory!);

test("the page can save a long card name and both guides through the action contract", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), name = "🌕".repeat(81), keeps = "说明".repeat(111), open_when = "写通知时".repeat(56);
  const { id } = await f.web.post<MemoryCardChangeResult>("/api/memory/cards", { action: "add-card", category_id: TALK, name, keeps });
  await f.web.post("/api/memory/cards", { action: "edit", id, open_when });
  const board = await f.web.get<MemoryBoard>("/api/memory/board");
  const card = board.categories.find(group => group.category_id === TALK)!.cards.find(one => one.card_id === id)!;
  assert.deepEqual([card.name, card.keeps, card.open_when], [name, keeps, open_when]);
});

test("the page is one read: every memory once with its cards and places, the projects to pick from, and what waits", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("河岸放映会"), service = memoryHostFor(f.host)!.service;
  const kept = await write(f, "通知先写时间", { spaces: [project.project_id], card_id: NOTICES }), loose = await write(f, "周三不开会", { spaces: [PERSONAL_SPACE_PROJECT_ID] });
  await service.propose({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, consumer: "assistant", current_scene: "assistant", operation_id: "suggest" },
    { text: "通知用短句", kind: "convention", basis: "inferred", why: "改过三次", from: "work", card_id: NOTICES });
  const board = await f.web.get<MemoryBoard>("/api/memory/board");
  assert.deepEqual(board.rows.map(row => [row.memory_id, row.text, row.cards, row.spaces]).sort(), [[kept.memory_id, "通知先写时间", [NOTICES], [project.project_id]], [loose.memory_id, "周三不开会", [], [PERSONAL_SPACE_PROJECT_ID]]].sort());
  assert.deepEqual(board.projects, [{ project_id: project.project_id, display_name: "河岸放映会" }], "the personal space is a choice of its own");
  assert.deepEqual(board.waiting?.map(one => [one.text, one.card_id]), [["通知用短句", NOTICES]]);
  assert.deepEqual(board.categories.map(one => one.category_id), [TALK, `${CODING}/coding`]);
});

test("the confirmed memory edit is the text on the board, and undo brings the original back", async t => {
  const f = await openTestHome(t), original = await write(f, "请保留  句内间距。");
  const text = "周三  先写🍵\n  其次是时间。";
  const result = await f.web.post<{ memory: MemoryItem; change: { change_id: string } }>("/api/memory/change",
    { memory_id: original.memory_id, action: "update", text, operation_id: crypto.randomUUID() });
  assert.deepEqual([result.memory.memory_id, result.memory.version, result.memory.text], [original.memory_id, original.version + 1, text]);
  const current = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).rows.find(row => row.memory_id === original.memory_id)!;
  const row = await current();
  assert.deepEqual([row.text, row.source, row.basis], [text, result.memory.source, result.memory.basis]);
  await f.web.post(`/api/memory/changes/${encodeURIComponent(result.change.change_id)}/undo`, { operation_id: crypto.randomUUID() });
  assert.equal((await current()).text, original.text);
});

test("forgotten, it is off the page at once and back within the minute; what was tidied lists only what the person did not do", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), kept = await write(f, "用短句"), texts = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => row.text);
  const forgetting = await f.web.post<MemoryForgetting>("/api/memory/forget", { memory_ids: [kept.memory_id], operation_id: crypto.randomUUID() });
  assert.deepEqual(await texts(), []);
  await f.web.post(`/api/memory/forget/${encodeURIComponent(forgetting.forget_id)}/undo`, {});
  assert.deepEqual(await texts(), ["用短句"]);
  const service = memoryHostFor(f.host)!.service, tidied = () => f.web.get<MemoryTidied>("/api/memory/tidied");
  assert.deepEqual(await tidied(), { changes: [], pairs: [], last_upkeep: null, asked: null }, "what the person did themselves is not listed");
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: now - 5_000 });
  try { await write(f, "过期的例外", { expires_at: new Date(now - 1_000).toISOString() }); } finally { t.mock.timers.reset(); }
  await f.web.post("/api/memory/upkeep", {});
  const { changes, last_upkeep } = await tidied();
  assert.deepEqual([changes.map(one => [one.kind, one.text, one.undoable]), last_upkeep?.expired, service.lastUpkeep(LOCAL_PERSON_ACTOR_ID)?.expired], [[["auto_disabled", "过期的例外", true]], 1, 1]);
});

test("how long one is kept is changed to a day and back to for good", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), kept = await write(f, "通知用短句"), until = new Date(Date.now() + 86_400_000).toISOString();
  const change = (expires_at: string | null) => f.web.post<{ memory: { expires_at: string | null } }>("/api/memory/change", { memory_id: kept.memory_id, action: "update", expires_at, operation_id: crypto.randomUUID() })
    .then(({ memory }) => memory.expires_at);
  assert.deepEqual([kept.expires_at, await change(until), await change(null)], [null, until, null]);
});

test("the most model calls a night is one choice, on the person's own page alone, and goes back to no limit", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("甲", [CODING]);
  type Nightly = { nightly?: { key: string; revision: string; value: number | null } };
  const read = (scope = "personal") => f.web.get<Nightly>(`/api/memory/choices?scope=${scope}`), first = (await read()).nightly!;
  assert.equal(first.value, null);
  const save = (revision: string, change: object) => f.web.post<Nightly>("/api/memory/prefs", { key: first.key, layer: "personal", expected_revision: revision, request_id: crypto.randomUUID(), change });
  const { nightly } = await save(first.revision, { set: 20 });
  assert.deepEqual([nightly!.value, (await read()).nightly!.value], [20, 20]);
  await assert.rejects(save(nightly!.revision, { set: 0 }), { status: 400 });
  assert.equal((await save(nightly!.revision, { inherit: true })).nightly!.value, null);
  assert.equal((await f.web.get<Nightly>(`/projects/${project.project_id}/api/memory/choices?scope=project`)).nightly, undefined);
});

test("the settings read the switches, everyone who may use memories with what each opens, and nothing left unfinished", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("甲", [CODING]);
  type Choices = { prefs: MemoryPrefs; readers: MemoryReadersView; who: MemoryReaderCards[]; unfinished: number };
  const choices = (at = "/api/memory/choices?scope=personal") => f.web.get<Choices>(at), first = await choices();
  assert.deepEqual([first.who.map(one => [one.reader, one.closed]).slice(0, 2), first.unfinished], [[["assistant", []], [CODING, []]], 0]);
  assert.deepEqual(first.who[0]!.opens, ["对话", "Coding"]);
  await f.web.post("/api/memory/card-readers", { card_id: NOTICES, reader: CODING, opens: false });
  await f.web.post("/api/memory/readers", { scope: "personal", reader: CODING, allowed: false });
  const next = await choices();
  assert.deepEqual([next.who.find(one => one.reader === CODING)!.closed, next.readers.plugin, next.readers.plugins], [[NOTICES], { [CODING]: false }, true], "one plugin switched off leaves the others as they were");
  // Its own switch is what counts, whatever the one for all plugins says; one that has none goes by that.
  const mayUse = (plugin_id: string) => memoryHostFor(f.host)!.service.bindableSpaces({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "agent", plugin_id }).length > 0;
  await f.web.post("/api/memory/readers", { scope: "personal", reader: "plugins", allowed: false }); await f.web.post("/api/memory/readers", { scope: "personal", reader: CODING, allowed: true });
  const own = await choices(); assert.deepEqual([own.readers.plugin, own.readers.plugins], [{ [CODING]: true }, false]);
  assert.deepEqual([mayUse(CODING), mayUse("1f390ec9-90d4-40dc-9d14-6a9f4f341144")], [true, false]);
  const here = await choices(`/projects/${project.project_id}/api/memory/choices?scope=project`);
  assert.equal(here.readers.project_id, project.project_id);
});

test("memory preferences return the saved switch and restoring project defaults leaves the personal space unchanged", async t => {
  const f = await openTestHome(t), project = await f.createProject("河岸放映会");
  type Receipt = { prefs: MemoryPrefs; preference_setting: { revision: string; layers: { project?: MemoryPrefs } } };
  const base = `/projects/${project.project_id}/api/memory`;
  const projectChoices = () => f.web.get<Receipt>(base + "/choices?scope=project");
  const personalChoices = () => f.web.get<Receipt>("/api/memory/choices?scope=personal");
  const initial = await projectChoices(), personal = await personalChoices();
  const override = { learn_from_ui: !initial.prefs.learn_from_ui };
  await f.web.post("/api/memory/prefs", memoryPrefsRequest("personal", { prefs: personal.prefs, revision: personal.preference_setting.revision }, override));
  const before = await projectChoices();
  const explicit = await f.web.post<Receipt>(base + "/prefs", memoryPrefsRequest("project", { prefs: before.prefs, revision: before.preference_setting.revision }, override));
  assert.deepEqual(explicit.prefs, { ...initial.prefs, ...override });
  const back = await f.web.post<Receipt>(base + "/prefs", {
    key: "memory.project_preferences", layer: "project", expected_revision: explicit.preference_setting.revision,
    request_id: crypto.randomUUID(), change: { inherit: true },
  });
  assert.deepEqual(back.prefs, initial.prefs);
  assert.equal(back.preference_setting.layers.project, undefined);
  assert.deepEqual((await projectChoices()).prefs, back.prefs);
  assert.deepEqual((await personalChoices()).prefs, { ...personal.prefs, ...override });
});

test("everything forgotten is everything, wherever it is used; a project's own leaves what others use", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), [river, boat] = [await f.createProject("河岸放映会"), await f.createProject("纸船工作室")];
  await write(f, "只在河岸", { spaces: [river.project_id] }); await write(f, "两边都用", { spaces: [river.project_id, boat.project_id] });
  await write(f, "到处", { spaces: ["*"] }); await write(f, "个人", { spaces: [PERSONAL_SPACE_PROJECT_ID] });
  const rows = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => [row.text, row.spaces]);
  await f.web.post(`/projects/${river.project_id}/api/memory/clear`, { spaces: [river.project_id], operation_id: crypto.randomUUID() });
  assert.deepEqual((await rows()).sort(), [["两边都用", [boat.project_id]], ["个人", [PERSONAL_SPACE_PROJECT_ID]], ["到处", ["*"]]].sort());
  const waiting = await memoryHostFor(f.host)!.service.propose({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: boat.project_id, consumer: "assistant", current_scene: "assistant", operation_id: "suggest" },
    { text: "等着点头的", kind: "convention", basis: "inferred", why: "提过", from: "work" }) as MemoryCandidate;
  assert.equal(waiting.state, "pending");
  const cleared = await f.web.post<{ removed: number; complete: boolean }>("/api/memory/clear", { operation_id: crypto.randomUUID() });
  assert.deepEqual([cleared.removed, cleared.complete, await rows(), (await f.web.get<MemoryBoard>("/api/memory/board")).waiting], [3, true, [], []]);
});

test("a part Coding does is asked about as Coding's own conversation", { timeout: 60_000 }, async t => {
  const { codingProductHost } = await import("./fixtures/coding-product-host.js"), { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js"), { codingPart, handsToCoding } = await import("./fixtures/coding-part.js");
  const f = await codingProductHost(t, handsToCoding(() => cogniaModelResponse("完成。")).respond, { memoryExtractAside: true }), project = f.project.project_id;
  const { work_id, session } = await codingPart(f, "看一下当前目录"), theirs = `/api/memory/sessions/coding/${CODING}/${session}`, ours = `/api/memory/sessions/assistant/${work_id}`;
  const noted = await f.call<MemoryWriteResult>(project, ours + "/items", { text: "这次先不动样式", kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" }, expires_at: "2099-01-01T00:00:00.000Z", operation_id: crypto.randomUUID() });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));
  const [here, there] = [await f.call<MemoryRound>(project, ours + "/round"), await f.call<MemoryRound>(project, theirs + "/round")];
  assert.deepEqual([here.status, here.body.reader.reader, here.body.own.map(one => one.text)], [200, CODING, ["这次先不动样式"]]); assert.deepEqual(here.body, there.body);
});

test("what the AI noted by itself is listed once beside the conversation, leads back to it, and is told in the person's language", { timeout: 120_000 }, async t => {
  const { codingProductHost } = await import("./fixtures/coding-product-host.js"), { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js");
  const { isMemoryExtract } = await import("./fixtures/memory-extract.js"), { parseFencedMaterials } = await import("./fixtures/fenced-materials.js"), { directCallOf } = await import("./fixtures/prompt-body.js");
  const said = "以后通知都用短句，长了没人看", text = "通知都用短句，因为写长了没人看。";
  const f = await codingProductHost(t, request => {
    const raw = JSON.stringify(request); if (!isMemoryExtract(raw)) return cogniaModelResponse("好的。");
    const { destinations } = parseFencedMaterials<{ destinations: { replacement?: string; slots: Record<string, string> }[] }>(directCallOf(raw)!.user);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: destinations.find(one => !one.replacement)!.slots.convention, text, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: said }] }] }));
  }), project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: crypto.randomUUID(), scope: project, text: said }, "ja");
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const { work_id } = sent.body.work, rows = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).rows;
  for (const end = Date.now() + 60_000; !(await rows()).length && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 100));
  const [kept] = await rows(); assert.deepEqual([kept?.text, kept?.source], [text, "auto"]);
  const round = await f.call<MemoryRound>(project, `/api/memory/sessions/assistant/${work_id}/round`);
  assert.deepEqual([round.body.noted, round.body.own], [[kept!.memory_id], []]);
  const { item } = await f.web.get<{ item: MemoryItem }>(`/api/memory/items/${encodeURIComponent(kept!.memory_id)}`);
  assert.deepEqual(item.evidence.map(one => [one.kind, one.text]), [["said", said], ["work", undefined]]); assert.deepEqual(item.evidence[1]!.ref, { kind: "work", id: work_id, project_id: project });
  assert.match((await f.web.get<MemoryTidied>("/api/memory/tidied")).changes[0]!.reason!, /[ぁ-ん]/, "no page started it, and still it is in the language the person was last in");
});

test("what the platform kept from a conversation is told under its latest answer, the Assistant's and a plugin's alike, and to no other", { timeout: 120_000 }, async t => {
  const { codingProductHost } = await import("./fixtures/coding-product-host.js"), { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js");
  const { isMemoryExtract } = await import("./fixtures/memory-extract.js"), { parseFencedMaterials } = await import("./fixtures/fenced-materials.js"), { directCallOf } = await import("./fixtures/prompt-body.js");
  const said = { assistant: "以后通知都用短句，长了没人看", coding: "以后提交说明都写中文" }, { signal } = t;
  const f = await codingProductHost(t, request => {
    const raw = JSON.stringify(request); if (!isMemoryExtract(raw)) return cogniaModelResponse("好的。");
    const { destinations } = parseFencedMaterials<{ destinations: { replacement?: string; slots: Record<string, string> }[] }>(directCallOf(raw)!.user), quote = raw.includes(said.coding) ? said.coding : said.assistant;
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: destinations.find(one => !one.replacement)!.slots.convention, text: quote, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote }] }] }));
  }), project = f.project.project_id, prefix = `/api/plugins/${CODING}`;
  const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => { for (const end = Date.now() + 60_000; Date.now() < end; await delay(100, undefined, { signal })) { const got = await read(); if (got) return got; } throw new Error("nothing was kept"); };
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: crypto.randomUUID(), scope: project, text: said.assistant }), { work_id } = sent.body.work;
  const view = async () => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body;
  const [mine] = await until(async () => { const changes = (await view()).memory_changes; return changes?.length ? changes : undefined; }), [round] = (await view()).rounds;
  assert.deepEqual([mine!.kind, mine!.text, mine!.now], ["auto_kept", said.assistant, [project]]); assert.ok(mine!.at >= round!.started_at, "kept after the person said it, so it is of this answer");
  const sessionOf = async () => (await f.call<{ session: { session_id: string } }>(project, prefix + "/sessions", {})).body.session.session_id, id = await sessionOf(), other = await sessionOf();
  const began = new Date().toISOString();
  const at = (session: string, since = began) => `/api/memory/sessions/coding/${CODING}/${session}/kept?since=${encodeURIComponent(since)}`, kept = (session: string, since?: string) => f.call<MemoryKeptHere>(project, at(session, since));
  const started = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(project, prefix + `/sessions/${id}/runs`, { task: said.coding, original_input: { input_id: crypto.randomUUID(), text: said.coding }, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const here = await until(async () => { const { body } = await kept(id); return body.kept.length ? body : undefined; }), [one] = here.kept;
  assert.deepEqual([one!.kind, one!.text, one!.now, one!.undoable], ["auto_kept", said.coding, [project], true]); assert.equal(here.place.project_id, project); assert.ok(here.place.title);
  assert.equal("session_id" in one!, false, "which runtime conversation it was stays inside");
  assert.deepEqual((await kept(id, new Date(Date.parse(one!.at) + 1).toISOString())).body, { kept: [], place: { project_id: project } }, "only from the time asked for");
  assert.equal((await kept(id, "yesterday")).status, 400);
  const second = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(project, prefix + `/sessions/${other}/runs`, { task: "看一下当前目录。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal((await f.ended(second.body.run.ref)).phase, "completed");
  assert.equal((await kept(other)).body.kept.some(change => change.text === said.coding), false, "another conversation of the same plugin is told nothing of it");
  assert.notEqual((await f.call(f.other.project_id, at(id))).status, 200, "another project's page is told nothing of it");
  await f.web.post("/api/memory/change", { memory_id: one!.memory_id, action: "spaces", spaces: ["*"], operation_id: crypto.randomUUID() });
  assert.deepEqual((await kept(id)).body.kept.map(({ kind, now }) => [kind, now]), [["auto_kept", ["*"]]], "what the person did since is not one more thing it kept, and where it is used now is said");
  await f.web.post("/api/memory/forget", { memory_ids: [one!.memory_id], operation_id: crypto.randomUUID() });
  assert.deepEqual((await kept(id)).body.kept.map(({ now }) => now), [null]);
});

test("a plugin's conversation says what its answers were given, what was noted from it, and the cards its AI may not open", { timeout: 60_000 }, async t => {
  const { codingProductHost } = await import("./fixtures/coding-product-host.js");
  const { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js");
  const f = await codingProductHost(t, () => cogniaModelResponse("完成。")), project = f.project.project_id, prefix = `/api/plugins/${CODING}`;
  const created = await f.call<{ session: { session_id: string } }>(project, prefix + "/sessions", { title: "报名页" }), id = created.body.session.session_id;
  const known = await f.web.post<MemoryWriteResult>("/api/memory/items", { text: "回答先给结论", kind: "convention", spaces: ["*"] });
  await f.web.post("/api/memory/card-readers", { card_id: NOTICES, reader: CODING, opens: false });
  const started = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(project, prefix + `/sessions/${id}/runs`, {
    task: "回答先给结论，然后看一下当前目录。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body)); assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  const base = `/api/memory/sessions/coding/${CODING}/${id}`;
  // The model here picks no memory by itself, so the runtime's receipt of an answer that had one is given in its place.
  memoryHostFor(f.host)!.service.settleUses({ run: started.body.run.ref, owner: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, plugin_id: CODING }, started_at: new Date().toISOString(), consumer: "agent", current_scene: "common",
    contexts: [{ context_id: "answer", status: "response-observed", references: [{ memory_id: known.memory!.memory_id, version: 1 }] }] } as never);
  const noted = await f.call<MemoryWriteResult>(project, base + "/items", { text: "这次先不动样式", kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" }, expires_at: "2099-01-01T00:00:00.000Z", operation_id: crypto.randomUUID() });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));
  const round = await f.call<MemoryRound>(project, base + "/round");
  assert.equal(round.status, 200, JSON.stringify(round.body));
  assert.deepEqual([round.body.used, round.body.own, round.body.noted, round.body.reader.reader, round.body.reader.name, round.body.reader.closed], [[known.memory!.memory_id], [{ memory_id: noted.body.memory!.memory_id, text: "这次先不动样式" }], [], CODING, "Coding", [NOTICES]]);
  assert.notEqual((await f.call(f.other.project_id, base + "/round")).status, 200, "another project's page is told nothing of it");
  // Clearing the conversation takes what was noted in it and leaves what it was only given.
  assert.equal((await f.call(project, base + "/clear", { operation_id: crypto.randomUUID() })).status, 200);
  assert.deepEqual([(await f.call<MemoryRound>(project, base + "/round")).body.own, (await f.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => row.text)], [[], ["回答先给结论"]]);
});
