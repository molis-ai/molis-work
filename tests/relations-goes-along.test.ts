import assert from "node:assert/strict";
import test from "node:test";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObjectTouch, ObjectTouches } from "@molis-ai/molis-work-contracts/services/relations";
import { goesAlong, type HabitMatter, mayGoAlong } from "../horizontal/mainline/dist/habits.js";
import { relationsRig } from "./fixtures/relations-rig.js";

/*
 * A thing that usually is changed when one of another matter is, and this time was not (122-3 ⑦): told only where that is a habit, only in the matter,
 * and only as long as nothing at all was done to it. The plugin whose notes are changed is one the platform has never heard of.
 */
const guide: ActionSubject = { kind: "note", id: "guide" }, page: ActionSubject = { kind: "note", id: "page" }, diary: ActionSubject = { kind: "note", id: "diary" };
const NOW = "2026-12-29T12:00:00.000Z", DAY = 24 * 60, at = (minutesAgo: number): string => new Date(Date.parse(NOW) - minutesAgo * 60_000).toISOString();
const changed = (minutesAgo: number, subject: ActionSubject, more: Partial<ObjectTouch> = {}): ObjectTouch => ({ at: at(minutesAgo), did: "changed", subject, version: "1", ...more });
/** Once a week the guide was changed, and the page ten minutes after it in each of these weeks. Now and then something else was. */
const weeks = (along: readonly number[], of = 5): ObjectTouch[] => [...Array.from({ length: of }, (_, week) => changed((week + 1) * 7 * DAY, guide)), ...along.map(week => changed(week * 7 * DAY - 10, page)), ...Array.from({ length: 24 }, (_, index) => changed((index * 3 + 1) * DAY, { kind: "note", id: `other-${index}` }))];

test("122-3 a thing is said to be left behind only when it nearly always went along, and nothing was done to it since", () => {
  const apart: HabitMatter[] = [{ item_id: "A", things: [guide] }, { item_id: "B", things: [page] }], today = changed(100, guide);
  const found = (touches: readonly ObjectTouch[], { matters = apart, missing = [], more = [] }: { matters?: HabitMatter[]; missing?: ObjectTouches["missing"]; more?: ObjectTouch[] } = {}) => {
    const sorted = [...touches].sort((one, other) => one.at < other.at ? -1 : 1), recent = [...sorted, ...more];
    return (mayGoAlong(matters, recent, NOW) ? goesAlong(matters, { touches: sorted, missing }, recent, NOW, ({ kind }) => kind === "talk") : []).map(({ kind, a, b, habit }) => `${kind} ${a}-${b} ${habit!.things[1].times.filter(time => time !== null).length}/${habit!.things[0].times.length}`);
  };
  const daily = Array.from({ length: 40 }, (_, day) => [changed(day * DAY + 100, guide), ...(day ? [changed(day * DAY + 90, page)] : [])]).flat();
  const cases: [string, readonly ObjectTouch[], Parameters<typeof found>[1], string[]][] = [
    ["always, but for today", [...weeks([1, 2, 3, 4, 5]), today], {}, ["affected A-B 5/5"]],
    ["in four of five", [...weeks([1, 2, 3, 5]), today], {}, ["affected A-B 4/5"]],
    ["in three of five", [...weeks([1, 2, 5]), today], {}, []],
    ["only four times so far", [...weeks([1, 2, 3, 4], 4), today], {}, []],
    ["the last two times it did not", [...weeks([3, 4, 5, 6, 7], 7), today], {}, []],
    ["it was changed as well by now", [...weeks([1, 2, 3, 4, 5]), today, changed(80, page)], {}, []],
    ["something was done to it, with no version on record", [...weeks([1, 2, 3, 4, 5]), today], { more: [{ at: at(80), did: "other", subject: page }] }, []],
    ["an AI was only given it", [...weeks([1, 2, 3, 4, 5]), today], { more: [{ at: at(80), did: "used", subject: page, session: "s" }] }, ["affected A-B 5/5"]],
    ["half an hour has not passed", [...weeks([1, 2, 3, 4, 5]), changed(20, guide)], {}, []],
    ["it is still being changed", [...weeks([1, 2, 3, 4, 5]), changed(100, guide), changed(75, guide), changed(50, guide), changed(25, guide)], {}, []],
    ["it was four days ago", [...weeks([1, 2, 3, 4, 5]), changed(4 * DAY, guide)], {}, []],
    ["kept while it is written, a change is one time", [...weeks([1, 2, 3, 4, 5]), ...Array.from({ length: 30 }, (_, index) => changed(130 - index, guide))], {}, ["affected A-B 5/5"]],
    ["all on one day", [...[1, 2, 3, 4, 5].flatMap(time => [changed(2 * DAY + time * 90, guide), changed(2 * DAY + time * 90 - 5, page)]), ...weeks([], 0), today], {}, []],
    ["both are changed every day anyway", daily, {}, []],
    ["put in order with many others at once", [...[1, 2, 3, 4, 5].flatMap(week => [guide, page, ...Array.from({ length: 30 }, (_, index) => ({ kind: "note", id: `n-${index}` }))].map(subject => changed(week * 7 * DAY, subject, { session: `s-${week}` }))), today], {}, []],
    ["a part of the records is missing of one of the times", [...weeks([1, 2, 3, 4, 5]), today], { missing: [{ code: "lost", from: at(14 * DAY + 5), to: at(14 * DAY - 5) }] }, []],
    ["of a sixth time, five are left", [...weeks([1, 3, 4, 5, 6], 6), today], { missing: [{ code: "paused", from: at(14 * DAY + 5), to: at(14 * DAY - 5) }] }, ["affected A-B 5/5"]],
    ["a part is missing since", [...weeks([1, 2, 3, 4, 5]), today], { missing: [{ code: "lost", from: at(90), to: at(85) }] }, []],
    ["none are kept now", [...weeks([1, 2, 3, 4, 5]), today], { missing: [{ code: "paused", from: at(60) }] }, []],
    ["both are in one matter", [...weeks([1, 2, 3, 4, 5]), today], { matters: [{ item_id: "A", things: [guide, page] }, { item_id: "B", things: [diary] }] }, []],
    ["it is in two matters", [...weeks([1, 2, 3, 4, 5]), today], { matters: [...apart, { item_id: "C", things: [page] }] }, []],
    ["it is a conversation", [...weeks([1, 2, 3, 4, 5]).map(touch => touch.subject === page ? { ...touch, subject: { kind: "talk", id: "page" } } : touch), today], { matters: [{ item_id: "A", things: [guide] }, { item_id: "B", things: [{ kind: "talk", id: "page" }] }] }, []],
  ];
  for (const [what, touches, more, expected] of cases) assert.deepEqual(found(touches, more), expected, what);
});

test("122-3 what was left behind is told to the person with the times before, not for a thing that was changed out of sight, and this time only when they say so", { timeout: 120_000 }, async t => {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次");
  await f.put(f.note("guide", "入场指引"), entry); await f.put(f.note("page", "报名页"), signup); f.note("other", "别的");
  // Once a week, and something else on three days in between.
  for (const week of [5, 4, 3, 2, 1]) {
    for (const day of [5, 3, 1]) { await f.edit(f.person, "other", `别的 ${week}`); f.ago((week * 7 + day) * 24); }
    await f.edit(f.person, "guide", "入场指引"); if (week !== 3) await f.edit(f.person, "page", "报名页"); f.ago(week * 7 * 24);
  }
  await f.edit(f.person, "guide", "入场指引"); f.ago(1);
  const { relations: [one, ...rest] } = await f.find();
  assert.deepEqual([rest, one!.kind, one!.state, one!.reason, one!.a.item_id, one!.b.item_id], [[], "affected", "open", { code: "goes_along" }, entry, signup]);
  const [first, then] = one!.habit!.things;
  assert.deepEqual([first.subject.title, first.times.length, then.subject.title, then.times.map(time => time !== null)], ["入场指引", 5, "报名页", [true, true, false, true, true]]);
  assert.ok(Date.now() - Date.parse(one!.habit!.now!) < 2 * 3_600_000);
  assert.deepEqual((await f.find({}, f.agent())).relations, [], "it is a hint for the person, no fact to work from");

  const note = f.notes.state.notes.get("page")!, revision = note.revision;
  note.revision = "99";
  assert.deepEqual((await f.find()).relations, [], "it is another version than the last one on record: it was changed where no record is kept");
  note.revision = revision!;
  await assert.rejects(f.decide({ relation_id: one!.relation_id, choice: "join", into: entry }), { code: "mainline.relation_changed" });
  await f.decide({ relation_id: one!.relation_id, choice: "dismiss" });
  assert.deepEqual((await f.find()).relations, []);
  await f.undo(one!.relation_id);
  assert.equal((await f.find()).relations[0]?.relation_id, one!.relation_id);
  await f.edit(f.person, "page", "报名页");
  assert.deepEqual((await f.find()).relations, []);
});
