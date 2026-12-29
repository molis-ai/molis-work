import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_UNFILED, type MemoryCardAccess, type MemoryItem, type MemoryRecallRequest, type MemorySituation, type MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import type { BroughtCategories, MemoryCaller, MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// 116-4: who asks outside a round (a selection's suggestions, an outside tool) is given memories by where they are kept, never by what words they share.
const FILMS = "36c0caec-8f06-4e7a-b6a8-e3842d06334e", TABLES = "94020ba8-1177-4976-a21a-f2ee58b702e2", TALK = "system.assistant";
const guide = (name: string) => ({ suggests_everywhere: false, shown: { name, keeps: name, open_when: name }, model: { keeps: name, open_when: name } });
const brings = (provider_id: string, category_id: string, cards: BroughtCategories["categories"][number]["cards"]): BroughtCategories => ({ provider_id, name: category_id, categories: [{ category_id, ...guide(category_id), cards }] });
const VENUE = `${FILMS}/films/venue`, SHEET = `${TABLES}/tables/sheet`, WORKING = `${TALK}/talk/working`, NOTICES = `${TALK}/talk/notices`;

const person = (project_id: string | null = null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true });
const outside: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "mcp" };
const film = (id: string) => ({ plugin_id: FILMS, kind: "screening", id });
const at = (...ids: string[]): MemorySituation => ({ plugin_id: FILMS, object_kind: "screening", objects: ids.map(film) });

async function home(t: Parameters<typeof memoryServiceHome>[0]) {
  let clock = Date.parse("2026-12-01T00:00:00.000Z");
  const shut = new Set<string>(), cards: MemoryCardsPort = {
    brought: () => [brings(FILMS, "films", [{ card_id: "venue", ...guide("venue") }]), brings(TABLES, "tables", [{ card_id: "sheet", ...guide("sheet") }]),
      brings(TALK, "talk", [{ card_id: "working", ...guide("working"), any_work: true }, { card_id: "notices", ...guide("notices") }])],
    opens: (card): MemoryCardAccess => shut.has(card.card_id) ? "none" : "usual",
  };
  const f = await memoryServiceHome(t, { projects: ["here", "there", PERSONAL_SPACE_PROJECT_ID], cards, now: () => new Date(clock) }), service = await f.open();
  const keep = async (text: string, request: Omit<MemoryWriteRequest, "text"> = {}): Promise<MemoryItem> => { clock += 60_000; return (await service.write(person("here"), { text, spaces: ["*"], kind: "convention", ...request })).memory!; };
  const texts = async (request: MemoryRecallRequest, who = outside) => (await service.recall(who, request)).items.map(one => one.text);
  return { service, shut, keep, texts, later: () => { clock += 60_000; } };
}

test("asked for nothing it answers with the cards, never what is on them; a card gives all that is on it, and one that is closed or not there gives nothing", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("甲", { card_id: VENUE }); await f.keep("乙", { card_id: VENUE }); await f.keep("丙", { card_id: NOTICES }); await f.keep("丁");
  await f.service.write(person(), { text: "别处的", kind: "convention", spaces: ["there"], card_id: SHEET });
  const told = await f.service.recall(outside, {});
  assert.deepEqual([told.items, told.directory!.cards.map(card => [card.card_id, card.count]).sort(), told.directory!.unfiled], [[], [[VENUE, 2], [NOTICES, 1]].sort(), 1]);
  assert.doesNotMatch(JSON.stringify(told), /[甲乙丙丁]/u);
  assert.deepEqual([(await f.texts({ card_id: VENUE })).sort(), await f.texts({ card_id: MEMORY_UNFILED }), await f.texts({ card_id: SHEET }), await f.texts({ card_id: "own/nothing" })], [["乙", "甲"].sort(), ["丁"], [], []]);
  assert.equal((await f.service.recall(outside, { card_id: VENUE })).directory, undefined);
  f.shut.add(VENUE);
  assert.deepEqual([await f.texts({ card_id: VENUE }), (await f.service.recall(outside, {})).directory!.cards.map(card => card.card_id)], [[], [NOTICES]]);
});

test("a situation gives the plugin's own cards, the one that holds in any work and what is kept for that plugin, kind or object: nothing of another's, and nothing that is only near", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("场地卡上的", { card_id: VENUE }); await f.keep("怎么做事", { card_id: WORKING });
  await f.keep("只给这个插件", { applies: { plugin_ids: [FILMS] } }); await f.keep("只给这类", { applies: { object_kinds: ["screening"] } }); await f.keep("只给这一场", { applies: { objects: [film("1")] } });
  // None of these holds here, though each could be found by its words.
  await f.keep("场地 通知", { card_id: NOTICES }); await f.keep("场地 表格", { card_id: SHEET }); await f.keep("场地 没归卡"); await f.keep("场地 另一场", { applies: { objects: [film("2")] } });
  await f.keep("场地 另一个插件", { card_id: VENUE, applies: { plugin_ids: [TABLES] } });
  assert.deepEqual((await f.texts({ situation: at("1") })).sort(), ["场地卡上的", "怎么做事", "只给这个插件", "只给这类", "只给这一场"].sort());
  assert.deepEqual((await f.texts({ situation: { plugin_id: TABLES } })).sort(), ["场地 表格", "怎么做事", "场地 另一个插件"].sort(), "in another plugin its own cards hold, and what is kept for it");
  const own = (await f.service.changeCards(person(), { action: "add-card", category_id: `${FILMS}/films`, name: "座位", keeps: "座位", open_when: "排座位" })).id!;
  await f.keep("本人在它的分类里加的", { card_id: own });
  assert.ok((await f.texts({ situation: at("1") })).includes("本人在它的分类里加的"), "a card the person adds to the plugin's category is one of its own");
  assert.deepEqual(await f.texts({ situation: at("1"), card_id: NOTICES }), ["场地 通知"], "a card that is named is what is opened");
});

test("what is kept for the object comes first, then this project's, then the rest, the latest changed before the others: a bound leaves out the furthest", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("这一场的", { applies: { objects: [film("1")] } }); await f.keep("项目里早的", { spaces: ["here"], card_id: VENUE }); const early = await f.keep("到处用早的", { card_id: VENUE });
  await f.keep("到处用晚的", { card_id: VENUE }); await f.keep("项目里晚的", { spaces: ["here"], card_id: VENUE });
  assert.deepEqual(await f.texts({ situation: at("1") }), ["这一场的", "项目里晚的", "项目里早的", "到处用晚的", "到处用早的"]);
  f.later(); await f.service.change(person("here"), { memory_id: early.memory_id, action: "update", text: "到处用改过的" });
  assert.deepEqual((await f.texts({ situation: at("1") })).slice(3), ["到处用改过的", "到处用晚的"]);
  const { items, omitted } = await f.service.recall(outside, { situation: at("1"), limit: 3 });
  assert.deepEqual([items.map(one => one.text), omitted.map(one => one.reason)], [["这一场的", "项目里晚的", "项目里早的"], ["limit", "limit"]]);
});

test("what the person keeps from coming up by itself is in no answer, for one bound before that too; their own entry alone still reads it", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("项目里的", { spaces: ["here"], card_id: VENUE }); await f.keep("到处用的", { card_id: VENUE });
  const bound: MemoryCaller = { ...outside, consumer: "agent", session_id: "round", spaces: ["*", "here"], context_selection: true };
  savePrefs(f.service, person("here"), "project", { task_recall: false });
  for (const who of [outside, bound]) {
    assert.deepEqual([await f.texts({ card_id: VENUE }, who), await f.texts({ situation: at("1") }, who)], [["到处用的"], ["到处用的"]], who.consumer);
    assert.equal((await f.service.recall(who, {})).directory!.cards[0]!.count, 1);
  }
  assert.deepEqual((await f.service.recall(person("here"), { card_id: VENUE }, { readMode: "explicit" })).items.map(one => one.text), ["项目里的", "到处用的"]);
});
