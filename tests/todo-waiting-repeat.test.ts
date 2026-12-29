import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDueClient, PluginDueReminder } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { TODO_ACTION_PERMISSIONS, createTodoActionHandlers, createTodoPlugin, nudgePrompt, todoActions as actions, todoDue, todoManifest, todoNudgeActions, type TodoActionPorts, type TodoItem, type TodoListResult } from "@molis-ai/molis-work-plugin-todo";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest, localDate, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

const pack = (locale: string) => JSON.parse(readFileSync(new URL(`../plugins/native/todo/locales/${locale}.json`, import.meta.url), "utf8"));
after(installTextForTest({ locale: "zh", packs: [pack("zh"), pack("en")], owners: [pluginTextOwner(todoManifest)] }));

// Thursday. Every civil date below is this computer's.
const local = (date: string, time = "10:20") => new Date(`${date}T${time}:00`);

function fixture(t: { after(fn: () => void): void }, start = local("2026-12-17"), complete?: TodoActionPorts["complete"]) {
  const home = mkdtempSync(join(tmpdir(), "todo-waiting-"));
  const clock = { now: start };
  const store = openTodoStore(home, () => clock.now, PERSONAL_SPACE_PROJECT_ID);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), now: () => clock.now, today: () => localDate(clock.now), ...(complete ? { complete } : {}) }) });
  const as = (audience: ActionCallContext["audience"]) => bindActionClient(service, () => ({ actor_id: audience, project_id: PERSONAL_SPACE_PROJECT_ID, audience,
    principal: simulatedPrincipal(audience), permissions: TODO_ACTION_PERMISSIONS }));
  return { me: as("user"), agent: as("agent"), store, clock };
}
type Fixture = ReturnType<typeof fixture>;

const mail = (address: string) => ({ channel: "email" as const, address });
const wait = (f: Fixture, title: string, who: string, since: string, more: Record<string, unknown> = {}) =>
  f.me.invoke(actions.create, { title, waiting: { who, what: title, follow_up_on: null, since, ...more } }).then(result => result.item);
const readAll = async (f: Fixture, view: "waiting" | "all"): Promise<TodoListResult> => {
  const rows = [], people = new Map();
  let cursor: string | null = null, page: TodoListResult;
  do {
    page = await f.me.invoke(actions.list, { view, page_size: 2, ...(cursor ? { cursor } : {}) });
    rows.push(...page.items);
    for (const person of page.people) people.set(person.key, person);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { ...page, items: rows, people: [...people.values()] };
};
const waitingList = (f: Fixture) => readAll(f, "waiting");

test("waiting: one person's things stay together across pages, whoever has waited longest first, with their count and first day", async t => {
  const f = fixture(t);
  await wait(f, "电源在哪一侧", "场地方", "2026-12-15", { contact: mail("terrace@venue.example") });
  await wait(f, "片尾名单", "陈默", "2026-12-16");
  await wait(f, "露台借用时间", "场地方", "2026-12-14", { contact: mail("terrace@venue.example") });
  await wait(f, "发票抬头", "场地方", "2026-12-17");
  await f.me.invoke(actions.create, { title: "没说等谁", status: "waiting" });
  const list = await waitingList(f);
  assert.deepEqual(list.items.map(item => item.title), ["露台借用时间", "电源在哪一侧", "发票抬头", "片尾名单", "没说等谁"]);
  assert.deepEqual(list.people.map(person => [person.who, person.total, person.since, person.contact?.address ?? null]),
    [["场地方", 3, "2026-12-14", "terrace@venue.example"], ["陈默", 1, "2026-12-16", null], ["", 1, "2026-12-17", null]]);
  const venue = list.people[0]!;
  const theirs = await f.me.invoke(actions.list, { view: "waiting", person: venue.key });
  assert.deepEqual([theirs.total, theirs.items.length], [3, 3]);
  await f.me.invoke(actions.create, { title: "自己做", due_date: "2026-12-30" });
  await f.me.invoke(actions.create, { title: "先做这件", due_date: "2026-12-18" });
  const all = await readAll(f, "all");
  assert.deepEqual(all.items.map(item => item.title), ["先做这件", "自己做", ...list.items.map(item => item.title)], "all: what the person does first, then the same people in the same order");
  assert.deepEqual(all.items.map(item => item.person), [null, null, ...list.items.map(item => item.person)]);
  assert.deepEqual((await f.me.invoke(actions.list, { view: "today" })).items.map(item => item.person), [], "nothing is due today");
});

test("waiting: two people with one name are told apart by address, and a bare name joins neither", async t => {
  const f = fixture(t);
  await wait(f, "预算", "李明", "2026-12-10", { contact: mail("ming@a.example") });
  await wait(f, "合同", "李明", "2026-12-11", { contact: mail("li@b.example") });
  await wait(f, "时间", " 李明 ", "2026-12-12");
  await wait(f, "报价", "Li Ming", "2026-12-13", { contact: mail("MING@a.example") });
  const list = await waitingList(f);
  assert.deepEqual(list.people.map(person => [person.contact?.address ?? null, person.total]), [["ming@a.example", 2], ["li@b.example", 1], [null, 1]]);
});

test("waiting: the days count from the day it starts waiting, correcting the name keeps them, and another person drops the address", async t => {
  const f = fixture(t);
  const item = (await f.me.invoke(actions.create, { title: "预算" })).item;
  assert.equal(item.waiting, null);
  const waited = await f.me.invoke(actions.status, { id: item.id, status: "waiting" });
  assert.deepEqual(waited.item.waiting, { who: "", what: "", contact: null, since: "2026-12-17", follow_up_on: null, nudged_at: null });
  f.clock.now = local("2026-12-20");
  const named = (await f.me.invoke(actions.update, { id: item.id, waiting: { who: "小理", what: "预算", follow_up_on: null, contact: mail("li@a.example") } })).item;
  assert.equal(named.waiting!.since, "2026-12-17");
  const renamed = (await f.me.invoke(actions.update, { id: item.id, waiting: { who: "小李", what: "预算", follow_up_on: null } })).item;
  assert.deepEqual([renamed.waiting!.since, renamed.waiting!.contact], ["2026-12-17", null]);
  await assert.rejects(f.me.invoke(actions.update, { id: item.id, waiting: { who: "小李", what: "", follow_up_on: null, contact: mail("not an address") } }), { code: "todo.invalid" });
  await assert.rejects(f.me.invoke(actions.update, { id: item.id, waiting: { who: "小李", what: "", follow_up_on: null, since: "2026-02-30" } }), { code: "todo.invalid" });
  const undone = await f.me.invoke(actions.create, { title: "另一件" }).then(async made => {
    const change = await f.me.invoke(actions.status, { id: made.item.id, status: "waiting" });
    return f.me.invoke(actions.revert, { change_id: change.change_id! });
  });
  assert.deepEqual([undone.items[0]!.status, undone.items[0]!.waiting], ["open", null], "undo takes the wait back too");
});

const weekly = { unit: "week" as const, every: 1, weekdays: [5] };

test("repeat: completing makes the next one on the rule's next date, and undo takes both back", async t => {
  const f = fixture(t);
  const made = (await f.me.invoke(actions.create, { title: "周报", notes: "发给组里", repeat: weekly })).item;
  assert.deepEqual([made.due_date, made.repeat], ["2026-12-18", { rule: weekly, start: "2026-12-17", on: "2026-12-18", remind: null }], "a repeat without a date starts on the rule's first one");
  await f.me.invoke(actions.update, { id: made.id, due_time: "18:00", remind_at: local("2026-12-18", "09:00").toISOString() });
  const done = await f.me.invoke(actions.status, { id: made.id, status: "done" });
  assert.equal(done.item.repeat, null, "the repeat goes on with the one still to do");
  const next = done.next!;
  assert.deepEqual([next.title, next.notes, next.status, next.due_date, next.due_time, next.remind_at, next.revision],
    ["周报", "发给组里", "open", "2026-12-25", "18:00", local("2026-12-25", "09:00").toISOString(), 1]);
  assert.deepEqual([next.repeat!.on, next.repeat!.rule], ["2026-12-25", weekly]);

  const back = await f.me.invoke(actions.revert, { change_id: done.change_id! });
  assert.deepEqual(back.removed_ids, [next.id]);
  assert.deepEqual([back.items[0]!.status, back.items[0]!.repeat!.on], ["open", "2026-12-18"]);
  assert.equal((await f.me.invoke(actions.list, { view: "all" })).total, 1);
});

test("repeat: reopening a completed one never makes a second next one, and a next one already changed stops the undo", async t => {
  const f = fixture(t);
  const made = (await f.me.invoke(actions.create, { title: "周报", repeat: weekly })).item;
  const done = await f.me.invoke(actions.status, { id: made.id, status: "done" });
  await f.me.invoke(actions.status, { id: made.id, status: "open" });
  assert.equal((await f.me.invoke(actions.status, { id: made.id, status: "done" })).next, null);
  assert.equal((await f.me.invoke(actions.list, { view: "all" })).total, 1);

  const second = await f.me.invoke(actions.status, { id: done.next!.id, status: "done" });
  await f.me.invoke(actions.update, { id: second.next!.id, notes: "写了一半" });
  await assert.rejects(f.me.invoke(actions.revert, { change_id: second.change_id! }), { code: "todo.conflict" });
  assert.equal((await f.me.invoke(actions.get, { id: second.next!.id })).item.notes, "写了一半");
});

test("repeat: moving this one, finishing early or late, and putting a reminder off do not move the series", async t => {
  const f = fixture(t);
  const make = async (due: string, change: Record<string, unknown> = {}) => {
    const item = (await f.me.invoke(actions.create, { title: due, due_date: due, repeat: weekly, remind_at: local(due, "09:00").toISOString() })).item;
    if (Object.keys(change).length) await f.me.invoke(actions.update, { id: item.id, ...change });
    return item.id;
  };
  const nextOf = async (id: string) => (await f.me.invoke(actions.status, { id, status: "done" })).next!;
  assert.equal((await nextOf(await make("2026-12-18", { due_date: "2026-12-17" }))).due_date, "2026-12-25", "pulled forward a day: its own Friday is not done twice");
  assert.equal((await nextOf(await make("2026-12-18", { due_date: "2026-12-21" }))).due_date, "2026-12-25", "put off to Monday: the next Friday stays");
  const late = await make("2026-12-18");
  f.clock.now = local("2026-12-18", "09:01");
  await f.me.invoke(actions.update, { id: late, remind_at: local("2026-12-18", "11:16").toISOString() });
  f.clock.now = local("2027-01-07");
  const next = await nextOf(late);
  assert.deepEqual([next.due_date, next.remind_at], ["2027-01-08", local("2027-01-08", "09:00").toISOString()], "missed Fridays are not made up, and the reminder is at nine again");
});

test("repeat: changing the interval keeps the remaining count, changing the count sets a fresh limit", async t => {
  const f = fixture(t);
  const rule = { unit: "day" as const, every: 1, count: 3, until: "2026-12-31" };
  const makeSecond = async () => {
    const first = (await f.me.invoke(actions.create, { title: "回访", due_date: "2026-12-17", repeat: rule })).item;
    return (await f.me.invoke(actions.status, { id: first.id, status: "done" })).next!;
  };
  const second = await makeSecond();
  await f.me.invoke(actions.update, { id: second.id, repeat: { ...rule, every: 2 } });
  const last = (await f.me.invoke(actions.status, { id: second.id, status: "done" })).next!;
  assert.equal(last.due_date, "2026-12-20");
  assert.equal((await f.me.invoke(actions.status, { id: last.id, status: "done" })).next, null);

  const changed = await makeSecond();
  await f.me.invoke(actions.update, { id: changed.id, repeat: { ...rule, count: 2 } });
  const next = (await f.me.invoke(actions.status, { id: changed.id, status: "done" })).next!;
  assert.equal(next.due_date, "2026-12-19");
  assert.equal((await f.me.invoke(actions.status, { id: next.id, status: "done" })).next, null);
});

test("repeat: it ends where the rule does, keeps the day of the month, and refuses a rule that never falls", async t => {
  const f = fixture(t);
  const twice = (await f.me.invoke(actions.create, { title: "两次", due_date: "2026-12-31", repeat: { unit: "month", every: 1, day: { on: "date", date: 31 }, count: 3 } })).item;
  const january = (await f.me.invoke(actions.status, { id: twice.id, status: "done" })).next!;
  f.clock.now = local("2027-01-31");
  const february = (await f.me.invoke(actions.status, { id: january.id, status: "done" })).next!;
  assert.deepEqual([january.due_date, february.due_date], ["2027-01-31", "2027-02-28"]);
  f.clock.now = local("2027-02-28");
  const last = await f.me.invoke(actions.status, { id: february.id, status: "done" });
  assert.deepEqual([last.next, last.item.repeat!.on], [null, "2027-02-28"]);
  await assert.rejects(f.me.invoke(actions.create, { title: "没有这天", repeat: { unit: "year", every: 1, month: 2, day: { on: "date", date: 30 }, missing: "skip" } }), { code: "todo.invalid" });
  await assert.rejects(f.me.invoke(actions.create, { title: "早结束", due_date: "2027-03-01", repeat: { unit: "day", every: 1, until: "2027-02-01" } }), { code: "todo.invalid" });
});

test("repeat: a planned day repeats when nothing is due, several at once undo together, and stopping keeps this one", async t => {
  const f = fixture(t);
  const planned = (await f.me.invoke(actions.create, { title: "复盘", planned_date: "2026-12-17", repeat: { unit: "day", every: 2 } })).item;
  const other = (await f.me.invoke(actions.create, { title: "周报", repeat: weekly })).item;
  const batch = await f.me.invoke(actions.batch, { ids: [planned.id, other.id], change: { status: "done" } });
  const open = await f.me.invoke(actions.list, { view: "all" });
  assert.deepEqual(open.items.map(item => [item.title, item.due_date, item.planned_date]).sort(), [["周报", "2026-12-25", null], ["复盘", null, "2026-12-19"]].sort());
  const undone = await f.me.invoke(actions.revert, { batch_id: batch.batch_id! });
  assert.equal(undone.removed_ids.length, 2);
  assert.equal((await f.me.invoke(actions.list, { view: "all" })).total, 2);
  const stopped = (await f.me.invoke(actions.update, { id: other.id, repeat: null })).item;
  assert.deepEqual([stopped.repeat, stopped.due_date], [null, "2026-12-18"]);
  assert.equal((await f.me.invoke(actions.status, { id: other.id, status: "done" })).next, null);
});

test("nudge: the letter is written from what each thing says, sends nothing, and an unreadable answer is kept as it came", async t => {
  const asked: PromptCall[] = [];
  let answer: Record<string, unknown> = { value: { subject: " 露台\n的两件事 ", letter: "您好，想再确认两件事。\n" }, text: "" };
  const f = fixture(t, undefined, async prompt => { asked.push(prompt); return answer as never; });
  const source = { plugin_id: todoManifest.plugin_uuid, label_ref: { owner: todoManifest.plugin_uuid, key: "todo.source.material" }, title: "Re: 露台借用", excerpt: "我们周六用露台，几点能进场？" };
  const hours = await wait(f, "露台借用时间", "场地方", "2026-12-14", { contact: mail("terrace@venue.example") });
  const power = (await f.me.invoke(actions.create, { title: "电源在哪一侧", due_date: "2026-12-18", sources: [source], waiting: { who: "场地方", what: "电源位置", follow_up_on: null, since: "2026-12-15" } })).item;
  const draft = await f.me.invoke(todoNudgeActions.draft, { ids: [hours.id, power.id] });
  assert.deepEqual(draft, { subject: "露台 的两件事", letter: "您好，想再确认两件事。" });
  const told = asked[0]!.materials as unknown as { to: string; waiting_on: Record<string, unknown>[] };
  assert.equal(asked[0]!.prompt_id, "todo.nudge.draft");
  const { items } = await f.me.invoke(actions.list, { person: (await waitingList(f)).people[0]!.key });
  for (const item of items) {
    assert.ok(item.wait_change_id);
    assert.equal(JSON.stringify(asked).includes(item.wait_change_id), false);
  }
  assert.deepEqual([told.to, told.waiting_on.map(entry => [entry.title, entry.asked_on, entry.days_waited, entry.needed_by, entry.passages])],
    ["场地方", [["露台借用时间", "2026-12-14", 3, null, []], ["电源在哪一侧", "2026-12-15", 2, "2026-12-18", [{ from: source.title, text: source.excerpt }]]]]);
  assert.equal((await f.me.invoke(actions.get, { id: hours.id })).item.waiting!.nudged_at, null, "a draft is not a nudge");
  answer = { value: null, text: "很抱歉，", json_invalid: true };
  assert.deepEqual(await f.me.invoke(todoNudgeActions.draft, { ids: [hours.id] }), { subject: "", letter: "", raw_reply: "很抱歉，", json_invalid: true });
  const open = (await f.me.invoke(actions.create, { title: "没在等" })).item;
  await assert.rejects(f.me.invoke(todoNudgeActions.draft, { ids: [open.id] }), { code: "todo.invalid" });
  await assert.rejects(fixture(t).me.invoke(todoNudgeActions.draft, { ids: [hours.id] }), { code: "actions.model_required" });
});

test("nudge: drafts and records stay with one person, even when another address has the same name", async t => {
  const asked: PromptCall[] = [];
  const f = fixture(t, undefined, async prompt => { asked.push(prompt); return { value: { subject: "Work", letter: "Review?" }, text: "" }; });
  const a = await wait(f, "Budget", "Lee", "2026-12-14", { contact: mail("lee@a.example") });
  const b = await wait(f, "Contract", "Lee", "2026-12-14", { contact: mail("lee@b.example") });
  const c = await wait(f, "Date", "Lee", "2026-12-14");
  const alias = await wait(f, "Price", "李", "2026-12-14", { contact: mail("LEE@a.example") });
  for (const ids of [[a.id, b.id], [a.id, c.id]]) {
    await assert.rejects(f.me.invoke(todoNudgeActions.draft, { ids }), { code: "todo.invalid" });
    await assert.rejects(f.me.invoke(todoNudgeActions.record, { ids, follow_up_on: null, address: "lee@a.example" }), { code: "todo.invalid" });
  }
  assert.equal(asked.length, 0);
  assert.throws(() => nudgePrompt([a], "2026-12-17", subjects => subjects.filter(subject => subject.id === a.id)), { code: "todo.forbidden" });
  assert.deepEqual((await f.me.invoke(actions.get, { id: b.id })).item.waiting, b.waiting);
  await f.me.invoke(todoNudgeActions.draft, { ids: [a.id, alias.id] });
  assert.equal(asked.length, 1);
});

test("nudge: recording it marks everything it asked about, says once at nine by whichever is still waiting, leaves the person's own reminders alone and undoes as one", async t => {
  const f = fixture(t);
  const hours = await wait(f, "露台借用时间", "场地方", "2026-12-14"), power = await wait(f, "电源在哪一侧", "场地方", "2026-12-15"), other = await wait(f, "发票", "场地方", "2026-12-16");
  const nine = local("2026-12-19", "09:00").toISOString();
  const nudged = await f.me.invoke(todoNudgeActions.record, { ids: [hours.id, power.id], follow_up_on: "2026-12-19", address: "terrace@venue.example" });
  for (const item of nudged.items) assert.deepEqual([item.waiting!.nudged_at, item.waiting!.follow_up_on, item.waiting!.contact, item.remind_at],
    [f.clock.now.toISOString(), "2026-12-19", mail("terrace@venue.example"), null]);
  const [person] = (await waitingList(f)).people;
  assert.deepEqual([person!.total, person!.nudged_at, person!.follow_up_on], [3, null, "2026-12-19"], "one of the three was not in the letter");
  await f.me.invoke(todoNudgeActions.record, { ids: [other.id], follow_up_on: null });
  assert.equal((await waitingList(f)).people[0]!.nudged_at, f.clock.now.toISOString());
  assert.equal(f.store.overviewRemindAt(other.id), null, "no follow-up asked for, nothing to ring");

  assert.equal(todoDue(`task:${hours.id}`, nine, f.store).reminder?.title, "露台借用时间");
  assert.equal(todoDue(`task:${power.id}`, nine, f.store).reminder, null, "one letter reminds once");
  const done = await f.me.invoke(actions.status, { id: hours.id, status: "done" });
  assert.equal(todoDue(`task:${power.id}`, nine, f.store).reminder?.title, "电源在哪一侧", "the other half is still unanswered");
  await f.me.invoke(actions.revert, { change_id: done.change_id! });

  const again = await f.me.invoke(todoNudgeActions.record, { ids: [hours.id, power.id], follow_up_on: "2026-12-24" });
  const undone = await f.me.invoke(actions.revert, { batch_id: again.batch_id! });
  assert.deepEqual(undone.items.map(item => [item.waiting!.follow_up_on, f.store.overviewRemindAt(item.id)]), [["2026-12-19", nine], ["2026-12-19", nine]]);
  await assert.rejects(f.me.invoke(todoNudgeActions.record, { ids: [hours.id], follow_up_on: "2026-12-17" }), { code: "todo.invalid" }, "a day that is already here cannot be waited for");
  await assert.rejects(f.me.invoke(todoNudgeActions.record, { ids: [hours.id], follow_up_on: null, address: "场地方" }), { code: "todo.invalid" });
});

test("TDF-01: a delayed nudge receipt leaves a different wait alone and undoes only what the letter still covered", async t => {
  const f = fixture(t);
  const original = () => wait(f, "Budget", "Lee", "2026-12-17", { contact: mail("lee@a.example") });
  const send = async (...items: TodoItem[]) => {
    const person = (await waitingList(f)).items.find(row => row.id === items[0]!.id)!.person!;
    const { items: listed } = await f.me.invoke(actions.list, { person });
    const receipt = Promise.withResolvers<void>();
    const ids = items.map(item => item.id);
    const input = { ids, read_revisions: listed.filter(item => ids.includes(item.id)).map(({ id, wait_change_id }) => {
      assert.ok(wait_change_id);
      return { id, wait_change_id };
    }),
      address: "lee@a.example", follow_up_on: "2026-12-19" };
    return { release: receipt.resolve, result: receipt.promise.then(() => f.me.invoke(todoNudgeActions.record, input)) };
  };
  const first = await original(), single = await send(first);
  const changed = await f.me.invoke(actions.update, { id: first.id, waiting: {
    who: "Kim", contact: mail("kim@b.example"), what: "Review", follow_up_on: "2026-12-21",
  } });
  const before = await f.me.invoke(actions.get, { id: first.id });
  single.release();
  assert.deepEqual(await single.result, { items: [], batch_id: null });
  assert.deepEqual(await f.me.invoke(actions.get, { id: first.id }), before);
  assert.equal(f.store.overviewRemindAt(changed.item.id), local("2026-12-21", "09:00").toISOString());

  const another = await original(), restarted = await original(), kept = await original(), deferred = await original();
  const many = await send(another, restarted, kept, deferred);
  const reassigned = await f.me.invoke(actions.update, { id: another.id, waiting: {
    who: "Lee", contact: mail("lee@b.example"), what: "Budget", follow_up_on: null,
  } });
  await f.me.invoke(actions.status, { id: restarted.id, status: "done" });
  const reopened = await f.me.invoke(actions.status, { id: restarted.id, status: "waiting" });
  await f.me.invoke(actions.update, { id: kept.id, notes: "Keep this note" });
  const moved = await f.me.invoke(actions.update, { id: deferred.id, waiting: { who: "Lee", what: "Budget", follow_up_on: "2026-12-22" } });
  many.release();
  const recorded = await many.result;
  assert.deepEqual(recorded.items.map(item => [item.id, item.notes, item.waiting!.nudged_at]), [[kept.id, "Keep this note", f.clock.now.toISOString()]]);
  assert.equal(f.store.overviewRemindAt(kept.id), local("2026-12-19", "09:00").toISOString());
  for (const { item } of [reassigned, reopened, moved]) assert.deepEqual(f.store.find(item.id), item);
  const undone = await f.me.invoke(actions.revert, { batch_id: recorded.batch_id! });
  assert.deepEqual(undone.items.map(item => [item.id, item.notes, item.waiting]), [[kept.id, "Keep this note", kept.waiting]]);
  assert.equal(f.store.overviewRemindAt(kept.id), null);
  for (const { item } of [reassigned, reopened, moved]) assert.deepEqual(f.store.find(item.id), item);
});

test("nudge: what was finished or deleted while the letter was on its way does not keep the rest from being written down", async t => {
  const f = fixture(t);
  const hours = await wait(f, "露台借用时间", "场地方", "2026-12-14"), power = await wait(f, "电源在哪一侧", "场地方", "2026-12-15"), invoice = await wait(f, "发票", "场地方", "2026-12-16");
  await f.me.invoke(actions.status, { id: hours.id, status: "done" });
  f.store.delete(invoice.id, { actor: "user", actorId: "test" });
  const nudged = await f.me.invoke(todoNudgeActions.record, { ids: [hours.id, power.id, invoice.id], follow_up_on: "2026-12-19" });
  assert.deepEqual(nudged.items.map(item => item.id), [power.id]);
  assert.deepEqual(await f.me.invoke(todoNudgeActions.record, { ids: [hours.id, invoice.id], follow_up_on: "2026-12-19" }), { items: [], batch_id: null });
  assert.equal((await f.me.invoke(actions.get, { id: hours.id })).item.waiting!.nudged_at, null);
});

/**
 * The plugin as it runs, with the platform's part played here: the one time of each overview row and the entries Todo registers itself, handed
 * over as their time comes (`until`). It answers what was said, and `told` keeps what still stands, as the platform takes it down.
 */
async function running(t: TestContext, start = local("2026-12-17")) {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const home = mkdtempSync(join(tmpdir(), "todo-follow-"));
  const store = openTodoStore(home, undefined, PERSONAL_SPACE_PROJECT_ID), sql = store.database();
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const own = new Map<string, string>(), rung = new Set<string>(), told = new Map<string, { at: string; said: PluginDueReminder }>();
  const due: PluginDueClient = {
    register(entry) { own.set(entry.entry_key, entry.due_at); if (told.get(entry.entry_key)?.at !== entry.due_at) told.delete(entry.entry_key); return entry; },
    cancel(key) { told.delete(key); return own.delete(key); },
    list: () => ({ items: [...own].map(([entry_key, due_at]) => ({ entry_key, due_at })), next_cursor: null }),
    repeat: () => null, watch() {}, missed: () => ({ items: [], next_cursor: null }),
    trackUntilMissed: () => assert.fail("no task creation"), confirmUnmissed: () => assert.fail("no task undo"),
  };
  const database = { get: sql.get, all: sql.all, transaction: async (run: (tx: unknown) => unknown) => store.inTransaction(() => run(sql)) };
  const begin = () => createTodoPlugin().start!({ services: { database, due, fixedVersions: {}, ui: { invalidate() {} } } } as never);
  let plugin = await begin();
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: plugin.actions! });
  const me = bindActionClient(service, () => ({ actor_id: "user", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", principal: simulatedPrincipal("user"), permissions: TODO_ACTION_PERMISSIONS }));
  const rows = () => new Map(sql.all("SELECT row_id, remind_at FROM molis_overview_rows WHERE remind_at IS NOT NULL").map(row => [`task:${row.row_id}`, String(row.remind_at)]));
  const until = async (to: Date): Promise<[string, string | undefined][]> => {
    const said: [string, string | undefined][] = [];
    for (;;) {
      const [next] = [...[...rows()].filter(([key, at]) => !rung.has(key + at)), ...own].filter(([, at]) => Date.parse(at) <= to.getTime()).sort((a, b) => a[1].localeCompare(b[1]));
      if (!next) break;
      const [entry_key, due_at] = next;
      if (Date.parse(due_at) > Date.now()) t.mock.timers.setTime(Date.parse(due_at));
      const outcome = await plugin.onDue!({ entry_key, due_at, late: false, source: entry_key.startsWith("task:") ? "overview" : "plugin" }, {} as never);
      if (own.get(entry_key) === due_at) own.delete(entry_key); else rung.add(entry_key + due_at);
      if (outcome?.reminder) { said.push([outcome.reminder.title, outcome.reminder.channel_id]); told.set(entry_key, { at: due_at, said: outcome.reminder }); }
    }
    t.mock.timers.setTime(to.getTime());
    return said;
  };
  const stands = () => { const times = rows(); return [...told].filter(([key, { at }]) => !key.startsWith("task:") || times.get(key) === at).map(([, { said }]) => said); };
  return { me, store, own, rows, until, stands, restart: async () => { plugin = await begin(); } };
}
type Running = Awaited<ReturnType<typeof running>>;
const waitFor = (f: Running, title: string, follow_up_on: string | null, more: Record<string, unknown> = {}): Promise<TodoItem> =>
  f.me.invoke(actions.create, { title, waiting: { who: "场地方", what: "", follow_up_on }, ...more }).then(result => result.item);
const at = (date: string, time?: string) => local(date, time).toISOString();

test("follow-up: a day to follow up says so at nine, nudged or not, with who is waited on and the to-do to open", async t => {
  const f = await running(t);
  const item = await waitFor(f, "露台借用时间", "2026-12-19");
  await f.me.invoke(actions.create, { title: "没说等谁", waiting: { who: "", what: "", follow_up_on: "2026-12-20" } });
  assert.deepEqual([item.remind_at, f.rows().get(`task:${item.id}`), f.own.size], [null, at("2026-12-19", "09:00"), 0], "the platform reads it from the overview row");
  assert.deepEqual(await f.until(local("2026-12-19", "08:59")), []);
  assert.deepEqual(await f.until(local("2026-12-20", "09:00")), [["露台借用时间", "nudge"], ["没说等谁", "nudge"]]);
  const [first, second] = f.stands();
  assert.deepEqual(first, { title: "露台借用时间", channel_id: "nudge", open: { surface: todoManifest.plugin_uuid, id: item.id },
    body: { key: "todo.notification.nudge-who", args: [{ name: "who", kind: "text", text: "场地方" }] } });
  assert.deepEqual(second!.body, { key: "todo.notification.nudge-reply" });
  assert.deepEqual(todoManifest.notifications?.channels.map(channel => channel.channel_id), ["nudge"]);
  await f.me.invoke(actions.update, { id: item.id, notes: "周六用" });
  assert.equal(f.stands().length, 2, "an edit that moves neither time leaves it standing");
});

test("follow-up: the person's own reminder stays theirs and both ring, also when they fall together", async t => {
  const f = await running(t);
  const apart = await waitFor(f, "露台借用时间", "2026-12-19", { remind_at: at("2026-12-18", "15:00") });
  const together = await waitFor(f, "电源在哪一侧", "2026-12-19");
  await f.me.invoke(actions.update, { id: together.id, remind_at: at("2026-12-19", "09:00") });
  assert.deepEqual([...f.own], [[`follow:${apart.id}`, at("2026-12-19", "09:00")], [`follow:${together.id}`, at("2026-12-19", "09:00")]]);
  const { items } = await f.me.invoke(todoNudgeActions.record, { ids: [apart.id], follow_up_on: "2026-12-20" });
  assert.equal(items[0]!.remind_at, at("2026-12-18", "15:00"), "nudging sets no reminder over it");
  assert.deepEqual(await f.until(local("2026-12-19", "09:00")), [["露台借用时间", undefined], ["电源在哪一侧", undefined], ["电源在哪一侧", "nudge"]]);
  await f.restart();
  assert.deepEqual(await f.until(local("2026-12-20", "10:00")), [["露台借用时间", "nudge"]]);
});

test("follow-up: seeing, clearing or putting off the person's reminder afterwards neither repeats what the follow-up said nor takes it down", async t => {
  const f = await running(t), nine = at("2026-12-19", "09:00");
  const seen = await waitFor(f, "看过了", "2026-12-19", { remind_at: nine }), cleared = await waitFor(f, "关掉了", "2026-12-19", { remind_at: nine }), later = await waitFor(f, "稍后", "2026-12-19", { remind_at: nine });
  assert.equal((await f.until(local("2026-12-19", "09:02"))).length, 6);
  await f.me.invoke(actions.acknowledgeReminder, { id: seen.id, remind_at: nine });
  await f.me.invoke(actions.update, { id: cleared.id, remind_at: null });
  await f.me.invoke(actions.update, { id: later.id, remind_at: at("2026-12-19", "10:00") });
  assert.deepEqual(f.stands().map(said => [said.title, said.channel_id]), [["看过了", "nudge"], ["关掉了", "nudge"], ["稍后", "nudge"]]);
  await f.restart();
  assert.deepEqual(await f.until(local("2026-12-19", "11:00")), [["稍后", undefined]]);
  // Seen ahead of the day, the row takes the follow-up over and the entry of its own goes.
  const ahead = await waitFor(f, "先看过", "2026-12-21", { remind_at: at("2026-12-19", "10:30") });
  await f.me.invoke(actions.acknowledgeReminder, { id: ahead.id, remind_at: at("2026-12-19", "10:30") });
  assert.deepEqual([f.own.size, f.rows().get(`task:${ahead.id}`)], [0, at("2026-12-21", "09:00")]);
});

test("follow-up: once the wait is over, or its day moved, it says nothing, and what it said is taken down", async t => {
  const over: Record<string, (f: Running, item: TodoItem) => Promise<unknown>> = {
    done: (f, { id }) => f.me.invoke(actions.status, { id, status: "done" }),
    "back to open": (f, { id }) => f.me.invoke(actions.status, { id, status: "open" }),
    archived: async (f, { id }) => { await f.me.invoke(actions.batch, { ids: [id], change: { status: "cancelled" } }); await f.me.invoke(actions.archive, { id, archived: true }); },
    deleted: (f, { id }) => f.me.invoke(actions.remove, { id }),
    "no day": (f, { id }) => f.me.invoke(actions.update, { id, waiting: { who: "场地方", what: "", follow_up_on: null } }),
    "nudged with no day": (f, { id }) => f.me.invoke(todoNudgeActions.record, { ids: [id], follow_up_on: null }),
  };
  for (const [name, end] of Object.entries(over)) for (const remind_at of [null, at("2026-12-18", "15:00")]) await t.test(`${name}${remind_at ? ", with a reminder of the person's own" : ""}`, async t => {
    const f = await running(t), nudges = (said: [string, string | undefined][]) => said.filter(([, channel]) => channel === "nudge");
    const before = await waitFor(f, "还没到", "2026-12-20", { remind_at }), after = await waitFor(f, "已经说过", "2026-12-19", { remind_at });
    assert.deepEqual(nudges(await f.until(local("2026-12-19", "10:00"))), [["已经说过", "nudge"]]);
    await end(f, before);
    await end(f, after);
    assert.deepEqual([f.own.size, f.stands().filter(said => said.channel_id)], [0, []]);
    assert.deepEqual(nudges(await f.until(local("2026-12-25"))), []);
  });
  const f = await running(t);
  const moved = await waitFor(f, "改了日子", "2026-12-19", { remind_at: at("2026-12-18", "15:00") });
  const change = await f.me.invoke(actions.update, { id: moved.id, waiting: { who: "场地方", what: "", follow_up_on: "2026-12-22" } });
  assert.deepEqual([...f.own.values()], [at("2026-12-22", "09:00")]);
  await f.me.invoke(actions.revert, { change_id: change.change_id! });
  assert.deepEqual([...f.own.values()], [at("2026-12-19", "09:00")], "undo puts the day back");
  await f.until(local("2026-12-18", "16:00"));
  await f.me.invoke(actions.update, { id: moved.id, waiting: { who: "场地方", what: "", follow_up_on: "2026-12-18" } });
  assert.deepEqual([f.own.size, await f.until(local("2026-12-25"))], [0, []], "a day already here is not rung after the fact");
});

test("follow-up: one letter about several things says so once, also when one of them has a reminder of the person's own", async t => {
  const f = await running(t);
  const hours = await waitFor(f, "露台借用时间", null, { remind_at: at("2026-12-20", "15:00") }), power = await waitFor(f, "电源在哪一侧", null);
  await waitFor(f, "发票", "2026-12-19");
  await f.me.invoke(actions.update, { id: hours.id, waiting: { who: "场地方", what: "", follow_up_on: null, since: "2026-12-14" } });
  await f.me.invoke(todoNudgeActions.record, { ids: [hours.id, power.id], follow_up_on: "2026-12-19" });
  assert.deepEqual((await f.until(local("2026-12-19", "09:30"))).sort(), [["发票", "nudge"], ["露台借用时间", "nudge"]].sort(), "what the letter did not ask about speaks for itself");
});

test("follow-up: a computer taken to another zone meanwhile still says so", async t => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = "Asia/Shanghai";
  const f = await running(t);
  await waitFor(f, "露台借用时间", "2026-12-19");
  await waitFor(f, "电源在哪一侧", "2026-12-19", { remind_at: at("2026-12-18", "15:00") });
  process.env.TZ = "Asia/Tokyo";
  assert.deepEqual((await f.until(local("2026-12-19", "12:00"))).filter(([, channel]) => channel).length, 2);
});

test("follow-up: starting again puts right an entry that was not made, or no longer has a reason", async t => {
  const f = await running(t);
  const item = await waitFor(f, "露台借用时间", "2026-12-19", { remind_at: at("2026-12-18", "15:00") });
  f.own.clear();
  f.own.set("follow:gone", at("2026-12-19", "09:00"));
  await f.restart();
  assert.deepEqual([...f.own], [[`follow:${item.id}`, at("2026-12-19", "09:00")]]);
});

test("waiting: again after it had ended is another wait, counted from today with nobody nudged; undoing the end keeps the old one", async t => {
  const f = fixture(t);
  const item = await wait(f, "预算", "李明", "2026-12-10", { contact: mail("ming@a.example") });
  await f.me.invoke(todoNudgeActions.record, { ids: [item.id], follow_up_on: "2026-12-19" });
  f.clock.now = local("2026-12-21");
  const ended = await f.me.invoke(actions.status, { id: item.id, status: "open" });
  await f.me.invoke(actions.revert, { change_id: ended.change_id! });
  const kept = (await f.me.invoke(actions.get, { id: item.id })).item;
  assert.deepEqual([kept.status, kept.waiting!.since, kept.waiting!.follow_up_on], ["waiting", "2026-12-10", "2026-12-19"]);
  await f.me.invoke(actions.status, { id: item.id, status: "done" });
  const again = await f.me.invoke(actions.status, { id: item.id, status: "waiting" });
  assert.deepEqual(again.item.waiting, { who: "李明", what: "预算", contact: mail("ming@a.example"), since: "2026-12-21", follow_up_on: null, nudged_at: null });
  await f.me.invoke(actions.revert, { change_id: again.change_id! });
  assert.equal((await f.me.invoke(actions.get, { id: item.id })).item.waiting!.since, "2026-12-10");
  // Said while it was not waiting yet: that is the wait it then starts with.
  await f.me.invoke(actions.update, { id: item.id, waiting: { who: "陈默", what: "名单", follow_up_on: null, since: "2026-12-18" } });
  assert.equal((await f.me.invoke(actions.status, { id: item.id, status: "waiting" })).item.waiting!.since, "2026-12-18");
});

test("waiting: asking for one person lists what they are waited on for, whatever the view would have been", async t => {
  const f = fixture(t);
  await wait(f, "预算", "李明", "2026-12-10");
  await wait(f, "名单", "陈默", "2026-12-11");
  const person = (await waitingList(f)).people[0]!.key;
  assert.deepEqual((await f.me.invoke(actions.list, { person })).items.map(item => item.title), ["预算"]);
  const page = await f.me.invoke(actions.list, { view: "all", person, page_size: 1 });
  assert.deepEqual([page.total, page.next_cursor, page.items.map(item => item.title)], [1, null, ["预算"]]);
});

test("repeat: a copy goes on where the series was, and a rule nobody could have written is refused", async t => {
  const f = fixture(t), every = { unit: "week" as const, every: 2, weekdays: [5], count: 3 };
  const first = (await f.me.invoke(actions.create, { title: "双周会", due_date: "2026-12-18", repeat: every })).item;
  const second = (await f.me.invoke(actions.status, { id: first.id, status: "done" })).next!;
  assert.deepEqual([second.repeat!.start, second.repeat!.on], ["2026-12-18", "2027-01-01"]);
  const { record } = f.store.exportRecord(second.id), copy = f.store.putRecord(record, "copy-1");
  assert.notEqual(copy.id, second.id);
  assert.deepEqual(copy.repeat, second.repeat, "two of the three are left, not three again");
  f.clock.now = local("2027-01-01");
  const last = (await f.me.invoke(actions.status, { id: copy.id, status: "done" })).next!;
  assert.equal((await f.me.invoke(actions.status, { id: last.id, status: "done" })).next, null);
  assert.throws(() => f.store.create({ title: "x" }, { actor: "user", actorId: "test" }, null, { ...second.repeat!, rule: { unit: "week", every: 0 } as never }), { code: "todo.invalid" });
});

test("repeat: the same to-do completed on two devices apart makes the same next one, and doing it over here never takes a used name", async t => {
  const here = fixture(t), there = fixture(t);
  const item = (await here.me.invoke(actions.create, { title: "周报", due_date: "2026-12-18", repeat: weekly })).item;
  there.store.putRecord(here.store.exportRecord(item.id).record, "move", item.id);
  const complete = (f: Fixture) => f.me.invoke(actions.status, { id: item.id, status: "done" }).then(result => result.next!.id);
  const next = await complete(here);
  assert.equal(await complete(there), next);
  await here.me.invoke(actions.status, { id: item.id, status: "open" });
  await here.me.invoke(actions.update, { id: item.id, repeat: weekly });
  assert.notEqual(await complete(here), next, "the next one is still here, so this is another");
});
