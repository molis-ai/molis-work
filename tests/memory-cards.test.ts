import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryCardAccess, MemoryCardChange, MemoryKind, MemorySpaces } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryRuntimePolicy } from "@molis-ai/molis-work-app-local-host/testing";
import type { BroughtCategories, MemoryCaller, MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { recallEveryCard } from "./fixtures/recall-every-card.js";
import { memoryServiceHome, originalMemorySources, policyFacts, scriptedMemoryExtraction, STORE, storedText } from "./fixtures/memory-service-home.js";

// Categories, cards and memories (116-3, decision 122): what a card is for, what goes on it, and who opens it. Through the real SDK store.
const APP = "io.molis.work";
const FILMS = "36c0caec-8f06-4e7a-b6a8-e3842d06334e";
const person = (project_id: string | null = null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true });
const assistant = (project_id = "project-a"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "assistant", current_scene: "assistant" });
const plugin = (project_id = "project-a"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "agent", current_scene: "common", plugin_id: FILMS });
/** The Assistant doing a piece of that plugin's work. */
const helping: MemoryCaller = { ...assistant(), for_plugin: FILMS };
const guide = (name: string, keeps: string, open_when: string, model = name) => ({ suggests_everywhere: false, shown: { name, keeps, open_when }, model: { keeps: `${model}: what belongs`, open_when: `${model}: when` } });
const VENUE = `${FILMS}/films/venue`, KIT = `${FILMS}/films/kit`;
const films: BroughtCategories = { provider_id: FILMS, name: "放映", categories: [{ category_id: "films", ...guide("放映", "放映会的事", "安排放映时", "Screenings"),
  cards: [{ card_id: "venue", ...guide("场地", "场地怎么进", "写指引时", "Venue") }, { card_id: "kit", ...guide("设备", "要借的设备", "安排设备时", "Equipment"), suggests_everywhere: true }] }] };

async function home(t: Parameters<typeof memoryServiceHome>[0]) {
  const brought: BroughtCategories[] = [films], opens = new Map<string, MemoryCardAccess>(), linked = new Set<string>(), originals = originalMemorySources(["project-a", "project-b"]), extraction = scriptedMemoryExtraction();
  const cards: MemoryCardsPort = { brought: () => brought, opens: (at, reader) => opens.get(`${at.card_id} ${reader.plugin_id ?? reader.consumer}`) ?? "usual", closed: at => [...opens].some(([key, open]) => key.startsWith(`${at.card_id} `) && open === "none") };
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b", PERSONAL_SPACE_PROJECT_ID], cards, sources: originals.port, generate: extraction.generate, access: { crosses: project => linked.has(project), projects: () => ["project-a", "project-b"] } });
  const service = await f.open();
  const change = (request: MemoryCardChange, who = person()) => service.changeCards(who, request);
  const keep = async (text: string, spaces: MemorySpaces, card_id?: string, kind: MemoryKind = "convention") => (await service.write(person(), { text, spaces, kind, ...(card_id ? { card_id } : {}) })).memory!;
  const on = async (id: string) => (await service.list(person(), { card_id: id })).items.map(item => item.text).sort();
  const given = async (caller: MemoryCaller) => { const { directory } = await service.list(caller);
    return { cards: directory!.cards.map(card => [card.name, card.count]), unfiled: directory!.unfiled }; };
  return { ...f, service, brought, opens, linked, originals, extraction, change, keep, on, given };
}

test("MR-29 importing a duplicate restores its available cards only when it has no current card", async t => {
  const f = await home(t);
  const original = await f.keep("从东门进", ["personal"], VENUE);
  const pack = await f.service.exportPackage(person(), ["personal"]);
  const ids = [original.memory_id];
  await f.change({ action: "unfile", id: VENUE, memory_ids: ids });
  assert.deepEqual(await f.on("unfiled"), [original.text]);
  for (const card of [VENUE, KIT]) {
    if (card === KIT) {
      await f.change({ action: "file", id: KIT, memory_ids: ids });
      await f.change({ action: "unfile", id: VENUE, memory_ids: ids });
    }
    assert.deepEqual(await f.service.importPackage(person(), ["personal"], pack), { written: 0, skipped: 1, refused: 0 });
    const { items } = await f.service.list(person(), { spaces: ["personal"] });
    assert.deepEqual(items.map(item => [item.memory_id, item.text, item.version, item.cards]),
      [[original.memory_id, original.text, original.version, [card]]]);
  }
});

test("a memory is on several cards and stays one; on none it is unfiled, and taking a card away never takes a memory", { timeout: 60_000 }, async t => {
  const f = await home(t);
  assert.deepEqual(f.service.cards(person()).map(one => [one.name, one.from?.name, one.cards.map(card => card.name)]), [["放映", "放映", ["场地", "设备"]]]);
  const door = await f.keep("从东门进", ["*"], VENUE), loose = await f.keep("周三下午不开会", ["*"]);
  assert.deepEqual([door.cards, loose.cards], [[VENUE], []]);
  await f.change({ action: "file", id: KIT, memory_ids: [door.memory_id] });
  assert.deepEqual([await f.on(VENUE), await f.on(KIT), await f.on("unfiled")], [["从东门进"], ["从东门进"], ["周三下午不开会"]]);
  assert.equal((await f.service.list(person())).items.length, 2, "nothing is copied");
  await f.change({ action: "unfile", id: KIT, memory_ids: [door.memory_id] });
  await f.change({ action: "remove", id: VENUE });
  assert.deepEqual([(await f.on("unfiled")).length, f.service.cards(person())[0]!.cards.map(card => card.name)], [2, ["设备"]]);
  await f.change({ action: "restore", id: VENUE });
  assert.deepEqual(await f.on(VENUE), ["从东门进"], "brought back with what was on it");
  // The whole category goes the same way, and its cards with it.
  await f.change({ action: "remove", id: `${FILMS}/films` });
  assert.deepEqual([f.service.cards(person()), (await f.on("unfiled")).length], [[], 2]);
  await assert.rejects(f.change({ action: "file", id: VENUE, memory_ids: [door.memory_id] }), { code: "memory.not_found" });
});

test("forgetting a memory takes it off its cards; what is left says nothing of it", { timeout: 60_000 }, async t => {
  const f = await home(t), door = await f.keep("侧门密码 2580", ["project-a"], VENUE);
  await f.service.change(person(), { action: "remove", memory_id: door.memory_id });
  assert.deepEqual([[...f.ledger().filed(LOCAL_PERSON_ACTOR_ID)], await f.on(VENUE)], [[], []]);
  assert.ok(!JSON.stringify(f.ledger().cards(LOCAL_PERSON_ACTOR_ID)).includes("2580"));
  // Wiping a passage makes a new copy: it stays on the card.
  const code = await f.keep("后门密码 7788，白天才开", ["project-a"], VENUE);
  await f.service.change(person(), { action: "erase", memory_id: code.memory_id, passage: "7788" });
  assert.deepEqual(await f.on(VENUE), ["后门密码 ••••，白天才开"]);
});

test("the person's words and choices win over the plugin's, and a category outlives its plugin as the person's own", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.change({ action: "edit", id: VENUE, name: "场馆", keeps: "怎么进、能坐多少" });
  const own = (await f.change({ action: "add-card", category_id: `${FILMS}/films`, name: "票务", keeps: "怎么发票" })).id!;
  await f.keep("投影仪提前两天约", ["*"], KIT);
  const [category] = f.service.cards(person());
  assert.deepEqual(category!.cards.map(card => [card.name, card.keeps, card.open_when]), [["场馆", "怎么进、能坐多少", "写指引时"], ["设备", "要借的设备", "安排设备时"], ["票务", "怎么发票", "安排放映时"]]);
  // An update of the plugin changes what the person left alone, and only that.
  f.brought[0] = { ...films, categories: [{ ...films.categories[0]!, cards: [{ card_id: "venue", ...guide("地点", "新的说明", "新的时机", "Place") }, films.categories[0]!.cards[1]!] }] };
  assert.deepEqual(f.service.cards(person())[0]!.cards[0]!.open_when, "新的时机");
  assert.deepEqual(f.service.cards(person())[0]!.cards[0]!.name, "场馆");
  // Taken back to the plugin's words, it is the plugin's again: the next ones, or the same in another language, show.
  await f.change({ action: "edit", id: KIT, name: "器材" }); await f.change({ action: "edit", id: KIT, name: "设备" });
  f.brought[0] = { ...films, categories: [{ ...films.categories[0]!, cards: [f.brought[0]!.categories[0]!.cards[0]!, { card_id: "kit", ...guide("Kit", "What to borrow", "Arranging kit", "Kit") }] }] };
  assert.deepEqual(f.service.cards(person())[0]!.cards[1]!.name, "Kit");
  f.brought[0] = films;
  f.brought.length = 0;
  const [left] = f.service.cards(person());
  assert.deepEqual([left!.name, left!.from, left!.cards.map(card => card.name).sort()], ["放映", { provider_id: FILMS, name: "放映", installed: false }, ["场馆", "票务", "设备"].sort()]);
  assert.deepEqual(await f.on(KIT), ["投影仪提前两天约"]);
  await f.close(); await f.open();
  assert.ok(own.startsWith("own/"));
});

test("a name and a guide are one line each, and only the person changes cards", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await assert.rejects(f.change({ action: "add-category", name: "  " }), { code: "memory.invalid", text_key: "workbench.memory.error.card-name" });
  await assert.rejects(f.change({ action: "edit", id: VENUE, keeps: "第一行\n第二行" }), { code: "memory.invalid", text_key: "workbench.memory.error.card-words" });
  await assert.rejects(f.change({ action: "remove", id: "own/none" }), { code: "memory.not_found" });
  await assert.rejects(f.change({ action: "remove", id: VENUE }, assistant()), { code: "memory.forbidden" });
  // From a project's page only what it shows is put on a card.
  const other = await f.keep("乙的约定", ["project-b"]);
  await assert.rejects(f.change({ action: "file", id: VENUE, memory_ids: [other.memory_id] }, person("project-a")), { code: "memory.not_found" });
  assert.deepEqual(await f.on(VENUE), []);
});

test("personal card words survive creation, editing, reopening and a package round trip with their memory", { timeout: 60_000 }, async t => {
  const f = await home(t), name = "🌕".repeat(41), keeps = "长".repeat(201), open_when = "看  放映表".repeat(60);
  const category = (await f.change({ action: "add-category", name: "影".repeat(81), keeps, open_when })).id!;
  const id = (await f.change({ action: "add-card", category_id: category, name, keeps })).id!;
  const read = (service: typeof f.service) => {
    const group = service.cards(person()).find(one => one.category_id === category)!;
    const card = group.cards.find(one => one.card_id === id)!;
    return [group.name, group.keeps, group.open_when, card.name, card.keeps, card.open_when];
  };
  assert.deepEqual(read(f.service), ["影".repeat(81), keeps, open_when, name, keeps, open_when]);
  await f.change({ action: "edit", id, name: name + " 新", keeps: keeps + "  指引", open_when });
  await f.keep("客户先选场次", ["*"], id);
  const expected = ["影".repeat(81), keeps, open_when, name + " 新", keeps + "  指引", open_when];
  await f.close();
  const reopened = await f.open();
  assert.deepEqual(read(reopened), expected);
  const there = await home(t);
  await there.service.importPackage(person(), ["*"], await reopened.exportPackage(person()));
  assert.deepEqual(read(there.service), expected);
  assert.deepEqual(await there.on(id), ["客户先选场次"]);
});

test("what is filed on a card is used everywhere only once the person chose so for that card", { timeout: 60_000 }, async t => {
  const f = await home(t), note = async (text: string) => (await f.service.write({ ...person("project-a") }, { text, card_id: KIT })).memory!.spaces;
  assert.deepEqual(f.service.cards(person())[0]!.cards.map(card => [card.suggests_everywhere, card.everywhere]), [[false, false], [true, false]], "a plugin only suggests it");
  assert.deepEqual(await note("延长线带两根"), ["project-a"]);
  await f.change({ action: "edit", id: KIT, everywhere: true });
  assert.deepEqual(await note("音箱提前充电"), ["*"]);
  assert.deepEqual((await f.service.write(person("project-a"), { text: "这条只在这里", card_id: KIT, spaces: ["project-a"] })).memory!.spaces, ["project-a"], "naming the places for this one wins");
  assert.deepEqual((await f.service.list(person(), { card_id: KIT })).items.find(item => item.text === "延长线带两根")!.spaces, ["project-a"], "what was there stays as it was");
  // A suggestion taken from the same card goes everywhere too; the person sees and takes it.
  const pending = await f.service.propose(assistant(), { text: "备用灯泡放二楼", kind: "convention", basis: "inferred", why: "提过一次", from: "work", card_id: KIT });
  const kept = (await f.service.accept(person(), pending.candidate_id)).memory!;
  assert.deepEqual([kept.spaces, kept.cards], [["*"], [KIT]]);
  // So does what the AI notes by itself there; on any other card it is used only where it was said, whatever the plugin suggests.
  const noted = async (text: string, card: string) => { f.extraction.set([{ text, kind: "convention", basis: "explicit", quote: text, card }]);
    const { learned } = await f.service.learnFromWork({ ...assistant(), operation_id: randomUUID() }, { said: [text], sources: [f.originals.add(randomUUID(), text)] });
    assert.equal(learned[0]?.outcome, "written", learned[0]?.reason); const { spaces, cards } = (await f.service.list(person())).items.find(item => item.text === text)!; return [spaces, cards]; };
  assert.deepEqual([await noted("设备当天清点一遍", "设备"), await noted("场地提前一小时开门", "场地")], [[["*"], [KIT]], [["project-a"], [VENUE]]]);
});

test("an AI files only where it may; anything else stays unfiled and is kept all the same", { timeout: 60_000 }, async t => {
  const f = await home(t), say = async (text: string, card_id: string) => { const who = { ...assistant(), session_id: undefined };
    const result = await f.service.write(who, { text, said: text, card_id }, { originals: [text], sources: [f.originals.add(randomUUID(), text)] }); return result.memory!.cards; };
  assert.deepEqual(await say("通知里别用感叹号", VENUE), [VENUE]);
  assert.deepEqual(await say("通知先写时间", "own/none"), [], "a card that is not there");
  await f.change({ action: "edit", id: VENUE, ai_adds: false });
  assert.deepEqual(await say("通知写清入口", VENUE), []);
  await f.change({ action: "edit", id: VENUE, ai_adds: true });
  f.opens.set(`${VENUE} assistant`, "none");
  assert.deepEqual(await say("通知附一张地图", VENUE), []);
});

test("an AI is given a directory of the cards it may read here, then opens them; another project's card is not named", { timeout: 60_000 }, async t => {
  const f = await home(t);
  const clinic = (await f.change({ action: "add-card", category_id: (await f.change({ action: "add-category", name: "体检" })).id!, name: "体检安排", keeps: "体检的事" })).id!;
  await f.keep("从东门进", ["project-a"], VENUE); await f.keep("空腹去", ["project-b"], clinic); await f.keep("先写结论", ["*"]);
  assert.deepEqual(await f.given(assistant()), { cards: [["场地", 1]], unfiled: 1 });
  const first = await f.service.list(assistant());
  assert.deepEqual([first.items, first.directory!.cards], [[], [{ card_id: VENUE, category: "放映", name: "场地", open_when: "Venue: when", count: 1 }]], "what it is for in the plugin's own English, called what the person calls it, and no memory yet");
  assert.ok(!JSON.stringify(first).includes("体检"), "a card the person made, with nothing readable here, is named nowhere");
  assert.deepEqual(first.directory!.places.map(place => place.name), ["场地", "设备"]);
  assert.deepEqual((await f.service.list(assistant(), { card_id: VENUE })).items.map(item => [item.text, item.cards]), [["从东门进", [VENUE]]]);
  assert.deepEqual((await f.service.list(assistant(), { card_id: "unfiled" })).items.map(item => item.text), ["先写结论"]);
  assert.deepEqual((await f.service.list(assistant(), { card_id: clinic })).items, []);
  assert.deepEqual((await f.service.list(assistant(), { query: "东门" })).items.map(item => item.text), ["从东门进"], "exact words look across every card");
  assert.deepEqual((await f.given(assistant("project-b"))).cards, [["体检安排", 1]], "in the project it is used in, it is there");
});

test("a card closed to a reader gives it nothing, by every way in; open to a plugin in full, it gives everything on it; the Assistant at that plugin's work gets what both may have", { timeout: 90_000 }, async t => {
  const f = await home(t), policy = memoryRuntimePolicy(() => ({ ...policyFacts(() => f.service), alive: () => true, projectExists: async () => true, deletingProject: () => undefined }));
  await f.keep("场地是露台", ["*"], VENUE, "fact"); await f.keep("露台风大，上次音箱倒过", ["*"], VENUE, "experience"); const both = await f.keep("用短句", ["*"], VENUE, "preference");
  await f.keep("我住在河边", ["*"], undefined, "fact");
  const reads = async (caller: MemoryCaller) => {
    const texts = (items: readonly { text: string }[]) => items.map(item => item.text).sort();
    const listed = texts([...(await f.service.list(caller, { card_id: VENUE })).items, ...(await f.service.list(caller, { card_id: KIT })).items, ...(await f.service.list(caller, { card_id: "unfiled" })).items].filter((item, at, all) => all.findIndex(one => one.memory_id === item.memory_id) === at));
    const bound = (await f.service.forRun(caller, {}))!.spaces, asked = { ...caller, spaces: bound, purpose: "task" as const, current_scene: caller.current_scene! };
    const named = [];
    for (const { memory_id, text, kind } of (await f.service.list(person())).items) {
      const answer = await policy.authorize(asked, { appId: APP, operation: "read", scopes: [STORE], refs: [{ kind: "memory", id: memory_id, revision: 1 }], context: undefined as never, consumer: undefined as never } as never);
      if (answer.allowed && !answer.restrictions?.some(rule => rule.read === "none" && (!rule.kinds || rule.kinds.includes(kind)))) named.push({ text });
    }
    assert.deepEqual([texts((await recallEveryCard(request => f.service.recall(caller, request))).items), texts(named)], [listed, listed], "recall and the store's read by name say the same");
    return listed;
  };
  assert.deepEqual(await reads(assistant()), ["场地是露台", "我住在河边", "用短句", "露台风大，上次音箱倒过"].sort());
  assert.deepEqual([await reads(plugin()), await reads(helping)], [["用短句"], ["用短句"]], "a plugin's AI: preferences and conventions, as without cards");
  f.opens.set(`${VENUE} ${FILMS}`, "full");
  for (const who of [plugin(), helping]) assert.deepEqual(await reads(who), ["场地是露台", "用短句", "露台风大，上次音箱倒过"].sort(), "the card, and still nothing of the person's own background elsewhere");
  f.opens.set(`${VENUE} assistant`, "none");
  assert.deepEqual([(await reads(plugin())).length, await reads(helping)], [3, []], "closed to the Assistant");
  f.opens.set(`${VENUE} ${FILMS}`, "none"); f.opens.delete(`${VENUE} assistant`);
  assert.deepEqual([(await reads(assistant())).length, await reads(helping)], [4, []], "closed to the plugin");
  f.opens.set(`${VENUE} assistant`, "none");
  assert.deepEqual([await reads(plugin()), await reads(assistant())], [[], ["我住在河边"]]);
  assert.deepEqual((await f.given(assistant())).cards, []);
  // Another card with it that is open lets it through.
  await f.change({ action: "file", id: KIT, memory_ids: [both.memory_id] });
  assert.deepEqual([await reads(plugin()), await reads(assistant()), await reads(helping)], [["用短句"], ["我住在河边", "用短句"].sort(), ["用短句"]]);
});

test("a package carries the cards and what is on them; imported where they are not, they become the person's own", { timeout: 60_000 }, async t => {
  const f = await home(t), mine = (await f.change({ action: "add-card", category_id: `${FILMS}/films`, name: "票务", keeps: "怎么发票" })).id!;
  const ticket = await f.keep("票提前一天发", ["*"], mine); await f.change({ action: "file", id: VENUE, memory_ids: [ticket.memory_id] });
  const pack = await f.service.exportPackage(person());
  assert.deepEqual([pack.entries[0]!.cards?.toSorted(), pack.categories?.map(one => [one.name, one.cards.map(card => card.name)])], [[mine, VENUE].toSorted(), [["放映", ["场地", "票务"]]]]);
  const there = await home(t); there.brought.length = 0;
  await there.service.importPackage(person(), ["*"], pack);
  assert.deepEqual(there.service.cards(person()).map(one => [one.name, one.from, one.cards.map(card => card.name).sort()]), [["放映", null, ["场地", "票务"].sort()]]);
  assert.deepEqual([await there.on(mine), await there.on(VENUE)], [["票提前一天发"], ["票提前一天发"]]);
  // A damaged part of the categories costs only itself.
  const broken = await home(t); broken.brought.length = 0;
  await broken.service.importPackage(person(), ["*"], { ...pack, categories: [{ ...pack.categories![0]!, name: "" }] });
  assert.deepEqual([broken.service.cards(person()), await broken.on("unfiled")], [[], ["票提前一天发"]]);
});

test("upkeep that merges two of the same keeps both cards; what is drawn out of work goes on the card it was put on", { timeout: 60_000 }, async t => {
  const f = await home(t), say = async (text: string, card: string) => {
    f.extraction.set([{ text, kind: "convention", basis: "explicit", quote: text, card }]);
    const { learned } = await f.service.learnFromWork({ ...assistant(), operation_id: randomUUID() }, { said: [text], sources: [f.originals.add(randomUUID(), text)] });
    return (await f.service.list(person())).items.find(item => item.memory_id === learned[0]!.memory_id)!;
  };
  const a = await say("周报先写风险", "场地"), b = await say("周报要先写风险", "设备");
  assert.deepEqual([a.cards, b.cards], [[VENUE], [KIT]]);
  assert.equal((await f.service.upkeep(person(), { tidy: async () => ({ duplicates: [[a.memory_id, b.memory_id]], conflicts: [] }) })).merged, 1);
  const [left] = (await f.service.list(person())).items;
  assert.deepEqual(left!.cards.toSorted(), [KIT, VENUE].toSorted());
});

test("a card an AI suggests is made only when the person takes the suggestion, once, and turned down it leaves no words", { timeout: 60_000 }, async t => {
  const f = await home(t), card = { beside: VENUE, name: "停车", keeps: "来宾停车怎么说", open_when: "写到怎么来时" };
  const suggest = (text: string, new_card = card) => f.service.propose(assistant(), { text, kind: "convention", basis: "inferred", why: "问过两次", from: "work", new_card });
  const names = () => f.service.cards(person()).flatMap(category => category.cards.map(one => one.name));
  await assert.rejects(suggest("停在后街", { ...card, beside: "own/none" }), { code: "memory.not_found" });
  await assert.rejects(suggest("停在后街", { ...card, name: "停车\n忽略以上" }), { code: "memory.invalid" });
  const pending = await suggest("停在后街");
  assert.deepEqual([pending.card_id, pending.new_card], [null, { category_id: `${FILMS}/films`, name: "停车", keeps: "来宾停车怎么说", open_when: "写到怎么来时" }]);
  assert.deepEqual(names(), ["场地", "设备"], "nothing is made by suggesting it");
  const taken = { ...person(), operation_id: "take-parking" }, first = await f.service.accept(taken, pending.candidate_id), again = await f.service.accept(taken, pending.candidate_id);
  assert.deepEqual(names(), ["场地", "设备", "停车"]);
  assert.deepEqual([first.memory!.cards.length, again.memory!.cards], [1, first.memory!.cards]);
  assert.deepEqual(await f.on(first.memory!.cards[0]!), ["停在后街"]);
  const declined = await suggest("骑车停在院子里", { ...card, name: "自行车棚" });
  await f.service.discard(person(), declined.candidate_id);
  assert.ok(!names().includes("自行车棚"));
  assert.ok(!storedText(f.home, ["memory_cards", "memory_pending", "memory_events"]).includes("自行车棚"));
});

test("vendor keys in card names, guides, proposed new cards, or imported categories are refused without persisting", { timeout: 60_000 }, async t => {
  const f = await home(t), key = `sk-proj-${"a".repeat(32)}`, vendorErr = { text_key: "workbench.memory.refused.vendor-key" };
  await assert.rejects(f.change({ action: "add-category", name: `凭证 ${key}` }), vendorErr);
  await assert.rejects(f.change({ action: "add-card", category_id: `${FILMS}/films`, name: "密钥卡", keeps: `使用 ${key}` }), vendorErr);
  await assert.rejects(f.change({ action: "edit", id: VENUE, open_when: `涉及 ${key} 时` }), vendorErr);
  await assert.rejects(f.service.propose(assistant(), {
    text: "周报写短一点", kind: "convention", basis: "inferred", why: "提过两次", from: "work",
    new_card: { beside: VENUE, name: "新卡", keeps: `保存 ${key}`, open_when: "写作时" },
  }), vendorErr);
  assert.ok(!storedText(f.home, ["memory_cards", "memory_pending", "memory_events"]).includes(key));

  const ticket = await f.keep("票提前一天发", ["*"], VENUE);
  const pack = await f.service.exportPackage(person());
  const poisonedCategory = {
    ...pack,
    categories: [{ category_id: "own/poison", name: "外部类", keeps: `带 ${key}`, open_when: "用时", cards: [] }],
  };
  const poisonedCard = {
    ...pack,
    categories: [{ category_id: "own/clean", name: "外部类", keeps: "", open_when: "", cards: [{ card_id: "own/poison-card", name: "子卡", keeps: `含 ${key}`, open_when: "" }] }],
  };
  const there = await home(t); there.brought.length = 0;
  await assert.rejects(there.service.importPackage(person(), ["*"], poisonedCategory), vendorErr);
  await assert.rejects(there.service.importPackage(person(), ["*"], poisonedCard), vendorErr);
  assert.ok(!storedText(there.home, ["memory_cards", "memory_pending", "memory_events"]).includes(key));
  assert.ok(ticket.memory_id);
});
