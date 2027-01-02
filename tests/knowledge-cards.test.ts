import "./fixtures/host-provisions.js";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { join } from "node:path";

import { ActionError, defineSearchEntriesAction, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { knowledgeAdoption, knowledgeManageActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { KnowledgeCards, KnowledgeOrganizer, KnowledgeService, cardFor, cardSeen, knowledgeCatalog, type KnowledgeCatalogSnapshot, type KnowledgeDraft, type KnowledgeDraftInput, type KnowledgeOrganizerOptions, type KnowledgePiece, type KnowledgeWriter, KNOWLEDGE_HOME_TABLES, openKnowledgeCards } from "@molis-ai/molis-work-service-knowledge";
import { forgetHomeProject, homeSqlitePath, registerHomeTables } from "@molis-ai/molis-work-storage";
import { knowledgeModelWriter } from "../apps/local-host/dist/knowledge-actions.js";
import { hostTextGeneration } from "@molis-ai/molis-work-service-models";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { person, referenceOwners } from "./fixtures/reference-owners.js";

// The card tables in home.db as the Host's list registers them (apps/local-host/src/home-stores.ts); this test opens no Host.
registerHomeTables(KNOWLEDGE_HOME_TABLES);

// specs/project-knowledge K1: cards and outlines organized from each piece, kept apart from what the person wrote on them.

const agent = (permissions = ["goals:read", "pages:read", "search:read"]): ActionCallContext => ({ ...person("a", permissions), audience: "agent", actor_id: "agent:assistant" });
const owner = person("a");
const LONG = ["# 背景", "项目要在十月完成内部试用。".repeat(400), "", "# 账号", "每人一个账号，编号 MW-0042。".repeat(300), "", "# 反馈", "反馈写进 Goal。".repeat(400)].join("\n");

async function fixture(t: import("node:test").TestContext, options: { quota?: { pieces: number; chars: number }; writer?: KnowledgeWriter; sourceState?: KnowledgeOrganizerOptions["sourceState"]; contentTokens?: boolean } = {}) {
  const f = await referenceOwners(t);
  const cards = openKnowledgeCards({ homeDirectory: f.home });
  t.after(() => cards.close());
  const written: KnowledgeDraftInput[] = [];
  const writer = options.writer ?? (async (input: KnowledgeDraftInput): Promise<KnowledgeDraft> => {
    written.push(input);
    return { title: `${input.title}（整理）`, brief: `讲的是${input.title}。`, keywords: ["内测通行证", input.title], sections: input.sections.map(section => ({ anchor: section.anchor, summary: `${section.title}这一节` })) };
  });
  let model = true;
  const organizer = new KnowledgeOrganizer({ store: cards, catalog: async projectId => settled(knowledgeCatalog(f.index, projectId).map(piece => options.contentTokens ? { ...piece, revision: `content-v1:${piece.revision}` } : piece)), ...(options.sourceState ? { sourceState: options.sourceState } : {}), writer: () => model ? writer : null,
    ...(options.quota ? { quota: options.quota } : {}), clock: () => new Date("2026-10-19T08:00:00Z") });
  const knowledge = new KnowledgeService({ search: (access, input) => f.search.query(access, input), cards });
  // The catalog is what search indexed: a search by the owner brings project a's sources into the index.
  const indexAll = async () => { await f.search.query(f.access(owner), { query: "试用", scope: "project", limit: 30 }); };
  return { ...f, cards, organizer, knowledge, manage: new KnowledgeCards(cards, organizer), written, indexAll, noModel: () => { model = false; } };
}
/** Each card's own row in the Home's `home.db`, by subject: a card removed and written again gets a new one. */
function cardRows(home: string): Record<string, number> {
  const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
  try { return Object.fromEntries((db.prepare("SELECT kind, object_id, card_id FROM knowledge_cards ORDER BY card_id").all() as Array<{ kind: string; object_id: string; card_id: number }>)
    .map(row => [`${row.kind}:${row.object_id}`, row.card_id])); }
  finally { db.close(); }
}
/** A catalog read straight off the index: what it holds was listed by complete passes, so no source is still being listed. */
const settled = (pieces: KnowledgePiece[]): KnowledgeCatalogSnapshot => ({ pieces, unsettled: new Set() });
const card = (f: { cards: ReturnType<typeof openKnowledgeCards> }, id: string, kind = id.startsWith("p") ? "page" : "goal") => f.cards.get("a", { kind, id })!;

// K01-01: an FTS commit must not turn a successful quota write into an exception and a repeated charge.
test("K01-01 indexed cards organize and update with exact usage across successive revisions", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  const initial = f.organizer.quota("a");
  assert.equal(initial.used_pieces, 3);
  assert.equal(f.written.length, 3);
  assert.equal(card(f, "p1").state, "ready");
  f.pages.set("p1", { id: "p1", title: "更新的资料", body: LONG, version: 2 });
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await f.organizer.kick("a");
  assert.equal(card(f, "p1").state, "ready");
  assert.equal(card(f, "p1").organized_revision, "2");
  assert.equal(f.organizer.quota("a").used_pieces, initial.used_pieces + 1);
  assert.equal(f.written.length, 4, "one model call per organized revision");
  await f.organizer.kick("a");
  assert.equal(f.organizer.quota("a").used_pieces, 4, "an unchanged catalog consumes no more quota");
  f.cards.remove("a", { kind: "page", id: "p1" });
  assert.equal(f.cards.get("a", { kind: "page", id: "p1" }), null, "deletion after FTS writes succeeds too");
});

test("K1: the organizer distinguishes a partial set of section anchors from a complete outline", async t => {
  const f = await fixture(t);
  f.goals.clear();
  const chapters = Array.from({ length: 64 }, (_, i) => "# Chapter " + (i + 1) + "\n" + "abc ".repeat(64));
  const body = chapters.join("\n");
  f.pages.set("p1", { id: "p1", title: "完整章节", body, version: 7 });
  await f.indexAll();
  await f.organizer.kick("a");
  const sent = f.written.find(input => input.title === "完整章节")!;
  assert.equal(sent.section_count, chapters.length);
  assert.equal(sent.sections.at(-1)?.anchor, "h60");
  assert.equal(sent.material?.length, body.length);
  assert.equal(card(f, "p1").state, "ready");
  // The person sees the piece's contents to its end: the sections past the model's stand there by their titles.
  assert.deepEqual(card(f, "p1").outline.filter(note => !note.summary).map(note => note.title), ["Chapter 61", "Chapter 62", "Chapter 63", "Chapter 64"]);
});

test("Decision 91: the production organizer reads the end of a long source on demand and only its final answer becomes a card", { timeout: 30_000 }, async t => {
  let writer: KnowledgeWriter;
  const f = await fixture(t, { writer: (...args) => writer(...args) });
  const tail = "📚 原文结尾 9f92";
  const body = "# 标题\n" + "这是资料的前文。".repeat(2350) + tail;
  f.goals.clear();
  f.pages.set("p1", { id: "p1", title: "试用说明", body, version: 7 });
  const requests: string[] = [];
  const endpoint = await loopbackModel(t, (_url, request) => {
    requests.push(request.body);
    const payload = JSON.parse(request.body);
    const result = payload.messages.find((message: { role: string }) => message.role === "tool")?.content;
    const deltas = result === undefined
      ? [{ content: "我要核对结尾。" }, { tool_calls: [{ index: 0, id: "read1", type: "function", function: {
        name: "read-round-text", arguments: JSON.stringify({ id: "source", offset: body.length - tail.length }) } }] }]
      : [{ content: JSON.stringify({ title: "核对后的资料", brief: result.includes(tail) ? tail : "缺少原文" }) }];
    const frames = deltas.map(delta => ({ choices: [{ index: 0, delta, finish_reason: null }] }));
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: result === undefined ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.knowledge.read-test", appVersion: "1.0.0" }, storageRoot: join(f.home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: f.home, env: { MOLIS_WORK_TEXT_API_KEY: "fixture-only", MOLIS_WORK_TEXT_API_FORMAT: "openai-chat-completions",
      MOLIS_WORK_TEXT_BASE_URL: endpoint.replace(/\/chat\/completions$/u, ""), MOLIS_WORK_TEXT_MODEL: "local-reader" }, resolveInference: async () => adapter.inference });
    writer = knowledgeModelWriter(f.home, "a", generate)!;
    await f.indexAll();
    await f.organizer.kick("a");
    const saved = card(f, "p1");
    assert.equal(saved.state, "ready", saved.error ?? undefined);
    assert.deepEqual([saved.title, saved.brief], ["核对后的资料", tail]);
    assert.equal(requests.length, 2);
    assert.deepEqual(JSON.parse(requests[0]!).tools.map((tool: { function: { name: string } }) => tool.function.name), ["read-round-text"]);
    assert.ok(!requests[0]!.includes(tail));
    assert.ok(requests[1]!.includes(tail));
    assert.equal(f.organizer.quota("a").used_chars, 12_000 + tail.length);
  } finally { await adapter.close(); }
});

test("PMAT-16: on-demand reads stop at the daily allowance, retain the pending card and resume after confirmation", async t => {
  const f = await fixture(t, { quota: { pieces: 5, chars: 12_003 }, writer: async (input, _signal, _check, reader) => {
    const page = await reader!.read(input.material!.id, input.material!.length - 4, 4);
    return { title: input.title, brief: page.text };
  } });
  f.goals.clear();
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "# 原资料\n" + "前文".repeat(7000) + "尾巴🟢", version: 4 });
  await f.indexAll(); await f.organizer.kick("a");
  assert.equal(card(f, "p1").state, "over_quota");
  assert.equal(f.organizer.quota("a").used_chars, 12_000);
  assert.equal(f.organizer.queue("a", undefined, true), 1);
  await f.organizer.kick("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").brief], ["ready", "尾巴🟢"]);
  assert.equal(f.organizer.quota("a").used_chars, 24_004);
});

test("PMAT-43: excluding a piece after its initial model request denies a later read and its late answer", async t => {
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let denied = false;
  const f = await fixture(t, { writer: async (input, _signal, _check, reader) => {
    started.resolve(); await resume.promise;
    try { await reader!.read(input.material!.id, 12_000, 10); } catch { denied = true; }
    return { title: "late", brief: "late" };
  } });
  f.goals.clear();
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "# 原资料\n" + "正文".repeat(9000), version: 3 });
  await f.indexAll();
  const running = f.organizer.kick("a");
  await started.promise;
  f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
  resume.resolve(); await running;
  assert.equal(denied, true);
  assert.equal(card(f, "p1").excluded, true);
  assert.equal(card(f, "p1").brief, "");
  assert.equal(f.organizer.quota("a").used_chars, 12_000);
});

test("a long piece archived after its preview cannot deliver later text from that revision", async t => {
  let state: "active" | "archived" = "active", denied = false;
  const f = await fixture(t, { sourceState: async () => state, writer: async (input, _signal, _check, reader) => {
    state = "archived";
    try { await reader!.read(input.material!.id, 12_000, 12); } catch { denied = true; }
    return { title: "late", brief: "late" };
  } });
  f.goals.clear();
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "# 原资料\n" + "正文".repeat(9000), version: 3 });
  await f.indexAll(); await f.organizer.kick("a");
  assert.equal(denied, true);
  assert.equal(card(f, "p1").organized_revision, null);
  assert.equal(f.organizer.quota("a").used_chars, 12_000);
});

test("PMAT-05 a piece in the catalog gets a card waiting for organizing, and waits again when its revision changes", async t => {
  const f = await fixture(t);
  f.noModel();
  await f.indexAll();
  await f.organizer.kick("a");
  assert.deepEqual(f.cards.list("a").map(item => [item.subject.id, item.state]).sort(), [["g1", "pending"], ["g2", "pending"], ["g3", "listed"], ["p1", "pending"]],
    "without a model every card waits (the locked goal was indexed without its text, so it is only listed); nothing of project b is here");
  assert.equal(f.written.length, 0);
  assert.equal(card(f, "p1").title, "试用说明", "until organized, the card carries the owner's title");
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "试用手册第二版", version: 2 });
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await f.organizer.reconcile("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").revision, card(f, "p1").organized_revision], ["pending", "2", null]);
});

test("PMAT-06 organizing writes a title, a brief and keywords, and section notes for a long piece, read back only for that revision", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: LONG, version: 4 });
  await f.indexAll();
  await f.organizer.kick("a");
  const page = card(f, "p1");
  assert.equal(page.state, "ready");
  assert.deepEqual([page.title, page.brief, page.organized_revision], ["试用说明（整理）", "讲的是试用说明。", "4"]);
  assert.deepEqual(page.keywords, ["内测通行证", "试用说明"]);
  assert.deepEqual(page.outline.map(note => [note.anchor, note.summary]), [["h1", "背景这一节"], ["h2", "账号这一节"], ["h3", "反馈这一节"]]);
  assert.equal(card(f, "g1").outline.length, 0, "a short piece gets a card but no outline");
  const sent = f.written.find(input => input.title === "试用说明")!;
  assert.ok(sent.text.length <= 12_000 && sent.text.includes("[h2]"), "a long piece sends each section's opening, within the limit");
  const outline = await f.knowledge.outline(f.access(agent()), { subject: { kind: "page", id: "p1" } });
  assert.equal(outline.sections.find(section => section.anchor === "h2")!.summary, "账号这一节");
  f.pages.set("p1", { id: "p1", title: "试用说明", body: LONG, version: 5 });
  const later = await f.knowledge.outline(f.access(agent()), { subject: { kind: "page", id: "p1" } });
  assert.ok(later.sections.every(section => section.summary === null), "notes from revision 4 say nothing about revision 5");
});

test("PMAT-06 a draft without keywords and with stray section notes still makes a card: only notes naming a given section with a summary are kept", async t => {
  // What MiniMax was measured writing (spec §14 K1): no keywords field, a note carrying the section's title, a repeated and an invented anchor.
  const f = await fixture(t, { writer: async () => ({ title: "试用说明", brief: "讲内部试用。",
    sections: [{ anchor: "h1" }, { anchor: "h1", summary: "背景" }, { anchor: "h1", summary: "又是背景" }, { anchor: "# 为什么", summary: "编的" }, { summary: "没有编号" }, { anchor: "h3", summary: "反馈" }] }) });
  f.pages.set("p1", { id: "p1", title: "试用说明", body: LONG, version: 4 });
  await f.indexAll();
  await f.organizer.kick("a");
  const page = card(f, "p1");
  assert.equal(page.state, "ready");
  assert.deepEqual(page.keywords, []);
  assert.deepEqual(page.outline.map(note => [note.anchor, note.title, note.summary]), [["h1", "背景", "背景"], ["h3", "反馈", "反馈"]]);
});

test("PMAT-06 search finds a piece by its card's own words, and shows the brief, never the text", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  const found = await f.knowledge.search(f.access(agent()), { query: "内测通行证" });
  assert.deepEqual(found.cards.map(item => [item.subject.id, item.matched]).sort(), [["g1", "card"], ["g2", "card"], ["p1", "card"]],
    "only a card says 内测通行证 (the locked goal was never organized)");
  const page = found.cards.find(item => item.subject.id === "p1")!;
  assert.deepEqual([page.brief, page.keywords[0]], ["讲的是试用说明。", "内测通行证"]);
  const byText = await f.knowledge.search(f.access(agent()), { query: "试用" });
  assert.equal(byText.cards.find(item => item.subject.id === "p1")!.title, "试用说明（整理）", "a hit from the text carries its card");
});

test("D2-04 the cards' words live in the rebuildable search.db and are filled again from home.db when it was emptied", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  const words = (store: ReturnType<typeof openKnowledgeCards>) => store.search("a", "内测通行证", 10).map(match => match.subject.id).sort();
  assert.deepEqual(words(f.cards), ["g1", "g2", "p1"]);
  const related = (store: ReturnType<typeof openKnowledgeCards>) => store.related("a", "内测通行证 试用", 10).map(subject => subject.id).sort();
  const before = related(f.cards);
  assert.ok(before.length >= 3);
  // As after search.db was deleted or rebuilt: the card index is empty while home.db still holds every card.
  const index = new DatabaseSync(homeSqlitePath(f.home, "search"));
  try { index.exec("INSERT INTO knowledge_card_fts (knowledge_card_fts) VALUES ('delete-all'); DELETE FROM knowledge_card_index;"); } finally { index.close(); }
  assert.deepEqual(words(f.cards), [], "the words are only in search.db");
  const reopened = openKnowledgeCards({ homeDirectory: f.home });
  try {
    assert.deepEqual(words(reopened), ["g1", "g2", "p1"], "opening the store fills the index from the cards");
    assert.deepEqual(related(reopened), before, "and the loose ranking finds what it found before");
  } finally { reopened.close(); }
});

test("D2-04 a card home.db changed or forgot while the index write did not happen is made right on the next open", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  const found = (store: ReturnType<typeof openKnowledgeCards>, project: string, words: string) => store.search(project, words, 10).map(match => match.subject.id).sort();
  // A second project's card, written through the store: in home.db and in the index.
  f.cards.put({ ...f.cards.get("a", { kind: "page", id: "p1" })!, project_id: "b", title: "白鹭计划" });
  assert.deepEqual(found(f.cards, "b", "白鹭计划"), ["p1"]);
  // As if `put` and `removeProject` wrote home.db and their index writes then failed (or another process wrote home.db): one card's body
  // changed under the same id, so the count and the ids stay the same, and project b is gone from home.db only.
  const home = new DatabaseSync(homeSqlitePath(f.home, "home"));
  try {
    home.prepare("UPDATE knowledge_cards SET body = json_set(body, '$.title', '雪豹计划') WHERE project_id = 'a' AND object_id = 'p1'").run();
  } finally { home.close(); }
  forgetHomeProject(f.home, KNOWLEDGE_HOME_TABLES, "b");
  assert.deepEqual(found(f.cards, "a", "雪豹计划"), [], "the running store's index did not see the change");
  assert.deepEqual(found(f.cards, "b", "白鹭计划"), ["p1"], "nor the forgotten project");
  const reopened = openKnowledgeCards({ homeDirectory: f.home });
  try {
    assert.deepEqual(found(reopened, "a", "雪豹计划"), ["p1"], "the card's words are the body home.db holds now");
    assert.deepEqual(found(reopened, "b", "白鹭计划"), [], "a project home.db forgot leaves no words behind");
  } finally { reopened.close(); }
  const index = new DatabaseSync(homeSqlitePath(f.home, "search"));
  try {
    assert.equal((index.prepare("SELECT COUNT(*) AS n FROM knowledge_card_index WHERE project_id = 'b'").get() as { n: number }).n, 0);
  } finally { index.close(); }
});

test("PMAT-04 a piece whose owner lets out only its title and summary is listed, never sent to a model", async t => {
  const f = await fixture(t);
  const secrets = defineSearchEntriesAction("vault.search.entries", [{ kind: "secret", title: "保险箱", surface: "vault" }], "保险箱", []);
  f.actions.registerProvider({ provider: { provider_id: "vault", plugin_id: "vault", title: "Vault", kind: "plugin", project_id: "a" }, definitions: [secrets],
    handlers: [bindSearchEntriesHandler(secrets, () => [{ subject: { kind: "secret", id: "s1" }, revision: "1", title: "试用账号清单", summary: "试用期间的账号", updated_at: null, content: "summary", open: { surface: "vault", id: "s1" } }])] });
  await f.indexAll();
  await f.organizer.kick("a");
  const listed = f.cards.get("a", { kind: "secret", id: "s1" })!;
  assert.deepEqual([listed.state, listed.content_policy, listed.title, listed.brief], ["listed", "summary", "试用账号清单", "试用期间的账号"]);
  assert.ok(!f.written.some(input => input.title === "试用账号清单"), "nothing of it reaches the model");
  assert.equal(f.manage.organize(owner, { subjects: [{ kind: "secret", id: "s1" }] }).queued, 0, "asking again does not send it either");
});

test("PMAT-43 a piece kept from agents and a piece with no readable text go to no model; letting the piece back organizes it", async t => {
  const f = await fixture(t);
  f.pages.set("p9", { id: "p9", title: "空白页", body: "", version: 1 });
  await f.indexAll();
  await f.organizer.reconcile("a");
  f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
  await f.organizer.kick("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").excluded], ["pending", true], "kept back, it waits");
  assert.equal(card(f, "p9").state, "listed", "nothing to read in it: listed by its own title");
  assert.ok(!f.written.some(input => input.title === "试用说明" || input.title === "空白页"), JSON.stringify(f.written.map(input => input.title)));
  const used = f.organizer.quota("a").used_pieces;
  assert.equal(f.manage.organize(owner, { subjects: [{ kind: "page", id: "p1" }] }).queued, 0, "asking to organize it does not send it either");
  f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: false });
  await f.organizer.kick("a");
  assert.equal(card(f, "p1").state, "ready");
  assert.equal(f.organizer.quota("a").used_pieces, used + 1, "organized once it is let back");
});

test("PMAT-07 a field the person edited is not overwritten when the text changes; organizing's new wording waits as a suggestion to adopt", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  const edited = f.manage.edit(owner, { subject: { kind: "page", id: "p1" }, title: "试用手册（人写的）", keywords: ["手册"] });
  assert.deepEqual([edited.title, edited.edited], ["试用手册（人写的）", ["title", "keywords"]]);
  f.pages.set("p1", { id: "p1", title: "试用说明 v2", body: "试用手册第二版", version: 2 });
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await f.organizer.kick("a");
  const after = card(f, "p1");
  assert.deepEqual([after.title, after.keywords, after.brief], ["试用手册（人写的）", ["手册"], "讲的是试用说明 v2。"], "edited fields keep the person's words; the rest follow the text");
  assert.deepEqual(after.suggestion, { title: "试用说明 v2（整理）", keywords: ["内测通行证", "试用说明 v2"] });
  const adopted = f.manage.edit(owner, { subject: { kind: "page", id: "p1" }, adopt: [knowledgeAdoption(after, "title")] });
  assert.deepEqual([adopted.title, adopted.edited, adopted.suggestion], ["试用说明 v2（整理）", ["keywords"], { keywords: ["内测通行证", "试用说明 v2"] }]);
  // SLIM-20-L1h: a person's long fields and all distinct keywords survive an owner read.
  const title = "资料".repeat(100), brief = "正文".repeat(250);
  const keywords = Array.from({ length: 15 }, (_, i) => "标签".repeat(20) + i);
  f.manage.edit(owner, { subject: { kind: "page", id: "p1" }, title, brief, keywords });
  const stored = card(f, "p1");
  assert.deepEqual([stored.title, stored.brief, stored.keywords], [title, brief, keywords]);
  // Decision 91: what the person writes is stored as written: line breaks, inner spacing, emoji and length stay; only the outer blank goes.
  const typed = `  第一行  两个空格\n\n${"😀 内容\t制表\r\n".repeat(6000)}结尾  `;
  f.manage.edit(owner, { subject: { kind: "page", id: "p1" }, title: typed, brief: typed, keywords: [typed, "  词  一  ", "词  一"] });
  const verbatim = card(f, "p1");
  assert.deepEqual([verbatim.title, verbatim.brief, verbatim.keywords], [typed.trim(), typed.trim(), [typed.trim(), "词  一"]]);
});

test("decision 91: a card starts from the owner's own title and summary as written, and keeps following them", () => {
  const typed = `  计划\n\n第二行  两个空格 😀  `;
  const piece: KnowledgePiece = { subject: { kind: "page", id: "p9" }, source_key: "pages", provider_id: "pages", plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages",
    revision: "1", title: typed, summary: typed, content: "", content_policy: "summary", updated_at: null, open: null };
  const listed = cardFor("a", piece);
  assert.deepEqual([listed.state, listed.title, listed.brief], ["listed", typed.trim(), typed.trim()]);
  const renamed = cardSeen(listed, { ...piece, revision: "2", title: `${typed}又一行\n` });
  assert.equal(renamed.title, `${typed}又一行`.trim());
});

for (const change of ["exclude", "remove-source", "summary-only"] as const) {
  test(`SYS-01 waiting for one draft rechecks the next piece after ${change}`, async t => {
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const sent: string[] = [];
    const f = await fixture(t, { writer: async input => {
      sent.push(input.title);
      if (sent.length === 1) { started.resolve(); await release.promise; }
      return { title: input.title, brief: "整理" };
    } });
    f.goals.clear();
    f.pages.set("p2", { id: "p2", title: "第二份", body: "第二份私有正文", version: 1 });
    await f.indexAll();
    const pass = f.organizer.kick("a");
    try {
      await started.promise;
      const waiting = f.cards.list("a").find(row => row.title !== sent[0])!;
      if (change === "exclude") f.manage.exclude(owner, { subject: waiting.subject, excluded: true });
      else {
        if (change === "remove-source") f.pages.delete(waiting.subject.id);
        else f.pages.get(waiting.subject.id)!.refuse = true;
        await f.search.rebuild(f.access(owner), { scope: "project" });
      }
      release.resolve();
      await pass;
      assert.equal(sent.length, 1, "the queued piece never reaches the model");
      assert.equal(f.organizer.quota("a").used_pieces, 1);
    } finally { release.resolve(); await pass; await f.organizer.close(); }
  });
}

test("SYS-02 deletion rejects a draft even when the writer ignores cancellation, and no later kick recreates records", async t => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let sent = 0;
  const f = await fixture(t, { writer: async input => {
    sent++; started.resolve(); await release.promise;
    return { title: input.title, brief: "迟到结果" };
  } });
  await f.indexAll();
  const pass = f.organizer.kick("a");
  try {
    await started.promise;
    void f.organizer.kick("a");
    f.organizer.removeProject("a");
    f.cards.removeProject("a");
    release.resolve(); await pass;
    await f.organizer.kick("a");
    await f.organizer.reconcile("a");
    assert.equal(f.organizer.queue("a", undefined, true), 0);
    assert.equal(sent, 1);
    assert.deepEqual(f.cards.list("a"), []);
    assert.equal(f.organizer.quota("a").used_pieces, 0);
  } finally { release.resolve(); await pass; await f.organizer.close(); }
});

test("PMAT-08 a piece kept back from agents is neither found nor read, and the refusal says why", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
  for (const query of ["试用说明", "内测通行证"]) {
    assert.ok(!(await f.knowledge.search(f.access(agent()), { query })).cards.some(item => item.subject.id === "p1"), `not found by ${query}`);
  }
  for (const call of [() => f.knowledge.read(f.access(agent()), { subject: { kind: "page", id: "p1" } }),
    () => f.knowledge.outline(f.access(agent()), { subject: { kind: "page", id: "p1" } })]) {
    await assert.rejects(call, (error: unknown) => error instanceof ActionError && error.code === "knowledge.excluded" && error.text_key === "workbench.knowledge.error.excluded");
  }
  const grep = await f.knowledge.grep(f.access(agent()), { pattern: "试用", subjects: [{ kind: "page", id: "p1" }] });
  assert.deepEqual(grep.unread.map(item => item.subject.id), ["p1"]);
  f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: false });
  assert.equal((await f.knowledge.read(f.access(agent()), { subject: { kind: "page", id: "p1" } })).text, "试用手册");
});

test("PMAT-16 when the day's allowance is used up organizing stops for the person, and goes on only after they confirm", async t => {
  const f = await fixture(t, { quota: { pieces: 2, chars: 100_000 } });
  await f.indexAll();
  await f.organizer.kick("a");
  assert.equal(f.written.length, 2, "two pieces, then the model is not called again today");
  assert.equal(f.cards.list("a").filter(item => item.state === "over_quota").length, 1);
  const listed = f.manage.list(owner, {});
  assert.deepEqual([listed.quota.used_pieces, listed.quota.limit_pieces, listed.quota.reached], [2, 2, true]);
  await f.organizer.kick("a");
  assert.equal(f.written.length, 2, "kicking again does not go past the allowance");
  const confirmed = f.manage.organize(owner, { confirm_over_quota: true });
  assert.deepEqual([confirmed.queued, confirmed.quota.limit_pieces], [1, 4]);
  await f.organizer.kick("a");
  assert.equal(f.written.length, 3);
  assert.ok(f.cards.list("a").every(item => item.state === "ready" || item.state === "listed"));
});

test("PMAT-16 a failed organizing is recorded on the card and tried again only when asked", async t => {
  let fail = true;
  const f = await fixture(t, { writer: async input => {
    if (fail) throw new ActionError("actions.timeout", "Draft timed out", { text_key: "common.error.timeout" });
    return { title: input.title, brief: "简介", keywords: [], sections: [] };
  } });
  await f.indexAll();
  await f.organizer.kick("a");
  const failed = card(f, "p1");
  assert.equal(failed.state, "failed");
  assert.deepEqual(JSON.parse(failed.error!), { code: "actions.timeout", text_key: "common.error.timeout" });
  for (const locale of ["en", "ja"]) {
    const pack = shippedPagePack("workbench", locale);
    const listed = withPagePacks(locale, [pack], () => f.manage.list(owner, {}));
    assert.equal(listed.cards.find(row => row.subject.id === "p1")!.error, pack.messages["common.error.timeout"]);
  }
  fail = false;
  await f.organizer.kick("a");
  assert.equal(card(f, "p1").state, "failed", "not retried on its own");
  assert.equal(f.manage.organize(owner, {}).queued, 3);
  await f.organizer.kick("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").brief], ["ready", "简介"]);
});

test("decision 70: a card the model wrote out of shape, cut off or in prose is kept whole as its brief; nothing is dug out of the text (decision Q7)", async t => {
  let reply = "";
  const asked: unknown[] = [];
  // Prologue keeps an answer cut off by its output tokens (`kept: "truncated"`, no `structured`): the text is all there is.
  const generate = async (_prompt: string, request?: { timeoutMs?: unknown; maxOutputTokens?: unknown }) => {
    asked.push([request?.timeoutMs, request?.maxOutputTokens]);
    return { value: reply, kept: "truncated" as const, run_ref: { kind: "run", id: "fixture", revision: 1 } as never, state: "completed" as const,
      configuredModel: "fixture", reportedModels: [], usage: [], validateResult() {} };
  };
  // A fresh Home, so the instruction is the registered default (no person's edits to read).
  const f = await fixture(t, { writer: input => knowledgeModelWriter(f.home, "a", generate as never)!(input) });
  await f.indexAll();
  reply = '{"title":"试用说明整理","brief":"十月内部试用的手册，每人一个账';
  await f.organizer.kick("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").title, card(f, "p1").brief], ["ready", "试用说明", reply],
    "a cut-off card is not closed up from its text: the answer is the brief, whole, under the title the card has");
  assert.equal(card(f, "p1").unstructured_reply, true);
  assert.deepEqual(asked[0], [undefined, "model-window"], "no clock of organizing's own and no output number of ours (D-30)");
  reply = "这份手册讲十月内部试用怎么开始。";
  assert.equal(f.manage.organize(owner, { subjects: [{ kind: "page", id: "p1" }] }).queued, 1);
  await f.organizer.kick("a");
  assert.deepEqual([card(f, "p1").state, card(f, "p1").title, card(f, "p1").brief], ["ready", "试用说明", "这份手册讲十月内部试用怎么开始。"],
    "an answer in prose is the card's brief, under the title it had, for the person to read and edit");
});

test("PMAT-07 a card the person edited stays when its piece leaves the catalog, and the store forgets a deleted project", async t => {
  const f = await fixture(t);
  await f.indexAll();
  await f.organizer.kick("a");
  f.manage.edit(owner, { subject: { kind: "goal", id: "g2" }, brief: "人写的简介" });
  f.goals.delete("g1"); f.goals.delete("g2");
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await f.organizer.reconcile("a");
  assert.equal(f.cards.get("a", { kind: "goal", id: "g1" }), null, "an untouched card goes with its piece");
  assert.equal(card(f, "g2").state, "missing", "an edited one waits for its piece");
  assert.ok(!(await f.knowledge.search(f.access(agent()), { query: "人写的简介" })).cards.length, "a missing piece is not found");
  assert.equal(f.cards.list("a").length, 3, "the edited card, the listed one and the page's");
  forgetHomeProject(f.home, KNOWLEDGE_HOME_TABLES, "a");
  assert.deepEqual(f.cards.list("a"), []);
});

// BL-knowledge-restore-partial-catalog (73-3): a Home restore leaves the search index empty, and its sources come back one pass at a
// time. A source not completely listed yet says nothing about what left it: every card it lists keeps its row, organized text, the
// person's edits and exclusion, and costs no organizing again. Once its listing is complete, a piece its owner really removed still goes.
test("BL-knowledge-restore-partial-catalog cards survive an emptied and partly listed catalog; a complete one still clears what was removed", async t => {
  const f = await fixture(t);
  const organizer = new KnowledgeOrganizer({ store: f.cards, catalog: async project => {
    const snapshot = await f.search.indexedCatalog(f.access(owner));
    return { pieces: knowledgeCatalog(snapshot, project), unsettled: new Set(snapshot.unsettled()) };
  }, writer: () => async input => { f.written.push(input); return { title: `${input.title}（整理）`, brief: `讲的是${input.title}。`, keywords: ["整理"] }; },
    clock: () => new Date("2026-10-19T08:00:00Z") });
  t.after(() => organizer.close());
  const manage = new KnowledgeCards(f.cards, organizer);
  await f.indexAll();
  await organizer.kick("a");
  manage.edit(owner, { subject: { kind: "page", id: "p1" }, brief: "本人写的简介" });
  manage.exclude(owner, { subject: { kind: "goal", id: "g2" }, excluded: true });
  const rows = () => cardRows(f.home);
  const before = { cards: f.cards.list("a"), rows: rows(), quota: organizer.quota("a"), written: f.written.length };
  assert.deepEqual(before.cards.map(item => [item.subject.id, item.state]).sort(), [["g1", "ready"], ["g2", "ready"], ["g3", "listed"], ["p1", "ready"]]);
  assert.equal(before.written, 3);
  const locked = f.goals.get("g3")!;
  assert.equal(card(f, "g3").content_policy, "summary");
  assert.ok(!f.written.some(input => input.title === locked.title), "a refused body never reaches the writer");

  // Restore: the index holds nothing, though every owner still lists its pieces.
  for (const source of f.index.sources().filter(record => record.project_id === "a")) f.index.removeSource(source.source_key);
  await organizer.reconcile("a");
  assert.deepEqual(f.cards.list("a"), before.cards, "an empty catalog removes no card and marks none missing");

  // Partly listed: pages finishes its pass, goals fails its first one.
  const listGoals = f.goals.values.bind(f.goals);
  f.goals.values = () => { throw new Error("goals still opening"); };
  await f.search.query(f.access(owner), { query: "试用", scope: "project" });
  const states = new Map(f.index.sources().filter(record => record.project_id === "a").map(record => [record.provider_id, record.state]));
  assert.deepEqual([states.get("pages"), states.get("goals")], ["ready", "failed"]);
  await organizer.kick("a");
  assert.deepEqual(f.cards.list("a"), before.cards, "a partly listed catalog keeps every card as it was");
  assert.deepEqual([rows(), organizer.quota("a"), f.written.length], [before.rows, before.quota, before.written], "same rows, nothing organized again");

  // Complete again: the same cards, nothing organized again.
  f.goals.values = listGoals;
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await organizer.kick("a");
  assert.deepEqual([f.cards.list("a"), rows(), organizer.quota("a"), f.written.length], [before.cards, before.rows, before.quota, before.written]);

  // A complete catalog still clears what the owner removed: the untouched card goes, the edited and excluded ones wait as missing.
  f.goals.delete("g1"); f.goals.delete("g2"); f.pages.delete("p1");
  await f.search.rebuild(f.access(owner), { scope: "project" });
  await organizer.reconcile("a");
  assert.equal(f.cards.get("a", { kind: "goal", id: "g1" }), null, "a piece its owner removed goes once its source is listed completely");
  assert.deepEqual([card(f, "g2").state, card(f, "g2").excluded, card(f, "p1").state, card(f, "p1").brief], ["missing", true, "missing", "本人写的简介"]);

  // A complete listing still retries a previously locked body, even without a new revision.
  locked.refuse = false;
  // Search retries a body it could not read once its backoff has passed; a listing before then leaves it as it was.
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + 11_000);
  await f.indexAll();
  await organizer.kick("a");
  assert.equal(card(f, "g3").state, "ready");
  assert.deepEqual(f.written.slice(before.written).map(input => [input.title, input.text]), [[locked.title, locked.body]]);
});

test("PMAT-01 managing cards is the person's own: user-only actions under knowledge:manage", () => {
  const definitions = Object.values(knowledgeManageActions);
  assert.deepEqual(inspectActionDeclarations(definitions, undefined), []);
  for (const item of definitions) {
    assert.deepEqual(item.action.audiences, ["user"]);
    assert.deepEqual(item.action.permissions, ["knowledge:manage"]);
  }
  assert.deepEqual(definitions.map(item => item.operation), ["query", "command", "command", "command", "query"]);
});


test("A4-K absent adopted sources retain unedited and edited cards until the current owner explicitly says deleted", async t => {
  let state: "active" | "archived" | "unknown" | "deleted" = "active";
  const f = await fixture(t, { contentTokens: true, sourceState: async () => state });
  f.goals.clear(); f.pages.set("p2", { id: "p2", title: "第二份", body: "第二份原文", version: 1 });
  await f.indexAll(); await f.organizer.kick("a");
  f.manage.edit(owner, { subject: { kind: "page", id: "p2" }, title: "本人编辑" });
  const before = [card(f, "p1"), card(f, "p2")], calls = f.written.length;
  f.pages.clear(); state = "archived";
  await f.search.rebuild(f.access(owner), { scope: "project" }); await f.organizer.reconcile("a");
  for (const [index, id] of ["p1", "p2"].entries()) assert.deepEqual({ ...card(f, id), state: before[index]!.state }, before[index]);
  assert.deepEqual(f.cards.list("a").map(card => card.state), ["missing", "missing"]);
  state = "unknown"; await f.organizer.kick("a");
  assert.equal(f.cards.list("a").length, 2); assert.equal(f.written.length, calls);
  state = "deleted"; await f.organizer.reconcile("a");
  assert.deepEqual(f.cards.list("a"), [], "current owner deletion clears both cards, including a person's edits");
});

test("A4-K opaque organized material is preserved failed until the person's existing named organize request", async t => {
  const f = await fixture(t); f.goals.clear(); await f.indexAll(); await f.organizer.kick("a");
  const original = card(f, "p1"), sent: KnowledgeDraftInput[] = [];
  const adopted = new KnowledgeOrganizer({ store: f.cards,
    catalog: async project => settled(knowledgeCatalog(f.index, project).map(piece => ({ ...piece, revision: `content-v1:${piece.revision}` }))),
    sourceState: async () => "active", writer: () => async input => { sent.push(input); return { title: input.title, brief: "本人重新整理" }; } });
  t.after(() => adopted.close());
  await adopted.kick("a");
  const failed = card(f, "p1");
  assert.deepEqual({ ...failed, state: original.state, error: original.error }, original);
  assert.equal(failed.state, "failed");
  assert.deepEqual(JSON.parse(failed.error!), { code: "knowledge.revision_changed", text_key: "workbench.knowledge.error.revision-unknown" });
  assert.equal(sent.length, 0);
  const manage = new KnowledgeCards(f.cards, adopted);
  assert.equal(manage.organize(owner, { subjects: [failed.subject] }).queued, 1);
  await adopted.kick("a");
  assert.equal(sent.length, 1); assert.equal(card(f, "p1").state, "ready");
  assert.equal(card(f, "p1").organized_revision, "content-v1:1");
});

test("A4-K a current source becoming archived while a model writes cannot commit its late card draft", async t => {
  let state: "active" | "archived" = "active";
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await fixture(t, { contentTokens: true, sourceState: async () => state, writer: async () => {
    started.resolve(); await release.promise; return { title: "晚到模型标题", brief: "不该提交" };
  } });
  f.goals.clear(); await f.indexAll(); const pass = f.organizer.kick("a"); await started.promise;
  state = "archived"; f.pages.clear(); await f.search.rebuild(f.access(owner), { scope: "project" });
  await f.organizer.reconcile("a"); release.resolve(); await pass;
  assert.equal(card(f, "p1").state, "missing"); assert.equal(card(f, "p1").organized_revision, null);
  assert.notEqual(card(f, "p1").title, "晚到模型标题");
});

for (const outcome of ["draft", "failure"] as const) {
  test(`D0244-01 organizer refuses a ${outcome} after its original source authority is withdrawn`, async t => {
    const f = await fixture(t); await f.indexAll();
    let current = true;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const organizer = new KnowledgeOrganizer({ store: f.cards,
      catalog: async project => settled(knowledgeCatalog(f.index, project).filter(piece => piece.subject.kind === "page").map(piece => ({ ...piece,
        assertCurrent: () => { if (!current) throw new ActionError("actions.forbidden", "source withdrawn", { text_key: "" }); } }))),
      writer: () => async () => { entered.resolve(); await release.promise; if (outcome === "failure") throw new Error("late model error"); return { title: "late draft", brief: "late body" }; },
    });
    t.after(async () => { release.resolve(); await organizer.close(); });
    const work = organizer.kick("a"); await entered.promise;
    const before = f.cards.list("a"); current = false; release.resolve(); await work;
    assert.deepEqual(f.cards.list("a"), before, "neither a late card nor a business failure is saved after source withdrawal");
  });
}

test("bringing a project's sources current looks nothing up: one reading of the directory, where a search takes two", async t => {
  const f = await fixture(t), access = f.access(owner), looked = t.mock.method(f.index, "search");
  let read = 0;
  const client = Object.assign(Object.create(access.client) as typeof access.client, { discover: (caller: ActionCallContext) => { read++; return access.client.discover(caller); } });
  const current = await f.search.refresh({ ...access, client }, { scope: "project" });
  assert.deepEqual([read, looked.mock.callCount()], [1, 0]);
  assert.deepEqual(current.sources.map(source => source.state), ["ready", "ready"]);
  assert.ok(f.index.catalog("a").entries.length > 1, "what they hold is in the index");
  read = 0;
  await f.search.query({ ...access, client }, { query: "试用", scope: "project", limit: 1 });
  assert.equal(read, 2);
});

test("one pass over the catalog checks its sources' authority once however many pieces there are, and writes no card once it is withdrawn", async t => {
  const f = await fixture(t); await f.indexAll();
  let current = true, checks = 0;
  const assertCurrent = () => { checks++; if (!current) throw new ActionError("actions.forbidden", "source withdrawn", { text_key: "" }); };
  const organizer = new KnowledgeOrganizer({ store: f.cards, writer: () => null,
    catalog: async project => settled(knowledgeCatalog(f.index, project).map(piece => ({ ...piece, assertCurrent }))) });
  t.after(() => organizer.close());
  current = false;
  await assert.rejects(organizer.reconcile("a"), { code: "actions.forbidden" });
  assert.deepEqual(f.cards.list("a"), []);
  current = true; checks = 0;
  await organizer.reconcile("a");
  assert.ok(f.cards.list("a").length > 1);
  assert.equal(checks, 1);
});

test("D0244-06 source withdrawal during model preparation is checked again at actual dispatch", async t => {
  const f = await fixture(t); await f.indexAll();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let current = true, sent = 0;
  const organizer = new KnowledgeOrganizer({ store: f.cards,
    catalog: async project => settled(knowledgeCatalog(f.index, project).filter(piece => piece.subject.kind === "page").map(piece => ({ ...piece,
      assertCurrent: () => { if (!current) throw new ActionError("actions.forbidden", "withdrawn before dispatch", { text_key: "" }); } }))),
    writer: () => async (_input, _signal, beforeDispatch) => { entered.resolve(); await release.promise; beforeDispatch?.(); sent++; return { title: "late", brief: "late" }; },
  });
  t.after(async () => { release.resolve(); await organizer.close(); });
  const work = organizer.kick("a"); await entered.promise; const before = f.cards.list("a"); current = false; release.resolve(); await work;
  assert.equal(sent, 0); assert.deepEqual(f.cards.list("a"), before);
});

test("D0030 catalog pages return metadata and load only the chosen original text; D0234 cards select and page at their owner", async t => {
  const f = await fixture(t); await f.indexAll(); await f.organizer.reconcile("a");
  const first = f.index.catalog("a").entries[0]!;
  const large = Array.from({ length: 405 }, (_, index) => ({ ...f.index.document(first.source_key, first.kind, first.object_id)!, object_id: `many-${String(index).padStart(4, "0")}`, content: "Text held for lazy reading", revision: "1" }));
  f.index.upsert(large);
  let cursor: string | undefined, count = 0;
  do { const page = f.index.catalog("a", cursor); assert.ok(page.entries.length <= 200); assert.ok(page.entries.every(entry => !("content" in entry))); count += page.entries.length; cursor = page.next_cursor ?? undefined; } while (cursor !== undefined);
  assert.ok(count >= 405);
  const original = f.index.document.bind(f.index); let reads = 0;
  t.mock.method(f.index, "document", (...args: Parameters<typeof original>) => { reads++; return original(...args); });
  const pieces = knowledgeCatalog(f.index, "a"); assert.equal(reads, 0);
  assert.equal(pieces.find(piece => piece.subject.id === "many-0404")!.content, "Text held for lazy reading"); assert.equal(reads, 1);
  const selected = f.manage.list(owner, { subject: { kind: "page", id: "p1" }, limit: 1 });
  assert.equal(selected.total, 1); assert.equal(selected.cards[0]!.subject.id, "p1");
  const record = selected.cards[0]!;
  for (let i = 0; i < 405; i++) f.cards.put({ ...record, subject: { kind: "page", id: `card-${i}` }, state: i % 2 ? "pending" : "ready" });
  const page = f.manage.list(owner, { states: ["ready"], limit: 200 });
  const rest = f.manage.list(owner, { states: ["ready"], limit: 200, offset: 200 });
  assert.equal(page.cards.length, 200); assert.ok(rest.cards.length > 0); assert.equal(page.cards.length + rest.cards.length, page.total);
  assert.ok([...page.cards, ...rest.cards].every(card => card.state === "ready"));
  // SLIM-20-L1: pass a named set beyond both the former 500-card window and SQLite's OR-expression depth.
  const subjects = Array.from({ length: 1005 }, (_, i) => ({ kind: "page", id: `card-${i}` }));
  for (const subject of subjects.slice(405)) f.cards.put({ ...record, subject });
  const allNamed = f.manage.list(owner, { subjects, limit: subjects.length });
  assert.deepEqual(allNamed.cards.map(card => card.subject), subjects);
  assert.equal(allNamed.total, subjects.length);
});

test("D0019 a rare term at the end of a long repeated query is retained; D0032 filtered FTS candidates do not hide a later exact card", async t => {
  const f = await fixture(t); await f.indexAll(); await f.organizer.reconcile("a");
  const metadata = f.index.catalog("a").entries[0]!;
  const document = f.index.document(metadata.source_key, metadata.kind, metadata.object_id)!;
  f.index.upsert([{ ...document, object_id: "rare-tail", title: "special", content: "预算审计", revision: "1" }]);
  const common = Array.from({ length: 64 }, (_, index) => String.fromCharCode(0x4e00 + index)).join("");
  assert.ok(f.index.related("a", common.repeat(50) + "预算审计", 20).some(row => row.object_id === "rare-tail"));
  const base = card(f, "p1");
  for (let i = 0; i < 405; i++) f.cards.put({ ...base, subject: { kind: "page", id: `false-positive-${i}` }, title: "candidate", brief: "预算 算审 审计 ".repeat(30), keywords: [], outline: [] });
  f.cards.put({ ...base, subject: { kind: "page", id: "true-later" }, title: "candidate", brief: "预算审计", keywords: [], outline: [] });
  const matches = f.cards.search("a", "预算审计", 1);
  assert.equal(matches.length, 1); assert.equal(matches[0]!.subject.id, "true-later");
});

test("organizing continues after a busy day when the project has no configured quota", async t => {
  const f = await fixture(t);
  await f.indexAll();
  const before = f.organizer.quota("a");
  f.cards.addUsage("a", before.day, { pieces: 5_000, chars: 9_000_000 });
  await f.organizer.kick("a");
  const after = f.organizer.quota("a");
  assert.equal(after.reached, false);
  assert.equal(after.limit_pieces, null);
  assert.equal(after.limit_chars, null);
  assert.ok(f.written.length > 0);
  assert.equal(after.used_pieces, 5_000 + f.written.length);
  assert.equal(card(f, "p1").state, "ready");
});

test("PMAT-43 excluding a short piece while the model prepares prevents dispatch", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let sent = 0;
  const f = await fixture(t, { writer: async (input, _signal, beforeDispatch) => {
    entered.resolve(); await release.promise;
    beforeDispatch?.(); sent++;
    return { title: input.title, brief: "too late" };
  } });
  f.goals.clear(); await f.indexAll();
  const work = f.organizer.kick("a");
  try {
    await entered.promise;
    f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
  } finally { release.resolve(); await work; }
  assert.deepEqual([sent, card(f, "p1").excluded, card(f, "p1").brief], [0, true, ""]);
});

test("PMAT-43 excluding a piece during its availability check skips the writer and quota", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await fixture(t, { sourceState: async () => {
    entered.resolve(); await release.promise; return "active";
  } });
  f.goals.clear(); await f.indexAll();
  const work = f.organizer.kick("a");
  try {
    await entered.promise;
    f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
  } finally { release.resolve(); await work; }
  assert.deepEqual([f.written.length, f.organizer.quota("a").used_pieces], [0, 0]);
});

test("PMAT-16 an empty selection does not retry every failed item", async t => {
  const f = await fixture(t, { writer: async () => { throw new Error("failed"); } });
  f.goals.clear(); await f.indexAll(); await f.organizer.kick("a");
  assert.equal(card(f, "p1").state, "failed");
  assert.equal(f.manage.organize(owner, { subjects: [] }).queued, 0);
  await f.organizer.idle("a");
  assert.equal(f.organizer.quota("a").used_pieces, 1);
  assert.equal(f.manage.organize(owner, {}).queued, 1);
  await f.organizer.idle("a");
});

test("PMAT-07 stale adoption cannot return someone's newer title to automatic editing", async t => {
  const f = await fixture(t);
  f.goals.clear(); await f.indexAll(); await f.organizer.kick("a");
  const subject = card(f, "p1").subject;
  f.manage.edit(owner, { subject, title: "Original edit" });
  f.manage.organize(owner, { subjects: [subject] }); await f.organizer.idle("a");
  assert.ok(card(f, "p1").suggestion?.title);
  const selected = knowledgeAdoption(card(f, "p1"), "title");
  f.manage.edit(owner, { subject, title: "New edit" });
  assert.throws(() => f.manage.edit(owner, { subject, adopt: [selected] }), (error: unknown) =>
    error instanceof ActionError && error.code === "knowledge.revision_changed");
  f.manage.organize(owner, { subjects: [subject] }); await f.organizer.idle("a");
  assert.equal(card(f, "p1").title, "New edit");
  assert.deepEqual(card(f, "p1").edited, ["title"]);
});

test("PMAT-07 adopting a group checks each value and suggestion shown, even at the same material revision", async t => {
  const draft = { title: "Suggestion A", brief: "Proposed brief", keywords: ["one,two"] };
  const f = await fixture(t, { writer: async () => draft });
  f.goals.clear(); await f.indexAll(); await f.organizer.kick("a");
  const subject = card(f, "p1").subject;
  const organize = async () => {
    f.manage.organize(owner, { subjects: [subject] });
    await f.organizer.idle("a");
    return card(f, "p1");
  };
  f.manage.edit(owner, { subject, title: "Own  title", brief: "Own brief", keywords: ["tag"] });
  const shown = await organize();
  const pick = (field: "title" | "keywords") => knowledgeAdoption(shown, field);
  const group = [pick("title"), pick("keywords")];
  const changed = { code: "knowledge.revision_changed", text_key: "workbench.knowledge.error.suggestion-changed" };
  // A single keyword containing a comma and two separate keywords are different choices.
  draft.keywords = ["one", "two"];
  const second = await organize();
  assert.equal(second.revision, shown.revision);
  assert.throws(() => f.manage.edit(owner, { subject, adopt: group }), changed);
  assert.deepEqual(card(f, "p1"), second, "the first field also stayed with its writer");
  // The suggestion is the same but another editor changed the original.
  f.manage.edit(owner, { subject, title: "Own title" });
  const newer = await organize();
  assert.equal(newer.suggestion?.title, shown.suggestion?.title);
  assert.throws(() => f.manage.edit(owner, { subject, adopt: [pick("title")] }), changed);
  assert.deepEqual(card(f, "p1"), newer);
  // Changing only an unrelated field does not prevent explicitly accepting these two.
  f.manage.edit(owner, { subject, brief: "A newer  brief" });
  const both = f.manage.edit(owner, { subject, adopt: [knowledgeAdoption(newer, "title"), knowledgeAdoption(newer, "keywords")] });
  assert.deepEqual([both.title, both.keywords, both.brief, both.edited], ["Suggestion A", ["one", "two"], "A newer  brief", ["brief"]]);
  draft.title = "Suggestion B";
  const updated = await organize();
  assert.deepEqual([updated.title, updated.brief, updated.edited], ["Suggestion B", "A newer  brief", ["brief"]]);
});

test("decision 70 a plain reply preserves paragraphs and spacing for review", async t => {
  const reply = "Heading\n\nTwo  spaces\n\tIndented";
  const f = await fixture(t, { writer: async () => ({ title: "", brief: reply, unstructured_reply: true }) });
  f.goals.clear(); await f.indexAll(); await f.organizer.kick("a");
  assert.equal(card(f, "p1").brief, reply);
});

test("PMAT-43 final dispatch of short text rechecks exclusion without adding any read tool", async t => {
  let writer: KnowledgeWriter;
  const f = await fixture(t, { writer: (...args) => writer(...args) });
  f.goals.clear(); await f.indexAll();
  let prepared = 0, dispatched = 0, tools = 0;
  const generate = async (_prompt: string, request: { beforeDispatch(): Promise<void>; assertDispatchCurrent?(): void; readText?: unknown }) => {
    await request.beforeDispatch(); prepared++;
    if (request.readText) tools++;
    f.manage.exclude(owner, { subject: { kind: "page", id: "p1" }, excluded: true });
    request.assertDispatchCurrent?.(); dispatched++;
    return { value: "late" };
  };
  writer = knowledgeModelWriter(f.home, "a", generate as never)!;
  await f.organizer.kick("a");
  assert.deepEqual({ prepared, dispatched, tools }, { prepared: 1, dispatched: 0, tools: 0 });
});

test("an inactive owner cannot mark a replacement from another source missing", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await fixture(t, { sourceState: async () => {
    entered.resolve(); await release.promise; return "archived";
  } });
  f.goals.clear(); await f.indexAll();
  const work = f.organizer.kick("a");
  try {
    await entered.promise;
    f.cards.put({ ...card(f, "p1"), source_key: "replacement" });
  } finally { release.resolve(); await work; }
  assert.deepEqual([card(f, "p1").state, f.written.length], ["pending", 0]);
});
