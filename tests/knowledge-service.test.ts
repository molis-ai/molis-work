import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";

import { ActionError, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeActions, knowledgeCatalogText, knowledgeStandingAction, type KnowledgeListEntry, type KnowledgeListRequest, type KnowledgeListResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { knowledgeCatalogMaterial } from "@molis-ai/molis-work-plugin-coding";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { KnowledgeOrganizer, KnowledgeService, PLAIN_SECTION_CHARS, RoundBudget, grepLines, locateSections, outlineOf, openKnowledgeCards, KNOWLEDGE_HOME_TABLES } from "@molis-ai/molis-work-service-knowledge";
import { searchSourceKey } from "@molis-ai/molis-work-contracts/services/search";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { person, referenceOwners } from "./fixtures/reference-owners.js";
import { slowDocuments } from "./fixtures/slow-documents.js";

// The card tables in home.db as the Host's list registers them (apps/local-host/src/home-stores.ts); this test opens no Host.
registerHomeTables(KNOWLEDGE_HOME_TABLES);

// specs/project-knowledge K0: one set of actions every agent in a project reads knowledge through.

const reader = (permissions = ["goals:read", "pages:read", "search:read"]): ActionCallContext => ({ ...person("a", permissions), audience: "agent", actor_id: "agent:assistant" });
async function fixture(t: import("node:test").TestContext) {
  const f = await referenceOwners(t);
  const cards = openKnowledgeCards({ homeDirectory: f.home });
  t.after(() => cards.close());
  const knowledge = new KnowledgeService({ search: (access, input) => f.search.query(access, input), cards });
  return { ...f, knowledge, cards };
}
const HANDBOOK = ["试用手册的开头说明。", "", "# 准备", "安装 Molis Work。", "", "## 账号", "每人一个账号，编号 MW-0042。", "", "```", "# 这不是标题", "```", "", "# 反馈", "把试用反馈写进 Goal。"].join("\n");

test("PMAT-01 PMAT-38 the seven knowledge actions are reads every audience reaches through the directory", () => {
  const definitions = Object.values(knowledgeActions);
  assert.deepEqual(definitions.map(item => item.capability_id), ["knowledge.list", "knowledge.search", "knowledge.outline", "knowledge.read", "knowledge.grep", "knowledge.glob", "knowledge.locate"]);
  assert.deepEqual(inspectActionDeclarations(definitions, undefined), []);
  for (const item of definitions) {
    assert.equal(item.action.kind, "query");
    assert.equal(item.action.effect, "read");
    assert.equal(item.action.scope, "project");
    assert.deepEqual(item.action.audiences, ["user", "agent", "workflow", "mcp", "plugin"]);
    if (item === knowledgeActions.locate) {
      assert.deepEqual(item.action.permissions, ["knowledge:read", "model:invoke"]);
      assert.deepEqual(item.action.execution, { cost: "metered" });
    } else assert.deepEqual(item.action.permissions, ["knowledge:read"]);
  }
  assert.equal(knowledgeActions.locate.operation, "query", "it stays a read; model:invoke keeps it out of external waits");
});

test("whether pieces still stand is asked by the platform alone, never offered to a model, a workflow or an MCP client", () => {
  assert.deepEqual(inspectActionDeclarations([knowledgeStandingAction], undefined), []);
  const { kind, effect, audiences, permissions } = knowledgeStandingAction.action;
  assert.deepEqual({ kind, effect, audiences, permissions }, { kind: "query", effect: "read", audiences: ["user", "plugin"], permissions: ["knowledge:read"] });
});

test("asked about together, pieces share one look at the directory and only their heading is read; each says for itself why it no longer stands", async t => {
  const f = await fixture(t);
  f.pages.set("long", { id: "long", title: "长文", body: "正文。".repeat(30_000), version: 1 });
  for (const id of ["archived", "unsure", "kept"]) f.pages.set(id, { id, title: id, body: "正文", version: 1 });
  const subject = (kind: string, id: string) => ({ kind, id }), read: string[] = [];
  let discoveries = 0;
  const client: ActionClient = { ...f.actions, discover: (caller: ActionCallContext) => { discoveries += 1; return f.actions.discover(caller); },
    invoke: async (caller: ActionCallContext, reference: ActionReference, input: unknown) => {
      const answer = await f.actions.invoke(caller, reference, input) as { content: string };
      read.push(answer.content); return answer;
    } } as unknown as ActionClient;
  f.cards.put({ project_id: "a", subject: subject("page", "kept"), source_key: "pages", provider_id: "pages", plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages", content_policy: "context", revision: "1",
    organized_revision: null, state: "listed", title: "kept", brief: "", keywords: [], outline: [], edited: [], suggestion: null, excluded: true, error: null, updated_at: null, organized_at: null, open: null });
  const asked: string[] = [];
  const knowledge = new KnowledgeService({ search: (access, input) => f.search.query(access, input), cards: f.cards,
    sourceState: async (_access, { id }) => { asked.push(id); return id === "archived" ? "archived" : id === "unsure" ? "unknown" : "active"; } });
  const subjects = [subject("page", "long"), subject("goal", "g1"), subject("goal", "g3"), subject("page", "gone"), subject("page", "archived"), subject("page", "unsure"), subject("page", "kept")];
  const { standing, waiting } = await knowledge.standing({ ...f.access(reader()), client }, subjects);
  assert.deepEqual(waiting, []);
  assert.deepEqual(standing.map(one => one.subject), subjects);
  assert.deepEqual(standing.map(({ refused }) => refused && [refused.code, refused.state]), [null, null, ["goals.locked", null], ["knowledge.unknown", null],
    ["knowledge.unreadable", "archived"], ["knowledge.unreadable", "unknown"], ["knowledge.excluded", null]]);
  assert.equal(discoveries, 1);
  assert.deepEqual(read.map(content => content.length).sort(), [1, 6].sort(), "one character of a text its owner gives in pages, and what an owner without pages gives");
  assert.deepEqual(asked.filter(id => id === "long"), ["long", "long"], "its owner says it is active before and after the read");
  const { standing: [unread] } = await knowledge.standing({ ...f.access(reader([])), client }, [subject("page", "long")]);
  assert.ok(unread!.refused, "it does not stand for who may not read it");
});

test("one piece whose owner never answers takes none of its kind with it: it is let go of, asked about alone, and goes alone", async () => {
  for (const during of ["any", undefined] as const) {
    const docs = slowDocuments(); docs.takes.set("HUNG", null); docs.archived.add("OLD");
    const began = Date.now();
    assert.deepEqual(await docs.gone(["A", "HUNG", "B", "OLD"], 1_500, during), ["HUNG", "OLD"]);
    assert.ok(Date.now() - began < 4_000);
    assert.deepEqual(docs.calls.slice(0, 2), [["A", "HUNG", "B", "OLD"], ["HUNG"]]);
    assert.deepEqual(docs.stopped.slice(0, 1), ["HUNG"], "what was asked of its owner for the others' answer is stopped");
    assert.equal(docs.asked.filter(id => id === "A").length, 2, "the others are not asked again");
  }
});

test("more pieces than one answer has time for are answered for in a few, never each in a call of its own", async () => {
  const docs = slowDocuments(), ids = Array.from({ length: 100 }, (_, n) => `D${n}`);
  for (const id of ids) docs.takes.set(id, 30);
  docs.archived.add("D99");
  assert.deepEqual(await docs.gone(ids, 30_000, "any"), ["D99"]);
  assert.ok(docs.calls.length > 1 && docs.calls.length < 15, String(docs.calls.length));
});

test("an owner that gives up by itself says nothing of its piece, and ends nothing for the others", async () => {
  const docs = slowDocuments(), knowledge = new KnowledgeService({ cards: { get: () => null } as never, search: async () => { throw new Error("Not searched"); },
    discoverViews: async () => [], sourceState: async (_access, { id }) => { if (id === "GAVE_UP") throw Object.assign(new Error("aborted"), { name: "AbortError" }); return "archived"; } });
  const { standing } = await knowledge.standing({ client: {} as ActionClient, caller: reader([]) }, [docs.source("GAVE_UP").subject, docs.source("OLD").subject]);
  assert.deepEqual(standing.map(({ refused }) => [refused!.kind, refused!.state]), [["internal", null], ["unavailable", "archived"]]);
  const stop = AbortSignal.abort(new Error("The person stopped it"));
  await assert.rejects(knowledge.standing({ client: {} as ActionClient, caller: { ...reader([]), signal: stop } }, [docs.source("A").subject, docs.source("B").subject]), { message: "The person stopped it" });
});

test("PMAT-09 search answers with cards from the caller's project only, never a quotable passage", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: `${"背景。".repeat(200)}试用手册在这里。${"后文。".repeat(200)}`, version: 2 });
  const found = await f.knowledge.search(f.access(reader()), { query: "试用" });
  const ids = found.cards.map(card => card.subject.id).sort();
  assert.ok(ids.includes("p1") && ids.includes("g1"));
  assert.ok(!ids.includes("gb"), "another project's goal is not a card");
  for (const card of found.cards) assert.ok(card.hint.length <= 160, "a card carries a short hint, not the text");
  const page = found.cards.find(card => card.subject.id === "p1")!;
  assert.deepEqual([page.plugin_title, page.title], ["Pages", "试用说明"]);
});

test("PMAT-06 the outline follows the owner's headings, outside code fences", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: HANDBOOK, version: 4 });
  const outline = await f.knowledge.outline(f.access(reader()), { subject: { kind: "page", id: "p1" } });
  assert.equal(outline.revision, "4");
  assert.deepEqual(outline.sections.map(section => [section.anchor, section.title, section.level, section.summary]),
    [["h0", "试用手册的开头说明。", 0, null], ["h1", "准备", 1, null], ["h2", "账号", 2, null], ["h3", "反馈", 1, null]], "no notes before the piece is organized");
  const total = outline.sections.filter(section => section.parent === null).reduce((sum, section) => sum + section.length, 0);
  assert.equal(total, HANDBOOK.length, "the top-level sections cover the text exactly once");
});

test("PMAT-06 text without headings is cut at paragraph breaks", () => {
  const paragraph = `${"字".repeat(900)}\n\n`;
  const text = paragraph.repeat(5);
  const sections = outlineOf(text);
  assert.ok(sections.length >= 2);
  for (const section of sections.slice(0, -1)) {
    assert.ok(section.length <= PLAIN_SECTION_CHARS);
    assert.ok(text.slice(section.start, section.start + section.length).endsWith("\n\n"), "a cut falls on a paragraph break");
  }
});

test("PMAT-45 headings on CRLF lines keep no carriage return; text with Chinese numbered headings and no Markdown ones is cut at them", () => {
  assert.deepEqual(outlineOf("# 第一节\r\n内容\r\n## 细节\r\n更多").map(section => section.title), ["第一节", "细节"]);
  const rules = ["员工守则", "第一章 总则", "适用于全体员工。", "第一条 目的", "为了规范管理，制定本守则。", "第二章 考勤", "一、上班时间", "九点上班。", "（一）迟到", "迟到要记录。", "二、请假", "提前申请。"].join("\n");
  const sections = outlineOf(rules);
  assert.deepEqual(sections.map(section => [section.title, section.level]),
    [["员工守则", 0], ["第一章 总则", 1], ["第一条 目的", 3], ["第二章 考勤", 1], ["一、上班时间", 2], ["（一）迟到", 3], ["二、请假", 2]]);
  assert.equal(sections.find(section => section.title === "（一）迟到")?.parent, sections.find(section => section.title === "一、上班时间")?.anchor);
  assert.deepEqual(outlineOf("一、只有一处编号\n正文。").map(section => section.anchor), ["p1"], "one numbered line is not a structure");
  assert.deepEqual(outlineOf("# 标题\n一、列表一\n二、列表二").map(section => section.title), ["标题"], "Markdown headings win when the text has them");
});

test("text without Markdown headings is also cut at English and digit-numbered titles, never at lists, contents or figures", () => {
  const titles = (...lines: string[]) => outlineOf(lines.join("\n")).map(section => [section.title, section.level]);
  assert.deepEqual(titles("Services Agreement", "ARTICLE I. Scope", "The parties agree.", "Section 1. Services", "Work is described here.",
    "Article 2: Fees", "Article 2 covers what is paid.", "Section 1 is quoted from the draft"),
    [["Services Agreement", 0], ["ARTICLE I. Scope", 2], ["Section 1. Services", 3], ["Article 2: Fees", 2]]);
  assert.deepEqual(titles("1. Introduction", "2. Results", "3. Limits", "", "1. Introduction", "Why we looked.", "2. Results", "2.1 Sales", "Up a little.",
    "3.5 Million users came", "- one", "2.2 Cost", "Flat.", "Steps:", "1. Open it", "2. Close it", "Then rest.", "3. Limits", "Few."),
    [["1. Introduction", 0], ["1. Introduction", 1], ["2. Results", 1], ["2.1 Sales", 2], ["2.2 Cost", 2], ["3. Limits", 1]]);
  assert.deepEqual(titles("1、背景", "说明一下。", "2、做法", "2.1 范围", "只做一半。", "共 3 处", "3.5 万人用过", "3、结果", "还行。"),
    [["1、背景", 1], ["2、做法", 1], ["2.1 范围", 2], ["3、结果", 1]]);
  for (const list of [["Buy:", "1. Milk", "2. Bread", "Thanks"], ["1. First we open the box.", "It is heavy.", "2. Then we close it.", "Done."], ["3 Apples", "x", "4 Pears", "y"]]) {
    assert.deepEqual(outlineOf(list.join("\n")).map(section => section.anchor), ["p1"], list[0]);
  }
});

test("PMAT-45 grep shows a long line around its match, not only its first 400 characters", () => {
  const line = "前".repeat(1_000) + "口令是 MW-0042" + "后".repeat(1_000);
  const [hit] = grepLines(line, ["mw-0042"], 0, 5).hits;
  assert.ok(hit?.text.includes("MW-0042") && hit.text.startsWith("…") && hit.text.endsWith("…"), hit?.text);
  assert.ok(hit.text.length <= 402);
  assert.equal(grepLines("短行里的 MW-0042", ["MW-0042"], 0, 5).hits[0]?.text, "短行里的 MW-0042");
});

test("RAC-2431 section titles and grep context lines keep whole characters, never leaving half of one", () => {
  const wide = "🙂", title = "x".repeat(59) + wide + "尾";
  assert.equal(outlineOf("# " + title + "\n正文")[0]!.title, title, "the full Markdown heading becomes the title");
  assert.equal(outlineOf(title)[0]!.title, title, "a section without a heading keeps its whole first line");
  const line = "y".repeat(399) + wide + "z";
  const [hit] = grepLines(line + "\n尾行标记\n", ["尾行标记"], 1, 5).hits;
  assert.equal(hit?.before[0], "y".repeat(399) + "…", "a grep context line excerpt keeps whole characters and still says it was cut");
});

test("RAC-2701 a grep line's excerpt keeps whole characters at both ends, even when the cut lands inside one", () => {
  const wide = "🙂"; // one character, two UTF-16 units
  // The match sits at index 300, so the excerpt starts at 180: line[179] and line[180] are the two units of one 🙂.
  const startingInside = "x".repeat(179) + wide + "y".repeat(119) + "needle" + "z".repeat(400);
  assert.equal(startingInside.slice(180, 181), "\uDE42", "the cut starts on the low half");
  const [first] = grepLines(startingInside + "\n尾行\n", ["needle"], 1, 5).hits;
  assert.equal(first?.text, "…" + startingInside.slice(181, 580) + "…", "the excerpt drops the low half and keeps both ellipses");
  assert.ok(first!.text.isWellFormed(), "no lone half of a character is left");
  assert.doesNotMatch(first!.text, /^…[\uDC00-\uDFFF]/u, "the excerpt does not start with a low half");
  // The cut ends on the high half: line[399] is the first unit of a 🙂 at the very end of the 400-unit window.
  const endingInside = "x".repeat(399) + wide + "尾";
  const [second] = grepLines(endingInside + "\n尾行\n", ["x"], 1, 5).hits;
  assert.equal(second?.text, "x".repeat(399) + "…", "the excerpt drops the high half and still says it was cut");
  assert.ok(second!.text.isWellFormed(), "no lone half at the end either");
});

test("RAC-2702 a card's hint keeps whole characters, never the high half of one", async t => {
  const f = await fixture(t);
  const brief = "x".repeat(159) + "🙂"; // 160 characters, 161 units: the 160-unit hint ends on the high half
  f.cards.put({ project_id: "a", subject: { kind: "page", id: "p1" },
    source_key: searchSourceKey({ project_id: "a", provider_id: "pages", capability_id: "pages.search.entries" })!, provider_id: "pages",
    plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages", content_policy: "context", title: "提示卡", brief, keywords: ["提示"], revision: "1",
    organized_revision: "1", state: "ready", outline: [], edited: [], suggestion: null, excluded: false, error: null,
    updated_at: null, organized_at: null, open: null });
  const found = await f.knowledge.search(f.access(reader()), { query: "提示" });
  const card = found.cards.find(item => item.subject.id === "p1");
  assert.ok(card, "the card whose own words matched is shown");
  assert.equal(card.hint, "x".repeat(159), "the hint drops the high half: 159 units, no half of a character");
  assert.ok(card.hint.isWellFormed(), "no lone half of a character is left");
  assert.ok(card.hint.length <= 160, "the hint stays within its limit");

  // The other two hints come from the search hit's snippet and from the related pieces' snippets. Both ports are injectable, so the
  // boundary text can be handed in without touching FTS: a hit's snippet, and a related piece's snippet for a person (snippets on).
  const boundary = "y".repeat(159) + "🙂";
  const fromHit = new KnowledgeService({ cards: f.cards, search: async (access, input) => {
    const answer = await f.search.query(access, input);
    return { ...answer, hits: answer.hits.map(hit => ({ ...hit, snippet: boundary })) };
  } });
  const hitCard = (await fromHit.search(f.access(reader()), { query: "试用" })).cards.find(item => item.subject.id === "p1");
  assert.ok(hitCard, "the search hit's card is shown");
  assert.notEqual(hitCard!.matched, "card", "the card comes from the search hit, not from its own words");
  assert.equal(hitCard!.hint, "y".repeat(159), "the search hit's snippet hint drops the high half");
  assert.ok(hitCard!.hint.isWellFormed(), "the search hit's hint leaves no lone half");

  const fromRelated = new KnowledgeService({ cards: f.cards,
    search: async (access, input) => ({ ...(await f.search.query(access, input)), hits: [] }),
    related: () => [{ kind: "page", id: "p1", snippet: boundary }] });
  const relatedCard = (await fromRelated.search(f.access(person("a")), { query: "陌生词" })).cards.find(item => item.subject.id === "p1");
  assert.ok(relatedCard && relatedCard.matched === "related", "the card comes from a related piece");
  assert.equal(relatedCard!.hint, "y".repeat(159), "the related snippet hint drops the high half");
  assert.ok(relatedCard!.hint.isWellFormed(), "the related hint leaves no lone half");
});

test("PMAT-06 PMAT-09 read returns the owner's original text of one section, with what is left", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: HANDBOOK, version: 4 });
  const access = f.access(reader());
  const section = await f.knowledge.read(access, { subject: { kind: "page", id: "p1" }, anchor: "h2" });
  assert.equal(section.layer, "original");
  assert.equal(section.revision, "4");
  assert.ok(section.text.startsWith("## 账号") && section.text.includes("MW-0042") && !section.text.includes("# 反馈"));
  assert.equal(section.remaining, 0);
  const part = await f.knowledge.read(access, { subject: { kind: "page", id: "p1" }, anchor: "h2", offset: 3, max_chars: 200 });
  assert.equal(part.start, section.start + 3);
  const long = "长".repeat(18_000 + 500);
  f.pages.set("p1", { id: "p1", title: "长文", body: long, version: 5 });
  const first = await f.knowledge.read(access, { subject: { kind: "page", id: "p1" }, max_chars: 18_000 });
  assert.deepEqual([first.text.length, first.remaining], [18_000, 500], "a long piece says how much is left instead of cutting silently");
});

test("PMAT-06 an anchor the current text does not have is refused with its revision", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: HANDBOOK, version: 4 });
  await assert.rejects(() => f.knowledge.read(f.access(reader()), { subject: { kind: "page", id: "p1" }, anchor: "h9" }),
    (error: unknown) => error instanceof ActionError && error.code === "knowledge.anchor_unknown" && (error.details as { revision?: string } | undefined)?.revision === "4");
  await assert.rejects(() => f.knowledge.read(f.access(reader()), { subject: { kind: "page", id: "p1" }, anchor: "h1", offset: 10_000 }),
    (error: unknown) => error instanceof ActionError && error.code === "knowledge.invalid");
});

test("PMAT-09 grep finds literal text without case and names what it could not read", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: HANDBOOK, version: 4 });
  const found = await f.knowledge.grep(f.access(reader()), { pattern: "mw-0042", subjects: [{ kind: "page", id: "p1" }, { kind: "goal", id: "g3" }, { kind: "goal", id: "missing" }], context_lines: 1 });
  assert.deepEqual(found.matches.map(match => [match.subject.id, match.line, match.text, match.before, match.after]), [["p1", 7, "每人一个账号，编号 MW-0042。", ["## 账号"], [""]]]);
  assert.deepEqual(found.unread.map(item => item.subject.id), ["g3", "missing"], "a locked and a missing piece are named, not skipped");
  assert.equal(found.more, false);
  const regexLike = await f.knowledge.grep(f.access(reader()), { pattern: "MW-00.2", subjects: [{ kind: "page", id: "p1" }] });
  assert.equal(regexLike.matches.length, 0, "the pattern is literal text, never a regex");
  const limited = await f.knowledge.grep(f.access(reader()), { pattern: "#", subjects: [{ kind: "page", id: "p1" }], limit: 2 });
  assert.deepEqual([limited.matches.length, limited.more], [2, true]);
});

test("PMAT-36 a Coding round that may list project materials gets the catalog: whole when small, otherwise the pieces related to its words", async () => {
  const piece = (index: number): KnowledgeListEntry => ({ subject: { kind: "page", id: `p${index}` }, ref: `k000000${index % 10}`, revision: "1", title: `资料 ${index}`, plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages",
    updated_at: null, brief: `第 ${index} 份的简介`, keywords: [], sections: 0, open: null });
  const asked: KnowledgeListRequest[] = [];
  const actions = (total: number, fail = false) => ({ invoke: async <Input, Output>(_definition: unknown, input: Input): Promise<Output> => {
    asked.push(input as KnowledgeListRequest);
    if (fail) throw new Error("来源暂时读不到");
    const limit = (input as KnowledgeListRequest).limit ?? 30;
    const response: KnowledgeListResponse = { total, sources: [], more: limit < total, next_cursor: limit < total ? limit : null, pieces: Array.from({ length: Math.min(total, limit) }, (_, index) => piece(index + 1)) };
    return response as Output;
  } });
  const list = [{ capability_id: "knowledge.list", provider_id: "system.knowledge" }];

  assert.equal(await knowledgeCatalogMaterial(actions(3), [], "仓库着火"), null, "a Character that names its actions without listing gets none");
  assert.equal(asked.length, 0, "and nothing is listed for it");
  assert.ok(await knowledgeCatalogMaterial(actions(3), list, "仓库着火"), "one that names listing gets it");
  asked.length = 0;
  const small = await knowledgeCatalogMaterial(actions(3), undefined, "仓库着火");
  const catalog = (entry: NonNullable<typeof small>, total: number, count: number) => {
    const block = extractFencedMaterials(entry.text);
    assert.ok(block && block.block === entry.text);
    assert.deepEqual(entry.material_notice_offsets, [0]);
    const { source, data } = block.data as { source: string; data: string };
    assert.equal(source, "knowledge_catalog");
    const [summary, ...cards] = data.split("\n").map(line => JSON.parse(line));
    assert.deepEqual(summary, { total, whole: count === total, listed: count });
    assert.equal(cards.length, count);
    for (const [index, card] of cards.entries()) {
      const { ref, title, plugin_title, sections, brief } = piece(index + 1);
      assert.deepEqual(card, { ref, title, plugin_title, sections, brief });
    }
    assert.equal(entry.title, pageText("en", "coding")("coding.material.knowledge-catalog"));
  };
  assert.ok(small);
  catalog(small, 3, 3);
  assert.equal(asked.length, 1);

  asked.length = 0;
  const large = await knowledgeCatalogMaterial(actions(50), undefined, "仓库着火");
  assert.ok(large);
  catalog(large, 50, 20);
  assert.deepEqual(asked, [{ related_to: "仓库着火", limit: 40 }], "one listing, the related pieces first");
  assert.equal(await knowledgeCatalogMaterial(actions(0), null, "仓库着火"), null, "nothing listed, nothing given");
  const failed = await knowledgeCatalogMaterial(actions(3, true), null, "仓库着火");
  assert.deepEqual([failed?.unread, failed?.quotes, JSON.parse(failed!.text)], [small.material_id, undefined, { unavailable: true, told_before: "stands" }], "a listing that fails does not stop the round, which is told so");
  // The whole of it is the same words whichever round asks; a part goes with the related pieces first.
  const pieces = [piece(3), piece(1), piece(2)], text = (whole: boolean, order: typeof pieces) => knowledgeCatalogText({ total: 3, whole, pieces: order });
  assert.equal(text(true, pieces), text(true, [...pieces].reverse()));
  assert.notEqual(text(false, pieces), text(false, [...pieces].reverse()));
});

test("F-horiz-runtime-34 read, grep, organize, locate and glob enforce post-await beforeEffect/assertCurrent and rethrow AbortError", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: HANDBOOK, version: 4 });
  const roundCaller = (id: string, signal?: AbortSignal): ActionCallContext => ({
    ...reader(), runtime_session_id: id, call_id: `${id}-call`, ...(signal ? { signal } : {}),
  });

  // 1. Revoking authority during assertActive (after initial beforeEffect) blocks receipt and budget spend in read and grep.
  for (const op of ["read", "grep"] as const) {
    const budget = new RoundBudget();
    let calls = 0, revoked = false;
    const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const service = new KnowledgeService({
      cards: f.cards, budget, search: (access, input) => f.search.query(access, input),
      sourceState: async () => {
        if (++calls === 3) { held.resolve(); await release.promise; }
        return "active";
      },
    });
    const roundId = `revoke-${op}`;
    const access = {
      ...f.access(roundCaller(roundId)),
      beforeEffect: async () => { if (revoked) throw new ActionError("actions.forbidden", "已撤权", { text_key: "" }); },
    };
    const pending = op === "read"
      ? service.read(access, { subject: { kind: "page", id: "p1" } })
      : service.grep(access, { pattern: "MW-0042", subjects: [{ kind: "page", id: "p1" }] });
    await held.promise;
    revoked = true;
    release.resolve();
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.equal(budget.left(roundId), 60_000, `${op} leaves budget untouched`);
    assert.equal(f.cards.receipts("a", { limit: 20, offset: 0 }).receipts.filter(r => r.runtime_session_id === roundId).length, 0, `${op} writes no receipt`);
  }

  // 2. AbortError inside KnowledgeSourceReader.read's try/catch and activeResults propagates as AbortError instead of unreadable/empty.
  const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
  let abortReadCalls = 0;
  const abortingReadService = new KnowledgeService({
    cards: f.cards, search: (access, input) => f.search.query(access, input),
    sourceState: async () => {
      if (++abortReadCalls >= 2) throw abortError;
      return "active";
    },
  });
  await assert.rejects(() => abortingReadService.read(f.access(reader()), { subject: { kind: "page", id: "p1" } }), { name: "AbortError" });
  await assert.rejects(() => abortingReadService.activeResults(f.access(reader()), [{ subject: { kind: "page", id: "p1" } }]), { name: "AbortError" });

  // 3. KnowledgeOrganizer re-checks assertCurrent after final sourceState await before store.put.
  const subject = { kind: "page", id: "org-1" };
  let stateCalls = 0, current = true;
  const assertCurrent = () => { if (!current) throw new ActionError("actions.forbidden", "目录授权失效", { text_key: "" }); };
  const piece = {
    subject, source_key: "src:org", provider_id: "pages", plugin_id: builtinPluginUuid("pages"), plugin_title: "Pages",
    revision: "r1", title: "待整理", summary: "", content: "正文内容", content_policy: "context" as const,
    updated_at: null, open: null, assertCurrent,
  };
  const stateHeld = Promise.withResolvers<void>(), stateRelease = Promise.withResolvers<void>();
  const organizer = new KnowledgeOrganizer({
    store: f.cards,
    catalog: async () => ({ pieces: [piece], unsettled: new Set<string>() }),
    sourceState: async () => {
      if (++stateCalls === 2) { stateHeld.resolve(); await stateRelease.promise; }
      return "active";
    },
    writer: () => async () => ({ title: "已整理", brief: "简介" }),
  });
  t.after(() => organizer.close());
  const running = organizer.kick("a");
  await stateHeld.promise;
  current = false;
  stateRelease.resolve();
  await running;
  assert.equal(f.cards.get("a", subject)?.state, "pending", "stale authority after final state await writes no organized card");

  // 4. locateSections rethrows AbortError and enforces beforeEffect even when trees.length === 0.
  const locator = async () => ({ sections: [] });
  await assert.rejects(
    () => locateSections({ question: "q", subjects: [{ kind: "page", id: "p1" }] }, async () => { throw abortError; }, locator),
    { name: "AbortError" },
  );
  await assert.rejects(
    () => locateSections(
      { question: "q", subjects: [{ kind: "page", id: "p1" }] },
      async () => { throw new ActionError("knowledge.unreadable", "读不到", { text_key: "" }); },
      locator,
      async () => { throw new ActionError("actions.forbidden", "已撤权", { text_key: "" }); },
    ),
    { code: "actions.forbidden" },
  );
  const archivedAll = await locateSections(
    { question: "q", subjects: [{ kind: "page", id: "p1" }] },
    async () => { throw new ActionError("knowledge.unreadable", "已归档", { text_key: "" }); },
    locator,
    async () => { throw new ActionError("knowledge.unreadable", "已归档", { text_key: "" }); },
  );
  assert.deepEqual([archivedAll.sections, archivedAll.unread.length], [[], 1]);

  // 5. KnowledgeWorkspace.glob rethrows AbortError instead of turning it into unread.
  let readError: Error = abortError;
  const globClient: ActionClient = {
    discover: async () => [
      { capability_id: workspaceReadActions.file.capability_id, operation: "query" as const, provider: { provider_id: "ws", title: "WS", kind: "system" }, action: workspaceReadActions.file.action, availability: { available: true } } as ActionView,
      { capability_id: projectDirectoryActions.get.capability_id, operation: "query" as const, provider: { provider_id: "proj", title: "Proj", kind: "system" }, action: projectDirectoryActions.get.action, availability: { available: true } } as ActionView,
    ],
    discoverOne: async () => undefined,
    invoke: async (_caller, ref) => {
      if (ref.capability_id === projectDirectoryActions.get.capability_id) {
        return { directories: [{ workspace_id: "w1", display_name: "Docs", state: "ok", realpath_verified: true }] };
      }
      throw readError;
    },
  };
  await assert.rejects(
    () => f.knowledge.glob({ client: globClient, caller: reader() }, { pattern: "**/*.md" }),
    { name: "AbortError" },
  );
  // A default folder not made yet reads as empty: nothing is found, and nobody is told to link a folder first. One that is gone is no folder.
  let state = "not_created";
  const unmade: ActionClient = { ...globClient, invoke: async (_caller, ref) => ref.capability_id === projectDirectoryActions.get.capability_id
    ? { directories: [{ workspace_id: "own", display_name: "默认位置", state, realpath_verified: true }] } as never : { outcome: "directory", entries: [], truncated: false } as never };
  assert.deepEqual(await f.knowledge.glob({ client: unmade, caller: reader() }, { pattern: "**/*.md" }), { files: [], more: false, unread: [] });
  state = "missing";
  await assert.rejects(f.knowledge.glob({ client: unmade, caller: reader() }, { pattern: "**/*.md" }), { code: "knowledge.unreadable", text_key: "workbench.knowledge.error.directory-required" });
  // SLIM-20-L1s: the same directory and file ports must not expose a filesystem path as an unread reason.
  readError = new Error("EACCES: /private/example/material.md");
  const access = { client: globClient, caller: reader() };
  const glob = await f.knowledge.glob(access, { pattern: "**/*.md" });
  assert.deepEqual(glob.unread.map(item => item.reason), ["knowledge.unreadable"]);
  const grep = await f.knowledge.grep(access, { pattern: "word", subjects: [{ kind: "workspace_file", id: "w1:material.md" }] });
  assert.deepEqual(grep.unread.map(item => item.reason), ["knowledge.unreadable"]);

});
