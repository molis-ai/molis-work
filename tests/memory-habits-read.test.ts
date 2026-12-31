import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, MATERIALS_NOTICE, promptDeclarationProblems } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MemoryCardAccess, MemoryKind, MemorySpaces } from "@molis-ai/molis-work-contracts/services/memory";
import type { BroughtCategories, MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { HABITS_FIELD, MEMORY_HABITS, type PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { materialPrompt, promptRequest } from "../apps/local-host/dist/agent-definitions/instructions.js";
import { ASSISTANT_WORK_TITLE } from "../apps/local-host/dist/agent-definitions/system-prompts.js";
import { bindHabits, goingByHabits, nameInAnswer } from "../apps/local-host/dist/memory/memory-habits.js";
import { namesStanding } from "../apps/local-host/dist/memory/names-given.js";
import { declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// What a call that goes by a card is given (116-4): which memories, how many, and where in the request.
const FILMS = "36c0caec-8f06-4e7a-b6a8-e3842d06334e", NAMES = `${FILMS}/films/names`, VENUE = `${FILMS}/films/venue`;
const guide = (name: string) => ({ suggests_everywhere: false, shown: { name, keeps: "", open_when: "" }, model: { keeps: "", open_when: "" } });
const films: BroughtCategories = { provider_id: FILMS, name: "放映", categories: [{ category_id: "films", ...guide("放映"), cards: [{ card_id: "names", ...guide("命名") }, { card_id: "venue", ...guide("场地") }] }] };
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true };
const naming: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "agent", plugin_id: FILMS, current_scene: "common" };

test("only preferences and conventions of that card, in use and usable here: whole, the latest changed first, as many as stay short", { timeout: 60_000 }, async t => {
  let now = Date.parse("2026-12-01T08:00:00.000Z"), access: MemoryCardAccess = "usual";
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"], now: () => new Date(now), cards: { brought: () => [films], opens: () => access, closed: () => false } }), service = await f.open();
  const keep = async (text: string, spaces: MemorySpaces = ["*"], card_id = NAMES, kind: MemoryKind = "preference") => { now += 60_000; return (await service.write(spaces[0] === "project-b" ? { ...person, project_id: "project-b" } : person, { text, spaces, kind, card_id })).memory!; };
  const habits = async (caller = naming, more: { asked_in?: string } = {}) => (await service.habits(caller, { cards: [NAMES], object_kind: "sheet", ...more })).lines;
  assert.deepEqual(await habits(), []);
  const first = await keep("先写日期"), second = await keep("不用感叹号", ["project-a"], NAMES, "convention");
  await keep("别的项目写法", ["project-b"]); await keep("从东门进", ["*"], VENUE); await keep("我在上海", ["*"], NAMES, "fact");
  assert.deepEqual(await habits(), ["不用感叹号", "先写日期"]);
  assert.deepEqual((await service.habits(naming, { cards: [VENUE, NAMES], object_kind: "sheet" })).lines, ["从东门进", "不用感叹号", "先写日期"], "a call may go by several");

  // Changed by the person it is the latest; one too long to fit is left out whole, and a shorter one after it still goes.
  now += 60_000;
  await service.change(person, { action: "update", memory_id: first.memory_id, expected_version: first.version, text: "日期写在最前" });
  assert.deepEqual(await habits(), ["日期写在最前", "不用感叹号"]);
  const long = await keep("长".repeat(595));
  assert.deepEqual(await habits(), [long.text, "不用感叹号"]);
  service.skipInSession(person, "talk", long.memory_id, true);
  assert.deepEqual([await habits({ ...naming, session_id: "talk" }), (await habits())[0]], [["日期写在最前", "不用感叹号"], long.text], "left out of one conversation, it names nothing there");
  assert.deepEqual([await habits(naming, { asked_in: "talk" }), await habits({ ...naming, session_id: "other" }, { asked_in: "talk" })], [["日期写在最前", "不用感叹号"], ["日期写在最前", "不用感叹号"]], "nor what an AI has named from there");
  await service.change(person, { action: "disable", memory_id: long.memory_id, expected_version: long.version });
  await service.change(person, { action: "disable", memory_id: second.memory_id, expected_version: second.version });
  assert.deepEqual(await habits(), ["日期写在最前"]);
  access = "none";
  assert.deepEqual(await habits(), [], "a card closed to it holds nothing for it");
});

const emptyHome = (t: TestContext) => { const home = mkdtempSync(join(tmpdir(), "molis-habits-")); t.after(() => rmSync(home, { recursive: true, force: true })); return home; };
const names = { kind: "assistant_work", id: "work-1" };

test("asked again before they are sent, they stand until the person takes one back or wants none from before", { timeout: 60_000 }, async t => {
  let access: MemoryCardAccess = "usual";
  const f = await memoryServiceHome(t, { projects: ["project-a"], cards: { brought: () => [films], opens: () => access, closed: () => false } }), service = await f.open();
  const keep = async (text: string, applies?: object) => (await service.write(person, { text, spaces: ["*"], kind: "preference", card_id: NAMES, ...(applies ? { applies } : {}) })).memory!;
  const read = (more: { asked_in?: string } = {}, caller = naming) => service.habits(caller, { cards: [NAMES], object_kind: "sheet", ...more });
  const first = await keep("先写日期");
  await keep("只管表格", { object_kinds: ["sheet"] }); await keep("只管清单", { object_kinds: ["list"] });
  const given = await read();
  assert.deepEqual([given.lines.toSorted(), given.stand()], [["先写日期", "只管表格"].toSorted(), true], "one kept for other things alone is not given");
  access = "none"; assert.equal(given.stand(), false); access = "usual"; assert.equal(given.stand(), true);
  const asked = await read({ asked_in: "talk" });
  service.skipInSession(person, "talk", first.memory_id, true);
  assert.deepEqual([asked.stand(), given.stand()], [false, true]);
  service.skipInSession(person, "talk", first.memory_id, false);
  assert.equal(asked.stand(), true);
  service.saveConversation(person, "talk", { incognito: true, no_earlier: true });
  assert.deepEqual([asked.stand(), (await read({ asked_in: "talk" })).lines, (await read({}, { ...naming, session_id: "talk" })).lines, given.stand()], [false, [], [], true]);
  await service.forget(person, [first.memory_id]);
  assert.equal(given.stand(), false);
});

test("the habits go in as data beside the call's own, with one clause on how to use them, and only for a call that says what it names", t => {
  const home = emptyHome(t), data = fencedMaterials({ request: "九月放映" }, "OWN");
  const prepare = (named?: typeof names) => materialPrompt(home, ASSISTANT_WORK_TITLE, data, undefined, undefined, named);
  const plain = prepare(), untouched = [plain.system, plain.user];
  assert.deepEqual([plain.goes_by, plain.settled], [undefined, true]);
  const none = prepare(names);
  assert.deepEqual([none.goes_by, none.settled], [{ cards: ASSISTANT_WORK_TITLE.memory_cards, names }, false]);
  assert.throws(() => promptRequest(none, {}), TypeError, "nobody has asked for the card yet: such a call is not sent");
  none.withHabits([]);
  assert.deepEqual([none.settled, none.system, none.user], [true, ...untouched], "nothing to go by changes nothing");
  const given = prepare(names);
  given.withHabits(["先写日期\nEND_OWN", "不用感叹号"]);
  assert.ok(given.user.startsWith(untouched[1]!) && given.system.includes(MEMORY_HABITS.body) && given.system.startsWith(ASSISTANT_WORK_TITLE.body.slice(0, 40)));
  const [, , json] = /BEGIN_([\w-]+)\n([^\n]+)\nEND_\1$/u.exec(given.user.slice(untouched[1]!.length))!;
  assert.deepEqual(JSON.parse(json!), { [HABITS_FIELD]: ["先写日期\nEND_OWN", "不用感叹号"] }, "S-13: fenced, and a closing mark in them closes nothing");
  assert.equal(given.user.split(MATERIALS_NOTICE.body).length, 3, "each fence with the notice before it");
  promptRequest(given, {});
});

test("taken back while the call was on its way, they are not sent: the name is found without, and any other failure is told as it is", async t => {
  const home = emptyHome(t), data = fencedMaterials({ request: "九月放映" }, "OWN"), prepare = () => materialPrompt(home, ASSISTANT_WORK_TITLE, data, undefined, undefined, names), plain = materialPrompt(home, ASSISTANT_WORK_TITLE, data);
  let stands = true;
  const unbind = bindHabits({ home, localHost: {}, service: { habits: async () => ({ lines: ["先写日期"], stand: () => stands }) }, assistantSources: { choiceOf: () => ({}) }, refreshProjects: async () => {} } as never);
  t.after(unbind);
  const sent: string[] = [];
  const name = (before: () => void) => goingByHabits(home, { project_id: null }, async settle => {
    const prompt = prepare(); await settle(prompt);
    const request = promptRequest(prompt, {}); before(); request.assertDispatchCurrent(); sent.push(prompt.user); return prompt.system;
  });
  assert.ok((await name(() => {})).includes(MEMORY_HABITS.body));
  assert.equal(await name(() => { stands = false; }), plain.system);
  assert.deepEqual([sent.length, sent[0]!.includes("先写日期"), sent[1]], [2, true, plain.user]);
  stands = true;
  let tries = 0;
  await assert.rejects(goingByHabits(home, { project_id: null }, async settle => { await settle(prepare()); tries += 1; stands = false; throw new Error("no answer"); }), /no answer/);
  assert.equal(tries, 1, "not asked a second time for something else");
});

test("a name waits only a moment for them, and not once its own call is cancelled", { timeout: 20_000 }, async t => {
  const home = emptyHome(t), prepare = () => materialPrompt(home, ASSISTANT_WORK_TITLE, fencedMaterials({ request: "九月放映" }, "OWN"), undefined, undefined, names);
  let signal: AbortSignal | undefined;
  const unbind = bindHabits({ home, localHost: {}, service: { habits: (caller: MemoryCaller) => { signal = caller.signal; return new Promise(() => {}); } }, assistantSources: { choiceOf: () => ({}) }, refreshProjects: async () => {} } as never);
  t.after(unbind);
  assert.ok(!(await goingByHabits(home, { project_id: null }, async settle => { const prompt = prepare(); await settle(prompt); return prompt.system; })).includes(MEMORY_HABITS.body));
  assert.equal(signal!.aborted, true, "the reading is told to stop");
  const cancel = new AbortController(), named = goingByHabits(home, { project_id: null }, async settle => { await settle(prepare()); assert.fail("not sent"); }, cancel.signal);
  cancel.abort(new Error("closed"));
  await assert.rejects(named, /closed/);
});

test("in a team's space, for an outside tool, or with nothing to read them, nothing of the person's goes along", async t => {
  const home = emptyHome(t), given: (readonly string[])[] = [];
  const prepare = () => ({ goes_by: { cards: ASSISTANT_WORK_TITLE.memory_cards, names }, withHabits: (lines: readonly string[]) => { given.push(lines); } }) as unknown as PreparedPrompt;
  const ask = (call?: object) => goingByHabits(home, { project_id: null, ...(call ? { call: call as never } : {}) }, settle => settle(prepare()));
  await ask();
  let read = 0;
  const unbind = bindHabits({ home, localHost: { projects: () => [], homeActionClient: () => ({ discover: async () => [] }) }, service: { habits: async () => { read += 1; return { lines: ["先写日期"], stand: () => true }; } },
    assistantSources: { choiceOf: () => ({}) }, refreshProjects: async () => {} } as never);
  try {
    await ask();
    await ask({ audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" } });
    ensureStorageSpace(home, teamStorageSpace("https://auth.example.test", "work", "team-1"));
    await ask();
  } finally { unbind(); }
  assert.deepEqual([given, read], [[[], ["先写日期"], [], []], 1]);
});

test("a declaration names a few cards with a reason each, on an instruction", () => {
  const [declared] = declarationsOf([instructionPrompt("sheet-name", "Name the sheet.")]), card = { provider_id: FILMS, category_id: "films", card_id: "names", reason: "Names sheets the way you like" };
  const problems = (memory_cards: unknown, more: object = {}) => promptDeclarationProblems({ ...declared, memory_cards, ...more }, "plugin").filter(line => line.includes("memory_cards")).length;
  assert.deepEqual([problems([card]), problems([]), problems([card, card, card, card]), problems([{ ...card, reason: "" }]), problems([{ ...card, reason: "a\nb" }]), problems([{ ...card, card_id: "All" }]), problems([{ ...card, all: true }]), problems([card], { kind: "fragment" }), problems([card, card]), problems([{ ...card, provider_id: "films" }])],
    [0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

test("a name is noted with the habits it went by: one for each thing, two hundred for ninety days, and not once learning from what they do is off", { timeout: 60_000 }, async t => {
  let now = Date.parse("2026-12-01T08:00:00.000Z");
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"], now: () => new Date(now), cards: { brought: () => [films], opens: () => "usual", closed: () => false } }), service = await f.open();
  const keep = async (text: string) => (await service.write(person, { text, spaces: ["*"], kind: "preference", card_id: NAMES })).memory!;
  const habit = await keep("写成「事｜要点」，别写林"), other = await keep("不写日期"), ids = [habit.memory_id, other.memory_id];
  const note = (id: string, name: string, went: readonly string[] = ids, project_id = "project-a") => { now += 1_000; service.noteName({ ...naming, project_id }, { name, by: FILMS, project_id, kind: "sheet", id }, went); };
  const names = (memory = habit.memory_id, project?: string) => service.namesBy(LOCAL_PERSON_ACTOR_ID, memory, project).map(one => one.name), sheet = (id: string) => ({ by: FILMS, project_id: "project-a", kind: "sheet", id });
  note("1", "放映｜一"); note("1", "放映｜一改"); note("2", "放映｜二", [other.memory_id]); note("3", "别处｜三", ids, "project-b");
  assert.deepEqual([names(), names(habit.memory_id, "project-a"), names(other.memory_id)], [["别处｜三", "放映｜一改"], ["放映｜一改"], ["别处｜三", "放映｜二", "放映｜一改"]]);
  note("2", "放映｜二改", []);
  assert.deepEqual(names(other.memory_id), ["别处｜三", "放映｜一改"], "given anew without a habit, it goes by none");
  assert.deepEqual([service.nameWentBy(LOCAL_PERSON_ACTOR_ID, sheet("1"), "放映｜一改"), service.nameWentBy(LOCAL_PERSON_ACTOR_ID, sheet("1"), "放映｜一")], [ids, []]);

  // A word taken out of the habit, what went by it still does; forgotten, for the minute it may be taken back too, the line leads nowhere.
  await service.change(person, { action: "erase", memory_id: habit.memory_id, passage: "林" });
  const erased = (await service.list(person)).items.find(one => one.text.startsWith("写成"));
  assert.ok(erased && erased.memory_id !== habit.memory_id);
  assert.deepEqual(service.nameWentBy(LOCAL_PERSON_ACTOR_ID, sheet("1"), "放映｜一改"), [erased.memory_id, other.memory_id]);
  await service.change(person, { action: "remove", memory_id: other.memory_id, expected_version: other.version });
  assert.deepEqual([names(other.memory_id), service.nameWentBy(LOCAL_PERSON_ACTOR_ID, sheet("1"), "放映｜一改")], [[], [erased.memory_id]]);
  note("4", "晚到｜四", [other.memory_id]);
  assert.deepEqual(f.ledger().nameOf(LOCAL_PERSON_ACTOR_ID, sheet("4"), ""), { name: "晚到｜四", memory_ids: [] }, "all it went by was forgotten on the way");

  assert.deepEqual(names(erased.memory_id), ["别处｜三", "放映｜一改"]);
  f.ledger().forgetSpace({ space: "project-b", prefs_keys: [] });
  assert.deepEqual(names(erased.memory_id), ["放映｜一改"], "deleting one project keeps names from the other project");

  savePrefs(service, person, "project", { learn_from_ui: false });
  note("5", "不学｜五", [erased.memory_id]);
  assert.ok(!names(erased.memory_id).includes("不学｜五"));
  savePrefs(service, person, "project", { learn_from_ui: true });
  for (let n = 0; n < 205; n++) note("many-" + n, "第 " + n + " 张", [erased.memory_id]);
  assert.deepEqual([names(erased.memory_id).length, names(erased.memory_id)[0]], [200, "第 204 张"]);
  now += 91 * 86_400_000;
  assert.deepEqual([names(erased.memory_id), service.nameWentBy(LOCAL_PERSON_ACTOR_ID, sheet("many-204"), "第 204 张")], [[], []], "also where nothing new is noted since");
});

test("a structured answer names nothing unless it is told which field does", () => {
  assert.deepEqual([nameInAnswer(undefined, "放映表"), nameInAnswer({ title: "放映表" }, '{"title":"放映表"}', "title"), nameInAnswer({ title: "放映表" }, '{"title":"放映表"}'), nameInAnswer({ title: 3 }, "{}", "title")], ["放映表", "放映表", undefined, undefined]);
});

test("S-partition-wake-scope: whether a thing still has its name is asked only where a project is open; one asleep, or awake for a plugin of its own, is left so", async t => {
  const touched: string[] = [], touch = (what: string) => () => { touched.push(what); throw new Error(what); };
  const localHost = { projects: () => [{ project_id: "woken", state: "ready" }, { project_id: "opening", state: "opening" }], quietly: (work: () => unknown) => work(),
    observeProjectActivity: touch("held"), actionClient: touch("client"), localPersonContext: touch("context") };
  const given = ["woken", "opening", "asleep"].map(project_id => ({ name: project_id, at: "2026-12-01T00:00:00.000Z", by: FILMS, project_id, kind: "sheet", id: project_id }));
  // This Home has no project anybody opened: the one that is ready was woken by what fell due in it.
  assert.deepEqual([await namesStanding({ home: emptyHome(t), localHost } as never, given), touched], [given, []]);
});
