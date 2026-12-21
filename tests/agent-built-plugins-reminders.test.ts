import assert from "node:assert/strict";
import test from "node:test";
import { pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import { getScheduleReminder, reminderActions, scheduledOperationActions, getScheduledOperation, listScheduledOperationOccurrences } from "@molis-ai/molis-work-plugin-schedule";
import { runningPluginPlatform, runningProjectPluginPlatforms } from "../apps/local-host/dist/project-plugin-state.js";
import { PluginNotificationQueue } from "@molis-ai/molis-work-plugin-runtime";
import { scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";

// Each case fires the due timer explicitly after setup. Keep the wall clock from firing it between registrations.
const next = () => new Date(Date.now() + 60 * 60_000).toISOString();

test("a plugin reminder reaches the Inbox under its plugin's name; uninstall removes the remaining reminders and operations", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = next();
  const first = await f.sdk.invoke(reminderActions.add, { at, text: "复习第一章" });
  const retained = await f.sdk.invoke(reminderActions.add, { at: new Date(Date.now() + 86400000).toISOString(), text: "明天复习", repeat: "daily" });
  const operation = await f.sdk.invoke(scheduledOperationActions.add, { at: new Date(Date.now() + 86400000).toISOString(), operation: "summarize", input: { text: "later" } });
  await f.tick(at);
  const items = await f.inbox(); assert.equal(items.length, 1); assert.equal(items[0]!.title, "定时笔记：复习第一章");
  const store = await f.store();
  assert.ok(createLocalFeedApplication(store.db, undefined, f.project.project_id).snapshot(f.project.project_id).attention_entries.some(row => row.subject_id === items[0]!.item_id && row.status === "open"));
  assert.deepEqual(await f.sdk.invoke(reminderActions.cancel, first), { cancelled: false });
  const rec = await f.record();
  const platform = (await runningPluginPlatform(store, f.project.project_id, rec.plugin_id)) ?? (await runningProjectPluginPlatforms(store, f.project.project_id))[0]; assert.ok(platform);
  await platform.runtime.uninstall(rec.install_id, { retain_private_data: true });
  await f.tick(new Date(Date.now() + 2 * 86400000).toISOString());
  assert.equal(f.calls(), 0); assert.equal((await f.inbox()).length, 1, "removed creators cannot deliver while cleanup is pending");
  // The normal kept reconciliation job owns cleanup while the uninstall record is current.
  const end = Date.now() + 7000;
  while (getScheduleReminder(f.scheduleDb(), retained.reminderId) && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(getScheduleReminder(f.scheduleDb(), retained.reminderId), null);
  assert.equal(getScheduledOperation(f.scheduleDb(), operation.scheduleId), null);
  assert.equal((await f.inbox()).length, 1); assert.equal(f.calls(), 0);
  await f.reopen(); assert.equal(getScheduleReminder(f.scheduleDb(), retained.reminderId), null);
});

test("Host reminders need no Studio page, survive restart once, and stay isolated from another Home", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), other = await scheduleRuntimeFixture(t), at = next();
  const reminder = await f.sdk.invoke(reminderActions.add, { at, text: "只在原 Home" });
  assert.deepEqual(await other.sdk.invoke(reminderActions.cancel, reminder), { cancelled: false });
  await f.reopen(); await f.tick(at); await f.tick(at); await other.tick(at);
  assert.deepEqual((await f.inbox()).map(item => item.summary), ["只在原 Home"]); assert.equal((await other.inbox()).length, 0);
  assert.equal(getScheduleReminder(f.scheduleDb(), reminder.reminderId), null);
});

test("rejected reminder registration/cancellation roll back atomically and pending notification recovers after transient delivery failure (s-own-library-decisions-1206 #2)", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), store = await f.store(), sdb = f.scheduleDb(), jobs = f.jobs(), at = next();
  sdb.exec("CREATE TRIGGER refuse_reminder BEFORE INSERT ON schedule_plugin_reminders BEGIN SELECT RAISE(ABORT, 'disk-write-failed'); END");
  await assert.rejects(f.sdk.invoke(reminderActions.add, { at, text: "fail" }), /not authorized|disk-write-failed/);
  assert.equal(jobs.list().length, 0); sdb.exec("DROP TRIGGER refuse_reminder");
  const reminder = await f.sdk.invoke(reminderActions.add, { at, text: "real reminder" }), record = getScheduleReminder(sdb, reminder.reminderId)!;
  sdb.exec("CREATE TRIGGER refuse_cancel BEFORE DELETE ON schedule_plugin_reminders BEGIN SELECT RAISE(ABORT, 'cancel-disk-failed'); END");
  await assert.rejects(f.sdk.invoke(reminderActions.cancel, reminder), /not authorized|cancel-disk-failed/);
  assert.ok(jobs.get(record.jobId)); assert.ok(getScheduleReminder(sdb, reminder.reminderId)); sdb.exec("DROP TRIGGER refuse_cancel");
  // Decoupled post-commit notification delivery (113-4, s-own-library-decisions-1206 #2):
  // Schedule records pending intent in schedule_pending_notifications inside its WAL commit, then delivers via services.notifications.send post-commit.
  store.db.exec("CREATE TRIGGER refuse_delivery BEFORE INSERT ON plugin_notifications BEGIN SELECT RAISE(ABORT, 'delivery-disk-failed'); END");
  await f.tick(at);
  assert.equal((await f.inbox()).length, 0);
  assert.equal(new PluginNotificationQueue(store.db).pending(f.project.project_id).length, 0, "the refused queue write wrote nothing");
  assert.equal((sdb.prepare("SELECT COUNT(*) AS n FROM schedule_pending_notifications").get() as { n: number }).n, 1, "pending notification intent stays recorded in Schedule's WAL DB");
  assert.equal(createLocalFeedApplication(store.db, undefined, f.project.project_id).snapshot(f.project.project_id).sources.filter(source => source.source_id.startsWith("plugin-notifications:")).length, 0);
  store.db.exec("DROP TRIGGER refuse_delivery");
  // Once the transient failure clears, Schedule's reconcile job drains the pending notification once without losing it.
  const pendingCount = () => (sdb.prepare("SELECT COUNT(*) AS n FROM schedule_pending_notifications").get() as { n: number }).n;
  const deadline = Date.now() + 8_000;
  while (((await f.inbox()).length === 0 || pendingCount() > 0) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await f.inbox()).length, 1);
  assert.equal(getScheduleReminder(sdb, reminder.reminderId), null);
  assert.equal(pendingCount(), 0, "pending intent cleared after delivery");
  await f.tick(at); assert.equal((await f.inbox()).length, 1);
});

test("Decision 70: same plugin UUID across reinstall generation keeps owning, cancelling and delivering its reminders; disabled plugin does not deliver (C-09)", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = next(), original = await f.record(), store = await f.store();
  const kept = await f.sdk.invoke(reminderActions.add, { at, text: "survives reinstall" });
  const cancelled = await f.sdk.invoke(reminderActions.add, { at, text: "cancelled after reinstall" });
  // Simulate a reinstall changing installation_generation for the same plugin UUID: Decision 70 keeps schedules running seamlessly.
  pluginInstallRecords(store.db).save({ ...original, installation_generation: "reinstalled-generation" });
  assert.deepEqual(await f.sdk.invoke(reminderActions.cancel, cancelled), { cancelled: true });
  // While disabled (C-09), delivery is blocked without locking into needs_confirmation.
  pluginInstallRecords(store.db).save({ ...original, installation_generation: "reinstalled-generation", state: "disabled" });
  await f.tick(at);
  assert.equal((await f.inbox()).length, 0, "C-09: disabled plugin does not deliver reminders");
  assert.ok(getScheduleReminder(f.scheduleDb(), kept.reminderId), "reminder stays preserved while disabled");
  // Re-enabled with the same UUID: delivers cleanly with zero re-confirmation (past DueTimer retry backoff, still within grace).
  pluginInstallRecords(store.db).save({ ...original, installation_generation: "reinstalled-generation", state: "running" });
  const fresh = await f.sdk.invoke(reminderActions.add, { at, text: "current owner" });
  assert.equal((await f.tick(new Date(Date.parse(at) + 60_000).toISOString())).failed, 0);
  assert.deepEqual((await f.inbox()).map(item => item.summary).sort(), ["current owner", "survives reinstall"]);
  assert.equal(getScheduleReminder(f.scheduleDb(), kept.reminderId), null);
  assert.equal(getScheduleReminder(f.scheduleDb(), fresh.reminderId), null);
});
test("RAC-1670 a reminder whose 「plugin name：text」 passes 200 UTF-16 units is delivered: the notification title is cut to 199 units and 「…」, the summary keeps the whole text, the one-shot job finishes", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), store = await f.store(), sdb = f.scheduleDb(), jobs = f.jobs(), at = next();
  const fits = await f.sdk.invoke(reminderActions.add, { at, text: "提".repeat(195) });
  const over = await f.sdk.invoke(reminderActions.add, { at, text: "提".repeat(196) });
  const job = getScheduleReminder(sdb, over.reminderId)!.jobId;
  assert.equal((await f.tick(at)).failed, 0, "neither reminder fails");
  const titles = new Map((await f.inbox()).map(item => [item.summary, item.title]));
  assert.equal(titles.size, 2, "both reminders reach the Inbox");
  assert.equal(titles.get("提".repeat(195)), "定时笔记：" + "提".repeat(195), "a 200-unit title is not cut");
  assert.equal(titles.get("提".repeat(196)), "定时笔记：" + "提".repeat(194) + "…", "a 201-unit title is cut to 199 units and 「…」, the summary keeps the whole text");
  assert.deepEqual([getScheduleReminder(sdb, fits.reminderId), getScheduleReminder(sdb, over.reminderId)], [null, null], "both one-shot reminders are consumed");
  assert.equal(jobs.get(job)?.enabled, false, "its one-shot job has fired once and finished");
  assert.equal(new PluginNotificationQueue(store.db).pending(f.project.project_id).length, 0, "nothing is left queued");
  await f.tick(new Date(Date.parse(at) + 60_000).toISOString());
  assert.equal((await f.inbox()).length, 2, "a later tick delivers nothing more");
});

test("RAC-1671 the title is cut at a whole character, never inside a surrogate pair, and a daily reminder with such a title is delivered and stays", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), sdb = f.scheduleDb(), jobs = f.jobs(), at = next();
  const text = "提" + "😀".repeat(99);
  const daily = await f.sdk.invoke(reminderActions.add, { at, text, repeat: "daily" });
  const job = getScheduleReminder(sdb, daily.reminderId)!.jobId;
  assert.equal((await f.tick(at)).failed, 0, "the daily reminder does not fail");
  assert.deepEqual((await f.inbox()).map(item => [item.title, item.summary]), [["定时笔记：提" + "😀".repeat(96) + "…", text]], "the title is cut to whole characters, the summary keeps the whole text");
  assert.equal(getScheduleReminder(sdb, daily.reminderId)?.text, text, "a daily reminder stays after it is delivered");
  assert.equal(jobs.get(job)?.enabled, true, "its daily job stays on");
});

test("RAC-1697 a timed operation's notice cuts its result text to 80 whole characters and its summary to 280, never half a character", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = next(), text = "提" + "🟢".repeat(300);
  f.execute(async () => ({ text }));
  await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "x" }, inbox: true });
  assert.equal((await f.tick(at)).failed, 0, "the operation runs and its notice is delivered");
  const items = await f.inbox();
  assert.equal(items.length, 1, "one notice reaches the Inbox");
  assert.equal(items[0]!.title, "定时笔记：提" + "🟢".repeat(79), "the title keeps the first 80 characters of the result");
  assert.equal(items[0]!.summary, "提" + "🟢".repeat(279), "the summary keeps the first 280 characters of the result");
  assert.equal(items[0]!.body, text, "the body keeps the whole result");
});

test("RAC-1697 a long plugin name no longer gets a timed operation's notice refused: success and failure titles are cut at a whole character within 200 units", { timeout: 60_000 }, async t => {
  const name = "长".repeat(150), prefix = name + "：", text = "提" + "🟢".repeat(300);
  const f = await scheduleRuntimeFixture(t, undefined, { name, title: "汇" + "🟢".repeat(60) }), at = next();
  f.execute(async (_caller, input) => {
    if ((input as { text: string }).text === "fail") throw new Error("出错了");
    return { text };
  });
  const okOp = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "ok" }, inbox: true });
  const failOp = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "fail" } });
  await f.tick(at);
  const titles = (await f.inbox()).map(item => item.title);
  assert.deepEqual(titles.filter(title => title.startsWith(prefix + "提")), [prefix + "提" + "🟢".repeat(23) + "…"], "the success notice reaches the Inbox, its title cut at a whole character within 200 units");
  assert.deepEqual(titles.filter(title => title.startsWith(prefix + "汇")), [prefix + "汇" + "🟢".repeat(23) + "…"], "the failure notice reaches the Inbox, its title cut at a whole character within 200 units");
  assert.equal(listScheduledOperationOccurrences(f.scheduleDb(), okOp.scheduleId)[0]?.state, "succeeded");
  assert.equal(listScheduledOperationOccurrences(f.scheduleDb(), failOp.scheduleId)[0]?.state, "failed");
});

test("RAC-1697 a failed timed operation's notice names the operation by its first 40 characters", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t, undefined, { title: "汇" + "🟢".repeat(60) }), at = next();
  f.execute(async () => { throw new Error("出错了"); });
  await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "x" } });
  await f.tick(at);
  assert.deepEqual((await f.inbox()).map(item => item.title), ["定时笔记：汇" + "🟢".repeat(39) + "没有完成"], "the title names the operation by its first 40 characters");
});
