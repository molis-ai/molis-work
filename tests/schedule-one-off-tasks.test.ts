import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";
import {
  SCHEDULE_PLUGIN_ID,
  SCHEDULE_DATABASE,
  SCHEDULE_TASK_WAKEUP_CAPABILITY,
  composeScheduledTaskPrompt,
  createScheduleActionPorts,
  getScheduleConversationTask,
  handleScheduleTaskWakeup,
  rescheduleEnabledConversationTasks,
  SCHEDULE_READER_ROLE,
  scheduleActions,
  scheduledTaskRunner,
} from "@molis-ai/molis-work-plugin-schedule";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { wakeupInstallation } from "./fixtures/scheduler-owner.js";

// specs/risk-plugin/implementation.md §4.5: a one-off task about an object (a risk's review) runs once at its time, names its
// object in the round's words, and stops.

function scheduleDatabase() {
  const db = openTestSqlite(":memory:");
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(SCHEDULE_DATABASE.schema);
  return db;
}

const subject = { kind: "risk", id: "risk_1" };

function harness(run: ReturnType<typeof scheduledTaskRunner>["run"]) {
  const db = scheduleDatabase();
  const clock = { now: new Date() };
  const installation = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  const schedule = installation.scheduler(db, { now: () => clock.now });
  installation.action(SCHEDULE_TASK_WAKEUP_CAPABILITY, (input, control) => handleScheduleTaskWakeup(db, input.object_ref, { run }, () => clock.now, control));
  const ports = createScheduleActionPorts({ db, schedule, now: () => clock.now });
  return { db, clock, schedule, ports, actions: directScheduleActions(ports) };
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

for (const phase of ["awaiting-input", "awaiting-review"] as const) {
  test(`Schedule retains the original Agent references when a one-off round is ${phase}`, async () => {
    const session = { runtime_id: "prologue", session_id: "session" }, run = { session_id: session.session_id, run_id: "round" };
    const runner = scheduledTaskRunner({ run: async () => phase === "awaiting-input"
      ? { phase, session, run, questions: [{ pending_id: "q1", kind: "clarification", prompt: "Which day?", options: [], allows_free_text: true }] }
      : { phase, session, run } });
    const h = harness(runner.run);
    try {
      const created = await h.actions.invoke(scheduleActions.createTask, { title: "Brief", instructions: "Check", repeat: "none", at: inAnHour() });
      h.clock.now = new Date(created.task.run_at!);
      await h.schedule.tick();
      const task = getScheduleConversationTask(h.db, created.task.task_id)!;
      const waiting = task.turns.at(-1)!;
      assert.deepEqual([waiting.kind, waiting.session, waiting.run], [phase, session, run]);
      assert.equal(waiting.text, phase === "awaiting-input" ? "Which day?" : "");
      assert.deepEqual([task.enabled, task.last_error, task.unread], [false, null, false]);
    } finally { h.db.close(); }
  });
}

test("RISK-07 a one-off task about a risk runs once at its time, names the risk in its round, then stops and is not woken again", async () => {
  const subjects: unknown[] = [];
  const h = harness(async input => { subjects.push(input.subject); return { text: "没有变化。", important: false }; });
  try {
    const at = inAnHour();
    const { task } = await h.actions.invoke(scheduleActions.createTask, { title: "复查风险", instructions: "看看这条风险", repeat: "none", at, subject });
    assert.equal(task.repeat, "none");
    assert.equal(task.run_at, new Date(at).toISOString());
    assert.deepEqual(task.subject, subject);
    assert.equal(h.schedule.get(task.job_id!)?.next_due_at, new Date(at).toISOString(), "the job is due at the one time, not the next daily clock");

    h.clock.now = new Date(Date.parse(at) + 60_000);
    assert.equal((await h.schedule.tick()).invoked, 1);
    assert.deepEqual(subjects, [subject]);
    const after = getScheduleConversationTask(h.db, task.task_id)!;
    assert.equal(after.enabled, false, "the task stops in the same write as its answer");
    assert.equal(after.turns.at(-1)?.text, "没有变化。");

    rescheduleEnabledConversationTasks(h.db, h.schedule, () => h.clock.now);
    h.clock.now = new Date(Date.parse(at) + 2 * 86_400_000);
    assert.equal((await h.schedule.tick()).invoked, 0, "no second round, not even a day later");
    assert.equal(getScheduleConversationTask(h.db, task.task_id)!.turns.filter(turn => turn.kind === "assistant").length, 1);
  } finally { h.db.close(); }
});

test("RISK-07 a one-off round that failed is not retried by the reconcile loop: the task says so and stops", async () => {
  const h = harness(async () => { throw new Error("模型没接上"); });
  try {
    const at = inAnHour();
    const { task } = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at, subject });
    h.clock.now = new Date(Date.parse(at) + 60_000);
    assert.equal((await h.schedule.tick()).failed, 1);
    rescheduleEnabledConversationTasks(h.db, h.schedule, () => h.clock.now);
    const stored = getScheduleConversationTask(h.db, task.task_id)!;
    assert.equal(stored.enabled, false);
    assert.deepEqual([stored.turns.at(-1)?.kind, stored.turns.at(-1)?.text], ["system", "模型没接上"]);
    h.clock.now = new Date(Date.parse(at) + 86_400_000 + 60_000);
    assert.equal((await h.schedule.tick()).invoked, 0);
  } finally { h.db.close(); }
});

test("RISK-07 a one-off task past its time cannot be resumed; given a new time it is on again and due then", async () => {
  const h = harness(async () => ({ text: "好", important: false }));
  try {
    const at = inAnHour();
    const { task } = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at, subject });
    h.clock.now = new Date(Date.parse(at) + 60_000);
    await h.schedule.tick();
    await assert.rejects(() => h.actions.invoke(scheduleActions.setTaskEnabled, { task_id: task.task_id, enabled: true }),
      (error: { code?: string }) => error.code === "schedule.task_invalid");

    const later = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const moved = await h.actions.invoke(scheduleActions.updateTask, { task_id: task.task_id, title: "复查", instructions: "看", repeat: "none", at: later });
    assert.equal(moved.task.enabled, true);
    assert.deepEqual(moved.task.subject, subject, "an update without a subject keeps the one the task is about");
    assert.equal(h.schedule.get(moved.task.job_id!)?.next_due_at, new Date(later).toISOString());
  } finally { h.db.close(); }
});

test("RISK-07 editing a one-off task without saying how it repeats keeps it one-off at its time (Schedule's page sends only title, instructions and time)", async () => {
  const h = harness(async () => ({ text: "好", important: false }));
  try {
    const at = inAnHour();
    const { task } = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at, subject });
    const edited = await h.actions.invoke(scheduleActions.updateTask, { task_id: task.task_id, title: "复查供应商", instructions: "看", time: task.clock_label });
    assert.equal(edited.task.title, "复查供应商");
    assert.equal(edited.task.repeat, "none");
    assert.equal(edited.task.run_at, new Date(at).toISOString());
    assert.deepEqual(edited.task.subject, subject);
    const daily = await h.actions.invoke(scheduleActions.updateTask, { task_id: task.task_id, title: "复查供应商", instructions: "看", repeat: "daily", time: "09:00" });
    assert.equal(daily.task.repeat, "daily", "asked for in words, it turns daily");
  } finally { h.db.close(); }
});

test("96-1 editing a task reads that one task by its id, never the list; a repeat left out is kept; another project's id edits nothing", async () => {
  const here = harness(async () => ({ text: "好", important: false }));
  const there = harness(async () => ({ text: "好", important: false }));
  try {
    const at = inAnHour();
    const { task: once } = await here.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at });
    await here.actions.invoke(scheduleActions.createTask, { title: "晨报", instructions: "收", time: "08:00" });
    await here.actions.invoke(scheduleActions.createTask, { title: "晚报", instructions: "收", time: "20:00" });
    const { task: elsewhere } = await there.actions.invoke(scheduleActions.createTask, { title: "别处", instructions: "看", time: "09:00" });
    // Spies on the one project's task owner: which reads an edit makes, and every statement it sends to the database.
    const reads: string[] = [], statements: string[] = [];
    const ports = { ...here.ports,
      listTasks: (...args: Parameters<typeof here.ports.listTasks>) => { reads.push("list"); return here.ports.listTasks(...args); },
      getTask: (taskId: string) => { reads.push("get:" + taskId); return here.ports.getTask(taskId); } };
    const prepare = here.db.prepare.bind(here.db);
    here.db.prepare = ((sql: string) => { statements.push(sql); return prepare(sql); }) as typeof here.db.prepare;
    const actions = directScheduleActions(ports, "here");
    const edited = await actions.invoke(scheduleActions.updateTask, { task_id: once.task_id, title: "复查供应商", instructions: "看", time: once.clock_label });
    assert.deepEqual(reads, ["get:" + once.task_id], "the edit reads only the task it changes");
    assert.ok(!statements.some(sql => /FROM schedule_conversation_tasks(?:\s+WHERE\s+(?!task_id\s*=)|\s+ORDER\s+BY)/i.test(sql)), "no statement lists the project's tasks");
    assert.deepEqual([edited.task.repeat, edited.task.run_at], ["none", new Date(at).toISOString()], "the one-off rule the page left out is kept");
    // The search index reads every task's content in turn, so each of those reads is of that one task too.
    reads.length = statements.length = 0;
    const content = await actions.invoke(scheduleActions.subject, { subject_id: once.task_id });
    assert.equal(content.title, "复查供应商");
    assert.deepEqual(reads, ["get:" + once.task_id], "reading one task's content never reads the list");
    assert.ok(!statements.some(sql => /FROM schedule_conversation_tasks(?:\s+WHERE\s+(?!task_id\s*=)|\s+ORDER\s+BY)/i.test(sql)), "no statement lists the project's tasks");
    // Another project's task id is not one of this project's tasks: it is not found, and that task is as it was.
    await assert.rejects(actions.invoke(scheduleActions.updateTask, { task_id: elsewhere.task_id, title: "改", instructions: "改", time: "10:00" }), { code: "schedule.task_not_found" });
    assert.deepEqual(there.ports.getTask(elsewhere.task_id)?.title, "别处");
    // A deleted task reads as gone before its fields are checked: a blank title would otherwise be the answer.
    await actions.invoke(scheduleActions.deleteTask, { task_id: once.task_id });
    await assert.rejects(actions.invoke(scheduleActions.updateTask, { task_id: once.task_id, title: " ", instructions: "看" }), { code: "schedule.task_not_found" });
  } finally { here.db.close(); there.db.close(); }
});

test("RISK-07 a one-off time is checked as a reminder's: with a time zone, not past, within a year; a daily task still needs its clock", async () => {
  const h = harness(async () => ({ text: "", important: false }));
  try {
    const refused = (input: Record<string, unknown>) => assert.rejects(
      () => h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", ...input }),
      (error: { code?: string }) => error.code === "schedule.task_invalid");
    await refused({ repeat: "none" });
    await assert.rejects(
      () => h.actions.invoke(scheduleActions.createTask, { title: "復習", instructions: "確認", repeat: "none", at: "2099-01-01T09:00:00" }),
      { code: "schedule.task_invalid", text_key: "schedule.error.time-zone", text_args: { example: "YYYY-MM-DDTHH:mm:ss±HH:mm" } },
      "the localized example shows where to supply the offset for the target time",
    );
    await refused({ repeat: "none", at: new Date(Date.now() - 60_000).toISOString() });
    await refused({ repeat: "none", at: new Date(Date.now() + 400 * 86_400_000).toISOString() });
    await refused({});
    const daily = await h.actions.invoke(scheduleActions.createTask, { title: "每天", instructions: "看", time: "09:00" });
    assert.equal(daily.task.repeat, "daily");
    assert.equal(daily.task.run_at, null);
    assert.equal(daily.task.subject, null);
  } finally { h.db.close(); }
});

// 113-6 ③ C3 (Decision 70): editing a one-off task's time while a round is already running keeps the paid answer and preserves the new future schedule;
// only pausing or deleting stops the round from writing (C-09).
test("RISK-07 C3 a round whose one-off time moved forward while it ran keeps the paid answer and stays enabled; deleting while running writes nothing (C-09)", async () => {
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const h = harness(async () => { entered.resolve(); await gate.promise; return { text: "本轮付费结果", important: false }; });
  try {
    const at = inAnHour();
    const { task } = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at, subject });
    h.clock.now = new Date(Date.parse(at) + 60_000);
    const running = h.schedule.tick();
    await entered.promise;
    const tomorrow = new Date(Date.parse(at) + 86_400_000).toISOString();
    h.db.prepare("UPDATE schedule_conversation_tasks SET run_at = ? WHERE task_id = ?").run(tomorrow, task.task_id);
    gate.resolve();
    await running;
    const stored = getScheduleConversationTask(h.db, task.task_id)!;
    assert.equal(stored.turns.some(turn => turn.text === "本轮付费结果"), true, "C3 keeps the paid-for round result");
    assert.equal(stored.run_at, tomorrow, "the rescheduled time stands");
    assert.equal(stored.enabled, true, "the task stays enabled for its new future time");
  } finally { gate.resolve(); h.db.close(); }

  const delEntered = Promise.withResolvers<void>(), delGate = Promise.withResolvers<void>();
  const hDel = harness(async () => { delEntered.resolve(); await delGate.promise; return { text: "删除后的迟到结果", important: false }; });
  try {
    const at = inAnHour();
    const { task } = await hDel.actions.invoke(scheduleActions.createTask, { title: "将删除", instructions: "看", repeat: "none", at, subject });
    hDel.clock.now = new Date(Date.parse(at) + 60_000);
    const running = hDel.schedule.tick();
    await delEntered.promise;
    await hDel.actions.invoke(scheduleActions.deleteTask, { task_id: task.task_id });
    delGate.resolve();
    await running;
    assert.equal(getScheduleConversationTask(hDel.db, task.task_id), null, "C-09 deleted task stays absent");
    const turns = hDel.db.prepare("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id = ?").get(task.task_id) as { n: number };
    assert.equal(turns.n, 0, "C-09 deleted task receives zero late turns");
  } finally { delGate.resolve(); hDel.db.close(); }
});

test("RISK-07 tasks.list with a subject lists only that object's tasks, whole; without one it is the paged list", async () => {
  const h = harness(async () => ({ text: "", important: false }));
  try {
    const mine = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at: inAnHour(), subject });
    await h.actions.invoke(scheduleActions.createTask, { title: "别的", instructions: "看", repeat: "none", at: inAnHour(), subject: { kind: "risk", id: "risk_2" } });
    await h.actions.invoke(scheduleActions.createTask, { title: "每天", instructions: "看", time: "09:00" });
    const listed = await h.actions.invoke(scheduleActions.list, { subject });
    assert.deepEqual(listed.tasks.map(task => task.task_id), [mine.task.task_id]);
    assert.deepEqual([listed.next_cursor, listed.jobs, listed.operations], [null, [], []], "one object's tasks come whole, and only tasks");
    const all = await h.actions.invoke(scheduleActions.list, {});
    assert.equal(all.tasks.length, 3);
  } finally { h.db.close(); }
});

test("RISK-07 the reader's round carries the task's object; a task without one carries none", async () => {
  const asked: Array<{ role_id: string; title: string; task: string }> = [];
  const runner = scheduledTaskRunner({ async run(request) {
    asked.push(request);
    return { phase: "completed", text: "没有变化。", session: { runtime_id: "prologue", session_id: "session" }, run: { session_id: "session", run_id: "round" } };
  } });
  const h = harness(input => runner.run(input as never));
  try {
    const about = await h.actions.invoke(scheduleActions.createTask, { title: "复查", instructions: "看", repeat: "none", at: inAnHour(), subject });
    h.clock.now = new Date(Date.parse(about.task.run_at!) + 60_000);
    await h.schedule.tick();
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.role_id, SCHEDULE_READER_ROLE);
    assert.equal(asked[0]!.title, "复查");
    for (const value of [subject.kind, subject.id]) assert.ok(asked[0]!.task.includes(value), `the round is told the object's ${value}`);
  } finally { h.db.close(); }

  // Looks alike but is about nothing: the same task with no object tells the round no object.
  const other = { kind: "risk", id: "risk_unrelated_9" };
  const plain = composeScheduledTaskPrompt({ title: "复查", instructions: "看", history: [] });
  const named = composeScheduledTaskPrompt({ title: "复查", instructions: "看", history: [], subject: other });
  assert.equal(plain.includes(other.id), false);
  assert.ok(named.includes(other.id));
});
