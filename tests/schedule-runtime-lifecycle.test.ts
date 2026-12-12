import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test from "node:test";
import { pluginInstallRecords, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";

import { createOwnScheduleJobs, SCHEDULE_PLUGIN_ID, scheduleActions, SCHEDULE_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-schedule";
import { openTestHome } from "./fixtures/test-home.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { fireScheduleDue, openScheduleDatabase } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// The real settings endpoint returns after withdrawing the activation, not merely after hiding its UI.
test("SYS-15-S7: new projects enable Schedule; settings stop its Runtime, preserve tasks and restore the same installation", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Schedule lifecycle");
  const withHostCatalog = f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
  assert.ok(await withHostCatalog({ homeDirectory: f.home }, catalog => catalog.listProjectPlugins(project.project_id).includes(builtinPluginUuid("schedule"))));
  const caller = { actor_id: "web-user", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const client = typedActionClient(f.host.actionClient(project.reference));
  const created = await client.invoke(caller, scheduleActions.createTask, { title: "Morning brief", instructions: "Summarize supplied facts", time: "08:30" });
  const store = await f.host.withProject(project.reference, runtime => runtime.store), records = pluginInstallRecords(store.db);
  const before = records.list().find(record => record.plugin_id === SCHEDULE_PLUGIN_ID)!;
  assert.equal(before.state, "running");
  const scheduleStorage = openScheduleDatabase(f.home, project.project_id);
  t.after(() => scheduleStorage.close());
  const jobs = createOwnScheduleJobs(scheduleStorage.db), job = jobs.get(created.task.job_id!)!;
  const change = async (method: string) => method === "DELETE"
    ? f.web.delete(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(f.web, project.project_id) })
    : f.web.post(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(f.web, project.project_id) });
  await change("DELETE");
  // Per-partition plugins stop their instance in this partition (leaving the Home install record "installed" so other partitions keep running) and clear this partition's due entries.
  assert.equal(records.get(before.install_id)!.state, "installed");
  assert.equal(runningPartitionPlatformServices(f.home)!.due.entries({ partition_id: project.project_id }).items.filter(entry => entry.plugin_id === SCHEDULE_PLUGIN_ID).length, 0);
  assert.ok(!(await client.discover(caller)).some(view => view.provider.plugin_id === SCHEDULE_PLUGIN_ID && view.availability.available));
  const due = new Date(Date.parse(job.next_due_at) + 1000);
  assert.equal((await fireScheduleDue(f.home, project.project_id, due)).invoked, 0, "a stopped owner is never claimed");
  assert.equal(jobs.get(job.job_id)!.next_due_at, job.next_due_at, "pausing does not consume a due occurrence");
  assert.equal(createLocalFeedApplication(store.db, undefined, project.project_id).snapshot(project.project_id).feed_items.length, 0);
  await f.host.closeProject(project.reference);
  assert.ok(!(await client.discover(caller)).some(view => view.provider.plugin_id === SCHEDULE_PLUGIN_ID && view.availability.available), "reopening reads the persisted disabled membership");
  await change("POST");
  const restored = await f.host.withProject(project.reference, runtime => pluginInstallRecords(runtime.store.db).get(before.install_id));
  assert.equal(restored!.state, "running"); assert.equal(restored!.installation_generation, before.installation_generation);
  const listed = await client.invoke(caller, scheduleActions.list, {});
  assert.deepEqual(listed.tasks.map(task => task.task_id), [created.task.task_id]);
  assert.equal(listed.tasks[0]!.enabled, true);
});
