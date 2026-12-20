import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";
import {
  bindScheduleConversationJob, createScheduleActionPorts, createScheduleConversationTask, createScheduleReminderManagement, getScheduleConversationTask, createScheduleReminders, decideMissedRun, deliverScheduleReminder, getScheduleReminder,
  createScheduledOperationManagement, getScheduledOperation, listScheduledOperationOccurrences, noteMissedWakeup, prepareScheduledOperation, reconcileScheduledOperations, registerConversationJob, rescheduleEnabledConversationTasks, runScheduledOperation, saveScheduledOperation, scheduleRunsOverview, settleMissedScheduleJobs, SCHEDULE_OPERATION_WAKEUP, SCHEDULE_PLUGIN_ID, SCHEDULE_DATABASE, SCHEDULE_REMINDER_WAKEUP,
  REMINDERS_PER_INSTALLATION, SCHEDULE_TASK_WAKEUP_CAPABILITY, syncScheduleRunRows, writeScheduleRunRows,
} from "@molis-ai/molis-work-plugin-schedule";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import type { OverviewScheduledRunRow, PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import { RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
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
  db.exec(SCHEDULE_DATABASE.schema);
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
  const reminders = createScheduleReminders({ db, projectId, schedule, now: () => clock.now, describe: () => ({ title: "笔记", link: "/n" }) });
  const management = createScheduleReminderManagement({ db, projectId, schedule, now: () => clock.now,
    currentInstallation: () => ({ installation_id: identity.installationId, title: "笔记", publisher: "me" }) });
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
  const missedRows = () => db.prepare("SELECT run_id, kind, title, due_at, decision FROM schedule_missed_runs ORDER BY due_at").all() as Array<{ run_id: string; kind: string; title: string; due_at: string; decision: string }>;
  return { db, clock, schedule, reminders, management, ports, listed, delivered, rounds, decide, overview, missedRows,
    remind: (text: string, repeat: "none" | "daily" = "none", when = at) => reminders.add(identity, { at: when, text, repeat }).reminderId,
    task: (title: string) => {
      const created = createScheduleConversationTask(db, { title, instructions: "看一眼", hour: 9, minute: 0, notify_important: false }, () => new Date(clock.now));
      const job = registerConversationJob(schedule, created, new Date(clock.now));
      bindScheduleConversationJob(db, created.task_id, job.job_id, () => new Date(clock.now));
      return { taskId: created.task_id, jobId: job.job_id, dueAt: job.next_due_at };
    } };
}

test("RES-01 12-06 §5.3 a reminder that comes up within the grace is delivered as usual; past it, it is skipped immediately with no catch-up", async t => {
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
  assert.deepEqual(h.missedRows().map(row => [row.kind, row.title, row.due_at, row.decision]), [["reminder", "睡着时到点", later, "skip"]]);
  assert.ok(getScheduleReminder(h.db, missed)?.skippedAt, "a missed one-time reminder stays on the list marked skipped immediately");
  assert.deepEqual([h.listed(missed)?.enabled, h.listed(missed)?.reminder?.skipped], [false, true]);
  assert.deepEqual(h.overview().missed, [], "missed runs are never queued for catch-up");
  assert.equal(h.overview().expired, 0);
  const job = h.schedule.get(getScheduleReminder(h.db, missed)!.jobId)!;
  assert.equal(job.enabled, false, "the one-time job is done like any answered wakeup");
  assert.equal(job.last_wakeup?.detail, "missed");
  assert.ok(late);
});

test("RES-01 a missed daily reminder and a missed task go on to their next time as usual, each missed occurrence one skipped row", async t => {
  const h = harness(t), daily = h.remind("每天", "daily"), task = h.task("每日回顾");
  h.clock.now = Date.parse(task.dueAt) + 2 * 3_600_000;
  const reminderDue = getScheduleReminder(h.db, daily)!.at;
  h.clock.now = Math.max(h.clock.now, Date.parse(reminderDue) + 2 * 3_600_000);
  await h.schedule.tick();
  assert.deepEqual(h.delivered, []);
  assert.deepEqual(h.rounds, [], "a missed task does not run a round");
  assert.deepEqual(h.missedRows().map(row => [row.kind, row.decision]).sort(), [["reminder", "skip"], ["task", "skip"]]);
  const reminderJob = h.schedule.get(getScheduleReminder(h.db, daily)!.jobId)!;
  assert.equal(reminderJob.enabled, true);
  assert.equal(reminderJob.next_due_at, new Date(Date.parse(reminderDue) + DAY).toISOString(), "the next time keeps its time of day");
  await h.schedule.tick();
  assert.equal(h.missedRows().length, 2, "the same occurrence is never written twice");
});

test("12-06 §5.3 missed runs are never caught up: decideMissedRun returns gone and nothing runs late", async t => {
  const h = harness(t), once = h.remind("一次"), daily = h.remind("每天", "daily");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  const rows = Object.fromEntries(h.missedRows().map(row => [row.title, row.run_id]));
  assert.equal(Object.keys(rows).length, 2);
  assert.deepEqual(h.overview().missed, []);
  assert.deepEqual(h.decide(rows["一次"]!, "run_now"), { state: "gone" });
  assert.deepEqual(h.decide(rows["每天"]!, "run_now"), { state: "gone" });
  assert.deepEqual(h.decide(rows["一次"]!, "skip"), { state: "gone" });
  await h.schedule.tick();
  assert.deepEqual(h.delivered, [], "missed runs never execute retroactively");
  assert.ok(getScheduleReminder(h.db, once)?.skippedAt, "the missed one-time reminder stays marked skipped");
  assert.equal(h.schedule.get(getScheduleReminder(h.db, daily)!.jobId)!.next_due_at, new Date(Date.parse(at) + DAY).toISOString(), "the daily one keeps its next time");
});

test("RES-02 the overview lists the jobs that are on and come in the window, with what each needs", async t => {
  const h = harness(t);
  h.remind("下午提醒");
  const task = h.task("每日回顾");
  const view = h.overview();
  assert.equal(view.source.surface, SCHEDULE_PLUGIN_ID);
  const titles = view.upcoming.map(run => [run.title, run.needs]);
  assert.deepEqual(titles.find(([title]) => title === "每日回顾"), ["每日回顾", ["model"]], "a task needs the model");
  assert.deepEqual(titles.find(([title]) => title === "下午提醒"), ["下午提醒", []]);
  assert.ok(view.upcoming.every(run => run.project_id === projectId));
  assert.ok(view.upcoming.some(run => run.open?.id === task.taskId));
  assert.deepEqual(h.overview(0).upcoming, [], "nothing outside the window");
});

test("a skipped reminder stays on the list and can be set for a new time; later rounds leave it alone", async t => {
  const h = harness(t), once = h.remind("错过的");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  const skippedAt = getScheduleReminder(h.db, once)?.skippedAt;
  assert.ok(skippedAt, "marked skipped immediately on miss");
  h.clock.now += DAY;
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

test("重新定时 refuses a time with no timezone, one more than a year out and a job that is no reminder; none of them changes anything", async t => {
  const h = harness(t), once = h.remind("错过的"), task = h.task("每日回顾");
  await missNow(h);
  const jobId = getScheduleReminder(h.db, once)!.jobId, inAnHour = new Date(h.clock.now + 3_600_000).toISOString();
  const before = () => [getScheduleReminder(h.db, once), h.schedule.get(jobId), h.schedule.get(task.jobId)];
  const kept = before();
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: inAnHour.slice(0, 19) }), { code: "schedule.job_invalid", text_key: "schedule.error.time-zone", text_args: { example: "YYYY-MM-DDTHH:mm:ss±HH:mm" } }, "a time with no timezone");
  assert.throws(() => h.management.reschedule({ job_id: jobId, at: new Date(h.clock.now + 367 * DAY).toISOString() }), { code: "schedule.job_invalid", text_key: "schedule.error.reschedule-far" },
    "more than a year out");
  assert.throws(() => h.management.reschedule({ job_id: task.jobId, at: inAnHour }), { code: "schedule.job_not_found" }, "a task's alarm is no reminder");
  assert.deepEqual(before(), kept, "nothing was changed by any of them");
});

/** Advances past grace and ticks once so pending due reminders are immediately skipped. */
async function missNow(h: ReturnType<typeof harness>, base = Date.parse(at)): Promise<void> {
  h.clock.now = base + 3 * 3_600_000;
  await h.schedule.tick();
}

test("skipped reminders count toward an installation's limit; at the limit the oldest skipped one makes room, never one set to ring", async t => {
  const h = harness(t);
  const older = h.remind("先跳过的");
  await missNow(h);
  const secondAt = new Date(h.clock.now + MINUTE).toISOString();
  const newer = h.remind("后跳过的", "none", secondAt);
  await missNow(h, Date.parse(secondAt));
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

test("reminders missed together make room by the time each was due, then by id", async t => {
  const h = harness(t), half = new Date(Date.parse(at) + 30 * MINUTE).toISOString();
  // Made first, so the order they were added, their ids and their due times all disagree: only the ordering under test passes.
  const dueLater = h.remind("晚半小时到点", "none", half), twins = Array.from({ length: 5 }, () => h.remind("同时到点")).sort(), all = [...twins, dueLater];
  h.clock.now = Date.parse(half) + 3 * 3_600_000;
  await h.schedule.tick();
  const skipped = all.map(id => getScheduleReminder(h.db, id)?.skippedAt);
  assert.ok(skipped[0] && skipped.every(value => value === skipped[0]), "the missed tick skips all six at the same moment");
  const later = new Date(h.clock.now + DAY).toISOString();
  Array.from({ length: REMINDERS_PER_INSTALLATION - all.length }, (_, index) => h.remind(`还会响的 ${index}`, "none", later));

  const left = () => all.filter(id => getScheduleReminder(h.db, id));
  for (const index of all.keys()) {
    h.remind(`满了以后的第 ${index + 1} 条`, "none", later);
    assert.deepEqual(left(), all.slice(index + 1), "those due at the same time go first, smallest id first; the one due later goes last");
  }
});

test("Decision 70: same plugin UUID across reinstalls shares the plugin reminder limit and evicts oldest skipped first", async t => {
  const h = harness(t), older = h.remind("旧安装的提醒");
  await missNow(h);
  const later = new Date(h.clock.now + DAY).toISOString();
  const reinstalled = createScheduleReminders({ db: h.db, projectId, schedule: h.schedule, now: () => h.clock.now,
    describe: () => ({ title: "笔记", link: "/n" }) });
  const reinstalledId = { ...identity, installationId: "installed-after-reinstall" };
  const ringing = Array.from({ length: REMINDERS_PER_INSTALLATION - 1 }, (_, index) => reinstalled.add(reinstalledId, { at: later, text: `还会响的 ${index}` }).reminderId);
  reinstalled.add(reinstalledId, { at: later, text: "新安装满后挤掉最早跳过的" });
  assert.equal(getScheduleReminder(h.db, older), null, "oldest skipped reminder for the same plugin UUID made room");
  assert.deepEqual(ringing.filter(id => !getScheduleReminder(h.db, id)), [], "no reminder still set to ring was removed");
});

test("a skipped reminder is not turned back on: set_enabled refuses and points to 重新定时, changing nothing; the person can delete it", async t => {
  const h = harness(t), once = h.remind("错过的"), ringing = h.remind("还会响的", "none", new Date(Date.parse(at) + 300 * DAY).toISOString());
  await missNow(h);
  const jobId = getScheduleReminder(h.db, once)!.jobId, skippedAt = getScheduleReminder(h.db, once)!.skippedAt;

  const before = [getScheduleReminder(h.db, once), h.schedule.get(jobId)];
  assert.throws(() => h.ports.setEnabled(jobId, true), { code: "schedule.job_invalid", text_key: "schedule.error.reminder-skipped" }, "turning it back on is refused: its time is over");
  assert.deepEqual([getScheduleReminder(h.db, once), h.schedule.get(jobId)], before, "the refusal changes nothing: still off and skipped");
  assert.ok(skippedAt);

  assert.throws(() => h.ports.deleteReminder!({ job_id: getScheduleReminder(h.db, ringing)!.jobId }), { code: "schedule.job_invalid" }, "one still set to ring is not deleted here");
  assert.deepEqual(h.ports.deleteReminder!({ job_id: jobId }), { deleted: true });
  assert.equal(getScheduleReminder(h.db, once), null, "the skipped reminder is deleted");
  assert.equal(h.schedule.get(jobId), null, "with its alarm");
  assert.throws(() => h.ports.deleteReminder!({ job_id: jobId }), { code: "schedule.job_not_found" }, "a second delete finds it gone");
});

test("a daily task whose run passed while the computer was off still shows its next run in the overview rows", async t => {
  const h = harness(t), task = h.task("每日回顾");
  // Off for a month: the occurrence it registered is long past and nothing has run or registered the next one yet.
  h.clock.now = Date.parse(task.dueAt) + 30 * DAY;
  const written: OverviewScheduledRunRow[] = [];
  const rows: PluginOverviewRows = { upsert: (kind, row) => { if (kind === "scheduled_run") written.push(row as OverviewScheduledRunRow); }, remove: () => {}, removePrefix: () => {} };
  writeScheduleRunRows(rows, h.db, h.schedule.list(), h.clock.now);
  const upcoming = written.filter(row => row.missed_at === undefined);
  assert.deepEqual(upcoming.map(row => row.title), ["每日回顾"], "the daily task keeps its next run");
  assert.ok(Date.parse(upcoming[0]!.due_at) > h.clock.now && Date.parse(upcoming[0]!.due_at) - h.clock.now <= DAY, "the next 09:00 after now");
  assert.equal(written.filter(row => row.missed_at !== undefined).length, 0, "no pending missed runs written to overview");
});

test("P1-20 schedule_missed_runs requires non-null decision and decided_at (no legacy undecided rows)", async t => {
  const h = harness(t);
  assert.throws(
    () => h.db.prepare("INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at) VALUES (?, 'operation', ?, ?, ?, ?)")
      .run(`operation:legacy:${at}`, "legacy", "legacy", at, at),
    /NOT NULL constraint failed/i,
  );
  assert.deepEqual([h.overview().missed, h.overview().expired], [[], 0]);
});

test("12-06 §5.3 noteMissedWakeup prunes skipped missed-run rows older than a month", async t => {
  const h = harness(t);
  h.remind("新的一次");
  const row = (id: string, dueAt: string, decidedAt: string) => h.db.prepare(
    "INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at, decision, decided_at) VALUES (?, 'reminder', ?, ?, ?, ?, 'skip', ?)").run(id, id, id, dueAt, decidedAt, decidedAt);
  row("recent", "2026-10-25T09:00:00.000Z", "2026-10-26T10:00:00.000Z");
  row("old", "2026-09-01T09:00:00.000Z", "2026-09-01T10:00:00.000Z");
  h.clock.now = Date.parse(at) + 3 * 3_600_000;
  await h.schedule.tick();
  assert.deepEqual(h.missedRows().map(entry => entry.run_id).filter(id => ["recent", "old"].includes(id)), ["recent"],
    "rows older than a month are pruned while recent ones stay");
});

test("12-06 §5.3 a missed one-off conversation task is skipped and disabled immediately without a 7-day catch-up window", async t => {
  const h = harness(t);
  const created = createScheduleConversationTask(
    h.db,
    { title: "一次性不补跑", instructions: "只跑一次", repeat: "none", run_at: at, hour: 9, minute: 0, notify_important: false },
    () => new Date(h.clock.now),
  );
  const job = registerConversationJob(h.schedule, created, new Date(h.clock.now));
  bindScheduleConversationJob(h.db, created.task_id, job.job_id, () => new Date(h.clock.now));

  h.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  await h.schedule.tick();
  assert.equal(h.rounds.length, 0, "past grace a missed one-off task does not run");
  assert.equal(getScheduleConversationTask(h.db, created.task_id)?.enabled, false, "disabled immediately on miss");
  assert.deepEqual(h.overview().missed, []);
  const missed = Object.fromEntries(h.missedRows().map(entry => [entry.title, entry.run_id]));
  assert.deepEqual(h.decide(missed["一次性不补跑"]!, "run_now"), { state: "gone" }, "run_now never catches up a missed task");
  await h.schedule.tick();
  assert.equal(h.rounds.length, 0);
  const moved = h.db.transaction(() => rescheduleEnabledConversationTasks(h.db, h.schedule, () => new Date(h.clock.now))).immediate();
  assert.equal(moved, false, "reconcile changes nothing for an already disabled missed one-off task");
});

test("syncScheduleRunRows writes zero rows on idle reconcile and updates only changed or removed runs", async t => {
  const h = harness(t);
  const task = h.task("晨间简报");
  let writeCount = 0;
  const tx = {
    get: (sql: string, params: readonly unknown[] = []) => h.db.prepare(sql).get(...params as never[]) ?? null,
    all: (sql: string, params: readonly unknown[] = []) => h.db.prepare(sql).all(...params as never[]) as Record<string, unknown>[],
    run: (sql: string, params: readonly unknown[] = []) => {
      const result = h.db.prepare(sql).run(...params as never[]) as { changes: number | bigint };
      if (Number(result.changes) > 0) writeCount += 1;
      return result;
    },
  };
  const rows = overviewRows(tx as never);

  syncScheduleRunRows(tx as never, rows, h.db, h.schedule.list(), h.clock.now);
  assert.equal(writeCount, 1, "initial sync inserts the scheduled run overview row");

  // Idle reconcile 10 seconds later: desired rows are identical (only updated_at would differ), so zero SQL writes occur.
  writeCount = 0;
  h.clock.now += 10_000;
  syncScheduleRunRows(tx as never, rows, h.db, h.schedule.list(), h.clock.now);
  assert.equal(writeCount, 0, "idle reconcile performs zero overview writes and triggers no attentionChanged/SSE bump");

  // Disabling the job removes the stale overview row, and the next idle pass again performs zero writes.
  h.schedule.setEnabled(task.jobId, false);
  syncScheduleRunRows(tx as never, rows, h.db, h.schedule.list(), h.clock.now);
  assert.equal(writeCount, 1, "disabling the job removes its overview row");
  writeCount = 0;
  h.clock.now += 10_000;
  syncScheduleRunRows(tx as never, rows, h.db, h.schedule.list(), h.clock.now);
  assert.equal(writeCount, 0, "subsequent idle pass after removal performs zero writes");
});

function operationHarness(t: TestContext) {
  const db = openTestSqlite(":memory:"), clock = { now: Date.parse(at) };
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(SCHEDULE_DATABASE.schema);
  const write = async (operation: () => void) => { db.transaction(operation).immediate(); };
  let calls = 0, pluginRunning = true;
  let nextOutcome: { state: "succeeded" | "failed" | "unknown"; value: unknown } = { state: "unknown", value: "response lost" };
  const wake = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  wake.action(SCHEDULE_OPERATION_WAKEUP, async (input, control) => {
    const missed = await noteMissedWakeup(db, input, clock.now, write);
    if (missed) return missed;
    await write(() => prepareScheduledOperation(db, input));
    return runScheduledOperation(db, input, control, {
      write,
      now: () => new Date(clock.now),
      currentInstallation: () => pluginRunning,
      executor: () => ({
        signal: control.signal,
        beforeEffect() {},
        async invoke() { calls += 1; return nextOutcome; },
      }),
      deliver() {},
    });
  });
  const base = wake.scheduler(db, { now: () => new Date(clock.now) });
  t.after(async () => { await base.close(); db.close(); });
  const schedule = {
    ...base,
    async tick() {
      const result = await base.tick();
      db.transaction(() => reconcileScheduledOperations(db, base)).immediate();
      return result;
    },
  };
  const manage = createScheduledOperationManagement({
    db,
    schedule: base,
    now: () => new Date(clock.now),
    currentInstallation: () => ({ installationId: identity.installationId, title: "笔记", publisher: "me", operations: [{ id: "summarize", description: "汇总" }] }),
  });
  const addOperation = (id: string, repeat: "none" | "daily", dueAt = at) => {
    const job = base.register({
      plugin_id: SCHEDULE_PLUGIN_ID,
      capability_id: SCHEDULE_OPERATION_WAKEUP,
      object_ref: `${projectId}|${id}`,
      title: "笔记：汇总",
      due_at: dueAt,
      recurrence: repeat === "none" ? { kind: "once" } : { kind: "interval", interval_ms: DAY },
    });
    saveScheduledOperation(db, {
      id, projectId, pluginId: identity.pluginId, installationId: identity.installationId,
      pluginTitle: "笔记", operationId: "summarize", operationTitle: "汇总", input: {}, inbox: false, link: "/n",
      jobId: job.job_id, jobOwner: job.plugin_id, repeat, at: dueAt, state: "enabled", detail: null,
    });
    return { id, jobId: job.job_id };
  };
  const settle = () => db.transaction(() => {
    const changed = settleMissedScheduleJobs(db, base, clock.now);
    reconcileScheduledOperations(db, base);
    return changed;
  }).immediate();
  const missedRows = () => db.prepare("SELECT run_id, kind, ref, due_at, decision FROM schedule_missed_runs ORDER BY due_at").all() as Array<{ run_id: string; kind: string; ref: string; due_at: string; decision: string }>;
  return {
    db, clock, base, schedule, manage, addOperation, settle, missedRows,
    calls: () => calls,
    setOutcome: (outcome: typeof nextOutcome) => { nextOutcome = outcome; },
    setPluginRunning: (running: boolean) => { pluginRunning = running; },
  };
}

test("P1-70 explicit retry_chosen runs past the 10-minute missed grace for one-time and repeating operations", async t => {
  const h = operationHarness(t);
  const once = h.addOperation("op-once", "none");
  h.setOutcome({ state: "unknown", value: "response lost" });
  await h.schedule.tick();
  assert.equal(h.calls(), 1);
  assert.equal(getScheduledOperation(h.db, once.id)?.state, "needs_review");

  h.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  h.manage.recover({ operation_id: once.id, decision: "retry" });
  assert.equal(h.settle(), false, "settleMissedScheduleJobs exempts retry_chosen past grace");
  assert.equal(getScheduledOperation(h.db, once.id)?.state, "enabled");
  assert.equal(listScheduledOperationOccurrences(h.db, once.id)[0]?.state, "pending");
  assert.equal(listScheduledOperationOccurrences(h.db, once.id)[0]?.detail?.code, "retry_chosen");
  assert.equal(h.base.get(once.jobId)?.enabled, true);
  assert.equal(h.missedRows().length, 0);

  h.setOutcome({ state: "succeeded", value: "retried ok" });
  await h.schedule.tick();
  assert.equal(h.calls(), 2, "noteMissedWakeup lets retry_chosen execute past grace");
  assert.equal(getScheduledOperation(h.db, once.id)?.state, "completed");
  assert.equal(listScheduledOperationOccurrences(h.db, once.id)[0]?.state, "succeeded");
  assert.equal(h.missedRows().length, 0);

  const dailyDue = new Date(Date.parse(at) + 2 * DAY).toISOString();
  const daily = h.addOperation("op-daily", "daily", dailyDue);
  h.clock.now = Date.parse(dailyDue);
  h.setOutcome({ state: "unknown", value: "timeout" });
  await h.schedule.tick();
  assert.equal(getScheduledOperation(h.db, daily.id)?.state, "needs_review");

  h.clock.now = Date.parse(dailyDue) + RUN_MISSED_GRACE_MS + 5 * MINUTE;
  h.manage.recover({ operation_id: daily.id, decision: "retry" });
  h.setPluginRunning(false);
  await h.schedule.tick();
  assert.equal(h.calls(), 3, "retry_chosen waits when target plugin is unavailable");
  assert.equal(h.settle(), false, "settleMissedScheduleJobs keeps unavailable retry_chosen pending");
  assert.equal(h.base.get(daily.jobId)?.enabled, true);
  assert.equal(h.base.get(daily.jobId)?.next_due_at, dailyDue);
  assert.equal(listScheduledOperationOccurrences(h.db, daily.id)[0]?.state, "pending");

  h.setPluginRunning(true);
  h.setOutcome({ state: "succeeded", value: "daily retry ok" });
  await h.schedule.tick();
  assert.equal(h.calls(), 4, "retry_chosen runs once the target plugin returns");
  const expectedNext = new Date(Date.parse(dailyDue) + DAY).toISOString();
  assert.equal(listScheduledOperationOccurrences(h.db, daily.id)[0]?.state, "succeeded");
  assert.equal(h.base.get(daily.jobId)?.next_due_at, expectedNext, "reconcile does not roll next_due_at back after retry");
  assert.equal(h.settle(), false);
  assert.equal(h.missedRows().length, 0);
});

test("P1-70 non-retry expired pending operations settle to missed_skipped and do not ping-pong next_due_at", async t => {
  const w = operationHarness(t);
  const dailyWake = w.addOperation("op-wake-pending", "daily");
  w.setPluginRunning(false);
  await w.schedule.tick();
  assert.equal(listScheduledOperationOccurrences(w.db, dailyWake.id)[0]?.state, "pending");
  assert.equal(w.calls(), 0);

  w.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  await w.schedule.tick();
  const nextDaily = new Date(Date.parse(at) + DAY).toISOString();
  const settledWake = listScheduledOperationOccurrences(w.db, dailyWake.id)[0]!;
  assert.deepEqual([settledWake.state, settledWake.detail?.code], ["skipped", "missed_skipped"]);
  assert.ok(settledWake.finishedAt);
  assert.equal(w.base.get(dailyWake.jobId)?.next_due_at, nextDaily, "noteMissedWakeup settles pending so reconcile keeps next_due_at in the future");
  assert.equal(w.missedRows().length, 1);
  assert.equal(w.calls(), 0);
  await w.schedule.tick();
  assert.equal(w.base.get(dailyWake.jobId)?.next_due_at, nextDaily);
  assert.equal(w.missedRows().length, 1);

  const s = operationHarness(t);
  const dailySettle = s.addOperation("op-settle-pending", "daily");
  s.setPluginRunning(false);
  await s.schedule.tick();
  assert.equal(listScheduledOperationOccurrences(s.db, dailySettle.id)[0]?.state, "pending");
  s.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  assert.equal(s.settle(), true);
  const settledDaily = listScheduledOperationOccurrences(s.db, dailySettle.id)[0]!;
  assert.deepEqual([settledDaily.state, settledDaily.detail?.code], ["skipped", "missed_skipped"]);
  assert.ok(settledDaily.finishedAt);
  assert.equal(s.base.get(dailySettle.jobId)?.next_due_at, nextDaily);
  assert.equal(s.settle(), false, "subsequent reconcile pass performs no repeated settlement loop");

  const o = operationHarness(t);
  const onceSettle = o.addOperation("op-once-pending", "none");
  o.setPluginRunning(false);
  await o.schedule.tick();
  assert.equal(listScheduledOperationOccurrences(o.db, onceSettle.id)[0]?.state, "pending");
  o.clock.now = Date.parse(at) + RUN_MISSED_GRACE_MS + MINUTE;
  assert.equal(o.settle(), true);
  assert.deepEqual(listScheduledOperationOccurrences(o.db, onceSettle.id)[0]?.detail, { code: "missed_skipped" });
  assert.equal(listScheduledOperationOccurrences(o.db, onceSettle.id)[0]?.state, "skipped");
  assert.equal(getScheduledOperation(o.db, onceSettle.id)?.state, "completed");
  assert.deepEqual(getScheduledOperation(o.db, onceSettle.id)?.detail, { code: "missed_skipped" });
  assert.equal(o.base.get(onceSettle.jobId)?.enabled, false);
});
