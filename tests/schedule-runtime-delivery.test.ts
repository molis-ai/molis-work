import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { createSchedulePlugin, getScheduleConversationTask, getScheduleReminder, getScheduledOperation, listScheduledOperationOccurrences, reminderActions, scheduleActions,
  scheduledOperationActions, SCHEDULE_ACTION_PERMISSIONS, SCHEDULE_DATABASE, SCHEDULE_PLUGIN_ID, SCHEDULE_TASK_WAKEUP_CAPABILITY } from "@molis-ai/molis-work-plugin-schedule";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";
import { watchSelfRefresh } from "./fixtures/home-runtime.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

/**
 * With no auto-pull Feed sources configured, Feed registers no enabled wakeup on the project clock, so the rounds below
 * see only Schedule's jobs without needing to park a recurring Feed wakeup.
 */
async function assertNoFeedWakeup(f: Awaited<ReturnType<typeof scheduleRuntimeFixture>>): Promise<void> {
  const services = runningPartitionPlatformServices(f.home);
  assert.ok(services);
  const enabledFeed = services.due.entries({ partition_id: f.project.project_id }).items
    .filter(entry => entry.plugin_id === FEED_PLUGIN_ID).length;
  assert.equal(enabledFeed, 0, "Feed registers no enabled wakeup when no source needs auto-pull");
}

test("SYS-15-D1/N1: a normal Runtime plugin schedules its own reminder and public operation; reopening preserves bindings and delivers once", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t);
  await assertNoFeedWakeup(f);
  // The real scheduler may run during reopen. Keep the jobs in the future until the explicit tick below.
  const at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const reminder = await f.sdk.invoke(reminderActions.add, { at, text: "复习第一章" });
  await assert.rejects(f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { unexpected: true } }), { code: "actions.input_invalid" });
  const operation = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "今天的汇总" }, inbox: true });
  assert.equal(f.calls(), 0); assert.equal((await f.inbox()).length, 0);
  const installation = await f.record();
  await f.reopen(); assert.equal((await f.record()).installation_generation, installation.installation_generation);
  const result = await f.tick(at);
  assert.equal(result.invoked, 2); assert.equal(result.failed, 0, JSON.stringify(result));
  assert.equal(f.calls(), 1); assert.equal((await f.tick(at)).invoked, 0);
  const items = await f.inbox();
  assert.deepEqual(items.map(item => item.summary).sort(), ["今天的汇总", "复习第一章"].sort());
  assert.ok(items.every(item => item.url === `/projects/${f.project.project_id}/plugins/${f.id}`));
  const db = f.scheduleDb();
  assert.equal(getScheduleReminder(db, reminder.reminderId), null);
  assert.equal(getScheduledOperation(db, operation.scheduleId)?.state, "completed");
  assert.equal(listScheduledOperationOccurrences(db, operation.scheduleId)[0]?.state, "succeeded");
});

for (const outcome of ["failed", "unknown"] as const) test(`SYS-15-D2: actual scheduled dependency ${outcome} keeps its outcome and never replays unknown work`, { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = new Date(Date.now() + 1000).toISOString();
  f.execute(async () => { throw new ActionError(outcome === "unknown" ? "actions.outcome_unknown" : "actions.execution_failed", "External failure"); });
  const created = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "run" }, inbox: true, repeat: "daily" });
  await f.tick(at);
  const db = f.scheduleDb(), run = getScheduledOperation(db, created.scheduleId)!;
  assert.equal(listScheduledOperationOccurrences(db, run.id)[0]?.state, outcome);
  if (outcome === "unknown") {
    assert.equal(run.state, "needs_review"); assert.equal((await f.inbox()).length, 0);
    await f.tick(new Date(Date.parse(at) + 86400000).toISOString()); assert.equal(f.calls(), 1);
  } else { assert.equal(run.state, "enabled"); assert.equal((await f.inbox()).length, 1); }
});

test("RAC-1803 a timed operation's result past the 100000 units a notification body takes is cut at a whole character and still reaches the Inbox", { timeout: 60_000 }, async t => {
  // 50000 🟢 (U+1F7E2, two units each) are 100000 units, which the notification service takes as a body; 50001 are one character past it
  // (apps/local-host/src/plugin-notification-service.ts:39-41), which it refused, rolling the delivery back with the occurrence left running and
  // nothing in the Inbox. Whole characters within 99999 units are 49999 🟢 (99998 units), then 「…」. A cut by units would keep half of the 50000th 🟢.
  const f = await scheduleRuntimeFixture(t), at = new Date(Date.now() + 1000).toISOString();
  await assertNoFeedWakeup(f);
  f.execute(async (_caller, input) => ({ text: "🟢".repeat((input as { text: string }).text === "over" ? 50_001 : 50_000) }));
  const over = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "over" }, inbox: true });
  await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "edge" }, inbox: true });
  assert.equal((await f.tick(at)).failed, 0, "neither notice is refused");
  const bodies = (await f.inbox()).map(item => item.body ?? "");
  assert.deepEqual(bodies.map(body => body.length).sort((a, b) => a - b), [99_999, 100_000], "both notices reach the Inbox, the longer result cut within 100000 units");
  assert.ok(bodies.includes("🟢".repeat(50_000)), "a result of exactly 100000 units is delivered whole");
  assert.ok(bodies.includes("🟢".repeat(49_999) + "…"), "a longer one keeps its whole characters within 99999 units and ends with 「…」");
  assert.equal(listScheduledOperationOccurrences(f.scheduleDb(), over.scheduleId)[0]?.state, "succeeded", "the longer result's run is recorded as done");
});

test("RAC-1803 a timed operation whose result is only blanks still reaches the Inbox, named by its operation", { timeout: 60_000 }, async t => {
  // The notification service refuses a body that trims to nothing (plugin-notification-service.ts:39-41), and " \n " is not empty, so
  // `text || "操作已结束"` (runtime-wakeups.ts:79) kept it and the delivery rolled back like an overlong one. A blank result is now empty: the body
  // is 「操作已结束」 and the success title falls back to the operation's name.
  const f = await scheduleRuntimeFixture(t), at = new Date(Date.now() + 1000).toISOString();
  await assertNoFeedWakeup(f);
  f.execute(async () => ({ text: " \n " }));
  const created = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "x" }, inbox: true });
  assert.equal((await f.tick(at)).failed, 0, "the notice is not refused");
  assert.deepEqual((await f.inbox()).map(item => [item.title, item.body]), [["定时笔记：汇总", "操作已结束"]], "the notice names the operation and says it finished");
  assert.equal(listScheduledOperationOccurrences(f.scheduleDb(), created.scheduleId)[0]?.state, "succeeded", "the run is recorded as done");
});

test("BL-schedule-view-refresh-followups a wakeup tells Schedule's pages once: the Host after a round that succeeded, Schedule itself after one that failed", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t);
  await assertNoFeedWakeup(f);
  const count = watchSelfRefresh(t, f.home, f.project.project_id);
  // A reminder rings: the Host tells the pages once the scheduler accepted the receipt, and Schedule adds no second notice.
  const at = new Date(Date.now() + 1000).toISOString();
  await f.sdk.invoke(reminderActions.add, { at, text: "交周报" });
  const beforeRing = await count(SCHEDULE_PLUGIN_ID);
  assert.equal((await f.tick(at)).invoked, 1);
  assert.equal(await count(SCHEDULE_PLUGIN_ID), beforeRing + 1, "a wakeup that succeeded is told once");
  // A conversation task's round fails (this Home has no model) and writes why: Schedule tells the pages itself, once.
  const person = { actor_id: "web-user", project_id: f.project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const due = new Date(Date.now() + 60_000).toISOString();
  const waitSelfCount = async (target: number) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (await count(SCHEDULE_PLUGIN_ID) >= target) return await count(SCHEDULE_PLUGIN_ID);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return await count(SCHEDULE_PLUGIN_ID);
  };
  const beforeCreate = await count(SCHEDULE_PLUGIN_ID);
  const { task } = await f.client.invoke(person, scheduleActions.createTask, { title: "晨报", instructions: "看", repeat: "none", at: due }) as { task: { task_id: string; next_due_at: string } };
  // createTask carries a subject, so ShellEvents verifies it through Schedule's ExtensionHost reader asynchronously.
  const beforeRound = await waitSelfCount(beforeCreate + 1);
  assert.equal(beforeRound, beforeCreate + 1, "creating the task told the pages once");
  await f.tick(task.next_due_at!);
  assert.equal(getScheduleConversationTask(f.scheduleDb(), task.task_id)!.turns.at(-1)!.kind, "system");
  assert.equal(await waitSelfCount(beforeRound + 1), beforeRound + 1, "a wakeup that failed is told once");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await count(SCHEDULE_PLUGIN_ID), beforeRound + 1, "no second invalidation arrives for the failed wakeup");
});

test("BL-schedule-view-refresh-followups C-09 a wakeup that throws tells its topics and task; one cancelled or stripped of its authority tells nothing", async () => {
  const told: unknown[] = [], unused = () => { throw new Error("unexpected service call"); };
  const db = memoryPluginDatabase(SCHEDULE_DATABASE.schema, ["p1"]);
  const started = await createSchedulePlugin().start({ project_id: "p1", install_id: "install-schedule", requireGrant() {}, services: {
    actions: { dependencies: {}, invoke: unused }, database: db,
    due: { register: () => ({ entry_key: "k", due_at: new Date().toISOString() }), cancel: () => false },
    installations: { list: () => [], get: () => undefined }, notifications: { deliver: unused, send: unused },
    ui: { invalidate: (target: unknown) => { told.push(target); } },
    background: { keep: () => ({ done: Promise.resolve(), cancel() {} }) },
  } } as never);
  if (started.kind !== "app") throw new Error("expected app contribution");
  const wakeup = started.actions!.find(item => item.capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY)!;
  const input = { job_id: "job-1", plugin_id: SCHEDULE_PLUGIN_ID, capability_id: SCHEDULE_TASK_WAKEUP_CAPABILITY, object_ref: "sct_1", due_at: "2026-12-01T00:00:00.000Z" };
  const caller = (extra: Record<string, unknown> = {}) => ({ actor_id: "scheduler", project_id: "p1", audience: "plugin", principal: { kind: "plugin", plugin_uuid: SCHEDULE_PLUGIN_ID },
    plugin_install_id: "install-schedule", permissions: [], signal: new AbortController().signal, beforeEffect: async () => {}, ...extra }) as never;
  try {
    // The scheduler holds no such job: the wakeup throws, and the pages are told what a round would have changed.
    await assert.rejects(async () => wakeup.handle(caller(), input), { code: "actions.forbidden" });
    assert.deepEqual(told, [{ topics: ["self", "search", "overview"], subjects: [{ kind: "schedule_task", id: "sct_1" }] }]);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(async () => wakeup.handle(caller({ signal: cancelled.signal }), input), { code: "actions.forbidden" });
    await assert.rejects(async () => wakeup.handle(caller({ assert_authority_current: () => { throw new Error("authority withdrawn"); } }), input), { code: "actions.forbidden" });
    assert.equal(told.length, 1, "a cancelled or revoked wakeup tells no page");
  } finally { db.close(); }
});

test("the last weekly reminder receipt survives advancing the alarm and reopening", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t);
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const { reminderId } = await f.sdk.invoke(reminderActions.add, { at, text: "下一章", repeat: "weekly" });
  const jobId = getScheduleReminder(f.scheduleDb(), reminderId)!.jobId;
  assert.equal(f.jobs().get(jobId)?.last_wakeup, null);
  assert.equal((await f.tick(at)).failed, 0);
  await f.reopen();
  const job = f.jobs().get(jobId)!;
  assert.equal(job.next_due_at, new Date(Date.parse(at) + 7 * 86_400_000).toISOString());
  assert.partialDeepStrictEqual(job.last_wakeup, { job_id: jobId, due_at: at, status: "ok", detail: "delivered_to_inbox" });
});
