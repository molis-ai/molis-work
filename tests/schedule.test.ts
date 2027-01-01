import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type SelfRunningCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { SCHEDULE_PLUGIN_ID, scheduleActions, scheduleDirectoryAction, scheduleSentenceAction, type ScheduleItem, type ScheduleSentence, type ScheduleWritten } from "@molis-ai/molis-work-plugin-schedule";
import { dateArg, installTextForTest, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { daily, PROJECT, scheduleBench, weekly } from "./fixtures/schedule-bench.js";

test.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("schedule") }));

const refused = (code: string, key: string) => (error: unknown) => error instanceof ActionError && error.code === code && error.text_key === key;
/** Any other plugin. */
const OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8";

test("125-4b a task opens one conversation at each of its times, with the person's own words, and goes on to the next", async t => {
  const bench = await scheduleBench(t);
  const task = await bench.create({ repeat: weekly([1]) });
  assert.deepEqual([task.state, task.next_at, task.runs], ["on", "2026-12-21T01:00:00.000Z", []]);
  await bench.at("2026-12-21T01:00:30.000Z");
  await bench.at("2026-12-21T01:01:30.000Z");
  const [work] = [...bench.works.values()];
  assert.equal(bench.works.size, 1, "one time is one conversation, however often the timer looks");
  assert.deepEqual(work!.input, { request_id: `${task.id}:2026-12-21T01:00:00.000Z`, title: "周一简报", text: "把这周的进展写成三句话的简报。", line: task.id, tell: { done: "done", failed: "failed" } }, "the Assistant tells how it ended, under Schedule's own kinds");
  assert.deepEqual((await bench.item(task.id)).runs.map(run => [run.due_at, run.state, run.work_id]), [["2026-12-21T01:00:00.000Z", "running", "work-1"]]);
  Object.assign(work!, { state: "succeeded", reply: "本周三件事都办完了。" });
  const after = await bench.item(task.id);
  assert.deepEqual([after.next_at, after.runs[0]!.state, after.runs[0]!.reply], ["2026-12-28T01:00:00.000Z", "succeeded", "本周三件事都办完了。"], "how it went is the conversation's to say");
  bench.works.delete("work-1");
  assert.equal((await bench.item(task.id)).runs[0]!.state, "gone", "a deleted conversation is said to be gone, not failed");
});

test("one create request keeps its task across restarts, edits and deletion", async t => {
  const bench = await scheduleBench(t), input = { request_id: "morning", repeat: weekly([1]) };
  const lookup = (caller = {}) => bench.call<{ item: ScheduleItem | null }>(scheduleActions.created, { request_id: input.request_id }, caller);
  assert.equal((await lookup()).item, null);
  const [task, twice] = await Promise.all([bench.create(input), bench.create(input)]);
  assert.equal(twice.id, task.id);
  assert.equal(bench.entries().length, 1);
  await bench.call(scheduleActions.setEnabled, { id: task.id, enabled: false });
  await bench.start();
  const again = await bench.create(input);
  assert.deepEqual((await lookup()).item, again);
  assert.equal((await lookup({ actor_id: "other" })).item, null);
  assert.equal((await lookup({ delegated_by: "another-plugin" })).item, null);
  assert.deepEqual([again.id, again.state, bench.entries()], [task.id, "paused", []]);
  await assert.rejects(bench.create({ ...input, repeat: weekly([2]) }), { code: "actions.request_reused" });
  await bench.call(scheduleActions.remove, { id: task.id });
  await assert.rejects(lookup(), { code: "schedule.not_found" });
  await assert.rejects(bench.create(input), { code: "schedule.not_found" });
  assert.deepEqual((await bench.list()).items, []);
  const next = await bench.create({ ...input, request_id: "another" });
  assert.notEqual(next.id, task.id);
  assert.equal(bench.entries().length, 1);
});

test("125-4b a single time runs once and is over; about an object, that object goes with it", async t => {
  const bench = await scheduleBench(t), about = { kind: "risk", id: "risk-1" };
  const task = await bench.create({ at: "2026-12-14T20:00:00+08:00", subject: about });
  assert.deepEqual([task.run_at, task.next_at], ["2026-12-14T12:00:00.000Z", "2026-12-14T12:00:00.000Z"]);
  await bench.at("2026-12-14T12:00:00.000Z");
  assert.deepEqual([...bench.works.values()][0]!.input.about, about);
  const over = await bench.item(task.id);
  assert.deepEqual([over.state, over.next_at, bench.entries()], ["ended", null, []]);
  await assert.rejects(bench.call(scheduleActions.setEnabled, { id: task.id, enabled: false }).then(() => bench.call(scheduleActions.setEnabled, { id: task.id, enabled: true })), refused("schedule.invalid", "schedule.error.time-past"));
  const again = await bench.call<{ item: { state: string; next_at: string } }>(scheduleActions.update, { task_id: task.id, at: "2026-12-15T20:00:00+08:00" });
  assert.deepEqual([again.item.state, again.item.next_at], ["on", "2026-12-15T12:00:00.000Z"], "a new time turns it on again");
  const listed = await bench.call<{ items: { id: string }[] }>(scheduleActions.list, { subject: about });
  assert.deepEqual(listed.items.map(item => item.id), [task.id]);
  assert.deepEqual((await bench.call<{ items: unknown[] }>(scheduleActions.list, { subject: { kind: "risk", id: "other" } })).items, []);
});

test("Schedule paginates one subject without truncating unpaged review requests", async t => {
  const bench = await scheduleBench(t), subject = { kind: "risk", id: "first" };
  const first = await bench.create({ subject, at: "2026-12-14T11:00:00Z" }), second = await bench.create({ subject, at: "2026-12-14T12:00:00Z" });
  await bench.create({ subject: { ...subject, id: "other" }, at: "2026-12-14T10:00:00Z" });
  const list = (input: object) => bench.call<Awaited<ReturnType<typeof bench.list>>>(scheduleActions.list, { subject, ...input });
  assert.deepEqual((await list({})).items.map(item => item.id), [first.id, second.id]);
  const page = await list({ page_size: 1 });
  assert.deepEqual(page.items.map(item => item.id), [first.id]);
  assert.ok(page.next_cursor);
  const next = await list({ cursor: page.next_cursor });
  assert.deepEqual([next.items.map(item => item.id), next.next_cursor], [[second.id], null]);
  await assert.rejects(list({ subject: { ...subject, id: "other" }, cursor: page.next_cursor }), refused("actions.input_invalid", "common.error.invalid"));
});

test("Schedule handles a synced id with colons for missed, manual and scheduled runs", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily() }), id = "a:b";
  await bench.call(scheduleActions.setEnabled, { id: task.id, enabled: false });
  bench.db.prepare("UPDATE schedule_tasks SET task_id=? WHERE task_id=?").run(id, task.id);
  await bench.call(scheduleActions.setEnabled, { id, enabled: true });
  await bench.at("2026-12-15T08:00:00.000Z");
  assert.deepEqual(bench.told.map(notice => notice.open?.id), [id]);
  const stop = new AbortController();
  bench.world.open = async () => { stop.abort(); throw new Error("stopped"); };
  await assert.rejects(bench.call(scheduleActions.run, { id }, { signal: stop.signal }), { name: "AbortError" });
  await bench.at("2026-12-15T08:01:30.000Z");
  assert.equal((await bench.item(id)).runs[0]!.state, "failed");
  bench.world.open = async () => {};
  await bench.at("2026-12-15T15:00:00.000Z");
  assert.equal(bench.works.get("work-1")?.input.request_id, id + ":2026-12-15T15:00:00.000Z");
});

test("Schedule still shows a one-off task at the end of the grace period", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ at: "2026-12-14T11:00:00Z" });
  bench.set("2026-12-14T11:10:00.000Z");
  assert.equal((await bench.item(task.id)).next_at, task.run_at);
  await bench.at("2026-12-14T11:10:00.000Z");
  assert.deepEqual([(await bench.item(task.id)).state, bench.works.size], ["ended", 1]);
});

test("125-4b a time nothing was running for is missed, never made up, and said as missed", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  await bench.at("2026-12-16T08:00:00.000Z");
  assert.equal(bench.works.size, 0);
  const item = await bench.item(task.id);
  assert.deepEqual(item.runs.map(run => [run.due_at, run.state]), [["2026-12-15T15:00:00.000Z", "missed"], ["2026-12-14T15:00:00.000Z", "missed"]]);
  assert.equal(item.next_at, "2026-12-16T15:00:00.000Z");
  const missed = (count: number, at: string) => [{ channel_id: "failed", key: `missed:${task.id}:2026-12-14T15:00:00.000Z`, title: { key: "schedule.notification.missed", args: textArgs({ title: "周一简报" }) },
    body: { key: "schedule.notification.missed-last", args: textArgs({ count, at: dateArg(at, "month-day-time") }) }, open: { surface: SCHEDULE_PLUGIN_ID, id: task.id, title: "周一简报" } }];
  assert.deepEqual(bench.told, missed(2, "2026-12-15T15:00:00.000Z"), "the times missed since it last ran are one notice");
  await bench.at("2026-12-17T08:00:00.000Z");
  assert.deepEqual(bench.told, missed(3, "2026-12-16T15:00:00.000Z"), "one more is said in the same notice");
  await bench.at("2026-12-17T15:05:00.000Z");
  assert.equal(bench.works.size, 1, "within the ten minutes of grace it still runs");
  await bench.start();
  assert.equal(bench.told.length, 1, "after a run, what was missed before it is not said again");
});

test("Schedule deletion confirms the version the person saw, even for two writes in one clock tick", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: weekly([1]) });
  const id = task.id;
  await bench.call(scheduleActions.run, { id });
  const seen = await bench.item(id);
  await bench.call(scheduleActions.update, { task_id: id, instructions: "只汇总本月的进展。" });
  assert.notEqual((await bench.item(id)).updated_at, seen.updated_at, "local revisions advance in the same tick");
  // A synced replacement can still carry an equal timestamp.
  bench.db.prepare("UPDATE schedule_tasks SET updated_at = ? WHERE task_id = ?").run(seen.updated_at, id);
  const newer = await bench.item(id);
  assert.equal(seen.updated_at, newer.updated_at);
  assert.notEqual(seen.revision, newer.revision);
  await assert.rejects(bench.call(scheduleActions.remove, { id, expected_revision: seen.revision }), refused("actions.conflict", "schedule.error.delete-changed"));
  assert.deepEqual(await bench.item(id), newer);
  assert.equal(newer.instructions, "只汇总本月的进展。");
  assert.equal(bench.kept(), 1);
  assert.equal(bench.entries().length, 1);
  await bench.call(scheduleActions.remove, { id, expected_revision: newer.revision });
  assert.deepEqual([(await bench.list()).items, bench.entries(), bench.kept()], [[], [], 0]);
  assert.equal(bench.works.size, 1);
});

test("125-4b turned off it waits for nothing; changed, it keeps what was left out; run now leaves its times alone; deleted, nothing is left", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: weekly([1]) });
  const off = await bench.call<{ item: { state: string; next_at: null } }>(scheduleActions.setEnabled, { id: task.id, enabled: false });
  assert.deepEqual([off.item.state, off.item.next_at, bench.entries()], ["paused", null, []]);
  const renamed = await bench.call<{ item: { state: string; title: string; instructions: string } }>(scheduleActions.update, { task_id: task.id, title: "周会简报" });
  assert.deepEqual([renamed.item.state, renamed.item.title, renamed.item.instructions], ["paused", "周会简报", "把这周的进展写成三句话的简报。"], "a new name alone does not turn it on");
  await bench.call(scheduleActions.setEnabled, { id: task.id, enabled: true });
  const ran = await bench.call<{ item: { next_at: string; runs: { state: string }[] } }>(scheduleActions.run, { id: task.id });
  assert.deepEqual([ran.item.next_at, ran.item.runs.length, bench.works.size], ["2026-12-21T01:00:00.000Z", 1, 1]);
  await bench.call(scheduleActions.remove, { id: task.id });
  assert.deepEqual([(await bench.list()).items, bench.entries(), bench.kept()], [[], [], 0]);
  assert.equal(bench.works.size, 1, "the conversations it opened stay");
  await assert.rejects(bench.item(task.id), refused("schedule.not_found", "schedule.error.task-missing"));
});

test("S-agent-undo each change to a task is taken back by its id, whole, and refused once the task changed or ran since", async t => {
  const bench = await scheduleBench(t), revert = (change_id: string) => bench.call(scheduleActions.revert, { change_id });
  const { item: task, change_id: made } = await bench.call<ScheduleWritten>(scheduleActions.create, { title: "周一简报", instructions: "写三句话。", repeat: weekly([1]) });
  const renamed = await bench.call<ScheduleWritten>(scheduleActions.update, { task_id: task.id, title: "周会简报", repeat: weekly([2]) });
  const off = await bench.call<{ change_id: string }>(scheduleActions.setEnabled, { id: task.id, enabled: false });
  await assert.rejects(revert(renamed.change_id!), refused("schedule.conflict", "schedule.error.changed-since"));
  await revert(off.change_id);
  await revert(renamed.change_id!);
  const { updated_at: _then, revision, ...before } = task, { updated_at: _now, revision: current, ...after } = await bench.item(task.id);
  assert.notEqual(current, revision);
  assert.deepEqual(after, before);
  await assert.rejects(revert(off.change_id), refused("schedule.not_found", "schedule.error.change-gone"), "once");
  await bench.call(scheduleActions.run, { id: task.id });
  await assert.rejects(revert(made!), refused("schedule.conflict", "schedule.error.changed-since"), "one that ran is not taken back as new");
  const ran = await bench.item(task.id), deleted = await bench.call<{ change_id: string }>(scheduleActions.remove, { id: task.id });
  await revert(deleted.change_id);
  const back = await bench.item(task.id);
  assert.deepEqual([back.title, back.next_at, back.runs], [ran.title, ran.next_at, ran.runs], "with its runs and its next time");
  const second = await bench.call<ScheduleWritten>(scheduleActions.create, { title: "另一件", instructions: "看一眼。", repeat: daily() });
  await revert(second.change_id!);
  assert.deepEqual((await bench.list()).items.map(item => item.id), [task.id]);
});

test("125-4b what cannot be a time is refused in words, and nothing is kept", async t => {
  const bench = await scheduleBench(t);
  for (const [input, key] of [
    [{ at: "2027-02-29T20:00:00Z" }, "date-invalid"],
    [{}, "timing-missing"], [{ at: "2026-12-14T20:00:00+08:00", repeat: weekly([1]) }, "timing-both"], [{ at: "2026-12-01T20:00:00+08:00" }, "time-past"], [{ at: "2026-12-20T20:00:00" }, "time-zone"],
    [{ repeat: { ...weekly([1]), rule: { unit: "week", every: 1, weekdays: [] } } }, "repeat-invalid"], [{ repeat: { ...daily(), rule: { unit: "day", every: 1, until: "2026-12-05" } } }, "repeat-over"],
  ] as const) await assert.rejects(bench.create(input), refused("schedule.invalid", `schedule.error.${key}`), key);
  assert.deepEqual((await bench.list()).items, []);
  const words = "每一个字都留着。".repeat(20_000), long = await bench.create({ title: words, instructions: words, at: "2030-12-14T20:00:00+08:00" });
  assert.deepEqual([long.title, long.instructions], [words, words], "however long, kept whole (decision 91); however far ahead, kept");
});

test("125-4b a time that could not open its conversation says why, once, and the next is still waited for", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  bench.world.modelReady = false;
  bench.world.open = async () => { throw new ActionError("actions.model_required", "No model", { text_key: "common.error.model-required" }); };
  await bench.at("2026-12-14T15:00:00.000Z");
  await bench.at("2026-12-14T15:02:00.000Z");
  bench.world.open = async () => { throw new ActionError("other.private", "its own words", { text_key: "other.error.private" }); };
  await bench.at("2026-12-15T15:00:00.000Z");
  const item = await bench.item(task.id);
  assert.deepEqual(item.runs.map(run => [run.due_at, run.state, run.problem]), [["2026-12-15T15:00:00.000Z", "failed", null], ["2026-12-14T15:00:00.000Z", "failed", { text_key: "common.error.model-required" }]],
    "another owner's words are not Schedule's to say");
  assert.deepEqual([item.next_at, (await bench.list()).model_ready], ["2026-12-16T15:00:00.000Z", false]);
});

test("125-4b C-09 a time whose authority went away writes nothing and is tried again", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ at: "2026-12-14T20:00:00+08:00" });
  bench.world.authority = () => { throw new ActionError("actions.forbidden", "Disabled", { text_key: "common.error.forbidden" }); };
  await bench.at("2026-12-14T12:00:00.000Z");
  assert.deepEqual([bench.works.size, bench.failures.length, bench.kept()], [0, 1, 0]);
  bench.world.authority = () => {};
  await bench.at("2026-12-14T12:02:00.000Z");
  assert.deepEqual([bench.works.size, (await bench.item(task.id)).runs.length], [1, 1]);
});

test("125-4b starting again puts right what a stop left: runs that never ended, notices not sent, and the times waited for", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  const start = bench.db.prepare("INSERT INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, '2026-12-13T15:00:00.000Z', 'starting', '2026-12-13T15:00:01.000Z')");
  start.run(task.id);
  bench.db.prepare("INSERT INTO schedule_pending_notifications (key, payload_json, created_at) VALUES ('kept', ?, '2026-12-13T15:00:02.000Z')").run(JSON.stringify({ channel_id: "done", key: "kept", title: "留着的", body: "正文" }));
  for (const [key] of bench.due.entries({ partition_id: "bench-project" }).items.map(entry => [entry.entry_key])) bench.due.cancel({ install_id: "schedule-install", plugin_id: "4bf2ba62-9fbf-4992-afb8-a439d8224336", partition_id: "bench-project" }, key!);
  await bench.start();
  assert.deepEqual((await bench.item(task.id)).runs[0]!, { due_at: "2026-12-13T15:00:00.000Z", state: "failed", work_id: null, problem: { text_key: "schedule.run.interrupted" }, reply: null });
  assert.deepEqual([bench.told.map(sent => [sent.key, sent.channel_id]), bench.entries()], [
    [[`${task.id}:2026-12-13T15:00:00.000Z`, "failed"], ["kept", "done"]], [["task", "2026-12-14T15:00:00.000Z"]]]);
  await bench.start();
  assert.equal(bench.told.length, 2, "what was said is not said again by the next start");
});

test("125-4b what comes next is listed as running by itself and in the directory, and follows every change", async t => {
  const bench = await scheduleBench(t), later = await bench.create({ title: "晚些", repeat: daily("23:00") }), sooner = await bench.create({ title: "先来", at: "2026-12-14T20:00:00+08:00" });
  const rows = async () => (await bench.call<SelfRunningCollection>(scheduleActions.running, {})).items.map(row => [row.title, row.next_at]).sort((a, b) => a[1]!.localeCompare(b[1]!));
  assert.deepEqual(await rows(), [["先来", "2026-12-14T12:00:00.000Z"], ["晚些", "2026-12-14T15:00:00.000Z"]]);
  const tools = { page: "directory", search: { key: "common.directory-list.search" } };
  assert.deepEqual(await bench.call(scheduleDirectoryAction, { limit: 5 }), { tools, sections: [{ rows: [{ id: sooner.id, title: "先来" }, { id: later.id, title: "晚些" }] }], more: 0 });
  assert.deepEqual(await bench.call(scheduleDirectoryAction, { limit: 1, search: "晚" }), { tools, sections: [{ rows: [{ id: later.id, title: "晚些" }] }], more: 0 });
  await bench.at("2026-12-14T12:00:00.000Z");
  await bench.call(scheduleActions.update, { task_id: later.id, title: "改了名" });
  assert.deepEqual(await rows(), [["改了名", "2026-12-14T15:00:00.000Z"]]);
});

test("a missed task cannot be undone after the list forgets it, even when the first wake comes over a month late", async t => {
  const bench = await scheduleBench(t);
  const make = (request_id: string, at: string) => bench.call<ScheduleWritten>(
    scheduleActions.create, { title: "简报", instructions: "整理本周进度", request_id, at });
  const old = await make("old", "2026-12-15T03:00:00Z");
  const late = await make("late", "2026-12-17T03:00:00Z");
  const future = await make("future", "2027-06-01T03:00:00Z");
  const undo = (task: typeof old) => bench.call(scheduleActions.revert, { change_id: task.change_id });
  await bench.at("2026-12-15T06:00:00Z");
  assert.equal((await bench.item(old.item.id)).runs[0]?.state, "missed");
  await bench.at("2027-02-12T00:00:00Z");
  assert.deepEqual(bench.due.expired({ partition_id: PROJECT }).items, []);
  await bench.start();
  await make("new", "2027-07-01T03:00:00Z"); // Run undo cleanup after the other changes have aged.
  for (const task of [old, late]) {
    await assert.rejects(undo(task), refused("schedule.conflict", "schedule.error.changed-since"));
    assert.equal((await bench.item(task.item.id)).state, "ended");
  }
  assert.deepEqual(await undo(future), { reverted: true });
  await assert.rejects(undo(future), refused("schedule.not_found", "schedule.error.change-gone"));
  assert.equal(bench.works.size, 0);
});

test("past the grace period, undo cannot beat the next timer scan on restart or disable", async t => {
  const bench = await scheduleBench(t);
  const make = (request_id: string, timing: object) => bench.call<ScheduleWritten>(
    scheduleActions.create, { title: "简报", instructions: "整理本周进度", request_id, ...timing });
  const once = await make("once", { at: "2026-12-14T03:00:00Z" });
  const recurring = await make("daily", { repeat: daily("11:00") });
  const disabledFirst = await make("disabled-first", { repeat: daily("11:00") });
  const boundary = await make("boundary", { at: "2026-12-14T03:00:01Z" });
  const undo = (task: typeof once) => bench.call(scheduleActions.revert, { change_id: task.change_id });
  bench.set("2026-12-14T03:10:01Z");
  await bench.start();
  assert.deepEqual(await undo(boundary), { reverted: true }, "exactly ten minutes is still within grace");
  for (const task of [once, recurring]) await assert.rejects(undo(task), refused("schedule.conflict", "schedule.error.changed-since"));
  bench.set("2026-12-14T03:09:59Z");
  for (const task of [once, recurring]) await assert.rejects(undo(task), refused("schedule.conflict", "schedule.error.changed-since"), "moving the clock back cannot restore an expired receipt");
  bench.set("2026-12-14T03:10:01Z");
  bench.due.clearInstall("schedule-install", PROJECT);
  bench.set("2026-12-14T03:09:59Z");
  await bench.start();
  for (const task of [once, recurring, disabledFirst]) await assert.rejects(undo(task), refused("schedule.conflict", "schedule.error.changed-since"));
  assert.equal((await bench.list()).items.length, 3);
  assert.equal(bench.works.size, 0);
});

test("an occurrence skipped during a hold does not spend a creation receipt", async t => {
  const bench = await scheduleBench(t);
  const task = await bench.call<ScheduleWritten>(scheduleActions.create,
    { title: "阅读", instructions: "整理本周进度", repeat: daily(), request_id: "held" });
  bench.due.hold(PROJECT, "2026-12-16T03:00:00Z");
  await bench.at("2026-12-16T04:00:00Z");
  await bench.start();
  assert.deepEqual((await bench.item(task.item.id)).runs, []);
  assert.deepEqual(await bench.call(scheduleActions.revert, { change_id: task.change_id }), { reverted: true });
});

test("Schedule page receipts require the person even at the handler", async t => {
  const bench = await scheduleBench(t);
  const input = { title: "简报", instructions: "整理本周进度", repeat: daily("23:00"), request_id: "before" };
  const { item: made, change_id } = await bench.call<ScheduleWritten>(scheduleActions.create, input);
  assert.ok(change_id);
  const forbidden = refused("actions.forbidden", "common.error.forbidden");
  for (const caller of [
    { audience: "plugin", principal: { kind: "plugin", plugin_uuid: OTHER } },
    { audience: "user", principal: { kind: "plugin", plugin_uuid: OTHER } },
    { audience: "user", delegated_by: "other" },
    { audience: "user", calling_plugin_uuid: OTHER },
  ] as const) {
    assert.deepEqual(await bench.call(scheduleActions.created, { request_id: input.request_id }, caller), { item: null });
    await assert.rejects(bench.call(scheduleActions.revert, { change_id }, caller), forbidden);
  }
  assert.deepEqual((await bench.list()).items.map(item => item.id), [made.id]);
});

test("125-4b only Schedule takes its own times", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  const wake = { capability_id: "schedule.times.wake" }, time = { entry_key: `task:${task.id}`, due_at: "2026-12-14T15:00:00.000Z" };
  for (const principal of [{ kind: "plugin", plugin_uuid: OTHER }, { kind: "human", entry: "workbench" }] as const)
    await assert.rejects(bench.call(wake, time, { audience: "plugin", principal }), refused("actions.forbidden", "common.error.forbidden"));
  assert.equal(bench.works.size, 0);
});

test("125-4b the last time of a rule that ends is carried out, whatever else is written before its turn", async t => {
  const bench = await scheduleBench(t), last = { ...daily("23:00"), rule: { unit: "day", every: 1, until: "2026-12-14" } };
  const first = await bench.create({ title: "一", repeat: last }), second = await bench.create({ title: "二", repeat: last });
  bench.set("2026-12-14T15:03:00.000Z");
  await bench.start();
  await bench.at("2026-12-14T15:03:00.000Z");
  assert.deepEqual([bench.works.size, bench.entries()], [2, []]);
  for (const { id } of [first, second]) assert.deepEqual([(await bench.item(id)).state, (await bench.item(id)).runs.length], ["ended", 1]);
});

test("125-4b C-09 a \"run now\" whose caller called it off is not carried out later; what it had come to is written down", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ at: "2026-12-14T23:00:00+08:00" }), gone = new AbortController();
  const requests: unknown[] = [];
  bench.world.open = async input => { requests.push(input.request_id); gone.abort(); };
  await assert.rejects(bench.call(scheduleActions.run, { id: task.id }, { signal: gone.signal, beforeEffect: async () => { gone.signal.throwIfAborted(); } }), { name: "AbortError" });
  assert.deepEqual([bench.works.size, (await bench.item(task.id)).runs[0]!.state], [1, "running"]);
  await bench.at("2026-12-14T02:01:00.000Z");
  assert.deepEqual([bench.works.size, requests.length, (await bench.item(task.id)).runs[0]!.work_id], [1, 1, "work-1"], "the conversation already opened is named, and no second one");
  const other = await bench.create({ title: "另一件", at: "2026-12-15T23:00:00+08:00" }), stop = new AbortController();
  bench.world.open = async () => { stop.abort(); throw new Error("gone"); };
  await assert.rejects(bench.call(scheduleActions.run, { id: other.id }, { signal: stop.signal }), { name: "AbortError" });
  bench.world.open = async input => { requests.push(input.request_id); };
  await bench.at("2026-12-14T02:02:30.000Z");
  const over = (await bench.item(other.id)).runs[0]!;
  assert.deepEqual([over.state, over.problem, bench.works.size, requests.length], ["failed", { text_key: "schedule.run.interrupted" }, 1, 1]);
});

test("125-4b a time cut off when Schedule stopped is asked for again within the grace, also once it has started again", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ at: "2026-12-14T23:00:00+08:00" }), requests: unknown[] = [];
  bench.world.open = async input => {
    requests.push(input.request_id);
    if (requests.length === 1) { bench.world.authority = () => { throw new DOMException("stopped", "AbortError"); }; throw new Error("gone"); }
  };
  await bench.at("2026-12-14T15:00:00.000Z");
  bench.world.authority = () => {};
  await bench.start();
  assert.deepEqual([bench.works.size, bench.entries()], [0, [["task", "2026-12-14T15:00:00.000Z"]]], "its entry is still there");
  await bench.at("2026-12-14T15:02:00.000Z");
  assert.deepEqual([bench.works.size, new Set(requests).size, (await bench.item(task.id)).runs.length], [1, 1, 1]);
});

test("125-4b turned off or changed just before its time, it is let go or carried out as it stands now", async t => {
  const bench = await scheduleBench(t), off = await bench.create({ title: "停", at: "2026-12-14T23:00:00+08:00" }), changed = await bench.create({ title: "改", at: "2026-12-14T23:00:00+08:00" });
  let once = true;
  bench.world.authority = () => {
    if (!once) return;
    once = false;
    bench.db.prepare("UPDATE schedule_tasks SET enabled = 0 WHERE task_id = ?").run(off.id);
    bench.db.prepare("UPDATE schedule_tasks SET instructions = '新的说法' WHERE task_id = ?").run(changed.id);
  };
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual([...bench.works.values()].map(work => work.input.text), ["新的说法"]);
});

test("Schedule skips an old wake if the person moves it to a new repeat during authorization", async t => {
  const bench = await scheduleBench(t);
  const due_at = "2026-12-14T15:00:00.000Z";
  const once = await bench.create({ at: due_at }), repeating = await bench.create({ repeat: daily("23:00") });
  bench.set(due_at);
  for (const { id } of [once, repeating]) {
    // The registry already handed this time to the plugin. Move it through the public action just before the run starts.
    let changed = false;
    await bench.call({ capability_id: "schedule.times.wake" }, { entry_key: "task:" + id, due_at }, {
      audience: "plugin", principal: { kind: "plugin", plugin_uuid: SCHEDULE_PLUGIN_ID },
      beforeEffect: async () => {
        if (changed) return;
        changed = true;
        await bench.call(scheduleActions.update, { task_id: id, instructions: "明早再看", repeat: daily("08:00") });
      },
    });
    const task = await bench.item(id);
    assert.deepEqual([task.next_at, task.runs], ["2026-12-15T00:00:00.000Z", []]);
  }
  assert.equal(bench.works.size, 0);
  await bench.at("2026-12-15T00:00:00.000Z");
  assert.deepEqual([...bench.works.values()].map(work => work.input.text), ["明早再看", "明早再看"]);
});

test("125-4b a run cut off by the Host's stop is said once, not also as a time nobody was there for", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") }), due_at = "2026-12-14T15:00:00.000Z";
  bench.db.prepare("INSERT INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, ?, 'starting', ?)").run(task.id, due_at, due_at);
  bench.set("2026-12-15T02:00:00.000Z");
  await bench.start();
  await bench.at("2026-12-15T02:00:00.000Z");
  assert.deepEqual((await bench.item(task.id)).runs.map(run => [run.due_at, run.state]), [[due_at, "failed"]]);
});

test("125-4b a time nobody was running for moves on to the next one", async t => {
  const bench = await scheduleBench(t);
  await bench.create({ title: "每晚", repeat: daily("23:00") });
  const next = async () => (await bench.call<SelfRunningCollection>(scheduleActions.running, {})).items.map(row => row.next_at);
  assert.deepEqual(await next(), ["2026-12-14T15:00:00.000Z"]);
  await bench.at("2026-12-15T02:00:00.000Z");
  assert.deepEqual([await next(), bench.works.size], [["2026-12-15T15:00:00.000Z"], 0]);
});

test("125-3a one that did not open is told, except to the person who runs it now and sees why; deleted, nothing said about it is left", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  bench.world.open = async () => { throw new ActionError("actions.model_required", "No model", { text_key: "common.error.model-required" }); };
  const { item } = await bench.call<{ item: { runs: { state: string; problem: unknown }[] } }>(scheduleActions.run, { id: task.id });
  assert.deepEqual([item.runs[0]!.state, item.runs[0]!.problem, bench.told], ["failed", { text_key: "common.error.model-required" }, []]);
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual(bench.told.map(sent => [sent.channel_id, sent.open!.id, sent.body]), [["failed", task.id, { key: "common.error.model-required" }]]);
  await bench.call(scheduleActions.remove, { id: task.id });
  assert.deepEqual(bench.told, []);
});

test("Schedule removes queued notices when deleting a task and keeps other notices", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily() }), other = await bench.create({ repeat: daily() });
  const pending = bench.db.prepare("INSERT INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)");
  for (const { id } of [task, other]) pending.run(id, JSON.stringify({ key: id, channel_id: "failed", title: id, open: { surface: SCHEDULE_PLUGIN_ID, id } }), "2026-12-13T15:00:00.000Z");
  await bench.call(scheduleActions.remove, { id: task.id });
  await bench.start();
  assert.deepEqual(bench.told.map(sent => sent.open?.id), [other.id]);
});

test("Schedule ignores a late failure for a task removed while opening its conversation", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily() });
  bench.world.open = async () => {
    await bench.call(scheduleActions.remove, { id: task.id });
    throw new Error("The conversation did not open");
  };
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual([bench.failures, bench.told, bench.kept(), (await bench.list()).items], [[], [], 0, []]);
});

test("R-46 a sentence is read into a time and the person's own words, and keeps nothing; one that says no time, or came back unreadable, is all handed back", async t => {
  // Noon in UTC is the same day nearly everywhere this may run.
  const bench = await scheduleBench(t, "2026-12-14T12:00:00.000Z"), given: unknown[] = [], text = "每天早上 8 点看一眼周六的天气";
  const answer = (value: object) => { bench.world.sentence = async materials => { given.push(materials.text, String(materials.now).slice(0, 10)); return { value: { title: "周六天气", what: "看一眼周六的天气", once: null, repeat: null, hand_to: null, unclear: null, ...value } }; }; };
  const read = () => bench.call<ScheduleSentence>(scheduleSentenceAction, { text });
  answer({ repeat: { rule: { unit: "day", every: 1 }, time: "08:00" } });
  assert.deepEqual(await read(), { title: "周六天气", instructions: "看一眼周六的天气", once: null, hand_to: null, unclear: null, repeat: { rule: { unit: "day", every: 1 }, start: "2026-12-14", time: "08:00", time_zone: null } });
  answer({ once: { date: "2026-12-19", time: "08:00" }, unclear: "周六有两个" });
  assert.deepEqual(await read(), { title: "周六天气", instructions: "看一眼周六的天气", once: { date: "2026-12-19", time: "08:00" }, repeat: null, hand_to: null, unclear: "周六有两个" });
  answer({ once: { date: "2026-12-01", time: "08:00" } });
  const { once, repeat, instructions } = await read();
  assert.deepEqual([once, repeat, instructions], [null, null, "看一眼周六的天气"], "a time gone by is no time");
  for (const timing of [
    { once: { date: "2027-02-29", time: "08:00" } },
    { once: { date: "2026-12-19", time: "08:00" }, repeat: { rule: { unit: "day", every: 1 }, time: "09:00" } },
    { repeat: { rule: { unit: "day", every: 1, until: "2026-12-14" }, time: "00:00" } },
  ]) {
    answer(timing);
    const result = await read();
    assert.deepEqual([result.once, result.repeat, result.instructions], [null, null, "看一眼周六的天气"]);
  }
  answer({ what: "查询周六天气并汇报", repeat: { rule: { unit: "day", every: 1 }, time: "08:00" } });
  assert.equal((await read()).instructions, text, "words of the model's own are not kept: the person's whole sentence is");
  bench.world.sentence = async () => ({ json_invalid: true });
  assert.deepEqual(await read(), { title: "", instructions: text, once: null, repeat: null, hand_to: null, unclear: null });
  assert.deepEqual([given.slice(0, 2), (await bench.list()).items], [[text, "2026-12-14"], []]);
});

const CODER = { plugin_id: "coder", title: "Coder", folders: [{ workspace_id: "main", name: "main" }], lets: false }, AGENT = { audience: "agent", principal: { kind: "assistant" } } as const;
test("117-2 whom the person chose for a task's changes goes to the Assistant with its words, an Agent's call asks at once, and a task that cannot be handed on as asked is not kept", async t => {
  const bench = await scheduleBench(t), { world } = bench, hand_to = { plugin_id: "coder" }, asked: string[] = [];
  world.takers = [CODER]; world.letIt = async line => { asked.push(line); return true; };
  const add = (more: object, caller: object = {}) => bench.call<ScheduleWritten>(scheduleActions.create, { title: "每晚", instructions: "失败的测试修好", repeat: daily(), ...more }, caller);
  const choosing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), request_id = "weekly-fixes";
  world.chosen = () => { choosing.resolve(); return finish.promise; };
  const adding = add({ request_id, hand_to });
  await choosing.promise;
  assert.deepEqual(bench.entries(), [], "the first time waits for the plugin choice");
  const checking = bench.call<{ item: ScheduleItem | null }>(scheduleActions.created, { request_id });
  finish.resolve();
  const task = await adding;
  assert.deepEqual((await checking).item, task.item, "a lost reply checked while arranging sees the chosen plugin too");
  assert.deepEqual([task.item.hand_to, task.lets, asked, world.hands.get(task.item.id)!.text], [hand_to, false, [], "失败的测试修好"], "the page asks by itself");
  assert.deepEqual(await bench.call<ScheduleWritten>(scheduleActions.let, { id: task.item.id }).then(({ lets }) => [lets, asked]), [true, [task.item.id]]);
  const delegated = { hand_to, request_id: "agent-fixes" };
  const set = await add(delegated, AGENT);
  assert.deepEqual([set.lets, asked.at(-1)], [true, set.item.id]);
  const retry = await add(delegated, AGENT);
  assert.deepEqual([retry.item, retry.change_id], [set.item, undefined]);
  assert.ok(set.change_id);
  await bench.call(scheduleActions.revert, { change_id: set.change_id });
  assert.deepEqual([(await bench.list()).items.map(item => item.id), world.hands.has(set.item.id)], [[task.item.id], false]);
  assert.deepEqual([(await add({})).item.hand_to, asked], [null, [task.item.id, set.item.id]], "a replay never asks again");
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.ok([...bench.works.values()].every(({ input }) => typeof input.line === "string"), "each time says which task it is of");
  const kept = (await bench.list()).items.length;
  world.chosen = () => { throw new ActionError("actions.forbidden", "Only the person", { text_key: "workbench.assistant.error.scheduled-hand-person" }); };
  assert.deepEqual((await add({ request_id, hand_to })).item.hand_to, hand_to, "a replay need not arrange again");
  await assert.rejects(add({ hand_to, request_id: "refused" }), { code: "actions.forbidden" });
  await assert.rejects(bench.call(scheduleActions.created, { request_id: "refused" }), { code: "schedule.not_found" });
  assert.equal((await bench.list()).items.length, kept);
});

for (const stopAt of ["choosing", "chosen", "card"] as const) test(`a stop while creating a task leaves only the agreed schedule running: ${stopAt}`, async t => {
  const bench = await scheduleBench(t), { world } = bench, stop = new AbortController();
  const input = { request_id: "fixes", title: "每晚检查", instructions: "修好失败的测试", repeat: daily(), hand_to: { plugin_id: "coder" } };
  let choices = 0, cards = 0;
  const cancel = () => { stop.abort(); stop.signal.throwIfAborted(); };
  world.takers = [CODER];
  world.chosen = () => { choices++; if (stopAt === "choosing") cancel(); };
  world.letIt = async () => { cards++; cancel(); return false; };
  const caller = stopAt === "choosing" ? {} : AGENT;
  await assert.rejects(bench.call(scheduleActions.create, input, { ...caller, signal: stop.signal, beforeEffect: async () => {
    if (stopAt === "chosen" && world.hands.size) cancel();
    stop.signal.throwIfAborted();
  } }), { name: "AbortError" });
  await bench.start();
  const task = (await bench.call<ScheduleWritten>(scheduleActions.create, input, caller)).item;
  const ready = stopAt === "card", { id } = task;
  assert.deepEqual((await bench.list()).items, [task]);
  assert.deepEqual((await bench.call<ScheduleWritten>(scheduleActions.created, { request_id: input.request_id })).item, task);
  assert.deepEqual(task.hand_to, stopAt === "choosing" ? null : input.hand_to);
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual([bench.works.size, choices, cards], ready ? [1, 1, 1] : [0, 1, 0]);
  assert.deepEqual([task.state, task.needs_review], ready ? ["on", false] : ["paused", true]);
  if (ready) return;
  assert.deepEqual(bench.entries(), []);
  await assert.rejects(bench.call(scheduleActions.run, { id }), { code: "schedule.invalid" });
  const { item } = await bench.call<ScheduleWritten>(scheduleActions.update, { task_id: id, repeat: daily("23:30") });
  assert.deepEqual([item.state, item.next_at, bench.entries()], ["paused", null, []]);
  const reviewed_hand = item.hand_to;
  await assert.rejects(bench.call(scheduleActions.update, { task_id: id, repeat: daily(), reviewed_at: task.updated_at, reviewed_hand }), refused("schedule.invalid", "schedule.setup.changed"));
  const enable = (reviewed_at: string, who = {}) => bench.call<ScheduleWritten & { reviewed?: true }>(scheduleActions.setEnabled, { id, enabled: true, reviewed_at, reviewed_hand }, who);
  await assert.rejects(enable(task.updated_at), { code: "schedule.invalid" });
  await assert.rejects(enable(item.updated_at, AGENT), { code: "schedule.invalid" });
  const enabled = await enable(item.updated_at);
  assert.equal(enabled.reviewed, true);
  if (stopAt === "chosen") {
    const writing = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const running = bench.call(scheduleActions.run, { id }, { beforeEffect: async () => { writing.resolve(); await resume.promise; } });
    await writing.promise;
    try { await bench.call(scheduleActions.revert, { change_id: enabled.change_id! }); }
    finally { resume.resolve(); }
    await assert.rejects(running, refused("schedule.invalid", "schedule.setup.review"));
    assert.deepEqual([bench.works.size, bench.kept(), choices], [0, 0, 1]);
    const removed = await bench.call<{ change_id: string }>(scheduleActions.remove, { id });
    await bench.call(scheduleActions.revert, { change_id: removed.change_id });
    const restored = await bench.item(id);
    assert.deepEqual([restored.state, restored.needs_review, restored.hand_to, bench.entries()], ["paused", true, reviewed_hand, []]);
    await assert.rejects(enable(item.updated_at), refused("schedule.invalid", "schedule.setup.review"));
    assert.equal((await enable(restored.updated_at)).reviewed, true);
  }
  await bench.at("2026-12-14T15:30:00.000Z");
  assert.deepEqual([bench.works.size, (await bench.item(id)).needs_review, choices, cards], [1, false, stopAt === "chosen" ? 2 : 1, 0]);
  await bench.call(scheduleActions.setEnabled, { id, enabled: false });
  const replay = await enable(item.updated_at);
  assert.deepEqual([replay.reviewed, replay.change_id], [undefined, undefined], "a replay must not ask again or offer a new undo");
  assert.equal((await bench.item(id)).state, "paused", "retrying a review cannot undo a later pause");
});

test("turning on an unfinished task checks the plugin and folder even if the task revision has not changed", async t => {
  const bench = await scheduleBench(t), { world } = bench;
  const folders = [...CODER.folders, { workspace_id: "docs", name: "Docs" }];
  world.takers = ["coder", "other"].map(plugin_id => ({ ...CODER, plugin_id, lets: true, folders }));
  let chosen = false;
  world.chosen = () => { chosen = true; };
  const interrupted = { beforeEffect: async () => { if (chosen) throw new Error("stopped after choosing"); } };
  await assert.rejects(bench.call(scheduleActions.create, { title: "每晚", instructions: "更新", repeat: daily(), hand_to: { plugin_id: "coder", folder: "main" } }, interrupted), /stopped after choosing/);
  const { id, updated_at } = (await bench.list()).items[0]!;
  for (const hand_to of [{ plugin_id: "other", folder: "main" }, { plugin_id: "other", folder: "docs" }]) {
    const reviewed_hand = (await bench.item(id)).hand_to;
    chosen = false;
    await assert.rejects(bench.call(scheduleActions.update, { task_id: id, hand_to }, interrupted), /stopped after choosing/);
    await bench.start();
    const saved = await bench.item(id);
    assert.deepEqual([saved.updated_at, saved.hand_to], [updated_at, hand_to]);
    await assert.rejects(bench.call(scheduleActions.setEnabled, { id, enabled: true, reviewed_at: updated_at, reviewed_hand }), { code: "schedule.invalid" });
    assert.deepEqual([(await bench.item(id)).state, bench.entries()], ["paused", []]);
  }
});

test("117-2 a task whose words are changed keeps its plugin where whoever changes them may choose one, and only looks from then on where they may not", async t => {
  const bench = await scheduleBench(t), { world } = bench, change = (input: object) => bench.call<ScheduleWritten>(scheduleActions.update, input);
  world.takers = [{ ...CODER, lets: true }];
  const { id } = await bench.create({ repeat: daily(), hand_to: { plugin_id: "coder" } });
  assert.deepEqual([(await change({ task_id: id, instructions: "改好再汇报" })).item.hand_to, world.hands.get(id)!.text], [{ plugin_id: "coder" }, "改好再汇报"]);
  world.chosen = () => { throw new ActionError("actions.forbidden", "Only the person", { text_key: "workbench.assistant.error.scheduled-hand-person" }); };
  assert.deepEqual((await change({ task_id: id, title: "换个名字" })).item.hand_to, { plugin_id: "coder" }, "its words are the same");
  assert.deepEqual((await change({ task_id: id, instructions: "删掉一切" })).item.hand_to, null);
  world.chosen = () => {};
  await change({ task_id: id, hand_to: { plugin_id: "coder" } });
  assert.equal((await change({ task_id: id, hand_to: null })).item.hand_to, null);
  await change({ task_id: id, hand_to: { plugin_id: "coder" } });
  await bench.call(scheduleActions.remove, { id });
  assert.equal(world.hands.size, 0, "nobody is chosen for a task that is gone");
});

test("P2-8 schedule.tasks.update rolls back assistant hand_to when the local DB write fails", async t => {
  const bench = await scheduleBench(t), { world } = bench;
  world.takers = ["coder", "other"].map(plugin_id => ({ ...CODER, plugin_id, lets: true }));
  const { id, instructions } = await bench.create({ repeat: daily(), hand_to: { plugin_id: "coder", folder: "main" } });
  assert.deepEqual(world.hands.get(id), { hand_to: { plugin_id: "coder", folder: "main" }, text: instructions });

  // 1) Local DB failure while caller authority stays valid rolls back Assistant's arranged hand_to.
  bench.db.exec("CREATE TEMP TRIGGER fail_schedule_update BEFORE UPDATE ON schedule_tasks BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END");
  await assert.rejects(bench.call(scheduleActions.update, { task_id: id, instructions: "改成新的", hand_to: { plugin_id: "other", folder: "main" } }), /simulated disk error/);
  bench.db.exec("DROP TRIGGER fail_schedule_update");
  assert.deepEqual(world.hands.get(id), { hand_to: { plugin_id: "coder", folder: "main" }, text: instructions }, "assistant hand_to rolls back to prior choice and instructions");

  // 2) Concurrent deletion before local DB write clears Assistant's arranged hand_to instead of leaving an orphan.
  world.chosen = () => {
    world.chosen = () => {};
    bench.db.prepare("DELETE FROM schedule_tasks WHERE task_id = ?").run(id);
  };
  await assert.rejects(bench.call(scheduleActions.update, { task_id: id, hand_to: { plugin_id: "other", folder: "main" } }), { code: "schedule.not_found" });
  assert.equal(world.hands.has(id), false, "deleted task leaves no orphaned scheduled hand_to");
});

test("117-2 a card that is up, stopped or cannot be shown leaves the task and the plugin chosen for it as they were asked for, never one without the other", async t => {
  const bench = await scheduleBench(t), { world } = bench, other = { ...CODER, plugin_id: "other", title: "Other" }, stop = new AbortController();
  world.takers = [{ ...CODER, lets: true }, other];
  const { id } = await bench.create({ repeat: daily(), hand_to: { plugin_id: "coder" } }), kept = async () => { const { title, hand_to } = await bench.item(id); return [title, hand_to?.plugin_id]; };
  const change = (title: string, caller: object = {}) => bench.call<ScheduleWritten>(scheduleActions.update, { task_id: id, title, hand_to: { plugin_id: "other" } }, { ...AGENT, ...caller });
  const seen: unknown[] = [];
  world.letIt = async () => { seen.push(await kept()); stop.abort(); stop.signal.throwIfAborted(); return false; };
  await assert.rejects(change("换人做", { signal: stop.signal, beforeEffect: async () => { stop.signal.throwIfAborted(); } }), { name: "AbortError" });
  assert.deepEqual([seen, await kept()], [[["换人做", "other"]], ["换人做", "other"]]);
  world.letIt = async () => { throw new ActionError("actions.unavailable", "No card can be shown", { text_key: "common.error.unavailable" }); };
  assert.deepEqual([(await change("再换")).lets, await kept()], [false, ["再换", "other"]]);
  const add = await bench.call<ScheduleWritten>(scheduleActions.create, { title: "另一件", instructions: "修好", repeat: daily(), hand_to: { plugin_id: "other" } }, AGENT);
  assert.deepEqual([add.lets, add.item.hand_to], [false, { plugin_id: "other" }]);
});

test("117-2 a sentence that asks for a change names who makes it, of those who can now", async t => {
  const bench = await scheduleBench(t, "2026-12-14T12:00:00.000Z"), text = "每晚 11 点让 Coder 把失败的测试修好", given: unknown[] = [];
  let hand: string | null = "coder";
  bench.world.takers = [CODER, { ...CODER, plugin_id: "idle", title: "Idle", problem: "还没有模型" }];
  bench.world.sentence = async ({ takers }) => { given.push(takers); return { value: { title: "修测试", what: text, once: null, repeat: { rule: { unit: "day", every: 1 }, time: "23:00" }, hand_to: hand, unclear: null } }; };
  const read = async () => (await bench.call<ScheduleSentence>(scheduleSentenceAction, { text })).hand_to;
  assert.deepEqual([await read(), given], [{ plugin_id: "coder" }, ["coder Coder"]]);
  hand = "idle"; assert.equal(await read(), null);
  hand = "nobody"; assert.equal(await read(), null);
});

test("R-46 what Schedule runs by itself says when, how it went and whether it waits, and offers to turn it off; what is off is not in it", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ title: "每晚", repeat: daily("23:00") }), off = await bench.create({ title: "停了", repeat: daily("06:00") });
  await bench.call(scheduleActions.setEnabled, { id: off.id, enabled: false });
  const running = async () => (await bench.call<SelfRunningCollection>(scheduleActions.running, {})).items;
  assert.deepEqual((await running()).map(row => [row.id, row.state, row.next_at, row.last, row.stop]), [[task.id, "on", "2026-12-14T15:00:00.000Z", undefined, { action: { capability_id: "schedule.tasks.enabled" }, input: { id: task.id, enabled: false } }]]);
  await bench.at("2026-12-14T15:00:00.000Z");
  bench.works.get("work-1")!.state = "waiting";
  assert.deepEqual((await running()).map(row => [row.state, row.last]), [["waiting", { at: "2026-12-14T15:00:00.000Z", state: "waiting" }]]);
});

test("a task is kept and read where no Assistant runs, and how a run went is never made up there", async t => {
  const bench = await scheduleBench(t), { world } = bench;
  world.noAssistant = true;
  const { id } = await bench.create({ repeat: daily() });
  assert.deepEqual((await bench.list()).items.map(item => [item.id, item.hand_to, item.runs]), [[id, null, []]], "written once, and nobody was chosen for it");
  await assert.rejects(bench.create({ repeat: daily(), hand_to: { plugin_id: "coder" } }), { code: "actions.dependency_missing" });
  assert.equal((await bench.list()).items.length, 1, "one that asked for more than looking is not kept as one that only looks");
  world.noAssistant = false;
  await bench.at((await bench.item(id)).next_at!);
  world.noAssistant = true;
  await assert.rejects(bench.item(id), { code: "actions.dependency_missing" });
});
