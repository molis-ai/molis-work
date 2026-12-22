import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleActions, scheduledOperationActions, scheduleRunsActions } from "@molis-ai/molis-work-plugin-schedule";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { daily, OWNER, scheduleBench, weekly } from "./fixtures/schedule-bench.js";

test.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("schedule") }));

const refused = (code: string, key: string) => (error: unknown) => error instanceof ActionError && error.code === code && error.text_key === key;

test("125-4b a task opens one conversation at each of its times, with the person's own words, and goes on to the next", async t => {
  const bench = await scheduleBench(t);
  const task = await bench.create({ repeat: weekly([1]) });
  assert.deepEqual([task.state, task.next_at, task.runs], ["on", "2026-12-21T01:00:00.000Z", []]);
  await bench.at("2026-12-21T01:00:30.000Z");
  await bench.at("2026-12-21T01:01:30.000Z");
  const [work] = [...bench.works.values()];
  assert.equal(bench.works.size, 1, "one time is one conversation, however often the timer looks");
  assert.deepEqual(work!.input, { request_id: `${task.id}:2026-12-21T01:00:00.000Z`, title: "周一简报", text: "把这周的进展写成三句话的简报。" });
  assert.deepEqual((await bench.item(task.id)).runs.map(run => [run.due_at, run.state, run.work_id]), [["2026-12-21T01:00:00.000Z", "running", "work-1"]]);
  Object.assign(work!, { state: "succeeded", reply: "本周三件事都办完了。" });
  const after = await bench.item(task.id);
  assert.deepEqual([after.next_at, after.runs[0]!.state, after.runs[0]!.reply], ["2026-12-28T01:00:00.000Z", "succeeded", "本周三件事都办完了。"], "how it went is the conversation's to say");
  bench.works.delete("work-1");
  assert.equal((await bench.item(task.id)).runs[0]!.state, "gone", "a deleted conversation is said to be gone, not failed");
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

test("125-4b a time nothing was running for is missed, never made up, and said as missed", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") });
  await bench.at("2026-12-16T08:00:00.000Z");
  assert.equal(bench.works.size, 0);
  const item = await bench.item(task.id);
  assert.deepEqual(item.runs.map(run => [run.due_at, run.state]), [["2026-12-15T15:00:00.000Z", "missed"], ["2026-12-14T15:00:00.000Z", "missed"]]);
  assert.equal(item.next_at, "2026-12-16T15:00:00.000Z");
  await bench.at("2026-12-16T15:05:00.000Z");
  assert.equal(bench.works.size, 1, "within the ten minutes of grace it still runs");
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

test("125-4b what cannot be a time is refused in words, and nothing is kept", async t => {
  const bench = await scheduleBench(t);
  for (const [input, key] of [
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

test("125-4b another plugin's own action runs at its time with the input it gave; the inbox gets a result only when asked, and every failure", async t => {
  const bench = await scheduleBench(t);
  const quiet = await bench.schedule({ repeat: daily("23:00") }), told = await bench.schedule({ at: "2026-12-14T23:00:00+08:00", inbox: true });
  const { items } = await bench.list();
  assert.deepEqual(items.map(item => [item.kind, item.title, item.operation!.plugin_title, item.instructions]), [["operation", "汇总", "定时笔记", null], ["operation", "汇总", "定时笔记", null]]);
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual(bench.inbox.map(sent => [sent.title, sent.body, sent.open_plugin_id]), [["定时笔记：汇总", "今天", OWNER]]);
  assert.deepEqual([(await bench.item(quiet.scheduleId)).runs[0]!.state, (await bench.item(told.scheduleId)).state], ["succeeded", "ended"]);
  bench.world.operation = async () => { throw new Error("private diagnostic"); };
  await bench.at("2026-12-15T15:00:00.000Z");
  const failed = bench.inbox.at(-1)!;
  assert.deepEqual([failed.title, (await bench.item(quiet.scheduleId)).runs[0]!.state], ["定时笔记：汇总没有办成", "failed"]);
  assert.doesNotMatch(JSON.stringify([failed, await bench.item(quiet.scheduleId)]), /private diagnostic/u);
});

test("125-4b an operation whose outcome is unknown stops until the person decides; it is never replayed on its own", async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ repeat: daily("23:00") });
  let calls = 0;
  bench.world.operation = async () => { calls += 1; throw new ActionError("actions.outcome_unknown", "Lost the answer", { text_key: "" }); };
  await bench.at("2026-12-14T15:00:00.000Z");
  await bench.at("2026-12-15T15:00:00.000Z");
  const held = await bench.item(scheduleId), due_at = "2026-12-14T15:00:00.000Z";
  assert.deepEqual([calls, held.state, held.next_at, bench.entries()], [1, "review", null, []]);
  assert.equal((await bench.list()).items[0]!.id, scheduleId, "what waits for the person comes first");
  await bench.call(scheduleActions.recover, { operation_id: scheduleId, decision: "retry", due_at: "2026-12-13T15:00:00.000Z" });
  assert.equal((await bench.item(scheduleId)).state, "review", "a decision about another run changes nothing");
  bench.world.operation = async () => { calls += 1; return { text: "补上了" }; };
  await bench.call(scheduleActions.recover, { operation_id: scheduleId, decision: "retry", due_at });
  await bench.at("2026-12-15T15:01:00.000Z");
  const settled = await bench.item(scheduleId);
  assert.deepEqual([calls, settled.state, settled.next_at, settled.runs[0]!.due_at, settled.runs[0]!.result], [2, "on", "2026-12-16T15:00:00.000Z", due_at, "补上了"]);
});

test("125-4b an operation belongs to the plugin that set it: its input is checked now, others cannot cancel it, and it waits while its plugin is off", async t => {
  const bench = await scheduleBench(t);
  await assert.rejects(bench.schedule({ repeat: daily(), input: {} }), refused("actions.input_invalid", "common.error.invalid"));
  await assert.rejects(bench.schedule({ repeat: daily(), operation: "erase" }), refused("schedule.invalid", "schedule.error.operation-not-own"));
  await assert.rejects(bench.call(scheduledOperationActions.add, { operation: "summarize", repeat: daily() }, { audience: "plugin", plugin_install_id: "nobody" }), refused("actions.forbidden", "common.error.forbidden"));
  const { scheduleId } = await bench.schedule({ at: "2026-12-14T23:00:00+08:00" });
  bench.world.owner = "stopped";
  await assert.rejects(bench.call(scheduledOperationActions.cancel, { scheduleId }, bench.asOwner), refused("actions.forbidden", "common.error.forbidden"));
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual([bench.failures.length, (await bench.item(scheduleId)).runs], [1, []]);
  bench.world.owner = "running";
  await bench.at("2026-12-14T15:01:30.000Z");
  assert.equal((await bench.item(scheduleId)).runs[0]!.state, "succeeded", "back within the grace, it runs");
  const later = await bench.schedule({ repeat: daily("08:00") });
  assert.deepEqual(await bench.call(scheduledOperationActions.cancel, { scheduleId: later.scheduleId }, bench.asOwner), { cancelled: true });
  assert.deepEqual(await bench.call(scheduledOperationActions.cancel, { scheduleId: later.scheduleId }, bench.asOwner), { cancelled: false });
  const gone = await bench.schedule({ repeat: daily("23:30") });
  bench.world.owner = "uninstalled";
  await bench.at("2026-12-14T15:30:00.000Z");
  assert.equal((await bench.list()).items.some(item => item.id === gone.scheduleId), false, "removed for good, nothing of it is left to run");
});

test("125-4b starting again puts right what a stop left: runs that never ended, notices not sent, and the times waited for", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") }), { scheduleId } = await bench.schedule({ repeat: daily("23:00") });
  const start = bench.db.prepare("INSERT INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, '2026-12-13T15:00:00.000Z', 'starting', '2026-12-13T15:00:01.000Z')");
  start.run(task.id); start.run(scheduleId);
  bench.db.prepare("INSERT INTO schedule_pending_notifications (key, payload_json, created_at) VALUES ('kept', ?, '2026-12-13T15:00:02.000Z')").run(JSON.stringify({ key: "kept", title: "留着的", summary: "", body: "正文" }));
  for (const [key] of bench.due.entries({ partition_id: "bench-project" }).items.map(entry => [entry.entry_key])) bench.due.cancel({ install_id: "schedule-install", plugin_id: "4bf2ba62-9fbf-4992-afb8-a439d8224336", partition_id: "bench-project" }, key!);
  await bench.start();
  assert.deepEqual((await bench.item(task.id)).runs[0]!, { due_at: "2026-12-13T15:00:00.000Z", state: "failed", work_id: null, result: null, problem: { text_key: "schedule.run.interrupted" }, reply: null });
  assert.equal((await bench.item(scheduleId)).state, "review", "an operation cut off may have taken effect: the person decides");
  assert.deepEqual([bench.inbox.map(sent => sent.key), bench.entries()], [["kept"], [["task", "2026-12-14T15:00:00.000Z"]]]);
});

test("125-4b what comes next is written for the Home's list and the directory, soonest first, and follows every change", async t => {
  const bench = await scheduleBench(t), later = await bench.create({ title: "晚些", repeat: daily("23:00") }), sooner = await bench.create({ title: "先来", at: "2026-12-14T20:00:00+08:00" });
  const rows = () => bench.db.prepare("SELECT title, due_at FROM molis_overview_rows WHERE kind = 'scheduled_run' ORDER BY due_at").all().map(row => [row.title, row.due_at]);
  assert.deepEqual(rows(), [["先来", "2026-12-14T12:00:00.000Z"], ["晚些", "2026-12-14T15:00:00.000Z"]]);
  assert.deepEqual(await bench.call(scheduleRunsActions.directoryList, { limit: 5 }), { sections: [{ rows: [{ id: sooner.id, title: "先来" }, { id: later.id, title: "晚些" }] }], more: 0 });
  const overview = await bench.call<{ upcoming: { title: string; needs: string[] }[]; missed: unknown[] }>(scheduleRunsActions.overview, { now: "2026-12-14T02:00:00.000Z", upcoming_until: "2026-12-14T14:00:00.000Z", expired_after: null });
  assert.deepEqual([overview.upcoming.map(run => [run.title, run.needs]), overview.missed], [[["先来", ["model"]]], []]);
  await bench.at("2026-12-14T12:00:00.000Z");
  await bench.call(scheduleActions.update, { task_id: later.id, title: "改了名" });
  assert.deepEqual(rows(), [["改了名", "2026-12-14T15:00:00.000Z"]]);
});
