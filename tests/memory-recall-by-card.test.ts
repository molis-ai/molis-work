import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_UNFILED, type MemoryCardAccess, type MemoryItem, type MemoryRecallRequest, type MemorySituation, type MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import type { BroughtCategories, MemoryCaller, MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// 116-4: who asks outside a round (a selection's suggestions, an outside tool) is given memories by where they are kept, never by what words they share.
const GARDEN = "36c0caec-8f06-4e7a-b6a8-e3842d06334e", TABLES = "94020ba8-1177-4976-a21a-f2ee58b702e2", TALK = "system.assistant";
const guide = (name: string) => ({ suggests_everywhere: false, shown: { name, keeps: name, open_when: name }, model: { keeps: name, open_when: name } });
const brings = (provider_id: string, category_id: string, cards: BroughtCategories["categories"][number]["cards"]): BroughtCategories => ({ provider_id, name: category_id, categories: [{ category_id, ...guide(category_id), cards }] });
const BEDS = `${GARDEN}/garden/beds`, SHEET = `${TABLES}/tables/sheet`, WORKING = `${TALK}/talk/working`, NOTICES = `${TALK}/talk/notices`;

const person = (project_id: string | null = null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true });
const outside: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "mcp" };
const plot = (id: string) => ({ plugin_id: GARDEN, kind: "plot", id });
const at = (...ids: string[]): MemorySituation => ({ plugin_id: GARDEN, object_kind: "plot", objects: ids.map(plot) });

async function home(t: Parameters<typeof memoryServiceHome>[0]) {
  let clock = Date.parse("2026-12-01T00:00:00.000Z");
  const shut = new Set<string>(), cards: MemoryCardsPort = {
    brought: () => [brings(GARDEN, "garden", [{ card_id: "beds", ...guide("beds") }]), brings(TABLES, "tables", [{ card_id: "sheet", ...guide("sheet") }]),
      brings(TALK, "talk", [{ card_id: "working", ...guide("working"), always: true }, { card_id: "notices", ...guide("notices") }])],
    opens: (card): MemoryCardAccess => shut.has(card.card_id) ? "none" : "usual", closed: card => shut.has(card.card_id),
  };
  const f = await memoryServiceHome(t, { projects: ["here", "there", PERSONAL_SPACE_PROJECT_ID], cards, now: () => new Date(clock) }), service = await f.open();
  const keep = async (text: string, request: Omit<MemoryWriteRequest, "text"> = {}): Promise<MemoryItem> => { clock += 60_000; return (await service.write(person("here"), { text, spaces: ["*"], kind: "convention", ...request })).memory!; };
  const texts = async (request: MemoryRecallRequest, who = outside) => (await service.recall(who, request)).items.map(one => one.text);
  return { ...f, service, shut, keep, texts, later: () => { clock += 60_000; } };
}

test("asked for nothing it answers with the cards, never what is on them; a card gives all that is on it, and one that is closed or not there gives nothing", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("甲", { card_id: BEDS }); await f.keep("乙", { card_id: BEDS }); await f.keep("丙", { card_id: NOTICES }); await f.keep("丁");
  await f.service.write(person(), { text: "别处的", kind: "convention", spaces: ["there"], card_id: SHEET });
  const told = await f.service.recall(outside, {});
  assert.deepEqual([told.items, told.directory!.cards.map(card => [card.card_id, card.count]).sort(), told.directory!.unfiled], [[], [[BEDS, 2], [NOTICES, 1]].sort(), 1]);
  assert.doesNotMatch(JSON.stringify(told), /[甲乙丙丁]/u);
  assert.deepEqual([(await f.texts({ card_id: BEDS })).sort(), await f.texts({ card_id: MEMORY_UNFILED }), await f.texts({ card_id: SHEET }), await f.texts({ card_id: "own/nothing" })], [["乙", "甲"].sort(), ["丁"], [], []]);
  assert.equal((await f.service.recall(outside, { card_id: BEDS })).directory, undefined);
  f.shut.add(BEDS);
  assert.deepEqual([await f.texts({ card_id: BEDS }), (await f.service.recall(outside, {})).directory!.cards.map(card => card.card_id)], [[], [NOTICES]]);
});

test("a situation gives the plugin's own cards, the one that holds in any work and what is kept for that plugin, kind or object: nothing of another's, and nothing that is only near", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("苗床卡上的", { card_id: BEDS }); await f.keep("怎么做事", { card_id: WORKING });
  await f.keep("只给这个插件", { applies: { plugin_ids: [GARDEN] } }); await f.keep("只给这类", { applies: { object_kinds: ["plot"] } }); await f.keep("只给这一块", { applies: { objects: [plot("1")] } });
  // None of these holds here, though each could be found by its words.
  await f.keep("苗床 通知", { card_id: NOTICES }); await f.keep("苗床 表格", { card_id: SHEET }); await f.keep("苗床 没归卡"); await f.keep("苗床 另一块", { applies: { objects: [plot("2")] } });
  await f.keep("苗床 另一个插件", { card_id: BEDS, applies: { plugin_ids: [TABLES] } });
  assert.deepEqual((await f.texts({ situation: at("1") })).sort(), ["苗床卡上的", "怎么做事", "只给这个插件", "只给这类", "只给这一块"].sort());
  assert.deepEqual((await f.texts({ situation: { plugin_id: TABLES } })).sort(), ["苗床 表格", "怎么做事", "苗床 另一个插件"].sort(), "in another plugin its own cards hold, and what is kept for it");
  const own = (await f.service.changeCards(person(), { action: "add-card", category_id: `${GARDEN}/garden`, name: "浇水", keeps: "浇水", open_when: "浇水时" })).id!;
  await f.keep("本人在它的分类里加的", { card_id: own });
  assert.ok((await f.texts({ situation: at("1") })).includes("本人在它的分类里加的"), "a card the person adds to the plugin's category is one of its own");
  assert.deepEqual(await f.texts({ situation: at("1"), card_id: NOTICES }), ["苗床 通知"], "a card that is named is what is opened");
});

test("what is kept for the object comes first, then this project's, then the rest, the latest changed before the others: a bound leaves out the furthest", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("这一块的", { applies: { objects: [plot("1")] } }); await f.keep("项目里早的", { spaces: ["here"], card_id: BEDS }); const early = await f.keep("到处用早的", { card_id: BEDS });
  await f.keep("到处用晚的", { card_id: BEDS }); await f.keep("项目里晚的", { spaces: ["here"], card_id: BEDS });
  assert.deepEqual(await f.texts({ situation: at("1") }), ["这一块的", "项目里晚的", "项目里早的", "到处用晚的", "到处用早的"]);
  f.later(); await f.service.change(person("here"), { memory_id: early.memory_id, action: "update", text: "到处用改过的" });
  assert.deepEqual((await f.texts({ situation: at("1") })).slice(3), ["到处用改过的", "到处用晚的"]);
  const { items, omitted } = await f.service.recall(outside, { situation: at("1"), limit: 3 });
  assert.deepEqual([items.map(one => one.text), omitted.map(one => one.reason)], [["这一块的", "项目里晚的", "项目里早的"], ["limit", "limit"]]);
});

test("what the person keeps from coming up by itself is in no answer, for one bound before that too; their own entry alone still reads it", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("项目里的", { spaces: ["here"], card_id: BEDS }); await f.keep("到处用的", { card_id: BEDS });
  const bound: MemoryCaller = { ...outside, consumer: "agent", session_id: "round", spaces: ["*", "here"], context_selection: true };
  savePrefs(f.service, person("here"), "project", { task_recall: false });
  for (const who of [outside, bound]) {
    assert.deepEqual([await f.texts({ card_id: BEDS }, who), await f.texts({ situation: at("1") }, who)], [["到处用的"], ["到处用的"]], who.consumer);
    assert.equal((await f.service.recall(who, {})).directory!.cards[0]!.count, 1);
  }
  assert.deepEqual((await f.service.recall(person("here"), { card_id: BEDS }, { readMode: "explicit" })).items.map(one => one.text), ["项目里的", "到处用的"]);
});

test("switched off while the read was under way, it is in no answer, the directory's either", { timeout: 60_000 }, async t => {
  const f = await home(t), comesUp = (task_recall: boolean) => { savePrefs(f.service, person(), "personal", { task_recall }); };
  await f.keep("甲", { card_id: BEDS });
  for (const request of [{}, { card_id: BEDS }, { situation: at("1") }]) {
    const { directory, items } = await f.service.recall({ ...outside, spaces: ["*", "here"] }, request, { beforeEffect: () => comesUp(false) });
    assert.deepEqual([items, directory?.cards ?? []], [[], []], JSON.stringify(request));
    comesUp(true);
  }
});

for (const [what, request] of [["the directory", {}], ["its card", { card_id: BEDS }]] as const) test(`forgotten while ${what} was being read, the read is refused`, { timeout: 60_000 }, async t => {
  const f = await home(t), kept = await f.keep("甲", { card_id: BEDS });
  const forget = () => { f.ledger().forgetting.accept({ actor_id: LOCAL_PERSON_ACTOR_ID, operation_id: "meanwhile", selection_mode: "exact-identities",
    memories: [{ memory_id: kept.memory_id, version: kept.version }], candidates: [], source_event_ids: [] }); };
  await assert.rejects(f.service.recall(outside, request, { beforeEffect: forget }), { code: "memory.conflict" });
});

type Kept = Pick<MemoryItem, "memory_id" | "text">;
/** Two found to contradict each other, which the person has not settled. */
const contradict = (f: Awaited<ReturnType<typeof home>>, a: Kept, b: Kept) => f.ledger().savePair(LOCAL_PERSON_ACTOR_ID, { pair_id: `${a.memory_id} ${b.memory_id}`, kind: "conflict", spaces: ["*"], why: "说法不一", created_at: "2026-12-01T00:10:00.000Z", state: "pending",
  a: { memory_id: a.memory_id, text: a.text, source: "manual" }, b: { memory_id: b.memory_id, text: b.text, source: "manual" } });
const conflicts = (...left: Kept[]) => left.map(({ memory_id }) => ({ memory_id, reason: "conflict" }));

test("two that contradict each other on different cards: the one that does not hold is given by neither, and is said to be left out", { timeout: 60_000 }, async t => {
  const f = await home(t), older = await f.keep("晚上做", { card_id: WORKING, kind: "preference" }), newer = await f.keep("早上做", { card_id: NOTICES });
  contradict(f, older, newer);
  for (const request of [{ card_id: WORKING }, { card_id: WORKING, kinds: ["preference" as const] }, { situation: at("1") }]) {
    const { items, omitted } = await f.service.recall(outside, request);
    assert.deepEqual([items, omitted], [[], conflicts(older)], JSON.stringify(request));
  }
  assert.deepEqual([await f.texts({ card_id: NOTICES }), (await f.service.recall(outside, {})).directory!.cards.map(card => card.card_id)], [["早上做"], [NOTICES]]);
});

test("of two that contradict each other, what is kept for the very place holds there over what is general, however new; elsewhere the general one does", { timeout: 60_000 }, async t => {
  const f = await home(t), here = await f.keep("这里晚上浇", { applies: { plugin_ids: [GARDEN] } }), general = await f.keep("一律早上浇", { card_id: WORKING });
  contradict(f, here, general);
  const { items, omitted } = await f.service.recall(outside, { situation: at("1") });
  assert.deepEqual([items.map(one => one.text), omitted], [["这里晚上浇"], conflicts(general)]);
  assert.deepEqual(await f.texts({ situation: { plugin_id: TABLES } }), ["一律早上浇"]);
});

test("one gives way only to one that holds, whichever contradiction was found first", { timeout: 60_000 }, async t => {
  for (const found of [[0, 1], [1, 0]]) {
    const f = await home(t), [c, b, a] = [await f.keep("丙", { card_id: BEDS }), await f.keep("乙", { card_id: BEDS }), await f.keep("甲", { card_id: BEDS })], pairs = [[c, b], [b, a]] as const;
    for (const at of found) contradict(f, ...pairs[at]!);
    const { items, omitted } = await f.service.recall(outside, { card_id: BEDS });
    assert.deepEqual([items.map(one => one.text), omitted], [["甲", "丙"], conflicts(b)]);
  }
});

test("a contradiction the person is no longer asked about, since the two are used in different places, keeps neither back; an AI that reads both is still told, until one is switched off", { timeout: 60_000 }, async t => {
  const f = await home(t), older = await f.keep("晚上做", { card_id: BEDS }), newer = await f.keep("早上做", { card_id: BEDS });
  contradict(f, older, newer);
  const listed = async () => (await f.service.list({ ...outside, consumer: "assistant", spaces: ["*", "here"] }, { card_id: BEDS })).items.map(one => one.conflicts_with?.length ?? 0);
  assert.deepEqual([(await f.service.pairs(person())).length, await f.texts({ card_id: BEDS }), await listed()], [1, ["早上做"], [1, 1]]);
  await f.service.change(person(), { memory_id: newer.memory_id, action: "spaces", spaces: ["here"] });
  assert.deepEqual([(await f.service.pairs(person())).length, (await f.texts({ card_id: BEDS })).sort(), await listed()], [0, ["早上做", "晚上做"].sort(), [1, 1]]);
  await f.service.change(person("here"), { memory_id: newer.memory_id, action: "disable" });
  assert.deepEqual(await listed(), [0, 0]);
});

test("a plugin's own AI is in that plugin wherever it asks from: what is kept for the plugin is there for it, and naming another plugin as the place changes nothing", { timeout: 60_000 }, async t => {
  const f = await home(t), own: MemoryCaller = { ...outside, consumer: "agent", plugin_id: GARDEN, current_scene: "common" };
  await f.keep("只给它的", { card_id: BEDS, applies: { plugin_ids: [GARDEN] } }); await f.keep("只给另一个的", { card_id: SHEET, applies: { plugin_ids: [TABLES] } });
  assert.deepEqual([(await f.service.recall(own, {})).directory!.cards.map(card => card.card_id), await f.texts({ card_id: BEDS }, own), await f.texts({ situation: { plugin_id: TABLES } }, own)], [[BEDS], ["只给它的"], ["只给它的"]]);
  assert.deepEqual(await f.texts({ card_id: SHEET, situation: { plugin_id: TABLES } }, own), []);
});

test("116-4: what is on a card that is always given goes with every round from its start: the person's switch, on any card, and gone with the card", { timeout: 60_000 }, async t => {
  const f = await home(t), talking = (session_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", session_id });
  const first = await f.keep("改之前先留底", { card_id: WORKING }), second = await f.keep("先给结论", { card_id: WORKING }), notice = await f.keep("通知写短", { card_id: NOTICES });
  const round = async (session = "new", situation?: MemorySituation) => { const { pinned, directory } = (await f.service.forRun(talking(session), { ...(situation ? { situation } : {}) }))!, names = new Map((await f.service.list(person())).items.map(one => [one.memory_id, one.text]));
    return [pinned.map(one => [names.get(one.memory_id), !!one.always]), directory!.cards.filter(card => card.given).map(card => card.card_id)]; };
  const change = (request: Parameters<typeof f.service.changeCards>[1]) => f.service.changeCards(person(), request);
  assert.deepEqual(await round(), [[["先给结论", false], ["改之前先留底", false]], [WORKING]], "the latest first; not told as looked at, only what the person marked by itself is");
  f.service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [first.memory_id, notice.memory_id]);
  assert.deepEqual((await round("talk"))[0], [["通知写短", false], ["改之前先留底", false], ["先给结论", false]], "after what the conversation opened, each once");
  await f.service.change(person(), { memory_id: first.memory_id, action: "always", always: true });
  assert.deepEqual((await round())[0], [["改之前先留底", true], ["先给结论", false]], "what the person marked by itself comes before all");
  const limited = await f.keep("只在苗床上", { card_id: WORKING, applies: { object_kinds: ["plot"] } });
  assert.deepEqual(await round(), [[["改之前先留底", true], ["先给结论", false]], [WORKING]], "one kept for something else is nothing to this round");
  assert.deepEqual(await round("new", at("1")), [[["改之前先留底", true], ["只在苗床上", false], ["先给结论", false]], [WORKING]], "and where it does");
  await f.service.change(person(), { memory_id: limited.memory_id, action: "disable" });
  // Whatever the AI has to open the card for stays there, and the card is not said to be given.
  const other = await f.keep("先给过程", { card_id: NOTICES });
  contradict(f, second, other);
  assert.deepEqual(await round(), [[["改之前先留底", true]], []], "one of two at odds: the look-up says of both that they are");
  await f.service.change(person(), { memory_id: other.memory_id, action: "disable" });
  assert.deepEqual((await round())[1], [WORKING]);
  await f.service.change(person(), { memory_id: first.memory_id, action: "always", always: false });
  // Nothing of it goes by which card it is.
  await change({ action: "edit", id: WORKING, always: false });
  assert.deepEqual(await round(), [[], []]);
  await change({ action: "edit", id: NOTICES, always: true });
  assert.deepEqual((await round())[1], [NOTICES]); assert.ok(((await round())[0] as [string, boolean][]).some(([text]) => text === "通知写短"));
  f.shut.add(NOTICES);
  assert.deepEqual(await round(), [[], []], "closed to this reader, it is given nothing of it");
  f.shut.clear();
  await change({ action: "remove", id: NOTICES }); await change({ action: "remove", id: WORKING });
  assert.deepEqual(await round(), [[], []], "with the cards gone, what was on them is found like any other");
  await change({ action: "restore", id: WORKING });
  assert.deepEqual(await round(), [[], []], "brought back as the person had it");
  const own = (await change({ action: "add-card", category_id: `${TALK}/talk`, name: "我的规矩", keeps: "怎么做事", open_when: "做事前" })).id!;
  await change({ action: "file", id: own, memory_ids: [first.memory_id] }); assert.deepEqual((await round())[1], [], "one the person adds starts without");
  await change({ action: "edit", id: own, always: true });
  assert.deepEqual(await round(), [[["改之前先留底", false]], [own]]);
});
