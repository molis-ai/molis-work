import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-service-scheduler";
import {
  bindScheduleConversationJob, createScheduleActionPorts, createScheduleConversationTask, createScheduleReminderManagement, getScheduleConversationTask, getScheduledOperation, saveScheduledOperation, createScheduleReminders, decideMissedRun, deliverScheduleReminder, getScheduleReminder,
  endExpiredOnce, noteMissedWakeup, registerConversationJob, rescheduleEnabledConversationTasks, scheduleRunsOverview, SCHEDULE_PLUGIN_ID, SCHEDULE_PROJECT_DATABASE, SCHEDULE_REMINDER_WAKEUP,
  REMINDERS_PER_INSTALLATION, SCHEDULE_TASK_WAKEUP_CAPABILITY, writeScheduleRunRows,
} from "@molis-ai/molis-work-plugin-schedule";
import type { OverviewScheduledRunRow, PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import { RUN_MISSED_GRACE_MS, RUN_MISSED_KEPT_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { wakeupInstallation } from "./fixtures/scheduler-owner.js";

const at = "2026-11-11T09:00:00.000Z", DAY = 86_400_000, MINUTE = 60_000;
const projectId = "p";
const identity = { projectId, pluginId: "3b766745-78ad-46fd-9389-7dbb99d6416f", installationId: "installed" };

/**
 * Schedule's real reminders, tasks and missed-run record over one in-memory library and the real Scheduler, with the wakeups doing
 * what Schedule's own wakeup action does first (`noteMissedWakeup`) and then their usual work. The clock is the test's.
 */
function harness(t: TestContext) {
  const db = openTestSqlite(":memory:"), clock = { now: Date.parse(at) - MINUTE };
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(SCHEDULE_PROJECT_DATABASE.schema);
  const write = async (operation: () => void) => { db.transaction(operation).immediate(); };
  const delivered: string[] = [], rounds: string[] = [];
  const wake = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  wake.action(SCHEDULE_REMINDER_WAKEUP, async (input, control) => {
    const missed = await noteMissedWakeup(db, input, clock.now, write);
    if (missed) return missed;
    return deliverScheduleReminder(db, input, control, { currentInstallation: () => true, deliver: (reminder, dueAt) => { delivered.push(`${reminder.text}@${dueAt}`); } });
  });
  wake.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async input => {
    const missed = await noteMissedWakeup(db, input, clock.now, write);
    if (missed) return missed;
    rounds.push(`${input.object_ref}@${input.due_at}`);
    return { detail: "ok" };
  });
  const schedule = wake.scheduler(db, { now: () => new Date(clock.now) });
  t.after(async () => { await schedule.close(); db.close(); });
  const reminders = createScheduleReminders({ db, projectId, schedule, now: () => clock.now, describe: () => ({ title: "笔记", link: "/n", generation: "first" }) });
  /** The reminders' plugin as it is installed now; a test changes `generation` to reinstall it. */
  const installed = { generation: "first" };
  const management = createScheduleReminderManagement({ db, projectId, schedule, now: () => clock.now,
    currentInstallation: () => ({ installation_id: identity.installationId, generation: installed.generation, title: "笔记", version: "1", publisher: "me" }) });
  /** What Schedule's page and its actions call (`schedule.jobs.set_enabled`, `schedule.reminders.delete`, …). */
  const ports = createScheduleActionPorts({ db, schedule, reminders: management, now: () => new Date(clock.now) });
  /** The list entry Schedule shows for a reminder: its alarm, as the list reads it. */
  const listed = (reminderId: string) => {
    const jobId = getScheduleReminder(db, reminderId)?.jobId;
    return jobId ? management.view(schedule.get(jobId)!) : null;
  };
  const decide = (run_id: string, decision: "run_now" | "skip") => db.transaction(() => decideMissedRun(db, schedule, { run_id, decision }, new Date(clock.now))).immediate();
  const overview = (hours = 48, expiredAfter: string | null = null) => scheduleRunsOverview(db, schedule.list(), projectId,
    { now: new Date(clock.now).toISOString(), upcoming_until: new Date(clock.now + hours * 3_600_000).toISOString(), expired_after: expiredAfter });
  const missedRows = () => db.prepare("SELECT run_id, kind, title, due_at, decision FROM schedule_missed_runs ORDER BY due_at").all() as Array<{ run_id: string; kind: string; title: string; due_at: string; decision: string | null }>;
  /** Schedule's reconcile round, which runs every few seconds while the project is open (and first thing after a start). */
  const reconcile = () => db.transaction(() => endExpiredOnce(db, clock.now)).immediate();
  return { db, clock, schedule, reminders, management, installed, ports, listed, delivered, rounds, decide, overview, missedRows, reconcile,
    remind: (text: string, repeat: "none" | "daily" = "none", when = at) => reminders.add(identity, { at: when, text, repeat }).reminderId,
    task: (title: string) => {
      const created = createScheduleConversationTask(db, { title, instructions: "看一眼", hour: 9, minute: 0, notify_important: false }, () => new Date(clock.now));
      const job = registerConversationJob(schedule, created, new Date(clock.now));
      bindScheduleConversationJob(db, created.task_id, job.job_id, () => new Date(clock.now));
      return { taskId: created.task_id, jobId: job.job_id, dueAt: job.next_due_at };
    } };
}

test("RES-01 a reminder that comes up within the grace is delivered as usual; past it, it is written down, not delivered", async t => {
  const h = harness(t), early = h.remind("准时"), late = h.remind("晚了");
  h.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS - MINUTE;
  await h.schedule.tick();
  assert.deepEqual(h.delivered, ["准时@" + at, "晚了@" + at], "within the grace both go out");
  assert.equal(getScheduleReminder(h.db, early), null, "a delivered one-time reminder is gone");
  assert.equal(h.missedRows().length, 0);

  const later = new Date(Date.parse(at) + 3_600_000).toISOString(), missed = h.remind("睡着时到点", "none", later);
  h.clock.now = Date.parse(later) + RUN_MISSED_GRACE_MS + MINUTE;
  await h.schedule.tick();
  assert.deepEqual(h.delivered, ["准时@" + at, "晚了@" + at], "nothing more was delivered");
  assert.deepEqual(h.missedRows().map(row => [row.kind, row.title, row.due_at, row.decision]), [["reminder", "睡着时到点", later, null]]);
  assert.ok(getScheduleReminder(h.db, missed), "a missed one-time reminder is kept until the person decides");
  const job = h.schedule.get(getScheduleReminder(h.db, missed)!.jobId)!;
  assert.equal(job.enabled, false, "the one-time job is done like any answered wakeup");
  assert.equal(job.last_wakeup?.detail, "missed");
  assert.ok(late);
});

test("RES-01 a missed daily reminder and a missed task go on to their next time as usual, each missed occurrence one row", async t => {
  const h = harness(t), daily = h.remind("每天", "daily"), task = h.task("每日回顾");
  h.clock.now = Date.parse(task.dueAt) + 2 * 3_600_000;
  const reminderDue = getScheduleReminder(h.db, daily)!.at;
  h.clock.now = Math.max(h.clock.now, Date.parse(reminderDue) + 2 * 3_600_000);
  await h.schedule.tick();
  assert.deepEqual(h.delivered, []);
  assert.deepEqual(h.rounds, [], "a missed task does not run a round");
  assert.deepEqual(h.missedRows().map(row => row.kind).sort(), ["reminder", "task"]);
  const reminderJob = h.schedule.get(getScheduleReminder(h.db, daily)!.jobId)!;
  assert.equal(reminderJob.enabled, true);
  assert.equal(reminderJob.next_due_at, new Date(Date.parse(reminderDue) + DAY).toISOString(), "the next time keeps its time of day");
  await h.schedule.tick();
  assert.equal(h.missedRows().length, 2, "the same occurrence is never written twice");
});

test("RES-02 现在做 runs it once on the same path at the time it missed; 跳过 only marks it (the reminder stays, skipped); a run no longer there is gone", async t => {
  const h = harness(t), once = h.remind("一次"), daily = h.remind("每天", "daily"), skipped = h.remind("跳过的");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  const rows = Object.fromEntries(h.missedRows().map(row => [row.title, row.run_id]));
  assert.equal(Object.keys(rows).length, 3);
  assert.deepEqual(h.overview().missed.map(run => run.title).sort(), ["一次", "每天", "跳过的"].sort());

  assert.deepEqual(h.decide(rows["一次"]!, "run_now"), { state: "started" });
  assert.deepEqual(h.decide(rows["每天"]!, "run_now"), { state: "started" });
  assert.deepEqual(h.decide(rows["跳过的"]!, "skip"), { state: "skipped" });
  assert.deepEqual(h.decide(rows["一次"]!, "run_now"), { state: "gone" }, "a second click finds it decided");
  await h.schedule.tick();
  assert.deepEqual(h.delivered.sort(), ["一次@" + at, "每天@" + at].sort(), "each delivered once, with the time it missed");
  assert.equal(getScheduleReminder(h.db, once), null, "the one-time reminder is done after it ran");
  assert.equal(getScheduleReminder(h.db, skipped)?.skippedAt, new Date(h.clock.now).toISOString(), "a skipped one-time reminder stays, marked skipped");
  assert.deepEqual([h.listed(skipped)?.enabled, h.listed(skipped)?.reminder?.skipped], [false, true], "it is off and shows as skipped");
  assert.equal(h.schedule.get(getScheduleReminder(h.db, daily)!.jobId)!.next_due_at, new Date(Date.parse(at) + DAY).toISOString(), "the daily one keeps its next time");
  assert.deepEqual(h.missedRows().map(row => [row.title, row.decision]).sort(), [["一次", "run_now"], ["每天", "run_now"], ["跳过的", "skip"]]);
  assert.deepEqual(h.overview().missed, [], "decided runs leave the list");

  const cancelled = h.remind("取消了", "none", new Date(h.clock.now + 3_600_000).toISOString());
  h.clock.now += DAY;
  await h.schedule.tick();
  const row = h.missedRows().find(entry => entry.title === "取消了")!;
  h.reminders.cancel(identity, { reminderId: cancelled });
  assert.deepEqual(h.decide(row.run_id, "run_now"), { state: "gone" });
});

test("RES-02 the overview lists the jobs that are on and come in the window, with what each needs", async t => {
  const h = harness(t);
  h.remind("下午提醒");
  const task = h.task("每日回顾");
  const view = h.overview();
  assert.equal(view.source.surface, "schedule");
  const titles = view.upcoming.map(run => [run.title, run.needs]);
  assert.deepEqual(titles.find(([title]) => title === "每日回顾"), ["每日回顾", ["model"]], "a task needs the model");
  assert.deepEqual(titles.find(([title]) => title === "下午提醒"), ["下午提醒", []]);
  assert.ok(view.upcoming.every(run => run.project_id === projectId));
  assert.ok(view.upcoming.some(run => run.open?.id === task.taskId));
  assert.deepEqual(h.overview(0).upcoming, [], "nothing outside the window");
});

test("BL-missed-runs-never-expire a missed one-time reminder and a missed task wait seven days from due_at; at exactly seven days they are skipped on their own", async t => {
  const h = harness(t), once = h.remind("一次性提醒"), task = h.task("每日回顾"), daily = h.remind("每天", "daily");
  h.clock.now = Math.max(Date.parse(at), Date.parse(task.dueAt)) + 3 * 3_600_000;
  await h.schedule.tick();
  const rows = Object.fromEntries(h.missedRows().map(row => [row.title, row]));
  assert.deepEqual(Object.keys(rows).sort(), ["一次性提醒", "每天", "每日回顾"].sort());
  const deadline = (title: string) => Date.parse(rows[title]!.due_at) + RUN_MISSED_KEPT_MS;

  h.clock.now = deadline("一次性提醒") - 1;
  h.reconcile();
  assert.ok(h.overview().missed.some(run => run.title === "一次性提醒"), "a moment before the seventh day it still waits");
  assert.ok(getScheduleReminder(h.db, once), "and the one-time reminder is still there to be done");

  h.clock.now = Math.max(deadline("一次性提醒"), deadline("每日回顾"), deadline("每天"));
  const view = h.overview();
  assert.deepEqual(view.missed.filter(run => ["一次性提醒", "每日回顾", "每天"].includes(run.title) && rows[run.title]!.due_at === run.due_at), [], "all three leave the list");
  assert.equal(view.expired, 3, "and are counted as skipped on their own");
  assert.deepEqual(h.decide(rows["一次性提醒"]!.run_id, "run_now"), { state: "gone" }, "现在做 as it expires finds it gone");
  assert.ok(getScheduleReminder(h.db, once)?.skippedAt, "the one-time reminder behind it is skipped, as 跳过 would end it, but not deleted");
  assert.deepEqual([h.listed(once)?.enabled, h.listed(once)?.reminder?.skipped], [false, true], "it stays on Schedule's list, off and marked 已跳过");
  assert.deepEqual(h.missedRows().filter(row => Object.values(rows).some(entry => entry.run_id === row.run_id)).map(row => row.decision), [null, null, null],
    "Schedule's rows stay undecided: not the person's 跳过");
  assert.ok(getScheduleReminder(h.db, daily), "a repeating reminder goes on");
  assert.equal(h.delivered.length, 0, "nothing expired is delivered");
});

test("BL-missed-runs-never-expire a skipped reminder stays on the list and can be set for a new time; later rounds leave it alone", async t => {
  const h = harness(t), once = h.remind("错过的");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  h.clock.now = Date.parse(at) + RUN_MISSED_KEPT_MS;
  assert.equal(h.reconcile(), true, "skipping it on the seventh day says so, so the open page shows it");
  const skippedAt = getScheduleReminder(h.db, once)?.skippedAt;
  assert.ok(skippedAt);
  h.clock.now += DAY;
  assert.equal(h.reconcile(), false, "a later round changes nothing and says so, so the page is not read again and again");
  assert.equal(getScheduleReminder(h.db, once)?.skippedAt, skippedAt);
  const jobId = getScheduleReminder(h.db, once)!.jobId;

  assert.throws(() => h.management.reschedule({ job_id: jobId, at: new Date(h.clock.now - DAY).toISOString() }), { code: "schedule.job_invalid" }, "not for a time already past");
  const later = new Date(h.clock.now + 2 * 3_600_000).toISOString();
  const view = h.management.reschedule({ job_id: jobId, at: later });
  assert.deepEqual([view.job_id, view.enabled, view.next_due_at, view.reminder?.skipped], [jobId, true, later, false], "the same alarm, on again at the new time, no longer skipped");
  assert.equal(getScheduleReminder(h.db, once)?.at, later);
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: later }), { code: "schedule.job_invalid" }, "one that is not skipped is not rescheduled here");

  h.clock.now = Date.parse(later);
  await h.schedule.tick();
  assert.deepEqual(h.delivered, [`错过的@${later}`], "it reminds at the new time");
  assert.equal(getScheduleReminder(h.db, once), null, "and once delivered it is done, like any one-time reminder");
});

test("BL-missed-runs-never-expire 重新定时 refuses a time with no timezone, one more than a year out, a job that is no reminder and a reminder whose plugin was reinstalled; none of them changes anything", async t => {
  const h = harness(t), once = h.remind("错过的"), task = h.task("每日回顾");
  await skipInOrder(h, ["错过的"]);
  const jobId = getScheduleReminder(h.db, once)!.jobId, inAnHour = new Date(h.clock.now + 3_600_000).toISOString();
  const before = () => [getScheduleReminder(h.db, once), h.schedule.get(jobId), h.schedule.get(task.jobId)];
  const kept = before();
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: inAnHour.slice(0, 19) }), { code: "schedule.job_invalid", message: /时区/ }, "a time with no timezone");
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: new Date(h.clock.now + 367 * DAY).toISOString() }), { code: "schedule.job_invalid", message: /一年以内/ },
    "more than a year out");
  assert.throws(() => h.management.reschedule({ job_id: task.jobId, at: inAnHour }), { code: "schedule.job_not_found" }, "a task's alarm is no reminder");
  h.installed.generation = "second";
  assert.equal(h.listed(once)?.reminder?.needs_confirmation, true);
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: inAnHour }), { code: "schedule.job_invalid", message: /确认当前插件/ },
    "its plugin was reinstalled: the person confirms it first");
  assert.deepEqual(before(), kept, "nothing was changed by any of them");
});

/** Misses each one-time reminder named and skips it, in the order given, a minute apart: the first is the oldest skipped. */
async function skipInOrder(h: ReturnType<typeof harness>, titles: readonly string[]): Promise<void> {
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  const rows = Object.fromEntries(h.missedRows().map(row => [row.title, row.run_id]));
  for (const title of titles) {
    assert.deepEqual(h.decide(rows[title]!, "skip"), { state: "skipped" });
    h.clock.now += MINUTE;
  }
}

test("BL-missed-runs-never-expire skipped reminders count toward an installation's limit; at the limit the oldest skipped one makes room, never one set to ring", async t => {
  const h = harness(t), newer = h.remind("后跳过的"), older = h.remind("先跳过的");
  await skipInOrder(h, ["先跳过的", "后跳过的"]);
  const olderJob = getScheduleReminder(h.db, older)!.jobId, later = new Date(h.clock.now + DAY).toISOString();
  const ringing = Array.from({ length: REMINDERS_PER_INSTALLATION - 2 }, (_, index) => h.remind(`还会响的 ${index}`, "none", later));

  const first = h.remind("满了以后的第一条", "none", later);
  assert.equal(getScheduleReminder(h.db, older), null, "the reminder skipped earliest is deleted to make room");
  assert.equal(h.schedule.get(olderJob), null, "with its alarm");
  assert.ok(getScheduleReminder(h.db, newer)?.skippedAt, "the other skipped one stays");
  const second = h.remind("满了以后的第二条", "none", later);
  assert.equal(getScheduleReminder(h.db, newer), null, "then the next skipped one");
  assert.throws(() => h.remind("没有已跳过的可让了", "none", later), { code: "schedule.job_invalid" }, "with none skipped left, a full installation refuses a new one");
  assert.deepEqual([...ringing, first, second].filter(id => !getScheduleReminder(h.db, id)), [], "no reminder still set to ring was removed");
});

test("BL-missed-runs-never-expire reminders one round skips together make room by the time each was due, then by id", async t => {
  const h = harness(t), half = new Date(Date.parse(at) + 30 * MINUTE).toISOString();
  // Made first, so the order they were added, their ids and their due times all disagree: only the ordering under test passes.
  const dueLater = h.remind("晚半小时到点", "none", half), twins = Array.from({ length: 5 }, () => h.remind("同时到点")).sort(), all = [...twins, dueLater];
  h.clock.now = Date.parse(half) + 3 * 3_600_000;
  await h.schedule.tick();
  h.clock.now = Date.parse(half) + RUN_MISSED_KEPT_MS;
  h.reconcile();
  const skipped = all.map(id => getScheduleReminder(h.db, id)?.skippedAt);
  assert.ok(skipped[0] && skipped.every(value => value === skipped[0]), "the seventh-day round skips all six at the same moment");
  const later = new Date(h.clock.now + DAY).toISOString();
  Array.from({ length: REMINDERS_PER_INSTALLATION - all.length }, (_, index) => h.remind(`还会响的 ${index}`, "none", later));

  const left = () => all.filter(id => getScheduleReminder(h.db, id));
  for (const index of all.keys()) {
    h.remind(`满了以后的第 ${index + 1} 条`, "none", later);
    assert.deepEqual(left(), all.slice(index + 1), "those due at the same time go first, smallest id first; the one due later goes last");
  }
});

test("BL-missed-runs-never-expire 恢复 hands a skipped reminder over without counting it; a full installation makes room from its own oldest skipped, never the one handed over", async t => {
  const h = harness(t), handed = h.remind("旧安装的提醒");
  await skipInOrder(h, ["旧安装的提醒"]);
  const handedSkippedAt = getScheduleReminder(h.db, handed)!.skippedAt!;
  h.installed.generation = "second";
  const reinstalled = createScheduleReminders({ db: h.db, projectId, schedule: h.schedule, now: () => h.clock.now,
    describe: () => ({ title: "笔记", link: "/n", generation: "second" }) });
  const later = new Date(h.clock.now + DAY).toISOString(), add = (text: string) => reinstalled.add(identity, { at: later, text }).reminderId;
  /** Turned off and marked skipped as the seventh-day round leaves one, after the reminder handed over was skipped. */
  const skip = (id: string, minutes: number) => {
    const record = getScheduleReminder(h.db, id)!;
    h.ports.setEnabled(record.jobId, false);
    h.db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?")
      .run(JSON.stringify({ ...record, skippedAt: new Date(Date.parse(handedSkippedAt) + minutes * MINUTE).toISOString() }), id);
  };
  // The one handed over is never made room with here because the count is of the new installation's reminders; that the one being
  // recovered never makes room with itself (exceptId, same installation) is held by the 恢复 test in schedule-reminder-recovery.
  const older = add("新安装里先跳过的"), newer = add("新安装里后跳过的");
  skip(older, 1); skip(newer, 2);
  const ringing = Array.from({ length: REMINDERS_PER_INSTALLATION - 2 }, (_, index) => add(`还会响的 ${index}`));

  const view = h.management.recover({ job_id: getScheduleReminder(h.db, handed)!.jobId, expected_installation_id: identity.installationId, expected_generation: "second" });
  assert.deepEqual([view.enabled, view.reminder?.skipped, view.reminder?.needs_confirmation], [false, true, false], "handed over, it stays skipped");
  assert.equal(getScheduleReminder(h.db, handed)?.installationGeneration, "second");
  assert.equal(getScheduleReminder(h.db, older), null, "the installation's own oldest skipped one made room");
  assert.ok(getScheduleReminder(h.db, newer), "only that one");
  assert.deepEqual(ringing.filter(id => !getScheduleReminder(h.db, id)), [], "no reminder still set to ring was removed");
});

test("BL-missed-runs-never-expire a skipped reminder is not turned back on: set_enabled refuses and points to 重新定时, changing nothing; the person can delete it", async t => {
  const h = harness(t), once = h.remind("错过的"), ringing = h.remind("还会响的", "none", new Date(Date.parse(at) + 300 * DAY).toISOString());
  await skipInOrder(h, ["错过的"]);
  const jobId = getScheduleReminder(h.db, once)!.jobId, skippedAt = getScheduleReminder(h.db, once)!.skippedAt;

  const before = [getScheduleReminder(h.db, once), h.schedule.get(jobId)];
  assert.throws(() => h.ports.setEnabled(jobId, true), { code: "schedule.job_invalid", message: /重新定时/ }, "turning it back on is refused: its time is over");
  assert.deepEqual([getScheduleReminder(h.db, once), h.schedule.get(jobId)], before, "the refusal changes nothing: still off and skipped");
  assert.ok(skippedAt);

  assert.throws(() => h.ports.deleteReminder!({ job_id: getScheduleReminder(h.db, ringing)!.jobId }), { code: "schedule.job_invalid" }, "one still set to ring is not deleted here");
  assert.deepEqual(h.ports.deleteReminder!({ job_id: jobId }), { deleted: true });
  assert.equal(getScheduleReminder(h.db, once), null, "the skipped reminder is deleted");
  assert.equal(h.schedule.get(jobId), null, "with its alarm");
  assert.throws(() => h.ports.deleteReminder!({ job_id: jobId }), { code: "schedule.job_not_found" }, "a second delete finds it gone");
});

test("BL-missed-runs-never-expire a daily task whose run passed while the computer was off still shows its next run in the overview rows", async t => {
  const h = harness(t), task = h.task("每日回顾");
  // Off for a month: the occurrence it registered is long past and nothing has run or registered the next one yet.
  h.clock.now = Date.parse(task.dueAt) + 30 * DAY;
  const written: OverviewScheduledRunRow[] = [];
  const rows: PluginOverviewRows = { upsert: (kind, row) => { if (kind === "scheduled_run") written.push(row as OverviewScheduledRunRow); }, remove: () => {}, removePrefix: () => {} };
  writeScheduleRunRows(rows, h.db, h.schedule.list(), h.clock.now);
  const upcoming = written.filter(row => row.missed_at === undefined);
  assert.deepEqual(upcoming.map(row => row.title), ["每日回顾"], "the daily task keeps its next run");
  assert.ok(Date.parse(upcoming[0]!.due_at) > h.clock.now && Date.parse(upcoming[0]!.due_at) - h.clock.now <= DAY, "the next 09:00 after now");
});

test("BL-missed-runs-never-expire the computer off across the seventh day: the first reconcile ends the one-time reminder; the person's own decisions are not counted", async t => {
  const h = harness(t), once = h.remind("关机前错过"), skipped = h.remind("人跳过的"), ran = h.remind("人现在做的");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  const rows = Object.fromEntries(h.missedRows().map(row => [row.title, row.run_id]));
  assert.deepEqual(h.decide(rows["人跳过的"]!, "skip"), { state: "skipped" });
  assert.deepEqual(h.decide(rows["人现在做的"]!, "run_now"), { state: "started" });
  // Off right after the clicks, back ten days later: the decided one is still delivered once, the undecided one is over.
  h.clock.now += 10 * 86_400_000;
  h.reconcile();
  await h.schedule.tick();
  assert.deepEqual(h.delivered, ["人现在做的@" + at], "the person's 现在做 is carried out, once");
  assert.ok(getScheduleReminder(h.db, once)?.skippedAt, "the expired one-time reminder is ended at start: kept and marked skipped");
  assert.ok(getScheduleReminder(h.db, skipped)?.skippedAt, "the person's own 跳过 keeps it too, marked skipped");
  assert.equal(h.listed(skipped)?.reminder?.skipped, true);
  assert.equal(getScheduleReminder(h.db, ran), null, "one that was delivered is done, as any delivered one-time reminder is");
  assert.equal(h.overview().expired, 1, "only the one nobody decided on is in the summary");
  const told = new Date(h.clock.now).toISOString();
  h.clock.now += 86_400_000;
  h.reconcile();
  await h.schedule.tick();
  assert.equal(h.overview(48, told).expired, 0, "once told, the same summary is not said again");
  assert.equal(h.delivered.length, 1, "and nothing is delivered twice");
});

test("BL-missed-runs-never-expire on the seventh day a one-time operation is ended only while it is still set for the time it missed and on", async t => {
  const h = harness(t), due = at, later = new Date(Date.parse(at) + 10 * DAY).toISOString();
  const operation = (id: string, when: string, state: "enabled" | "paused") => {
    saveScheduledOperation(h.db, { id, projectId, pluginId: "0a426dc1-9fec-464d-9b47-9304d80c96ab", installationId: "installed", installationGeneration: "first", pluginTitle: "测试",
      operationId: "tidy", operationTitle: "整理", input: {}, inbox: false, link: "/o", jobId: `job-${id}`, jobOwner: SCHEDULE_PLUGIN_ID, repeat: "none", at: when, state, detail: null });
    h.db.prepare("INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at) VALUES (?, 'operation', ?, ?, ?, ?)")
      .run(`operation:${id}:${due}`, id, id, due, new Date(Date.parse(due) + 3_600_000).toISOString());
  };
  operation("left", due, "enabled");
  operation("moved", later, "enabled");
  operation("paused", due, "paused");
  h.clock.now = Date.parse(due) + RUN_MISSED_KEPT_MS;
  assert.equal(h.reconcile(), true, "ending one says so, so the open page shows it (96-2)");
  assert.deepEqual([getScheduledOperation(h.db, "left")?.state, getScheduledOperation(h.db, "left")?.detail], ["completed", "错过后跳过"],
    "left as it was: ended as 跳过 ends it");
  assert.equal(getScheduledOperation(h.db, "moved")?.state, "enabled", "moved by the person to another time: theirs to keep");
  assert.equal(getScheduledOperation(h.db, "paused")?.state, "paused", "paused: left for the person");
  assert.equal(h.reconcile(), false, "a later round ends nothing and says so");
  assert.equal(getScheduledOperation(h.db, "moved")?.at, later, "and every later round leaves it alone");
  assert.equal(h.overview().expired, 3, "all three rows are still counted: nobody decided on them");
});

test("BL-missed-runs-never-expire a run Schedule writes down only after the person was last told is still counted once; Schedule keeps each ended row a month", async t => {
  const h = harness(t);
  h.remind("新的一次");
  const row = (id: string, dueAt: string, missedAt: string) => h.db.prepare(
    "INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at) VALUES (?, 'reminder', ?, ?, ?, ?)").run(id, id, id, dueAt, missedAt);
  row("late", "2026-10-25T09:00:00.000Z", "2026-11-12T09:00:00.000Z");
  row("told", "2026-10-26T09:00:00.000Z", "2026-10-26T10:00:00.000Z");
  row("old", "2026-09-01T09:00:00.000Z", "2026-09-01T10:00:00.000Z");
  h.clock.now = Date.parse("2026-11-12T10:00:00.000Z");
  assert.equal(h.overview(48, "2026-11-10T09:00:00.000Z").expired, 1, "only the one written down after the summary of the 10th; the others were in it");
  // A wakeup that writes a new row (the reminder above, three hours late) also drops what ended more than a month ago.
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  assert.deepEqual(h.missedRows().map(entry => entry.run_id).filter(id => ["late", "told", "old"].includes(id)).sort(), ["late", "told"],
    "the one that ran out in early September is gone; the October ones are kept");
});

test("BL-missed-runs-never-expire a missed one-off conversation task survives reconcile for 7 days so run_now executes, and disables after 7 days", async t => {
  const h = harness(t);
  const makeOnceTask = (title: string) => {
    const created = createScheduleConversationTask(
      h.db,
      { title, instructions: "只跑一次", repeat: "none", run_at: at, hour: 9, minute: 0, notify_important: false },
      () => new Date(h.clock.now),
    );
    const job = registerConversationJob(h.schedule, created, new Date(h.clock.now));
    bindScheduleConversationJob(h.db, created.task_id, job.job_id, () => new Date(h.clock.now));
    return created.task_id;
  };
  const runNowTask = makeOnceTask("一次性追回");
  const expiredTask = makeOnceTask("一次性过期");

  h.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  await h.schedule.tick();
  assert.equal(h.rounds.length, 0, "past grace neither one-off task runs automatically");

  // Reconcile passes (every 5s while open) must keep both one-off tasks enabled during the 7-day missed window.
  const movedDuringWindow = h.db.transaction(() => {
    const rescheduled = rescheduleEnabledConversationTasks(h.db, h.schedule, () => new Date(h.clock.now));
    return endExpiredOnce(h.db, h.clock.now) || rescheduled;
  }).immediate();
  assert.equal(movedDuringWindow, false, "reconcile leaves pending missed one-off tasks untouched");
  assert.equal(getScheduleConversationTask(h.db, runNowTask)?.enabled, true);
  assert.equal(getScheduleConversationTask(h.db, expiredTask)?.enabled, true);

  const missed = Object.fromEntries(h.missedRows().map(entry => [entry.title, entry.run_id]));
  assert.deepEqual(h.decide(missed["一次性追回"]!, "run_now"), { state: "started" }, "run_now starts instead of returning gone");
  await h.schedule.tick();
  assert.deepEqual(h.rounds, [`${runNowTask}@${at}`], "the missed one-off task actually executes");

  // Once executed (decision = run_now), reconcile disables the completed one-off task while keeping the undecided one enabled.
  const movedAfterRun = h.db.transaction(() => rescheduleEnabledConversationTasks(h.db, h.schedule, () => new Date(h.clock.now))).immediate();
  assert.equal(movedAfterRun, true);
  assert.equal(getScheduleConversationTask(h.db, runNowTask)?.enabled, false);
  assert.equal(getScheduleConversationTask(h.db, expiredTask)?.enabled, true);

  // Past 7 days, endExpiredOnce disables the undecided one-off task and run_now reports gone.
  h.clock.now = Date.parse(at) + RUN_MISSED_KEPT_MS;
  assert.equal(h.reconcile(), true, "7-day expiry ends the undecided one-off conversation task");
  assert.equal(getScheduleConversationTask(h.db, expiredTask)?.enabled, false);
  assert.deepEqual(h.decide(missed["一次性过期"]!, "run_now"), { state: "gone" });
});
