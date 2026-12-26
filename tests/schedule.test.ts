import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, actionReachesAudience, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { SCHEDULE_PLUGIN_ID, scheduleActions, scheduleManifest, scheduledOperationActions, scheduleRunsActions } from "@molis-ai/molis-work-plugin-schedule";
import { dateArg, installTextForTest, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { daily, OWNER, PROJECT, scheduleBench, weekly } from "./fixtures/schedule-bench.js";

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
  assert.deepEqual(work!.input, { request_id: `${task.id}:2026-12-21T01:00:00.000Z`, title: "周一简报", text: "把这周的进展写成三句话的简报。", tell: { done: "done", failed: "failed" } }, "the Assistant tells how it ended, under Schedule's own kinds");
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

test("125-4b another plugin's own action runs at its time with the input it gave; the person is told a result only when asked, and every failure", async t => {
  const bench = await scheduleBench(t);
  const quiet = await bench.schedule({ repeat: daily("23:00") }), loud = await bench.schedule({ at: "2026-12-14T23:00:00+08:00", notify_done: true });
  const { items } = await bench.list();
  assert.deepEqual(items.map(item => [item.kind, item.title, item.operation!.plugin_title, item.instructions]), [["operation", "汇总", "定时笔记", null], ["operation", "汇总", "定时笔记", null]]);
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual(bench.told, [{ channel_id: "done", key: `${loud.scheduleId}:2026-12-14T15:00:00.000Z`, title: { key: "schedule.notification.operation-succeeded", args: textArgs({ plugin: "定时笔记", title: "汇总" }) }, body: "今天",
    open: { surface: SCHEDULE_PLUGIN_ID, id: loud.scheduleId, title: "汇总" } }]);
  assert.deepEqual([(await bench.item(quiet.scheduleId)).runs[0]!.state, (await bench.item(loud.scheduleId)).state], ["succeeded", "ended"]);
  bench.world.operation = async () => { throw new Error("private diagnostic"); };
  await bench.at("2026-12-15T15:00:00.000Z");
  const failed = bench.told.at(-1)!;
  assert.deepEqual([failed.channel_id, (failed.title as { key: string }).key, failed.open!.id, (await bench.item(quiet.scheduleId)).runs[0]!.state], ["failed", "schedule.notification.operation-failed", quiet.scheduleId, "failed"]);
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
  bench.db.prepare("INSERT INTO schedule_pending_notifications (key, payload_json, created_at) VALUES ('kept', ?, '2026-12-13T15:00:02.000Z')").run(JSON.stringify({ channel_id: "done", key: "kept", title: "留着的", body: "正文" }));
  for (const [key] of bench.due.entries({ partition_id: "bench-project" }).items.map(entry => [entry.entry_key])) bench.due.cancel({ install_id: "schedule-install", plugin_id: "4bf2ba62-9fbf-4992-afb8-a439d8224336", partition_id: "bench-project" }, key!);
  await bench.start();
  assert.deepEqual((await bench.item(task.id)).runs[0]!, { due_at: "2026-12-13T15:00:00.000Z", state: "failed", work_id: null, result: null, problem: { text_key: "schedule.run.interrupted" }, reply: null });
  const operation = await bench.item(scheduleId);
  assert.equal(operation.state, "review", "an operation cut off may have taken effect: the person decides");
  assert.deepEqual(operation.runs[0]!.problem, { text_key: "schedule.run.operation-interrupted" });
  assert.deepEqual([bench.told.map(sent => [sent.key, sent.channel_id]), bench.entries()], [
    [[`${task.id}:2026-12-13T15:00:00.000Z`, "failed"], [`unsure:${scheduleId}:2026-12-13T15:00:00.000Z:2026-12-14T02:00:00.000Z`, "failed"], ["kept", "done"]], [["task", "2026-12-14T15:00:00.000Z"]]]);
  await bench.start();
  assert.equal(bench.told.length, 3, "what was said is not said again by the next start");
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

for (const cut of ["pause", "cancel", "disable", "replace"] as const) test(`125-4b C-08 an operation cut off by ${cut} is unknown: the person is told once that it waits for them, no replay, and its later times wait`, async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ repeat: daily("23:00"), notify_done: true });
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  let calls = 0;
  bench.world.operation = async (_input, execution) => { calls += 1; await execution.beforeEffect(); entered.resolve(); await released.promise; execution.assert_authority_current?.(); return "late answer"; };
  const wake = bench.at("2026-12-14T15:00:00.000Z");
  await entered.promise;
  if (cut === "pause") await bench.call(scheduleActions.setEnabled, { id: scheduleId, enabled: false });
  if (cut === "cancel") await bench.call(scheduledOperationActions.cancel, { scheduleId }, bench.asOwner);
  if (cut === "disable") bench.world.owner = "stopped";
  if (cut === "replace") bench.world.install = "owner-again";
  released.resolve();
  await wake;
  const told = () => bench.told.map(sent => [sent.channel_id, (sent.title as { key: string }).key]);
  if (cut === "cancel") return assert.deepEqual([calls, bench.told, (await bench.list()).items.length], [1, [], 0]);
  assert.deepEqual([calls, told()], [1, [["failed", "schedule.notification.operation-unsure"]]]);
  assert.deepEqual([(await bench.item(scheduleId)).state, (await bench.item(scheduleId)).runs[0]!.state], ["review", "unknown"]);
  bench.world.owner = "running";
  await bench.at("2026-12-15T15:00:00.000Z");
  assert.deepEqual([calls, told().length], [1, 1], "never replayed on its own, and told once");
});

test("125-5 deciding about an unknown run takes down that notice only: what an earlier time came to is still there to read", async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ repeat: daily("23:00"), notify_done: true }), due_at = "2026-12-15T15:00:00.000Z";
  bench.world.operation = async () => "周一的结果";
  await bench.at("2026-12-14T15:00:00.000Z");
  bench.world.operation = async () => { throw new ActionError("actions.outcome_unknown", "Lost the answer", { text_key: "" }); };
  await bench.at(due_at);
  assert.deepEqual(bench.told.map(sent => sent.channel_id), ["done", "failed"]);
  await bench.call(scheduleActions.recover, { operation_id: scheduleId, decision: "skip", due_at });
  assert.deepEqual(bench.told.map(sent => [sent.channel_id, sent.body]), [["done", "周一的结果"]]);
});

test("125-4b a retry the person chose is not lost: refused while its plugin is off, unknown again if it goes before its turn or is paused", async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ at: "2026-12-14T23:00:00+08:00" }), due_at = "2026-12-14T15:00:00.000Z";
  const recover = (decision: string) => bench.call(scheduleActions.recover, { operation_id: scheduleId, decision, due_at }), state = async () => { const item = await bench.item(scheduleId); return [item.state, item.runs[0]!.state]; };
  bench.world.operation = async () => { throw new ActionError("actions.outcome_unknown", "Lost the answer", { text_key: "" }); };
  await bench.at(due_at);
  bench.world.owner = "stopped";
  await assert.rejects(recover("retry"), refused("schedule.plugin_unavailable", "schedule.error.plugin-not-running"));
  assert.deepEqual([await state(), bench.told.length], [["review", "unknown"], 1], "nothing changed");
  bench.world.owner = "running";
  await recover("retry");
  assert.deepEqual([await state(), bench.told], [["ended", "running"], []], "it waits to be tried, and no longer for the person");
  bench.world.owner = "stopped";
  await bench.at("2026-12-14T15:01:00.000Z");
  await bench.at("2026-12-14T15:12:00.000Z");
  assert.deepEqual([await state(), bench.told.length], [["review", "unknown"], 1], "its plugin went first: the person is asked again");
  bench.world.owner = "running";
  let calls = 0;
  bench.world.operation = async () => { calls += 1; return "done"; };
  await recover("retry");
  await bench.call(scheduleActions.setEnabled, { id: scheduleId, enabled: false });
  await bench.at("2026-12-14T15:13:00.000Z");
  assert.deepEqual([calls, await state()], [0, ["review", "unknown"]], "paused, it is not tried");
  await recover("retry");
  await bench.at("2026-12-14T15:14:00.000Z");
  assert.deepEqual([calls, (await state())[1]], [1, "succeeded"]);
});

test("125-4b only a person of this project decides about an unknown run, and only Schedule takes its own times", async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ repeat: daily("23:00") }), task = await bench.create({ repeat: daily("23:00") });
  bench.world.operation = async () => { throw new ActionError("actions.outcome_unknown", "Lost the answer", { text_key: "" }); };
  await bench.at("2026-12-14T15:00:00.000Z");
  const input = { operation_id: scheduleId, decision: "skip" };
  assert.deepEqual(scheduleActions.recover.action.audiences, ["user"]);
  assert.equal(scheduleActions.recover.action.plugin, false);
  assert.equal(actionReachesAudience(scheduleActions.recover.action, "user"), true);
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    assert.equal(actionReachesAudience(scheduleActions.recover.action, audience), false, `recover must not reach ${audience}`);
  }
  const service = new ActionService();
  service.registerProvider({
    provider: { provider_id: "schedule-install", title: "定时", kind: "plugin", plugin_id: SCHEDULE_PLUGIN_ID, plugin_install_id: "schedule-install", project_id: PROJECT },
    definitions: scheduleManifest.actions!,
    handlers: bench.handlers(),
  });
  const recoverRef = { capability_id: scheduleActions.recover.capability_id, provider_id: "schedule-install" };
  const nonUserCallers: ReadonlyArray<readonly [string, ActionCallContext]> = [
    ["agent", { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "agent", principal: { kind: "assistant" }, permissions: ["schedule:read", "schedule:write"] }],
    ["mcp", { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-1" }, permissions: ["schedule:read", "schedule:write"] }],
    ["workflow", { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "workflow", principal: { kind: "workflow", workflow_id: "wf-1" }, permissions: ["schedule:read", "schedule:write"] }],
    ["plugin", { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "plugin", principal: { kind: "plugin", plugin_uuid: OWNER }, permissions: ["schedule:read", "schedule:write"] }],
  ];
  for (const [label, caller] of nonUserCallers) {
    assert.equal(service.discover(caller).some(view => view.capability_id === scheduleActions.recover.capability_id), false, `${label} must not discover recover`);
    await assert.rejects(service.invoke(caller, recoverRef, input), refused("actions.forbidden", "common.error.forbidden"), `ActionService must refuse ${label}`);
    // Defense-in-depth: direct handler check also rejects non-person callers.
    await assert.rejects(bench.call(scheduleActions.recover, input, caller), refused("actions.forbidden", "common.error.forbidden"), `handler must refuse ${label}`);
  }
  for (const [label, caller] of [
    ["delegated user", { delegated_by: OWNER }],
    ["plugin-marked user", { plugin_install_id: "owner-install" }],
    ["non-local actor", { actor_id: "other-user" }],
  ] as const) {
    await assert.rejects(bench.call(scheduleActions.recover, input, caller), refused("actions.forbidden", "common.error.forbidden"), `handler must refuse ${label}`);
  }
  await assert.rejects(bench.call(scheduleActions.recover, input, { project_id: "another" }), refused("actions.scope_mismatch", "common.error.forbidden"));
  bench.world.authority = () => { throw new ActionError("actions.forbidden", "Withdrawn", { text_key: "common.error.forbidden" }); };
  await assert.rejects(bench.call(scheduleActions.recover, input), refused("actions.forbidden", "common.error.forbidden"));
  bench.world.authority = () => {};
  assert.equal((await bench.item(scheduleId)).state, "review");
  const wake = { capability_id: "schedule.times.wake" }, time = { entry_key: `task:${task.id}`, due_at: "2026-12-15T15:00:00.000Z" };
  for (const principal of [{ kind: "plugin", plugin_uuid: OWNER }, { kind: "human", entry: "workbench" }] as const)
    await assert.rejects(bench.call(wake, time, { audience: "plugin", principal }), refused("actions.forbidden", "common.error.forbidden"));
  assert.equal(bench.works.size, 1);
  // Direct local person can still recover through real ActionService dispatch.
  const directUser: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] };
  assert.equal(service.discover(directUser).some(view => view.capability_id === scheduleActions.recover.capability_id), true);
  const recovered = await service.invoke(directUser, recoverRef, input) as { item: { state: string } };
  assert.equal(recovered.item.state, "on");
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

test("125-4b C-08 an operation the platform stopped part way is unknown, whatever its plugin is said to be", async t => {
  const bench = await scheduleBench(t);
  for (const code of ["actions.plugin_unavailable", "actions.provider_changed", "actions.plugin_disabled", "actions.cancelled"]) {
    const { scheduleId } = await bench.schedule({ at: "2026-12-14T23:00:00+08:00" });
    bench.world.operation = async () => { bench.world.withdrawn = true; throw new ActionError(code, "Stopped", { text_key: "common.error.unavailable" }); };
    await bench.at("2026-12-14T15:00:00.000Z");
    assert.deepEqual([(await bench.item(scheduleId)).state, bench.told.map(sent => [sent.open!.id, (sent.title as { key: string }).key])], ["review", [[scheduleId, "schedule.notification.operation-unsure"]]], code);
    await bench.call(scheduleActions.recover, { operation_id: scheduleId, decision: "skip", due_at: "2026-12-14T15:00:00.000Z" });
    assert.deepEqual(bench.told, [], "decided, it no longer waits for the person");
    bench.world.withdrawn = false;
    bench.set("2026-12-14T02:00:00.000Z");
  }
  // The same words about another plugin it needed: it did not work this time, the person is told, and it goes on tomorrow.
  const { scheduleId } = await bench.schedule({ repeat: daily("23:00") });
  bench.world.operation = async () => { throw new ActionError("actions.plugin_disabled", "Another plugin is off", { text_key: "common.error.plugin-disabled" }); };
  await bench.at("2026-12-14T15:00:00.000Z");
  const item = await bench.item(scheduleId);
  assert.deepEqual([item.state, item.runs[0]!.state, item.next_at, bench.told.length], ["on", "failed", "2026-12-15T15:00:00.000Z", 1]);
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

test("125-4b a run cut off by the Host's stop is said once, not also as a time nobody was there for", async t => {
  const bench = await scheduleBench(t), { scheduleId } = await bench.schedule({ repeat: daily("23:00") }), due_at = "2026-12-14T15:00:00.000Z";
  bench.db.prepare("INSERT INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, ?, 'starting', ?)").run(scheduleId, due_at, due_at);
  bench.set("2026-12-15T02:00:00.000Z");
  await bench.start();
  await bench.at("2026-12-15T02:00:00.000Z");
  assert.deepEqual((await bench.item(scheduleId)).runs.map(run => [run.due_at, run.state]), [[due_at, "unknown"]]);
});

test("125-4b a time nobody was running for leaves the Home's list on the next one", async t => {
  const bench = await scheduleBench(t);
  await bench.create({ title: "每晚", repeat: daily("23:00") });
  const rows = () => bench.db.prepare("SELECT due_at FROM molis_overview_rows WHERE kind = 'scheduled_run'").all().map(row => row.due_at);
  assert.deepEqual(rows(), ["2026-12-14T15:00:00.000Z"]);
  await bench.at("2026-12-15T02:00:00.000Z");
  assert.deepEqual([rows(), bench.works.size], [["2026-12-15T15:00:00.000Z"], 0]);
});

test("125-3a one that did not open is told, except to the person who runs it now and sees why; deleted, nothing said about it is left", async t => {
  const bench = await scheduleBench(t), task = await bench.create({ repeat: daily("23:00") }), { scheduleId } = await bench.schedule({ repeat: daily("23:00"), notify_done: true });
  bench.world.open = async () => { throw new ActionError("actions.model_required", "No model", { text_key: "common.error.model-required" }); };
  const { item } = await bench.call<{ item: { runs: { state: string; problem: unknown }[] } }>(scheduleActions.run, { id: task.id });
  assert.deepEqual([item.runs[0]!.state, item.runs[0]!.problem, bench.told], ["failed", { text_key: "common.error.model-required" }, []]);
  await bench.at("2026-12-14T15:00:00.000Z");
  assert.deepEqual(bench.told.map(sent => [sent.channel_id, sent.open!.id]).sort(), [["done", scheduleId], ["failed", task.id]].sort());
  assert.deepEqual(bench.told.find(sent => sent.channel_id === "failed")!.body, { key: "common.error.model-required" });
  await bench.call(scheduleActions.remove, { id: task.id });
  assert.deepEqual(bench.told.map(sent => sent.open!.id), [scheduleId]);
  assert.deepEqual(await bench.call(scheduledOperationActions.cancel, { scheduleId }, bench.asOwner), { cancelled: true });
  assert.deepEqual(bench.told, []);
});
