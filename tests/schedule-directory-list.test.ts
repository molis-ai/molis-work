import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createOwnScheduleJobs, createScheduleActionPorts, createScheduleRunsHandlers, scheduleManifest as manifest,
  scheduleRunsActions, SCHEDULE_DATABASE } from "@molis-ai/molis-work-plugin-schedule";

test("the directory follows enabled tasks' next due time and marks only a live execution", async t => {
  const db = openTestSqlite(":memory:"), now = () => new Date(2026, 8, 10, 8);
  t.after(() => db.close());
  db.exec(SCHEDULE_DATABASE.schema);
  const schedule = createOwnScheduleJobs(db, { now });
  const handlers = createScheduleRunsHandlers("isolated-test-project", { db, schedule, write: async (caller, run) => {
    await caller.beforeEffect();
    return run();
  } });
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "schedule", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  const tasks = createScheduleActionPorts({ db, schedule, now });
  const create = (title: string, hour: number) => tasks.createTask({ title, hour, minute: 0, instructions: "Read", notify_important: false });
  const later = create("Afternoon", 15), first = create("Morning", 10), paused = create("Paused", 9);
  tasks.setTaskEnabled(paused.task_id, false);
  const run = schedule.beginExecution(first.job_id!);
  assert.ok(run);
  const read = () => boundActions.invoke(scheduleRunsActions.directoryList, { limit: 5 });
  const morning = { id: first.task_id, title: "Morning" }, afternoon = { id: later.task_id, title: "Afternoon" };
  assert.deepEqual(await read(), { sections: [{ rows: [{ ...morning, state: "running" }, afternoon] }], more: 0 });
  run.finish();
  assert.deepEqual(await read(), { sections: [{ rows: [morning, afternoon] }], more: 0 });
});
