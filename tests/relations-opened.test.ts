import assert from "node:assert/strict";
import test from "node:test";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectView } from "@molis-ai/molis-work-contracts/services/relations";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { type HabitMatter, openedTogether } from "../horizontal/mainline/dist/habits.js";
import { relationsRig } from "./fixtures/relations-rig.js";

/*
 * Two things in two matters that the person opens together (122-3 ⑦): found from when each was before them, and only where it is sure to be a habit.
 * The plugin whose notes are opened is one the platform has never heard of.
 */
const plan: ActionSubject = { kind: "note", id: "plan" }, list: ActionSubject = { kind: "note", id: "list" }, home: ActionSubject = { kind: "note", id: "home" };
/** A minute of a day in December, on the clock of this computer: a day is the person's own. */
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString();
const view = (id: string, day: number, hour: number, minute = 0, seconds = 30, surface = "notes"): ObjectView => ({ at: at(day, hour, minute), surface, id, seconds });

test("122-3 two things are said to be used together only when that is a habit, and of what is open every day nothing is", () => {
  const apart: HabitMatter[] = [{ item_id: "A", things: [plan] }, { item_id: "B", things: [list] }], days = [3, 9, 15], both = days.flatMap(day => [view("plan", day, 9), view("list", day, 9, 20)]);
  const found = (views: ObjectView[], matters = apart) => openedTogether(matters, [...views].sort((one, other) => one.at < other.at ? -1 : 1), ({ kind }) => kind === "talk").map(({ kind, a, b, habit }) => `${kind} ${a}-${b} ${habit!.days}`);
  const daily = Array.from({ length: 28 }, (_, day) => view("home", day + 1, 9, 10));
  const cases: [string, ObjectView[], HabitMatter[], string[]][] = [
    ["on three days, within half an hour", both, apart, ["together A-B 3"]],
    ["on two days", both.slice(0, 4), apart, []],
    ["three times on one day", [9, 12, 16].flatMap(hour => [view("plan", 3, hour), view("list", 3, hour, 10)]), apart, []],
    ["further apart than half an hour", days.flatMap(day => [view("plan", day, 9), view("list", day, 9, 31)]), apart, []],
    ["one was only passed by", days.flatMap(day => [view("plan", day, 9), view("list", day, 9, 20, 9)]), apart, []],
    ["passed by several times in one sitting, it was used", days.flatMap(day => [view("plan", day, 9), view("list", day, 9, 20, 5), view("list", day, 9, 25, 5)]), apart, ["together A-B 3"]],
    ["on less than half of the days they had either", [...both, ...[18, 19, 20, 21].map(day => view("plan", day, 9))], apart, []],
    ["on two evenings that went on past midnight", [3, 9].flatMap(day => [view("plan", day, 23, 50), view("list", day, 23, 55), view("plan", day + 1, 0, 10), view("list", day + 1, 0, 15)]), apart, []],
    ["on three of them", [3, 9, 15].flatMap(day => [view("plan", day, 23, 50), view("list", day, 23, 55), view("plan", day + 1, 0, 10), view("list", day + 1, 0, 15)]), apart, ["together A-B 3"]],
    ["one is open every day", [...days.map(day => view("plan", day, 9)), ...daily], [{ item_id: "A", things: [plan] }, { item_id: "B", things: [home] }], []],
    ["both are in one matter as well", both, [{ item_id: "A", things: [plan, list] }, { item_id: "B", things: [list] }], []],
    ["one is in two matters", both, [...apart, { item_id: "C", things: [list] }], []],
    ["one is in no matter", both, [{ item_id: "A", things: [plan] }, { item_id: "B", things: [] }], []],
    ["one is what a matter is itself", both, [{ item_id: "A", things: [plan] }, { item_id: "B", things: [list], itself: list }], []],
    ["one is a conversation", both, [{ item_id: "A", things: [plan] }, { item_id: "B", things: [{ kind: "talk", id: "list" }] }], []],
  ];
  for (const [what, views, matters, expected] of cases) assert.deepEqual(found(views, matters), expected, what);
  // They stand in the order the matters are in, whatever their ids are: that is how the page has them.
  for (const [first, then] of [["A", "B"], ["B", "A"]] as const) assert.deepEqual(found(both, [{ item_id: first, things: [plan] }, { item_id: then, things: [list] }]), [`together ${first}-${then} 3`]);
  // One was open the whole morning: the time that is told is the one the other was opened at.
  const long = days.flatMap(day => [...Array.from({ length: 180 }, (_, minute) => view("plan", day, 9, minute)), view("list", day, 11, 5)]);
  const [pair] = openedTogether(apart, long.sort((one, other) => one.at < other.at ? -1 : 1), () => false);
  assert.deepEqual(pair!.habit!.things.map(({ times }) => times), [days.map(day => at(day, 11, 5)), days.map(day => at(day, 11, 5))]);
});

/** The latest of the past days, on which both were looked at twenty minutes apart. */
const past = (count: number, minute: number): string[] => Array.from({ length: count }, (_, index) => { const day = new Date(); day.setDate(day.getDate() - (count - index) * 3); day.setHours(9, minute, 0, 0); return day.toISOString(); });
async function opened(t: import("node:test").TestContext) {
  const f = await relationsRig(t), show = await f.matter("准备周六放映"), rent = await f.matter("联系设备租赁");
  f.notes.state.opens = true;
  const plan = f.note("plan", "场地平面图"), list = f.note("list", "设备清单");
  await f.put(plan, show); await f.put(list, rent);
  await f.looked("plan", past(3, 0)); await f.looked("list", past(3, 20));
  const told = async () => (await f.find()).relations.map(({ kind, state }) => `${kind} ${state}`), held = async (item_id: string) => (await f.client.invoke(f.person, mainlineItemActions.contents, { item_id })).held.map(({ id }) => id).sort();
  return { ...f, show, rent, plan, list, told, held };
}

test("122-3 what is opened together may go into one matter as well, stays in the other, and can be taken back", { timeout: 90_000 }, async t => {
  const f = await opened(t), { relations: [one, ...rest] } = await f.find();
  assert.deepEqual(rest, []);
  assert.deepEqual([one!.kind, one!.state, one!.found_by, one!.reason, one!.evidence, one!.habit!.days], ["together", "open", "platform", { code: "opened_together" }, [], 3]);
  assert.deepEqual(new Map(one!.habit!.things.map(({ item_id, subject, times }) => [item_id, [subject.title, times]])), new Map([[f.show, ["场地平面图", past(3, 0)]], [f.rent, ["设备清单", past(3, 20)]]]));
  assert.deepEqual((await f.find({ subject: f.list })).relations.map(({ relation_id }) => relation_id), [one!.relation_id], "asked about either of the two things");

  for (const [why, input] of [["neither goes first", { choice: "first", first: f.show }], ["into no matter of the two", { choice: "join", into: "elsewhere" }], ["into none", { choice: "join" }]] as const) await assert.rejects(f.decide({ relation_id: one!.relation_id, ...input }), { code: "mainline.relation_changed" }, why);
  assert.deepEqual(await f.decide({ relation_id: one!.relation_id, choice: "join", into: f.show }), { relation_id: one!.relation_id, state: "joined" });
  assert.deepEqual([await f.held(f.show), await f.held(f.rent), await f.told()], [["list", "plan"], ["list"], ["related open"]]);
  const kept = withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => JSON.stringify(writer.prepare("SELECT relation FROM mainline_links").all())) ?? "";
  assert.ok(kept.includes("list") && !kept.includes("设备清单") && !past(3, 20).some(time => kept.includes(time)), "neither a name nor when they had it open is kept with the answer (MLN-12)");
  await f.undo(one!.relation_id);
  assert.deepEqual([await f.held(f.show), await f.held(f.rent), await f.told()], [["plan"], ["list"], ["together open"]]);

  // Put in by hand in another window while this one is answered: it stays there, whatever becomes of the answer.
  await assert.rejects(f.decide({ relation_id: one!.relation_id, choice: "join", into: f.show }, async () => { await f.put(f.list, f.show); }), { code: "mainline.relation_changed" });
  await assert.rejects(f.undo(one!.relation_id), { code: "mainline.relation_changed" });
  assert.deepEqual(await f.held(f.show), ["list", "plan"]);
  await f.client.invoke(f.person, mainlineItemActions.holdsRelease, { subject: f.list, target: { kind: WORK_ITEM_KIND, id: f.show } });

  // Taken out by hand, the person has said that it does not belong there.
  await f.decide({ relation_id: one!.relation_id, choice: "join", into: f.show });
  await f.client.invoke(f.person, mainlineItemActions.holdsRelease, { subject: f.list, target: { kind: WORK_ITEM_KIND, id: f.show } });
  assert.deepEqual(await f.told(), []);
});

test("122-3 nothing is added to a matter that is done meanwhile, nor from one the thing has left", { timeout: 90_000 }, async t => {
  const f = await opened(t), { relation_id } = (await f.find()).relations[0]!, join = (meanwhile: () => Promise<unknown>) => f.decide({ relation_id, choice: "join", into: f.show }, async () => { await meanwhile(); });
  for (const item_id of [f.show, f.rent]) {
    await assert.rejects(join(() => f.client.invoke(f.person, mainlineItemActions.complete, { item_id, completed: true })), { code: "mainline.relation_changed" });
    await f.client.invoke(f.person, mainlineItemActions.complete, { item_id, completed: false });
  }
  await assert.rejects(join(() => f.client.invoke(f.person, mainlineItemActions.holdsRelease, { subject: f.list, target: { kind: WORK_ITEM_KIND, id: f.rent } })), { code: "mainline.relation_changed" });
  assert.deepEqual([await f.held(f.show), await f.held(f.rent)], [["plan"], []]);
});

test("122-3 not wanted, the two are not told of again, whichever matters they are in and however long it goes on", { timeout: 90_000 }, async t => {
  const f = await opened(t), { relation_id } = (await f.find()).relations[0]!;
  await f.decide({ relation_id, choice: "dismiss" });
  assert.deepEqual(await f.told(), []);
  const other = await f.matter("布置场地");
  await f.client.invoke(f.person, mainlineItemActions.remove, { item_id: f.rent }); await f.put(f.list, other);
  assert.deepEqual(await f.told(), [], "it is said of the two things");
  await f.client.invoke(f.person, mainlineItemActions.restore, { item_id: f.rent });
  await f.client.invoke(f.person, mainlineItemActions.holdsRelease, { subject: f.list, target: { kind: WORK_ITEM_KIND, id: other } });
  assert.deepEqual(await f.told(), []);
  // Other answers are cleared away after ninety days, when the next one is written.
  withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { writer.prepare("UPDATE mainline_links SET decided_at = '2020-01-01T00:00:00.000Z'").run(); return undefined; });
  f.note("guide", "入场指引"); const one = f.talk("改指引", f.show), two = f.talk("改清单", f.rent);
  await f.edit(f.agent(one), "guide", "入场指引二"); await f.edit(f.agent(two), "guide", "入场指引三");
  await f.decide({ relation_id: (await f.find()).relations.find(({ kind }) => kind === "contention")!.relation_id, choice: "dismiss" });
  assert.ok((await f.told()).every(kind => !kind.startsWith("together")));
  await f.undo(relation_id);
  assert.ok((await f.told()).includes("together open"), "until they take it back");
});

test("122-3 not wanted of two things, the next two of the same matters do not take their place", { timeout: 90_000 }, async t => {
  const f = await opened(t);
  for (const [id, title, item, minute] of [["chairs", "座椅数量", f.show, 5], ["lamps", "灯光清单", f.rent, 25]] as const) { await f.put(f.note(id, title), item); await f.looked(id, past(3, minute)); }
  const { relations: [one, ...rest] } = await f.find();
  assert.deepEqual([rest, one!.kind], [[], "together"]);
  await f.decide({ relation_id: one!.relation_id, choice: "dismiss" });
  assert.deepEqual(await f.told(), []);
  await f.undo(one!.relation_id);
  assert.deepEqual((await f.find()).relations.map(({ relation_id }) => relation_id), [one!.relation_id]);
  await f.decide({ relation_id: one!.relation_id, choice: "join", into: f.show });
  assert.deepEqual(await f.told(), ["together open"], "wanted, there may be more of them");
});

test("122-3 where another page shows something of the same id, it is the one it opens on that is told of and answered", { timeout: 90_000 }, async t => {
  const f = await opened(t);
  await f.looked("plan", past(5, 0), { surface: "elsewhere" }); await f.looked("list", past(5, 20));
  const { relations: [one, ...rest] } = await f.find();
  assert.deepEqual([rest, one!.habit!.days], [[], 3]);
  await f.decide({ relation_id: one!.relation_id, choice: "dismiss" });
  assert.deepEqual(await f.told(), []);
});

test("122-3 what presses more comes before a habit, a habit before merely sharing a thing, and what opens elsewhere is not taken for it", { timeout: 90_000 }, async t => {
  const f = await opened(t), form = f.note("form", "报名表");
  await f.put(form, f.show); await f.put(form, f.rent);
  assert.deepEqual(await f.told(), ["together open"]);
  f.note("guide", "入场指引"); const one = f.talk("改指引", f.show), two = f.talk("改清单", f.rent);
  await f.edit(f.agent(one), "guide", "入场指引二"); await f.edit(f.agent(two), "guide", "入场指引三");
  assert.deepEqual(await f.told(), ["contention open"]);
  f.underWay.clear();
  assert.deepEqual(await f.told(), ["together open"]);
  f.notes.state.opens = false;
  assert.deepEqual(await f.told(), ["related open"], "its owner does not say that it opens where it was looked at");
});

test("122-3 a plugin-done matter sharing an object does not suppress opened_together or goes_along habit alerts for the sole remaining open matter", { timeout: 120_000 }, async t => {
  const f = await opened(t), extra = await f.bound("旧放映计划");
  await f.put(f.plan, extra.item_id);
  // While extra is open, `plan` is in two open matters so opened_together is suppressed.
  assert.deepEqual((await f.find()).relations.filter(({ reason }) => reason.code === "opened_together"), []);
  // Once extra's plugin marks it done, `show` is the sole active holder of `plan` and opened_together fires.
  extra.says("done");
  assert.deepEqual((await f.find()).relations.map(({ kind, reason }) => [kind, reason.code]), [["together", "opened_together"]]);

  // Same for goes_along: open M1 + plugin-done M3 sharing `guide` still triggers goes_along with open M2 (`page`).
  const g = await relationsRig(t), m1 = await g.matter("更新入场指引"), m2 = await g.matter("报名页加场次"), m3 = await g.bound("旧入场指引");
  const guideNote = g.note("guide", "入场指引"), pageNote = g.note("page", "报名页"); g.note("other", "别的");
  await g.put(guideNote, m1); await g.put(guideNote, m3.item_id); await g.put(pageNote, m2);
  for (const week of [5, 4, 3, 2, 1]) {
    for (const day of [5, 3, 1]) { await g.edit(g.person, "other", `别的 ${week}`); g.ago((week * 7 + day) * 24); }
    await g.edit(g.person, "guide", "入场指引"); if (week !== 3) await g.edit(g.person, "page", "报名页"); g.ago(week * 7 * 24);
  }
  await g.edit(g.person, "guide", "入场指引"); g.ago(1);
  assert.deepEqual((await g.find()).relations.filter(({ reason }) => reason.code === "goes_along"), [], "suppressed while M3 is open");
  m3.says("done");
  const [habit] = (await g.find()).relations.filter(({ reason }) => reason.code === "goes_along");
  assert.deepEqual([habit?.kind, habit?.a.item_id, habit?.b.item_id], ["affected", m1, m2]);
});
