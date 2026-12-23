// 125-3a: the person's notifications (`horizontal/notifications`). One record per occurrence, told once, shown at the level the person
// has, and gone when it is over.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { NotificationOccurrence } from "@molis-ai/molis-work-contracts/services/notifications";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { forgetHomeProject, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";

type Said = { text: string };
const HOUR = 3_600_000, DAY = 24 * HOUR, OWNER = "1f390ec9-90d4-40dc-9d14-6a9f4f341144";
const occurrence = (over: Partial<NotificationOccurrence<Said>> = {}): NotificationOccurrence<Said> =>
  ({ owner_id: OWNER, partition_id: "project-a", channel_id: "nudge", recommended: "gentle", key: "nudge:42:1", content: { text: "No reply yet" }, ...over });

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "notifications-"));
  const clock = { at: Date.parse("2026-12-23T10:00:00.000Z") }, levels = new Map<string, NotificationLevel>(), heard = { times: 0 };
  const opened: ReturnType<typeof openHomeBlockDatabase>[] = [];
  const connect = () => { const db = openHomeBlockDatabase(home, NOTIFICATION_HOME_TABLES); opened.push(db); return db; };
  const open = () => new Notifications<Said>(connect(), { now: () => new Date(clock.at), chosen: (_owner, channel) => levels.get(channel), changed: () => { heard.times += 1; } });
  const all = open();
  t.after(() => { for (const db of opened) db.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, clock, levels, heard, all, open, texts: () => all.unseen().map(row => row.content.text) };
}

test("one occurrence is told once: saying it again, even after a restart or after it was put away, changes nothing", t => {
  const { all, open, heard } = setup(t);
  const first = all.post(occurrence());
  assert.equal(first.outcome, "new");
  assert.deepEqual(all.post(occurrence()), { notification_id: first.notification_id, outcome: "same" });
  assert.equal(all.close({ notification_id: first.notification_id }, "removed"), 1);
  const again = open();
  assert.equal(again.post(occurrence()).outcome, "same");
  assert.deepEqual(again.unseen(), []);
  assert.equal(heard.times, 2, "only the first telling and putting it away are news to a page");
});

test("the same occurrence in other words arrives again, though it was seen or put away", t => {
  const { all, clock } = setup(t);
  for (const state of ["seen", "removed", "over"] as const) {
    const key = `more:${state}`, { notification_id } = all.post(occurrence({ key }));
    all.close({ notification_id }, state);
    clock.at += HOUR;
    assert.deepEqual(all.post(occurrence({ key, content: { text: `Three more, ${state}` } })), { notification_id, outcome: "changed" });
    const back = all.unseen().find(row => row.notification_id === notification_id);
    assert.equal(back?.content.text, `Three more, ${state}`);
    assert.equal(back?.arrived_at, new Date(clock.at).toISOString());
  }
});

test("a key is the owner's in one space: another owner, another space and none at all are other occurrences", t => {
  const { all } = setup(t);
  const kinds = [occurrence(), occurrence({ owner_id: "system.connections" }), occurrence({ partition_id: "project-b" }), occurrence({ partition_id: null })];
  assert.deepEqual(kinds.map(one => all.post(one).outcome), ["new", "new", "new", "new"]);
  assert.deepEqual(all.unseen().map(row => row.partition_id).sort(), ["project-a", "project-a", "project-b", null].sort());
  assert.equal(all.told(OWNER, null, "nudge:42:1"), true);
  assert.equal(all.told(OWNER, null, "nudge:42:2"), false);
});

test("it is shown at the lower of the level it arrived at and the one chosen since, and is remembered at every level", t => {
  const { all, levels } = setup(t);
  all.post(occurrence({ key: "unchosen" }));
  assert.deepEqual(all.unseen().map(row => row.level), ["gentle"], "what its owner recommends, until the person chooses");
  all.close({ owner_id: OWNER, key_prefix: "unchosen" }, "over");
  levels.set("nudge", "strong");
  all.post(occurrence());
  levels.set("nudge", "silent");
  assert.deepEqual(all.unseen().map(row => row.level), ["silent"], "turned down: at once");
  all.post(occurrence({ key: "nudge:43:1" }));
  levels.set("nudge", "strong");
  assert.deepEqual(all.unseen().map(row => [row.key, row.level]), [["nudge:43:1", "silent"], ["nudge:42:1", "strong"]], "turned up: only what arrives from now on");
  levels.set("nudge", "off");
  all.post(occurrence({ key: "nudge:44:1" }));
  assert.equal(all.told(OWNER, "project-a", "nudge:44:1"), true);
  assert.equal(all.post(occurrence({ key: "nudge:44:1" })).outcome, "same");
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
