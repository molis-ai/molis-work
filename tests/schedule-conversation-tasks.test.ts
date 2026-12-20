import { SchedulePluginRouteTable } from "./schedule-direct-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";

import {
  SCHEDULE_ACTIONS,
  SCHEDULE_PLUGIN_ID,
  SCHEDULE_DATABASE,
  SCHEDULE_TASK_WAKEUP_CAPABILITY,
  bindScheduleConversationJob,
  createScheduleActionHandlers,
  createScheduleConversationTask,
  createScheduleActionPorts,
  createScheduleRouteHandlers,
  getScheduleConversationTask,
  handleScheduleTaskWakeup,
  nextDailyLocalDue,
  ownedScheduleJobs,
  scheduledTaskRunner,
  pauseOrResumeConversationTask,
  registerConversationJob,
  rescheduleEnabledConversationTasks,
  scheduleActions,
  scheduleManifest,
} from "@molis-ai/molis-work-plugin-schedule";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { wakeupInstallation } from "./fixtures/scheduler-owner.js";
import { createContext, runInContext } from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextScriptForPacks, chinesePagePacks } from "./fixtures/page-text-packs.js";
import { mountScheduleClient } from "./fixtures/schedule-host.js";

/** A bare library with the Scheduler's tables and Schedule's declared ones, as the platform makes them when a project opens with Schedule. */
function scheduleDatabase() {
  const db = openTestSqlite(":memory:");
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(SCHEDULE_DATABASE.schema);
  return db;
}

for (const failure of [false, true]) test(`paused conversation ignores the late runner ${failure ? "error" : "result"} without writing failure`, async () => {
  const db = scheduleDatabase(), clock = { now: new Date(2026, 8, 20, 8, 50) };
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() { entered.resolve(); await gate.promise; if (failure) throw new Error("late failure"); return { text: "late result", important: true }; },
  }, () => clock.now, control));
  const task = ports.createTask({ title: "slow", instructions: "wait", hour: 9, minute: 0, notify_important: true });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    ports.setTaskEnabled(task.task_id, false);
    gate.resolve(); await running;
    const persisted = getScheduleConversationTask(db, task.task_id)!;
    assert.equal(persisted.enabled, false);
    assert.deepEqual(persisted.turns.map(turn => [turn.kind, turn.text]), [["user", "wait"]]);
    assert.equal(persisted.last_error, null);
  } finally { gate.resolve(); await running; db.close(); }
});

test("LOGIC-04 a failed round still leaves its system turn when the task text changed while it ran", async () => {
  const db = scheduleDatabase(), clock = { now: new Date(2026, 8, 20, 8, 50) };
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() { entered.resolve(); await gate.promise; throw new Error("模型没接上"); },
  }, () => clock.now, control));
  const task = ports.createTask({ title: "slow", instructions: "wait", hour: 9, minute: 0, notify_important: false });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    ports.updateTask(task.task_id, { title: "改过的标题", instructions: "wait", hour: 9, minute: 0, notify_important: false });
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(db, task.task_id)!;
    assert.deepEqual([stored.turns.at(-1)?.kind, stored.turns.at(-1)?.text], ["system", "模型没接上"], "the stored turn holds only why; the page words the rest");
    assert.equal(stored.enabled, true);
  } finally { gate.resolve(); await running; db.close(); }
});

// 113-6 ③ C3: an edit made while the round ran is not a pause; the paid answer is kept, and the edit applies from the next round.
test("C3 an answer is saved when the task's title and instructions were edited while its round ran", async () => {
  const db = scheduleDatabase(), clock = { now: new Date(2026, 8, 20, 8, 50) };
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  let abortedDuringRun = false;
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() {
      entered.resolve();
      await gate.promise;
      abortedDuringRun = control?.signal.aborted === true;
      return { text: "这一轮的回答", important: false };
    },
  }, () => clock.now, control));
  const task = ports.createTask({ title: "slow", instructions: "wait", hour: 9, minute: 0, notify_important: false });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    ports.updateTask(task.task_id, { title: "改过的标题", instructions: "改过的要求", hour: 18, minute: 30, notify_important: true });
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(db, task.task_id)!;
    assert.equal(abortedDuringRun, false, "editing a running task through ports.updateTask must not abort the in-flight turn");
    assert.deepEqual([stored.turns.at(-1)?.kind, stored.turns.at(-1)?.text], ["assistant", "这一轮的回答"]);
    assert.equal(stored.title, "改过的标题", "the edit stands");
    assert.equal(stored.instructions, "改过的要求");
    assert.equal(stored.notify_important, true);
    assert.equal(stored.enabled, true);
    assert.equal(schedule.get(task.job_id!)?.next_due_at, nextDailyLocalDue(18, 30, clock.now).toISOString(), "edited next run time is preserved");
  } finally { gate.resolve(); await running; db.close(); }
});

test("P1-71 editing a running one-off task to a future time keeps the paid answer and new time; pause/delete still abort", async () => {
  const db = scheduleDatabase(), clock = { now: new Date(2026, 8, 20, 8, 50) };
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  let capturedSignal: AbortSignal | undefined;
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() {
      capturedSignal = control?.signal;
      entered.resolve();
      await gate.promise;
      return { text: "单次付费回答", important: false };
    },
  }, () => clock.now, control));
  const initialAt = new Date(2026, 8, 20, 9, 0).toISOString();
  const futureAt = new Date(2026, 8, 21, 10, 0).toISOString();
  const task = ports.createTask({ title: "once", instructions: "wait", hour: 9, minute: 0, repeat: "none", run_at: initialAt, notify_important: false });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    ports.updateTask(task.task_id, { title: "once-edited", instructions: "next-round", hour: 10, minute: 0, repeat: "none", run_at: futureAt, notify_important: false });
    assert.equal(capturedSignal?.aborted, false, "rescheduling a running one-off task must not abort its in-flight turn");
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(db, task.task_id)!;
    assert.deepEqual([stored.turns.at(-1)?.kind, stored.turns.at(-1)?.text], ["assistant", "单次付费回答"]);
    assert.equal(stored.enabled, true, "rescheduled one-off task stays enabled for its new future time");
    assert.equal(schedule.get(task.job_id!)?.next_due_at, futureAt);

    // Pause still aborts an in-flight turn.
    const pauseGate = Promise.withResolvers<void>(), pauseEntered = Promise.withResolvers<void>();
    let pauseSignal: AbortSignal | undefined;
    installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
      async run() { pauseSignal = control?.signal; pauseEntered.resolve(); await pauseGate.promise; return { text: "dropped", important: false }; },
    }, () => clock.now, control));
    clock.now = new Date(Date.parse(futureAt) + 60_000);
    const pauseRun = schedule.tick();
    try {
      await pauseEntered.promise;
      ports.setTaskEnabled(task.task_id, false);
      assert.equal(pauseSignal?.aborted, true, "pausing a running task must still abort its signal");
    } finally { pauseGate.resolve(); await pauseRun; }
    assert.equal(getScheduleConversationTask(db, task.task_id)?.turns.at(-1)?.text, "单次付费回答");

    // Delete still aborts an in-flight turn.
    const deleteGate = Promise.withResolvers<void>(), deleteEntered = Promise.withResolvers<void>();
    let deleteSignal: AbortSignal | undefined;
    installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
      async run() { deleteSignal = control?.signal; deleteEntered.resolve(); await deleteGate.promise; return { text: "dropped", important: false }; },
    }, () => clock.now, control));
    const nextFuture = new Date(2026, 8, 22, 10, 0).toISOString();
    ports.updateTask(task.task_id, { title: "once-del", instructions: "wait", hour: 10, minute: 0, repeat: "none", run_at: nextFuture, notify_important: false });
    clock.now = new Date(Date.parse(nextFuture) + 60_000);
    const deleteRun = schedule.tick();
    try {
      await deleteEntered.promise;
      ports.deleteTask(task.task_id);
      assert.equal(deleteSignal?.aborted, true, "deleting a running task must still abort its signal");
    } finally { deleteGate.resolve(); await deleteRun; }
    assert.equal(getScheduleConversationTask(db, task.task_id), null);
  } finally { gate.resolve(); await running; db.close(); }
});

test("LOGIC-04 a lost lease writes no failure sentence", async () => {
  const db = scheduleDatabase();
  const task = createScheduleConversationTask(db, { title: "租约", instructions: "看一眼", hour: 9, minute: 0, notify_important: false }, () => new Date("2026-09-20T01:00:00.000Z"));
  let checks = 0;
  await assert.rejects(() => handleScheduleTaskWakeup(db, task.task_id, {
    async run() { throw new Error("模型没接上"); },
  }, () => new Date("2026-09-20T01:05:00.000Z"), { signal: new AbortController().signal, beforeEffect() { checks += 1; if (checks > 1) throw new Error("lease lost"); } }), { message: "模型没接上" });
  const stored = getScheduleConversationTask(db, task.task_id)!;
  assert.deepEqual(stored.turns.map(turn => turn.kind), ["user"]);
  assert.equal(stored.last_error, null);
  db.close();
});

test("LOGIC-04 the lease that guards the failure sentence is asked inside its write, so it cannot be lost in between", async () => {
  const db = scheduleDatabase();
  const task = createScheduleConversationTask(db, { title: "租约", instructions: "看一眼", hour: 9, minute: 0, notify_important: false }, () => new Date("2026-09-20T01:00:00.000Z"));
  const asked: boolean[] = [];
  await assert.rejects(() => handleScheduleTaskWakeup(db, task.task_id, {
    async run() { throw new Error("模型没接上"); },
  }, () => new Date("2026-09-20T01:05:00.000Z"), { signal: new AbortController().signal, beforeEffect() { asked.push(db.inTransaction); } }), { message: "模型没接上" });
  assert.equal(asked.at(-1), true, "the last check before the sentence runs inside the transaction that writes it");
  const last = getScheduleConversationTask(db, task.task_id)!.turns.at(-1);
  assert.deepEqual([last?.kind, last?.text], ["system", "模型没接上"]);
  db.close();
});

test("a concurrent calendar tick does not replace the lease of a running one-shot conversation", async () => {
  const db = scheduleDatabase(), clock = { now: new Date(2026, 8, 20, 8, 50) };
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  let runs = 0;
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() { runs += 1; entered.resolve(); await gate.promise; return { text: "one result", important: false }; },
  }, () => clock.now, control));
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  const task = ports.createTask({ title: "slow", instructions: "wait", hour: 9, minute: 0, notify_important: false });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    assert.equal(schedule.isExecuting(task.job_id!), true);
    const other = installation.scheduler(db, { now: () => clock.now });
    await other.tick();
    await rescheduleEnabledConversationTasks(db, other, () => clock.now);
    assert.equal(other.isExecuting(task.job_id!), true);
    assert.equal(runs, 1);
    clock.now = new Date(clock.now.getTime() + 1000);
    ports.openTask(task.task_id);
    gate.resolve(); await running;
    assert.equal(getScheduleConversationTask(db, task.task_id)?.turns.at(-1)?.text, "one result");
    await rescheduleEnabledConversationTasks(db, other, () => clock.now);
    assert.equal(other.get(task.job_id!)?.enabled, true);
    assert.ok(other.get(task.job_id!)!.next_due_at > clock.now.toISOString());
  } finally { gate.resolve(); await running; db.close(); }
});

test("本地日历日：过了当天时刻就排到明天", () => {
  const from = new Date(2026, 8, 20, 10, 0, 0);
  const next = nextDailyLocalDue(9, 0, from);
  assert.equal(next.getFullYear(), 2026);
  assert.equal(next.getMonth(), 8);
  assert.equal(next.getDate(), 21);
  assert.equal(next.getHours(), 9);
  assert.equal(next.getMinutes(), 0);
  const sameMorning = nextDailyLocalDue(9, 0, new Date(2026, 8, 20, 8, 59, 0));
  assert.equal(sameMorning.getDate(), 20);
  const exact = nextDailyLocalDue(9, 0, new Date(2026, 8, 20, 9, 0, 0));
  assert.equal(exact.getDate(), 21);
});

test("the scheduled runner uses the submitted importance and treats old markers as ordinary text", async () => {
  const input = { task_id: "task", title: "汇总", instructions: "列出变化", history: [] };
  const prose = "IMPORTANT: yes\n这行来自任务正文";
  let report: { important: boolean; why?: string } | undefined;
  const runner = scheduledTaskRunner({ async run(request) {
    assert.equal(request.report_action, "schedule.round.report");
    return { phase: "completed", text: prose, report, session: { runtime_id: "r", session_id: "s" }, run: { session_id: "s", run_id: "one" } };
  } });
  assert.deepEqual(await runner.run(input), { text: prose, important: false });
  report = { important: true, why: "发现变化" };
  assert.deepEqual(await runner.run(input), { text: prose, ...report });
});

test("创建任务会留下说明回合，到点 runner 写入助手回复并标有更新", async () => {
  const db = scheduleDatabase();
  const created = createScheduleConversationTask(db, {
    title: "早上汇总",
    instructions: "把未读收成三条",
    hour: 9,
    minute: 0,
    notify_important: true,
  }, () => new Date("2026-09-20T01:00:00.000Z"));
  assert.equal(created.turns.length, 1);
  assert.equal(created.turns[0]?.kind, "user");
  assert.equal(created.turns[0]?.text, "把未读收成三条");
  let reportedTurn: string | undefined;
  await handleScheduleTaskWakeup(db, created.task_id, {
    async run(input) {
      assert.equal(input.title, "早上汇总");
      assert.match(input.history[0]?.text ?? "", /未读/);
      return { text: "收件箱有三封要看。", important: true };
    },
  }, () => new Date("2026-09-20T01:05:00.000Z"), undefined, undefined, async turn => {
    reportedTurn = getScheduleConversationTask(db, created.task_id)?.turns.find(t => t.turn_id === turn.turn_id)?.turn_id;
    throw new Error("observation unavailable");
  });
  const after = getScheduleConversationTask(db, created.task_id);
  assert.equal(after?.turns.length, 2);
  assert.equal(after?.turns[1]?.kind, "assistant");
  assert.equal(after?.turns[1]?.text, "收件箱有三封要看。");
  assert.ok(reportedTurn);
  assert.equal(after?.turns[1]?.turn_id, reportedTurn);
  assert.equal(after?.unread, true);
});

test("拨钟过点后只跑一轮，失败会留下系统说明，再排到明天", async () => {
  const db = scheduleDatabase();
  const clock = { now: new Date(2026, 8, 20, 8, 50, 0) };
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async (input) => {
    return handleScheduleTaskWakeup(db, input.object_ref, {
      async run() {
        throw new Error("还没有可用的 Agent Runtime");
      },
    }, () => clock.now);
  });
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const task = createScheduleConversationTask(db, {
    title: "失败也会再响",
    instructions: "看一眼 Inbox",
    hour: 9,
    minute: 0,
    notify_important: true,
  }, () => clock.now);
  const job = registerConversationJob(schedule, task, clock.now);
  bindScheduleConversationJob(db, task.task_id, job.job_id, () => clock.now);
  assert.equal(ownedScheduleJobs(schedule.list()).length, 0);
  clock.now = new Date(2026, 8, 20, 9, 10, 0);
  const result = await schedule.tick();
  assert.equal(result.invoked, 1);
  assert.equal(result.failed, 1);
  const stored = getScheduleConversationTask(db, task.task_id);
  assert.match(stored?.turns.at(-1)?.text ?? "", /还没有可用的 Agent Runtime/);
  assert.equal(schedule.get(job.job_id)?.enabled, false);
  await rescheduleEnabledConversationTasks(db, schedule, () => clock.now);
  const next = schedule.get(job.job_id);
  assert.equal(next?.enabled, true);
  const due = new Date(next?.next_due_at ?? "");
  assert.ok(due.getTime() > clock.now.getTime());
});

test("暂停后不再叫醒，恢复后重新挂下一拍", async () => {
  const db = scheduleDatabase();
  const clock = { now: new Date(2026, 8, 20, 8, 50, 0) };
  let runs = 0;
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async (input) => {
    runs += 1;
    return handleScheduleTaskWakeup(db, input.object_ref, {
      async run() {
        return { text: "无事", important: false };
      },
    }, () => clock.now);
  });
  const schedule = installation.scheduler(db, { now: () => clock.now });
  const task = createScheduleConversationTask(db, {
    title: "可暂停",
    instructions: "看一眼",
    hour: 9,
    minute: 0,
    notify_important: false,
  }, () => clock.now);
  const job = registerConversationJob(schedule, task, clock.now);
  bindScheduleConversationJob(db, task.task_id, job.job_id, () => clock.now);
  pauseOrResumeConversationTask(db, schedule, task.task_id, false, () => clock.now);
  clock.now = new Date(2026, 8, 20, 9, 10, 0);
  assert.deepEqual(await schedule.tick(), { invoked: 0, failed: 0, skipped: 0 });
  assert.equal(runs, 0);
  pauseOrResumeConversationTask(db, schedule, task.task_id, true, () => clock.now);
  assert.equal(schedule.list()[0]?.enabled, true);
});

test("HTTP 能创建对话任务并返回 tasks", async () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const schedule = installation.scheduler(db, {
    now: () => new Date("2026-09-20T00:50:00.000Z"),
  });
  const ports = createScheduleActionPorts({
    db,
    schedule,
    now: () => new Date("2026-09-20T00:50:00.000Z"),
  });
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({
    actions: directScheduleActions(ports),
  }));
  const created = await routes.handle({
    method: "POST",
    pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks",
    query: new URLSearchParams(),
    body: { title: "汇总", instructions: "收成三条", time: "09:00", notify_important: true },
  });
  assert.equal(created?.status, 201);
  const taskId = (created?.body as { task: { task_id: string } }).task.task_id;
  const listed = await routes.handle({
    method: "GET",
    pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/list",
    query: new URLSearchParams(),
    body: {},
  });
  assert.equal((listed?.body as { tasks: unknown[] }).tasks.length, 1);
  assert.equal((listed?.body as { jobs: unknown[] }).jobs.length, 0);
  assert.ok(taskId);
  const task = (created?.body as { task: { job_id: string } }).task;
  try {
    await routes.handle({
      method: "POST",
      pathname: `/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/jobs/${encodeURIComponent(task.job_id)}/enabled`,
      query: new URLSearchParams(),
      body: { enabled: false },
    });
    assert.fail("对话任务不应走闹钟开关");
  } catch (error) {
    const response = actionErrorResponse(error);
    assert.deepEqual([response.status, response.body.code], [400, "schedule.task_invalid"]);
    assert.equal(response.body.text_key, "schedule.error.conversation-task-switch");
  }
});

test("对话任务编辑会重新排期；删除后永久移除任务和对话记录、取消唤醒且不会再运行", async () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: directScheduleActions(ports) }));
  const call = (pathname: string, body: Record<string, unknown>) => routes.handle({ method: "POST", pathname, query: new URLSearchParams(), body });
  const created = await call("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks", { title: "旧任务", instructions: "读旧说明", time: "09:00" });
  const id = (created?.body as { task: { task_id: string } }).task.task_id;
  const updated = await call(`/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks/${id}/update`, { title: "新任务", instructions: "读新说明", time: "18:30", notify_important: false });
  const task = (updated?.body as { task: { title: string; instructions: string; clock_label: string; notify_important: boolean; job_id: string } }).task;
  assert.equal(task.title, "新任务");
  assert.equal(task.instructions, "读新说明");
  assert.equal(task.clock_label, "18:30");
  assert.equal(task.notify_important, false);
  assert.equal(schedule.get(task.job_id)?.title, "新任务");
  assert.equal(schedule.get(task.job_id)?.next_due_at, nextDailyLocalDue(18, 30, now()).toISOString());
  const deleted = await call(`/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks/${id}/delete`, {});
  assert.equal(deleted?.status, 200);
  assert.deepEqual(deleted?.body, { deleted: true });
  assert.equal(schedule.get(task.job_id), null);
  assert.equal(ports.listTasks().length, 0);
  assert.equal(getScheduleConversationTask(db, id), null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id = ?").get(id) as { n: number }).n, 0);
  await assert.rejects(call(`/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks/${id}/delete`, {}), { code: "schedule.task_not_found" });
  let runs = 0;
  assert.deepEqual(await handleScheduleTaskWakeup(db, id, { run: async () => { runs++; return { text: "不应运行", important: false }; } }, now), { detail: "task_stopped" });
  assert.equal(runs, 0);
  db.close();
});

test("12-06 §5.1 Schedule has irreversible delete only (zero archive/restore actions or routes) and deletes task, turns, and wakeup cleanly", async () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const projectId = "isolated-schedule-project";
  const handlers = createScheduleActionHandlers(projectId, ports);
  const harness = createIsolatedPluginHarness({
    defaultCaller: { actor_id: "person", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] },
    plugins: [{
      id: SCHEDULE_PLUGIN_ID,
      actions: SCHEDULE_ACTIONS.map(def => ({
        ...def,
        provider_id: SCHEDULE_PLUGIN_ID,
        provider: { kind: "plugin", plugin_id: SCHEDULE_PLUGIN_ID, provider_id: SCHEDULE_PLUGIN_ID, project_id: projectId },
        availability: { available: true },
      }) as unknown as ActionView),
      invoke: (reference, input, caller) => {
        const handler = handlers.find(item => item.capability_id === reference.capability_id);
        assert.ok(handler, `missing handler for ${reference.capability_id}`);
        return handler.handle({ ...caller, beforeEffect: async () => {} }, input);
      },
    }],
  });
  try {
    // Zero archive/restore actions or routes exist on the plugin.
    const actionIds = (scheduleManifest.actions ?? []).map(action => action.capability_id);
    assert.ok(!actionIds.includes("schedule.tasks.archive"), "schedule.tasks.archive is removed");
    assert.ok(!actionIds.includes("schedule.tasks.restore"), "schedule.tasks.restore is removed");
    assert.ok(actionIds.includes("schedule.tasks.delete"), "schedule.tasks.delete is declared");
    const routeIds = (scheduleManifest.routes ?? []).map(route => route.route_id);
    assert.ok(!routeIds.includes("schedule.task.archive"), "schedule.task.archive route is removed");
    assert.ok(!routeIds.includes("schedule.task.restore"), "schedule.task.restore route is removed");
    assert.ok(routeIds.includes("schedule.task.delete"), "schedule.task.delete route is declared");
    assert.equal(scheduleActions.deleteTask.operation, "command");
    assert.equal(scheduleActions.deleteTask.action.effect, "destructive");
    assert.deepEqual(scheduleActions.deleteTask.action.invalidates, ["self", "search", "overview"]);

    const created = await harness.boundActions.invoke(scheduleActions.createTask, { title: "每日检查", instructions: "看看今天的事", time: "09:00" });
    await handleScheduleTaskWakeup(db, created.task.task_id, { run: async () => ({ text: "一切正常", important: false }) }, now);
    assert.equal(getScheduleConversationTask(db, created.task.task_id)!.turns.length, 2);
    assert.ok(schedule.get(created.task.job_id!));

    const deleted = await harness.boundActions.invoke(scheduleActions.deleteTask, { task_id: created.task.task_id });
    assert.deepEqual(deleted, { deleted: true });
    assert.equal(schedule.get(created.task.job_id!), null, "bound wakeup job is cancelled");
    assert.equal(getScheduleConversationTask(db, created.task.task_id), null, "task row is permanently deleted");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id = ?").get(created.task.task_id) as { n: number }).n, 0, "all turns are permanently deleted");
    assert.deepEqual((await harness.boundActions.invoke(scheduleActions.list, {})).tasks, []);
    await assert.rejects(harness.boundActions.invoke(scheduleActions.deleteTask, { task_id: created.task.task_id }), { code: "schedule.task_not_found" });
    await assert.rejects(harness.boundActions.invoke(scheduleActions.subject, { subject_id: created.task.task_id }), { code: "schedule.task_not_found" });
  } finally {
    db.close();
  }
});

test("12-06 §5.1 C-08 Schedule browser delete requires danger host.confirm with concrete verb and never uses undo toast", async () => {
  type Listener = (event: unknown) => void | Promise<void>;
  const makeNode = (dataset: Record<string, string> = {}) => {
    const parts = new Map<string, ReturnType<typeof makeNode>>();
    const node = {
      hidden: false, open: false, value: "", textContent: "", checked: false, disabled: false, scrollTop: 0, tabIndex: 0, dataset,
      listeners: {} as Record<string, Listener[]>,
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener(type: string, fn: Listener) { (node.listeners[type] ??= []).push(fn); },
      removeEventListener() {}, setAttribute() {}, getAttribute: () => null, getAttributeNames: () => [] as string[],
      hasAttribute: () => false, removeAttribute() {}, toggleAttribute: () => false, matches: () => false, reset() {}, focus() {},
      showModal() { node.open = true; }, close() { node.open = false; }, closest: () => null as unknown, remove() {}, append() {}, replaceChildren() {},
      reportValidity: () => true,
      setCustomValidity() {},
      querySelector(selector: string) { let found = parts.get(selector); if (!found) { found = makeNode(); parts.set(selector, found); } return found; },
      querySelectorAll: () => [] as ReturnType<typeof makeNode>[],
    };
    return node;
  };
  const workbench = makeNode();
  const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document, storage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage") };
  Object.assign(globalThis, { document: {
    addEventListener() {}, createElement: () => ({ ...makeNode(), innerHTML: "", childNodes: [] }),
  } });
  Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: () => null, removeItem() {} }, configurable: true, writable: true });
  const requests: Array<{ url: string; method?: string }> = [];
  const confirms: unknown[] = [];
  const toasts: unknown[][] = [];
  let confirmAnswer = false;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method });
    return new Response(JSON.stringify({ deleted: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    mountScheduleClient(workbench, {
      confirm: async (options: unknown) => { confirms.push(structuredClone(options)); return confirmAnswer; },
      showToast: (...args: unknown[]) => { toasts.push(args); },
    });
    const button = makeNode({ scheduleTaskDelete: "sct_del_1" });
    const click = async () => {
      for (const listener of workbench.listeners.click ?? []) {
        await listener({ target: { closest: (selector: string) => selector === "[data-schedule-task-delete]" ? button : null } });
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    };

    // Cancelling confirmation performs zero HTTP requests.
    confirmAnswer = false;
    await click();
    assert.equal(confirms.length, 1);
    assert.deepEqual(confirms[0], {
      title: "删除这条定时任务？",
      body: "删除后会永久移除这条任务和它的全部对话记录，并取消还没到点的唤醒，无法恢复。",
      confirmLabel: "删除任务",
      cancelLabel: "取消",
      tone: "danger",
    });
    assert.deepEqual(requests, [], "cancelling danger confirmation sends no delete request");

    // Accepting confirmation calls POST /tasks/:id/delete and never shows an undo toast.
    confirmAnswer = true;
    await click();
    assert.equal(requests.length, 1);
    const deleted = requests[0] as { url: string; method?: string };
    assert.match(deleted.url, /\/tasks\/sct_del_1\/delete$/);
    assert.equal(deleted.method, "POST");
    assert.ok(!toasts.some(call => typeof call[1] === "object" && call[1] !== null && "undo" in call[1]), "irreversible delete never uses toast undo");
  } finally {
    globalThis.fetch = saved.fetch;
    Object.assign(globalThis, { document: saved.document });
    if (saved.storage) Object.defineProperty(globalThis, "sessionStorage", saved.storage); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

test("RAC-1660 a conversation task's title is kept whole however long, and names its alarm whole (decision 91)", () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const title = "🟢".repeat(500) + "\n第二行";
  try {
    const task = ports.createTask({ title, instructions: "读说明", hour: 9, minute: 0, notify_important: true });
    assert.equal(task.title, title, "create keeps the whole title");
    assert.equal(schedule.get(task.job_id!)?.title, title, "the task's alarm carries the same title");
    const longer = title + "🟢".repeat(500);
    assert.equal(ports.updateTask(task.task_id, { title: longer, instructions: "读说明", hour: 9, minute: 0, notify_important: true }).title, longer, "update keeps it whole too");
  } finally { db.close(); }
});

test("RAC-1661 a conversation task's instructions are kept whole however long and open the conversation (decision 91)", () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const instructions = "第一步\n\n  " + "🟢".repeat(20_000);
  try {
    const task = ports.createTask({ title: "长说明", instructions, hour: 9, minute: 0, notify_important: true });
    assert.equal(task.instructions, instructions, "create keeps the whole instructions");
    assert.deepEqual(getScheduleConversationTask(db, task.task_id)?.turns.map(turn => [turn.kind, turn.text]), [["user", instructions]], "the instructions open the conversation");
  } finally { db.close(); }
});

test("the stage list reads by cursor: tasks, then other plugins' alarms, then operations; a row added between pages is not skipped or repeated; one object's tasks come whole", async () => {
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  let minute = 0;
  const now = () => new Date(Date.UTC(2026, 8, 20, 0, minute++));
  const schedule = installation.scheduler(db, { now });
  const real = createScheduleActionPorts({ db, schedule, now });
  for (const title of ["一", "二", "三"]) real.createTask({ title, instructions: "看", hour: 9, minute: 0, notify_important: true });
  const paused = real.createTask({ title: "停", instructions: "看", hour: 9, minute: 0, notify_important: true });
  real.setTaskEnabled(paused.task_id, false);
  const alarm = (job_id: string, enabled: boolean, next_due_at: string) => ({ job_id, enabled, next_due_at, plugin_id: "other", capability_id: "other.wake",
    object_ref: job_id, title: job_id, created_at: "c", updated_at: "u", recurrence: { kind: "once" as const },
    reminder: { text: job_id, plugin_id: "other", plugin_title: "Other", skipped: false, installation: null } });
  const jobs = [alarm("j-late", true, "2026-10-02T00:00:00.000Z"), alarm("j-off", false, "2026-09-01T00:00:00.000Z"), alarm("j-soon", true, "2026-10-01T00:00:00.000Z"),
    alarm("j-operation", true, "2026-10-03T00:00:00.000Z")];
  const operations = [{ id: "op-b", at: "2026-10-05T00:00:00.000Z", jobId: "j-operation" }, { id: "op-a", at: "2026-10-04T00:00:00.000Z", jobId: "j-missing" }];
  // The alarms and operations carry only what paging reads.
  const ports: typeof real = { ...real, listJobs: () => jobs as never, listOperations: () => operations as never };
  const actions = directScheduleActions(ports);
  const rowsOf = (page: Awaited<ReturnType<typeof read>>) => [...page.tasks.map(task => task.title), ...page.jobs.map(job => job.job_id), ...page.operations.map(item => item.id)];
  const read = (cursor: string | null, page_size: number | string = 2) => actions.invoke(scheduleActions.list, { cursor, page_size });
  const first = await read(null);
  // Tasks that are on come first, latest change first; then alarms that are on by their next time; an operation's own alarm only as the operation.
  assert.deepEqual(rowsOf(first), ["三", "二"]);
  assert.equal(first.alarm_total, 5, "the fold counts every alarm and operation, on any page");
  real.createTask({ title: "新", instructions: "看", hour: 9, minute: 0, notify_important: true });
  const seen = [...rowsOf(first)];
  for (let cursor = first.next_cursor; cursor !== null;) {
    const page = await read(cursor);
    seen.push(...rowsOf(page));
    cursor = page.next_cursor;
  }
  assert.deepEqual(seen, ["三", "二", "一", "停", "j-soon", "j-late", "j-off", "op-a", "op-b"], "the task made between pages comes on the next read of the first page, not twice or in place of another");
  // A refresh asks for as many rows as are shown (the stage passes it as text).
  const all = await read(null, "10");
  assert.deepEqual(rowsOf(all), ["新", "三", "二", "一", "停", "j-soon", "j-late", "j-off", "op-a", "op-b"]);
  assert.equal(all.next_cursor, null);
  for (const cursor of ["not json", "[]", JSON.stringify(["elsewhere", "x"]), JSON.stringify(["task", "2", "x", "y"])]) {
    await assert.rejects(read(cursor), { code: "schedule.task_invalid", text_key: "common.error.invalid" }, cursor);
  }
  await assert.rejects(read(null, 0), { code: "schedule.task_invalid", text_key: "common.error.invalid" });
  // The reminders query pages the same way, over reminders alone.
  const reminders = await actions.invoke(scheduleActions.reminders, { page_size: 3 });
  assert.deepEqual(reminders.reminders.map(item => item.job_id), ["j-soon", "j-late", "j-operation"]);
  assert.deepEqual((await actions.invoke(scheduleActions.reminders, { cursor: reminders.next_cursor })).reminders.map(item => item.job_id), ["j-off"]);
  db.close();
});

test("a skipped spring hour does not shift tomorrow's daily task", t => {
  const original = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; });
  const next = nextDailyLocalDue(2, 30, new Date("2026-03-08T12:00:00-04:00"));
  assert.equal(next.toISOString(), "2026-03-09T06:30:00.000Z");
});

test("Schedule browser client binds scope signal to listeners, passes scope on requests, keeps edit form when refresh fails, and localizes surface title", async () => {
  type Listener = (event: unknown) => void | Promise<void>;
  const recordedListeners: Array<{ target: string; type: string; signal: AbortSignal | undefined }> = [];
  const makeNode = (label: string, dataset: Record<string, string> = {}) => {
    const parts = new Map<string, ReturnType<typeof makeNode>>();
    const attrs = new Map<string, string>();
    const node = {
      label, hidden: false, open: false, value: "", textContent: "", checked: false, disabled: false, scrollTop: 0, tabIndex: 0,
      innerHTML: "", inert: false, dataset,
      listeners: {} as Record<string, Listener[]>,
      attrs,
      resetCount: 0,
      childNodes: [] as unknown[],
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener(type: string, fn: Listener, options?: { signal?: AbortSignal }) {
        recordedListeners.push({ target: label, type, signal: options?.signal });
        (node.listeners[type] ??= []).push(fn);
      },
      removeEventListener() {},
      setAttribute(name: string, value: string) { attrs.set(name, value); },
      getAttribute(name: string) { return attrs.get(name) ?? null; },
      getAttributeNames: () => [...attrs.keys()],
      hasAttribute: (name: string) => attrs.has(name),
      removeAttribute(name: string) { attrs.delete(name); },
      toggleAttribute: () => false,
      matches: () => false,
      reset() { node.resetCount += 1; },
      focus() {},
      showModal() { node.open = true; },
      close() { node.open = false; },
      closest: () => null as unknown,
      remove() {},
      append() {},
      replaceChildren() {},
      reportValidity: () => true,
      setCustomValidity() {},
      querySelector(selector: string) {
        let found = parts.get(selector);
        if (!found) { found = makeNode(`${label}:${selector}`); parts.set(selector, found); }
        return found;
      },
      querySelectorAll(selector: string) {
        if (selector === "[data-schedule-create-close]" || selector === "[data-schedule-operation-close]") {
          return [node.querySelector(selector)];
        }
        return [] as ReturnType<typeof makeNode>[];
      },
    };
    return node;
  };

  const workbench = makeNode("workbench");
  const saved = {
    fetch: globalThis.fetch,
    document: (globalThis as { document?: unknown }).document,
    FormData: (globalThis as { FormData?: unknown }).FormData,
    storage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"),
  };
  Object.assign(globalThis, {
    document: {
      documentElement: { lang: "zh" },
      addEventListener(type: string, _fn: Listener, options?: { signal?: AbortSignal }) {
        recordedListeners.push({ target: "document", type, signal: options?.signal });
      },
      createElement: () => makeNode("created"),
    },
    FormData: class FakeFormData {
      readonly target: ReturnType<typeof makeNode>;
      constructor(target: ReturnType<typeof makeNode>) { this.target = target; }
      get(name: string) {
        if (name === "notify_important") return this.target.querySelector("[name=notify_important]").checked ? "on" : null;
        return this.target.querySelector(`[name=${name}]`).value;
      }
    },
  });
  Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: () => null, removeItem() {} }, configurable: true, writable: true });

  const controller = new AbortController();
  const scopedFetches: string[] = [];
  const assertCurrentCalls: number[] = [];
  const scope = {
    signal: controller.signal,
    alive: true,
    own() {},
    fetch: (input: string, init: RequestInit) => {
      scopedFetches.push(input);
      return globalThis.fetch(input, init);
    },
    assertCurrent(signal?: AbortSignal) {
      assertCurrentCalls.push(1);
      if (controller.signal.aborted || signal?.aborted) throw new DOMException("View closed", "AbortError");
    },
  };
  let readShouldFail = true;
  const emptyPage = { data: { jobs: [], tasks: [], operations: [], next_cursor: null, alarm_total: 0 }, request: {} };
  globalThis.fetch = (async (url: string) => {
    if (String(url).endsWith("/readiness")) return new Response(JSON.stringify({ model: true, workspace: true }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ task: { task_id: "sct_edit_1" } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    mountScheduleClient(workbench, {
      mountPluginClient: () => scope,
      view: {
        initial: emptyPage,
        readData: async () => {
          if (readShouldFail) throw new Error("stage refresh failed");
          return emptyPage;
        },
      },
    });

    assert.ok(recordedListeners.length >= 12, "schedule client registers DOM listeners across client, form, more, operation, clocks and reschedule");
    assert.deepEqual(
      recordedListeners.filter(item => item.signal !== controller.signal),
      [],
      "every DOM listener registered by Schedule must attach page.scope.signal",
    );

    // Open edit mode on task sct_edit_1.
    const detail = makeNode("detail");
    detail.querySelector("h1").textContent = "Original title";
    detail.querySelector("[data-schedule-task-instructions]").value = "Check status";
    detail.querySelector("[data-schedule-task-time]").value = "09:30";
    detail.querySelector("[data-schedule-task-notify]").value = "true";
    const editButton = { dataset: { scheduleTaskEdit: "sct_edit_1" }, closest: (selector: string) => selector === "[data-schedule-detail]" ? detail : null };
    for (const listener of workbench.listeners.click ?? []) {
      await listener({ target: { closest: (selector: string) => selector === "[data-schedule-task-edit]" ? editButton : null } });
    }
    const form = workbench.querySelector("[data-schedule-create-form]");
    form.querySelector("[name=title]").value = "Edited title";
    form.querySelector("[name=instructions]").value = "Updated instructions";
    form.querySelector("[name=time]").value = "10:15";

    const submitOnce = async () => {
      for (const listener of form.listeners.submit ?? []) {
        await listener({ preventDefault() {} });
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
    };

    // When refreshStage fails, form.reset() is NOT called and editingTaskId stays set.
    readShouldFail = true;
    await submitOnce();
    assert.equal(form.resetCount, 0, "failed refreshStage must not reset the edit form");
    assert.equal(scopedFetches.some(url => url.endsWith("/tasks/sct_edit_1/update")), true, "post must route through page.scope.fetch");
    assert.ok(assertCurrentCalls.length >= 1, "post must check page.scope.assertCurrent");

    // Retrying while refreshStage succeeds hits the same /update endpoint, then resets and clears editingTaskId.
    scopedFetches.length = 0;
    readShouldFail = false;
    await submitOnce();
    assert.equal(scopedFetches.some(url => url.endsWith("/tasks/sct_edit_1/update")), true, "editing state must be preserved across a failed refresh");
    assert.equal(form.resetCount, 1, "form.reset() runs once refreshStage succeeds");

    // Subsequent submit creates a new task (editingTaskId cleared).
    scopedFetches.length = 0;
    await submitOnce();
    assert.equal(scopedFetches.some(url => url.endsWith("/tasks")), true, "editingTaskId is cleared after a successful refresh");

    // Localized stage label and assistant surface_title come from schedule.directory.name.
    const packs = chinesePagePacks("schedule").map(pack => ({
      ...pack,
      messages: { ...pack.messages, ...(pack.messages["schedule.directory.name"] ? { "schedule.directory.name": "Localized Schedule Title" } : {}) },
    }));
    const localizedRoot = makeNode("localized");
    const context = createContext({
      document: { documentElement: { lang: "zh" }, addEventListener() {}, createElement: () => makeNode("loc-created") },
      sessionStorage: { getItem: () => null, removeItem() {} },
      window: {},
      molisWorkRequest: Object.assign(async () => ({}), { show() {}, toast() {}, text: () => "" }),
    });
    runInContext(pageTextScriptForPacks("zh", packs), context);
    const mount = runInContext(pageClientScript("schedule"), context);
    mount({
      root: localizedRoot, pluginId: SCHEDULE_PLUGIN_ID,
      route: (path: string) => "/projects/p1" + path,
      pluginRoute: (path: string) => `/api/plugins/${SCHEDULE_PLUGIN_ID}${path}`,
      mountPluginClient: () => ({ signal: new AbortController().signal, alive: true, own() {}, fetch: globalThis.fetch, assertCurrent() {} }),
      view: { initial: emptyPage, readData: async () => emptyPage },
      confirm: async () => true, showToast() {}, onRefresh: () => () => {},
    });
    assert.equal(localizedRoot.dataset.workSurfaceLabel, "Localized Schedule Title");
    // Collapse / select updates data-assistant-context with localized surface_title.
    for (const listener of localizedRoot.listeners.click ?? []) {
      await listener({ target: { closest: (selector: string) => selector === "[data-schedule-collapse]" ? {} : null } });
    }
    const assistantContext = JSON.parse(localizedRoot.getAttribute("data-assistant-context") ?? "{}") as { surface_title?: string };
    assert.equal(assistantContext.surface_title, "Localized Schedule Title");
  } finally {
    globalThis.fetch = saved.fetch;
    Object.assign(globalThis, { document: saved.document, FormData: saved.FormData });
    if (saved.storage) Object.defineProperty(globalThis, "sessionStorage", saved.storage); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});
