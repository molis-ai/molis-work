// 125-3a: the person's notifications (`horizontal/notifications`). One record per occurrence, told once, shown at the level the person
// has, and gone when it is over.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotificationOccurrence, NotificationQuietRule } from "@molis-ai/molis-work-contracts/services/notifications";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { forgetHomeProject, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";

type Said = { text: string };
const HOUR = 3_600_000, DAY = 24 * HOUR, OWNER = "1f390ec9-90d4-40dc-9d14-6a9f4f341144";
const occurrence = (over: Partial<NotificationOccurrence<Said>> = {}): NotificationOccurrence<Said> =>
  ({ owner_id: OWNER, partition_id: "project-a", channel_id: "nudge", recommended: "gentle", key: "nudge:42:1", content: { text: "No reply yet" }, ...over });

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "notifications-"));
  const clock = { at: Date.parse("2026-12-23T10:00:00.000Z") }, heard = { times: 0 };
  const opened: ReturnType<typeof openHomeBlockDatabase>[] = [];
  const connect = () => { const db = openHomeBlockDatabase(home, NOTIFICATION_HOME_TABLES); opened.push(db); return db; };
  const open = () => new Notifications<Said>(connect(), { now: () => new Date(clock.at), changed: () => { heard.times += 1; } });
  const all = open();
  t.after(() => { for (const db of opened) db.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, clock, heard, all, open, texts: () => all.current().map(row => row.content.text) };
}

test("one occurrence is told once: saying it again, even after a restart or after it was put away, changes nothing", t => {
  const { all, open, heard } = setup(t);
  const first = all.post(occurrence());
  assert.equal(first.outcome, "new");
  assert.deepEqual(all.post(occurrence()), { notification_id: first.notification_id, outcome: "same" });
  assert.equal(all.close({ notification_id: first.notification_id }, "removed"), 1);
  const again = open();
  assert.equal(again.post(occurrence()).outcome, "same");
  assert.deepEqual(again.current(), []);
  assert.equal(heard.times, 2, "only the first telling and putting it away are news to a page");
});

test("what is over about an object can be one thing said about it: the rest stands", t => {
  const { all, texts } = setup(t);
  all.post(occurrence({ key: "own:result:1", object_id: "42", content: { text: "Done" } }));
  all.post(occurrence({ key: "own:unsure:2", object_id: "42", content: { text: "Unsure" } }));
  all.close({ owner_id: OWNER, object_id: "42", key_prefix: "own:unsure:" }, "over");
  assert.deepEqual(texts(), ["Done"]);
  all.close({ owner_id: OWNER, object_id: "42" }, "over");
  assert.deepEqual(texts(), []);
});

test("what still waits is there again when its owner said too early that it was over, unless the person put it away; news is not", t => {
  const { all, texts } = setup(t), ask = occurrence({ key: "ask", waits: true, content: { text: "Approve?" } });
  const { notification_id } = all.post(ask); all.post(occurrence());
  all.close({ owner_id: OWNER, key_prefix: "" }, "over");
  assert.deepEqual([all.post(ask), all.post(occurrence()).outcome], [{ notification_id, outcome: "changed" }, "same"]);
  assert.deepEqual([texts(), all.claimBanners([notification_id])], [["Approve?"], []], "without another banner");
  all.close({ notification_id }, "removed");
  assert.equal(all.post(ask).outcome, "same");
  assert.deepEqual(texts(), []);
});

test("the same occurrence in other words arrives again, though it was seen or put away", t => {
  const { all, clock } = setup(t);
  for (const state of ["seen", "removed", "over"] as const) {
    const key = `more:${state}`, { notification_id } = all.post(occurrence({ key }));
    all.close({ notification_id }, state);
    clock.at += HOUR;
    assert.deepEqual(all.post(occurrence({ key, content: { text: `Three more, ${state}` } })), { notification_id, outcome: "changed" });
    const back = all.current().find(row => row.notification_id === notification_id);
    assert.equal(back?.content.text, `Three more, ${state}`);
    assert.equal(back?.arrived_at, new Date(clock.at).toISOString());
  }
});

test("a key is the owner's in one space: another owner, another space and none at all are other occurrences", t => {
  const { all } = setup(t);
  const kinds = [occurrence(), occurrence({ owner_id: "system.connections" }), occurrence({ partition_id: "project-b" }), occurrence({ partition_id: null })];
  assert.deepEqual(kinds.map(one => all.post(one).outcome), ["new", "new", "new", "new"]);
  assert.deepEqual(all.current().map(row => row.partition_id).sort(), ["project-a", "project-a", "project-b", null].sort());
  assert.equal(all.told(OWNER, null, "nudge:42:1"), true);
  assert.equal(all.told(OWNER, null, "nudge:42:2"), false);
});

test("it is shown at the lower of the level it arrived at and the one chosen since, and is remembered at every level", t => {
  const { all, open } = setup(t), nudge = { owner_id: OWNER, channel_id: "nudge" };
  all.post(occurrence({ key: "unchosen" }));
  assert.deepEqual(all.current().map(row => row.level), ["gentle"], "what its owner recommends, until the person chooses");
  all.close({ owner_id: OWNER, key_prefix: "unchosen" }, "over");
  all.choose(nudge, "strong");
  all.post(occurrence());
  all.choose(nudge, "silent");
  assert.deepEqual(all.current().map(row => row.level), ["silent"], "turned down: at once");
  all.post(occurrence({ key: "nudge:43:1" }));
  all.choose(nudge, "strong");
  assert.deepEqual(all.current().map(row => [row.key, row.level]), [["nudge:43:1", "silent"], ["nudge:42:1", "strong"]], "turned up: only what arrives from now on");
  all.choose(nudge, "off");
  all.post(occurrence({ key: "nudge:44:1" }));
  assert.equal(all.told(OWNER, "project-a", "nudge:44:1"), true);
  assert.equal(all.post(occurrence({ key: "nudge:44:1" })).outcome, "same");
  assert.deepEqual(open().choices(), [{ ...nudge, level: "off" }], "kept for the next start");
  all.choose(nudge, null);
  assert.deepEqual(all.choices(), []);
  all.post(occurrence({ key: "nudge:45:1" }));
  assert.equal(all.current()[0]?.level, "gentle", "back to what its owner recommends");
});

test("what waits for the person counts until it is over, though they have seen it; news counts until it is seen", t => {
  const { all, texts } = setup(t);
  const ask = all.post(occurrence({ key: "ask", waits: true, content: { text: "Approve?" } })), news = all.post(occurrence());
  for (const { notification_id } of [ask, news]) all.close({ notification_id }, "seen");
  assert.deepEqual(texts(), ["Approve?"]);
  assert.deepEqual(all.earlier(null, 10).items.map(row => row.content.text), ["No reply yet"]);
  all.close({ notification_id: ask.notification_id }, "over");
  assert.deepEqual(texts(), []);
});

test("the earlier ones come newest first, a page at a time, without what was put away, and one put away can be put back", t => {
  const { all, clock } = setup(t), ids: string[] = [];
  for (const text of ["1", "2", "3", "4"]) { clock.at += HOUR; ids.push(all.post(occurrence({ key: text, content: { text } })).notification_id); }
  clock.at += 49 * HOUR;
  all.close({ notification_id: ids[2]! }, "removed");
  const first = all.earlier(null, 2);
  assert.deepEqual(first.items.map(row => row.content.text), ["4", "2"]);
  const second = all.earlier(first.next_cursor, 2);
  assert.deepEqual([second.items.map(row => row.content.text), second.next_cursor], [["1"], null]);
  assert.deepEqual(all.earlier(null, 2, ids[0]!).items.map(row => row.content.text), ["1"], "a direct lookup reaches a later page");
  assert.deepEqual(all.earlier(null, 2, ids[2]!).items, [], "a removed notification stays out of a direct lookup");
  all.putBack(ids[2]!);
  assert.deepEqual(all.earlier(null, 2).items.map(row => row.content.text), ["4", "3"]);
});

test("put off, it is in no list until its time or until there are other words, and then it is news again", t => {
  const { all, clock, texts } = setup(t), { notification_id } = all.post(occurrence());
  assert.equal(all.later(notification_id, new Date(clock.at + HOUR).toISOString()), true);
  assert.deepEqual([texts(), all.earlier(null, 10).items], [[], []]);
  assert.equal(all.post(occurrence()).outcome, "same", "said again in the same words, it stays put off");
  assert.deepEqual(texts(), []);
  clock.at += HOUR;
  assert.equal(all.comeBackDue(), true);
  assert.deepEqual(all.current().map(row => [row.state, row.arrived_at]), [["new", new Date(clock.at).toISOString()]]);
  assert.equal(all.comeBackDue(), false, "once");
  all.later(notification_id, new Date(clock.at + HOUR).toISOString()); all.later(notification_id, new Date(clock.at + 2 * HOUR).toISOString());
  clock.at += HOUR;
  assert.deepEqual([all.comeBackDue(), texts()], [false, []], "put off again, it waits for the new time, whoever looks at the old one");
  clock.at += HOUR;
  assert.deepEqual([all.comeBackDue(), texts()], [true, ["No reply yet"]]);
  all.later(notification_id, "changed");
  assert.equal(all.comeBackDue(), false, "it has no time");
  all.post(occurrence({ content: { text: "They wrote back" } }));
  assert.deepEqual(texts(), ["They wrote back"]);
  all.later(notification_id, "changed");
  all.later(notification_id, null);
  assert.deepEqual(texts(), ["They wrote back"], "taken back at once");
  all.close({ notification_id }, "over");
  assert.equal(all.later(notification_id, "changed"), false, "over is over");
});

test("something put off where it waits hides what its owner said about it, says how it stood, and brings both back", t => {
  const { all, clock, texts } = setup(t), of = { owner_id: OWNER, partition_id: "project-a" }, partition_id = "project-a";
  all.post(occurrence({ object_id: "42" })); all.post(occurrence({ key: "other", object_id: "43", content: { text: "Other" } }));
  const until = new Date(clock.at + HOUR).toISOString(), id = all.putOff(of, { partition_id, object_id: "42", mark: "asks:1", until });
  assert.deepEqual([texts(), all.putOffs()], [["Other"], [{ partition_id, object_id: "42", mark: "asks:1", until }]]);
  assert.equal(all.putOff(of, { partition_id, object_id: "42", mark: "asks:2", until: "changed" }), id, "one record for one thing");
  assert.deepEqual(all.putOffs(), [{ partition_id, object_id: "42", mark: "asks:2", until: "changed" }]);
  all.putOff(of, { partition_id, object_id: "42", mark: "asks:2", until });
  clock.at += HOUR;
  assert.equal(all.comeBackDue(), true);
  assert.deepEqual([texts(), all.putOffs()], [["No reply yet", "Other"], []]);
  // An approval is told under the conversation it waits in; the page puts off the task that asks for it.
  const task = { partition_id, object_id: "task", mark: "", until: new Date(clock.at + HOUR).toISOString() };
  for (const back of [() => all.takeBack(of, "task"), () => { clock.at += HOUR; all.comeBackDue(); }]) {
    all.putOff(of, task, ["42"]);
    assert.deepEqual(texts(), ["Other"]);
    back();
    assert.deepEqual([texts().sort(), all.putOffs()], [["No reply yet", "Other"], []]);
  }
});

async function waitingLine(t: TestContext) {
  const { createPutOffs, waitingOf } = await import("../apps/workbench/src/browser/notifications/put-offs.js");
  const { all, clock, open } = setup(t);
  const of = { owner_id: OWNER, partition_id: "project-a" };
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.assign(globalThis, { document: { body: { dataset: { projectId: of.partition_id } }, querySelector: () => null } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "document", old);
    else Reflect.deleteProperty(globalThis, "document");
  });
  type Written = Parameters<typeof all.putOff>[1];
  const calls: { object_id: string; until: string | null; save(): void; fail(): void }[] = [], failures: unknown[] = [];
  const request = Object.assign((path: string, { body }: { body: Omit<Written, "until"> & { until: string | null } }) => {
    assert.equal(path, "/api/notifications");
    assert.equal(body.partition_id, of.partition_id);
    const held = Promise.withResolvers<void>();
    calls.push({ object_id: body.object_id, until: body.until, fail: () => held.reject(new Error("Not saved")), save() {
      if (body.until === null) all.takeBack(of, body.object_id);
      else all.putOff(of, { ...body, until: body.until });
      held.resolve();
    } });
    return held.promise;
  }, { toast: (_target: unknown, reason: unknown) => failures.push(reason) });
  const a = waitingOf({ kind: "work_item", id: "a" }, "Agenda", []);
  const b = waitingOf({ kind: "work_item", id: "b" }, "Agenda", []);
  const refreshes: number[] = [];
  const page = createPutOffs(request as never, () => [a, b], () => {}, () => refreshes.push(performance.now()));
  const until = new Date(clock.at + HOUR).toISOString();
  return { a, b, page, all, clock, open, calls, failures, refreshes, until };
}

test("IUI-34 a late failed put-off cannot roll back another matter that was saved", async t => {
  const { a, b, page, all, clock, calls, failures, refreshes, until } = await waitingLine(t);
  page.put(a, until);
  page.put(b, until);
  assert.deepEqual(calls.map(call => call.object_id), ["a", "b"]);
  calls[1]!.save();
  await flush();
  page.take({ items: [], put_off: all.putOffs() }, performance.now());
  const previous = refreshes.length;
  calls[0]!.fail();
  await flush();
  assert.deepEqual([page.has(a), page.has(b)], [false, true]);
  assert.deepEqual(page.all(), all.putOffs());
  assert.equal(failures.length, 1);
  assert.ok(refreshes.length > previous);
  clock.at += HOUR;
  assert.equal(all.comeBackDue(), true);
  assert.equal(page.take({ items: [], put_off: all.putOffs() }, performance.now()), true);
  assert.equal(page.has(b), false);
});

test("IUI-34 changing a time and taking a matter back keep their order through a failed write and a stale read", async t => {
  const { a, page, all, open, calls, failures, until } = await waitingLine(t);
  page.put(a, until);
  page.put(a, "changed");
  assert.equal(page.all()[0]?.until, "changed");
  calls[0]!.save();
  await flush();
  const late = { items: [], put_off: all.putOffs() }, started = performance.now();
  page.back(a.subject.id);
  assert.equal(page.has(a), false);
  calls[1]!.fail();
  await flush();
  assert.equal(page.has(a), false);
  assert.deepEqual(calls.map(call => call.until), [until, "changed", null]);
  calls[2]!.save();
  await flush();
  assert.equal(failures.length, 1);
  assert.deepEqual(open().putOffs(), []);
  assert.equal(page.take(null, performance.now()), false);
  assert.equal(page.take(late, started), false);
  assert.equal(page.has(a), false);
});

test("IUI-34 taking a matter back waits for the put-off, and a refusal restores only the last saved time", async t => {
  const { a, page, all, calls, until } = await waitingLine(t);
  page.put(a, until);
  page.put(a, "changed");
  page.back(a.subject.id);
  assert.equal(page.has(a), false);
  assert.equal(calls.length, 1);
  calls[0]!.save();
  await flush();
  calls[1]!.fail();
  await flush();
  calls[2]!.fail();
  await flush();
  assert.deepEqual(page.all(), all.putOffs());
  assert.equal(page.all()[0]?.until, until);
});

test("IUI-34 a change in what waits can release an earlier reminder without erasing a new choice", async t => {
  const { a, page, all, calls, failures, refreshes, until } = await waitingLine(t);
  page.put({ ...a, mark: "previous" }, "changed");
  calls[0]!.save();
  await flush();
  const readCount = refreshes.length;
  page.release(true, []);
  calls[1]!.fail();
  await flush();
  assert.equal(refreshes.length, readCount);
  assert.deepEqual(failures, []);
  page.release(true, []);
  page.put(a, until);
  assert.equal(page.has(a), true);
  assert.equal(calls.length, 3);
  calls[2]!.save();
  await flush();
  assert.deepEqual(calls.map(call => call.until), ["changed", null, null, until]);
  calls[3]!.save();
  await flush();
  assert.deepEqual(page.all(), all.putOffs());
  assert.equal(page.has(a), true);
});

test("an owner's kind of any name is a kind like others: none is taken for what the person put off", t => {
  const { all, clock, texts } = setup(t);
  const { notification_id } = all.post(occurrence({ channel_id: "later", object_id: "42" }));
  assert.deepEqual([texts(), all.putOffs()], [["No reply yet"], []]);
  all.later(notification_id, new Date(clock.at + HOUR).toISOString());
  clock.at += HOUR;
  assert.equal(all.comeBackDue(), true);
  assert.deepEqual(texts(), ["No reply yet"], "it comes back at its time, and is not deleted");
});

test("something else that waits about what was put off brings it back; news that waits for nobody does not", t => {
  const { all, clock, texts } = setup(t), until = new Date(clock.at + HOUR).toISOString(), of = { owner_id: OWNER };
  all.post(occurrence({ object_id: "work", waits: true, content: { text: "First question" } }));
  all.putOff(of, { partition_id: "project-a", object_id: "event", mark: "", until }, ["work"]);
  all.post(occurrence({ key: "done", object_id: "work", content: { text: "A part is done" } }));
  assert.deepEqual([texts(), all.putOffs().length], [["A part is done"], 1]);
  all.post(occurrence({ key: "elsewhere", partition_id: "project-b", object_id: "work", waits: true, content: { text: "Elsewhere" } }));
  assert.equal(all.putOffs().length, 1, "another space's is another thing");
  all.post(occurrence({ key: "second", object_id: "work", waits: true, content: { text: "Second question" } }));
  assert.deepEqual([texts().sort(), all.putOffs()], [["A part is done", "Elsewhere", "First question", "Second question"], []]);
});

test("a banner goes to the first window that asks, within a minute, and never twice", t => {
  const { all, clock } = setup(t), strong = (key: string, text = key) => occurrence({ key, recommended: "strong", content: { text } });
  const due = () => all.current().filter(row => row.banner_due).map(row => row.key);
  const { notification_id } = all.post(strong("a"));
  all.post(occurrence({ key: "quietly" }));
  assert.deepEqual(due(), ["a"]);
  assert.deepEqual([all.claimBanners([notification_id]), all.claimBanners([notification_id])], [[notification_id], []]);
  assert.deepEqual(due(), []);
  all.post(strong("a", "other words"));
  assert.deepEqual(due(), [], "said again in other words, it comes back to the list only");
  const late = all.post(strong("b"));
  clock.at += 60_001;
  assert.deepEqual([due(), all.claimBanners([late.notification_id])], [[], []]);
  const soon = () => new Date(clock.at + HOUR).toISOString();
  all.later(late.notification_id, soon()); clock.at += HOUR; all.comeBackDue();
  assert.deepEqual(due(), ["b"]);
  all.later(late.notification_id, soon()); clock.at += HOUR + 60_001; all.comeBackDue();
  assert.deepEqual(due(), [], "its time passed while nothing ran");
});

test("a quiet time applies as written: on its pages, until its end, between its hours, and not to its exceptions", t => {
  const { all, clock } = setup(t), nudge = { owner_id: OWNER, channel_id: "nudge" }, other = { owner_id: OWNER, channel_id: "failed" };
  const rule = (over: Partial<NotificationQuietRule>): NotificationQuietRule => ({ rule_id: "r", kind: "pause", except: [], enabled: true, created_at: "2026-12-23T00:00:00.000Z", ...over });
  const quiet = (over: Partial<NotificationQuietRule>) => { all.saveQuietRule(rule(over)); return all.quiet(nudge); };
  assert.deepEqual([quiet({ kind: "places", surfaces: ["pages"] }), quiet({ kind: "places", surfaces: [] }), quiet({ kind: "places" })], [["pages"], true, true]);
  assert.deepEqual([quiet({ until: new Date(clock.at + 1).toISOString() }), quiet({ until: new Date(clock.at).toISOString() }), quiet({ enabled: false })], [true, [], []]);
  const at = (hour: number, minute = 0) => { clock.at = new Date(2026, 11, 23, hour, minute).getTime(); };
  for (const [hour, minute, night, day] of [[21, 59, false, false], [22, 0, true, false], [3, 0, true, false], [8, 0, false, false], [9, 0, false, true], [18, 0, false, false]] as const) {
    at(hour, minute);
    assert.deepEqual([quiet({ kind: "hours", from: "22:00", to: "08:00" }), quiet({ kind: "hours", from: "09:00", to: "18:00" })], [night || [], day || []], `${hour}:${minute}`);
  }
  all.saveQuietRule(rule({ except: [nudge] }));
  assert.deepEqual([all.quiet(nudge), all.quiet(other)], [[], true]);
  all.saveQuietRule(rule({ kind: "places", surfaces: ["pages", "git"] }));
  all.saveQuietRule(rule({ rule_id: "second", kind: "places", surfaces: ["git", "todo"], except: [other] }));
  assert.deepEqual([all.quiet(nudge), all.quiet(other)], [["pages", "git", "todo"], ["pages", "git"]], "the pages of all that apply");
  all.removeQuietRule("r"); all.removeQuietRule("second");
  assert.deepEqual([all.quiet(other), all.quietRules()], [[], []]);
});

test("after 48 hours it is no longer news, unless the person is being waited for", t => {
  const { clock, all, texts } = setup(t);
  all.post(occurrence({ content: { text: "Old" } }));
  all.post(occurrence({ key: "ask", waits: true, content: { text: "Approve?" } }));
  clock.at += 48 * HOUR;
  assert.deepEqual(texts(), ["Approve?", "Old"]);
  clock.at += 1;
  assert.deepEqual(texts(), ["Approve?"]);
  all.close({ owner_id: OWNER, object_id: "none" }, "over");
  assert.deepEqual(texts(), ["Approve?"]);
});

test("what is over goes by conversation, object or key, and only there", t => {
  const { all, texts } = setup(t);
  const say = (text: string, over: Partial<NotificationOccurrence<Said>>) => all.post(occurrence({ key: text, content: { text }, ...over }));
  say("asks", { work_id: "w1", channel_id: "confirm" }); say("done", { work_id: "w1", channel_id: "done" }); say("other work", { work_id: "w2", channel_id: "confirm" });
  assert.equal(all.close({ work_id: "w1", channels: ["confirm"] }, "over"), 1);
  assert.deepEqual(texts(), ["other work", "done"]);
  assert.equal(all.close({ work_id: "w1", channels: [] }, "over"), 0);
  say("push a", { object_id: "42" }); say("push b", { object_id: "42", partition_id: "project-b" }); say("theirs", { object_id: "42", owner_id: "system.other" });
  assert.equal(all.close({ owner_id: OWNER, partition_id: "project-a", object_id: "42" }, "over"), 1);
  assert.deepEqual(texts(), ["theirs", "push b", "other work", "done"]);
  // `%` and `_` in a key are only characters, and what starts with the prefix to keep stays.
  say("c%1:v1:a", { partition_id: null }); say("c%1:v2:a", { partition_id: null }); say("cX1:v1:a", { partition_id: null });
  assert.equal(all.close({ owner_id: OWNER, partition_id: null, key_prefix: "c%1:", keep_prefix: "c%1:v2:" }, "over"), 1);
  assert.deepEqual(texts().slice(0, 2), ["cX1:v1:a", "c%1:v2:a"]);
});

test("what was put away or is over is not made seen later", t => {
  const { all } = setup(t);
  const { notification_id } = all.post(occurrence());
  assert.equal(all.close({ notification_id }, "over"), 1);
  assert.equal(all.close({ notification_id }, "seen"), 0);
  assert.equal(all.close({ notification_id }, "removed"), 0);
});

test("after 30 days only the mark of its words stays: the same words are not told again, other words are", t => {
  const { all, clock, texts } = setup(t);
  const { notification_id } = all.post(occurrence());
  all.post(occurrence({ key: "ask", waits: true, content: { text: "Approve?" } }));
  all.close({ notification_id }, "seen");
  clock.at += 30 * DAY;
  assert.equal(all.prune(), 0);
  clock.at += 1;
  assert.equal(all.prune(), 1);
  assert.deepEqual(texts(), ["Approve?"], "what still waits keeps its words");
  assert.equal(all.post(occurrence()).outcome, "same");
  assert.deepEqual(all.post(occurrence({ content: { text: "Still no reply" } })), { notification_id, outcome: "changed" });
  assert.deepEqual(texts(), ["Still no reply", "Approve?"]);
  // Put off to a time, and over before it: nothing comes back for it, so its words go like any other's.
  const { notification_id: off } = all.post(occurrence({ key: "off", content: { text: "Later" } }));
  all.later(off, new Date(clock.at + 90 * DAY).toISOString());
  all.close({ notification_id: off }, "over");
  clock.at += 31 * DAY;
  assert.equal(all.prune(), 2);
});

test("waiting for a change survives pruning and reopening, until the person takes it back or the task changes", t => {
  const { all, open, clock } = setup(t), partition_id = "project-a", owner = { owner_id: OWNER, partition_id };
  const waiting = { partition_id, object_id: "event", mark: JSON.stringify(["waiting", "Review draft"]), until: "changed" };
  const approval = occurrence({ key: "approve", object_id: "review", waits: true, content: { text: "Approve the draft?" } });
  all.post(approval);
  all.post(occurrence({ key: "ordinary", object_id: "other" }));
  const id = all.putOff(owner, waiting, ["review"]);
  clock.at += 31 * DAY;
  const restarted = open();
  assert.equal(restarted.prune(), 1, "only the ordinary notification expires");
  assert.deepEqual(restarted.earlier(null, 10).items, []);
  assert.deepEqual(restarted.putOffs(), [waiting]);
  assert.deepEqual(restarted.current(), []);
  assert.deepEqual(restarted.takeBack(owner, "event"), [id]);
  assert.deepEqual(restarted.putOffs(), []);
  assert.deepEqual(restarted.current().map(row => row.content.text), ["Approve the draft?"]);

  restarted.putOff(owner, waiting, ["review"]);
  clock.at += 31 * DAY;
  const again = open();
  assert.equal(again.prune(), 0);
  assert.equal(again.post(approval).outcome, "same");
  assert.deepEqual(again.putOffs(), [waiting]);
  assert.deepEqual(again.current(), []);
  again.post({ ...approval, content: { text: "Approve the revised draft?" } });
  assert.deepEqual(again.putOffs(), []);
  assert.deepEqual(again.current().map(row => row.content.text), ["Approve the revised draft?"]);
});

test("a deleted project and a removed installation take their notifications with them, and nothing else", t => {
  const { all, home, texts } = setup(t);
  all.post(occurrence({ content: { text: "A" }, install_id: "i1" }));
  all.post(occurrence({ partition_id: "project-b", content: { text: "B" }, install_id: "i2" }));
  all.post(occurrence({ partition_id: null, owner_id: "system.connections", content: { text: "Connection" } }));
  forgetHomeProject(home, NOTIFICATION_HOME_TABLES, "project-a");
  assert.deepEqual(texts(), ["Connection", "B"]);
  all.post(occurrence({ partition_id: "project-c", content: { text: "C" }, install_id: "i2" }));
  all.forgetInstallation("i2", "project-b");
  assert.deepEqual(texts(), ["C", "Connection"], "its data went in one space only");
  all.forgetInstallation("i2");
  assert.deepEqual(texts(), ["Connection"]);
});
