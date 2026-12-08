import { SchedulePluginRouteTable } from "./schedule-direct-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";

import {
  SCHEDULE_ACTIONS,
  SCHEDULE_CLIENT_FACTORY_SCRIPT,
  SCHEDULE_PLUGIN_ID,
  SCHEDULE_DATABASE,
  SCHEDULE_TASK_WAKEUP_CAPABILITY,
  bindScheduleConversationJob,
  composeScheduledTaskPrompt,
  createScheduleActionHandlers,
  createScheduleConversationTask,
  createScheduleActionPorts,
  createScheduleRouteHandlers,
  getScheduleConversationTask,
  handleScheduleTaskWakeup,
  nextDailyLocalDue,
  ownedScheduleJobs,
  parseScheduledAgentReply,
  pauseOrResumeConversationTask,
  registerConversationJob,
  rescheduleEnabledConversationTasks,
  scheduleActions,
  scheduleManifest,
  schedulePrompts,
} from "@molis-ai/molis-work-plugin-schedule";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { wakeupInstallation } from "./fixtures/scheduler-owner.js";
import { scheduleHost } from "./fixtures/schedule-host.js";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";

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

test("LOGIC-04 a failed round still leaves 这一轮没跑成 when the task text changed while it ran", async () => {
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
    db.prepare("UPDATE schedule_conversation_tasks SET title = ? WHERE task_id = ?").run("改过的标题", task.task_id);
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(db, task.task_id)!;
    assert.match(stored.turns.at(-1)?.text ?? "", /到点了，但这一轮没跑成：模型没接上/);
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
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, {
    async run() { entered.resolve(); await gate.promise; return { text: "这一轮的回答", important: false }; },
  }, () => clock.now, control));
  const task = ports.createTask({ title: "slow", instructions: "wait", hour: 9, minute: 0, notify_important: false });
  clock.now = new Date(2026, 8, 20, 9, 1);
  const running = schedule.tick();
  try {
    await entered.promise;
    db.prepare("UPDATE schedule_conversation_tasks SET title = ?, instructions = ? WHERE task_id = ?").run("改过的标题", "改过的要求", task.task_id);
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(db, task.task_id)!;
    assert.deepEqual([stored.turns.at(-1)?.kind, stored.turns.at(-1)?.text], ["assistant", "这一轮的回答"]);
    assert.equal(stored.title, "改过的标题", "the edit stands");
    assert.equal(stored.enabled, true);
  } finally { gate.resolve(); await running; db.close(); }
});

test("LOGIC-04 a lost lease writes no failure sentence", async () => {
  const db = scheduleDatabase();
  const task = createScheduleConversationTask(db, { title: "租约", instructions: "看一眼", hour: 9, minute: 0, notify_important: false }, () => new Date("2026-09-20T01:00:00.000Z"));
  let checks = 0;
  await assert.rejects(() => handleScheduleTaskWakeup(db, task.task_id, {
    async run() { throw new Error("模型没接上"); },
  }, () => new Date("2026-09-20T01:05:00.000Z"), { signal: new AbortController().signal, beforeEffect() { checks += 1; if (checks > 1) throw new Error("lease lost"); } }));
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
  }, () => new Date("2026-09-20T01:05:00.000Z"), { signal: new AbortController().signal, beforeEffect() { asked.push(db.inTransaction); } }));
  assert.equal(asked.at(-1), true, "the last check before the sentence runs inside the transaction that writes it");
  assert.match(getScheduleConversationTask(db, task.task_id)!.turns.at(-1)?.text ?? "", /到点了，但这一轮没跑成：模型没接上/);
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

test("Agent 回复第一行 IMPORTANT 决定是否标重要，并切掉这一行", () => {
  assert.deepEqual(parseScheduledAgentReply("IMPORTANT: yes\n有三封未读"), {
    text: "有三封未读",
    important: true,
    marked: true,
  });
  assert.deepEqual(parseScheduledAgentReply("IMPORTANT: no\n一切正常"), {
    text: "一切正常",
    important: false,
    marked: true,
  });
  assert.deepEqual(parseScheduledAgentReply("没有标记"), {
    text: "没有标记",
    important: false,
    marked: false,
  });
  assert.equal(parseScheduledAgentReply("正文里写了 IMPORTANT: yes").marked, false);
});

// Handbook 12.4-3: one rule, one layer. The task is the person's words plus the one line the code reads back; when to say yes is the reader role's.
test("a scheduled round's task is the person's title, instructions and history, ending with the output line the parser reads; when to say yes is only in the reader prompt", () => {
  const message = composeScheduledTaskPrompt({ title: "周报汇总", instructions: "汇总本周进展", history: [{ kind: "user", text: "汇总本周进展" }] });
  const contract = "输出格式：回复第一行单独写 IMPORTANT: yes 或 IMPORTANT: no，第二行起是正文。";
  assert.equal(message, `任务标题：周报汇总\n任务说明：\n汇总本周进展\n历史对话：\nuser: 汇总本周进展\n\n${contract}`);
  for (const answer of ["yes", "no"]) {
    assert.ok(contract.includes(`IMPORTANT: ${answer}`));
    assert.deepEqual(parseScheduledAgentReply(`IMPORTANT: ${answer}\n正文`), { text: "正文", important: answer === "yes", marked: true });
  }
  const reader = schedulePrompts.find((prompt) => prompt.prompt_id === "schedule-reader");
  assert.ok(reader?.body.includes("写 yes"), "when to say yes is the reader role's");
  assert.ok(!message.includes("写 yes"), "and is not repeated in the task");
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
      return { text: "IMPORTANT: yes\n收件箱有三封要看。", important: false };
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
        return { text: "IMPORTANT: no\n无事", important: false };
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
    assert.match(String((response.body as { error: string }).error), /任务自己的开关/);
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
  assert.deepEqual(await handleScheduleTaskWakeup(db, id, { run: async () => { runs++; return { text: "不应运行", important: false }; } }, now), { detail: "任务已停" });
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
    await handleScheduleTaskWakeup(db, created.task.task_id, { run: async () => ({ text: "IMPORTANT: no\n一切正常", important: false }) }, now);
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
      querySelector(selector: string) { let found = parts.get(selector); if (!found) { found = makeNode(); parts.set(selector, found); } return found; },
      querySelectorAll: () => [] as ReturnType<typeof makeNode>[],
    };
    return node;
  };
  const workbench = makeNode(), list = makeNode();
  const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document, storage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage") };
  Object.assign(globalThis, { document: {
    querySelector: (selector: string) => selector === "[data-schedule-workbench]" ? workbench : selector === "[data-schedule-list]" ? list : null,
    addEventListener() {}, createElement: () => ({ innerHTML: "", content: { querySelector: () => null } }),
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
  const restoreText = installPageClientText("zh", chinesePagePacks("schedule"));
  try {
    const factory = Function(`return (${SCHEDULE_CLIENT_FACTORY_SCRIPT})`)() as (host: unknown) => void;
    factory(scheduleHost({
      confirm: async (options: unknown) => { confirms.push(options); return confirmAnswer; },
      showToast: (...args: unknown[]) => { toasts.push(args); },
      view: { readDocument: async () => '<section><div data-schedule-list></div><div data-schedule-stage-workspace></div></section>' },
    }));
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
    restoreText();
    globalThis.fetch = saved.fetch;
    Object.assign(globalThis, { document: saved.document });
    if (saved.storage) Object.defineProperty(globalThis, "sessionStorage", saved.storage); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

test("RAC-1660 a conversation task's title is counted in Unicode characters up to 80: 80 🟢 become the task's and its alarm's title; 81 are refused on create and update", () => {
  // fields.title in src/actions.ts promises 1 to 80 characters; one 🟢 is one character but two UTF-16 units.
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const wide = (count: number) => "🟢".repeat(count);
  try {
    const task = ports.createTask({ title: wide(80), instructions: "读说明", hour: 9, minute: 0, notify_important: true });
    assert.equal(task.title, wide(80), "create keeps an 80-character title");
    assert.ok(task.job_id);
    assert.equal(schedule.get(task.job_id)?.title, wide(80), "the task's alarm carries the same title");
    assert.throws(() => ports.createTask({ title: wide(81), instructions: "读说明", hour: 9, minute: 0, notify_important: true }),
      { code: "schedule.task_invalid", message: "请填写 1 到 80 字的标题" }, "81 characters is still past the limit");
    assert.throws(() => ports.updateTask(task.task_id, { title: wide(81), instructions: "读说明", hour: 9, minute: 0, notify_important: true }),
      { code: "schedule.task_invalid", message: "请填写 1 到 80 字的标题" }, "update is held to the same limit");
    assert.deepEqual(ports.listTasks().map(row => row.title), [wide(80)], "neither refusal wrote anything");
  } finally { db.close(); }
});

test("RAC-1661 a conversation task's instructions are counted in Unicode characters up to 8000: 8000 🟢 become the instructions and the first turn; 8001 are refused on create and update", () => {
  // fields.instructions in src/actions.ts promises at most 8000 characters.
  const db = scheduleDatabase();
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, async () => undefined);
  const now = () => new Date("2026-09-20T00:50:00.000Z");
  const schedule = installation.scheduler(db, { now });
  const ports = createScheduleActionPorts({ db, schedule, now });
  const wide = (count: number) => "🟢".repeat(count);
  try {
    const task = ports.createTask({ title: "长说明", instructions: wide(8_000), hour: 9, minute: 0, notify_important: true });
    assert.equal(task.instructions, wide(8_000), "create keeps 8000 characters of instructions");
    assert.deepEqual(getScheduleConversationTask(db, task.task_id)?.turns.map(turn => [turn.kind, turn.text]), [["user", wide(8_000)]], "the instructions open the conversation");
    assert.throws(() => ports.createTask({ title: "说明太长", instructions: wide(8_001), hour: 9, minute: 0, notify_important: true }),
      { code: "schedule.task_invalid", message: "请填写 Agent 到点要做的说明" }, "8001 characters is still past the limit");
    assert.throws(() => ports.updateTask(task.task_id, { title: "长说明", instructions: wide(8_001), hour: 9, minute: 0, notify_important: true }),
      { code: "schedule.task_invalid", message: "请填写 Agent 到点要做的说明" }, "update is held to the same limit");
    assert.equal(getScheduleConversationTask(db, task.task_id)?.instructions, wide(8_000), "the refused update changed nothing");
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
    await assert.rejects(read(cursor), { code: "schedule.task_invalid" }, cursor);
  }
  await assert.rejects(read(null, 0), { code: "schedule.task_invalid" });
  // The reminders query pages the same way, over reminders alone.
  const reminders = await actions.invoke(scheduleActions.reminders, { page_size: 3 });
  assert.deepEqual(reminders.reminders.map(item => item.job_id), ["j-soon", "j-late", "j-operation"]);
  assert.deepEqual((await actions.invoke(scheduleActions.reminders, { cursor: reminders.next_cursor })).reminders.map(item => item.job_id), ["j-off"]);
  db.close();
});
