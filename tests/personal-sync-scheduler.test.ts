import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  molisWorkHostProjectReference, partitionPluginScope,
  pluginSyncDatabaseDeclaration, runningPartitionPlatformServices,
} from "@molis-ai/molis-work-app-local-host";
import { FEED_DATABASE, FEED_PLUGIN_ID, feedManifest, FeedOutRuleStore } from "@molis-ai/molis-work-plugin-feed";
import { SourcesModule, fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { createOwnScheduleJobs, SCHEDULE_DATABASE, SCHEDULE_PLUGIN_ID, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { applySqliteBaseline, openPartitionLibrary, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { personalSyncFixture } from "./fixtures/personal-sync-coordinator.js";
import { runtimePersonalSync } from "./fixtures/runtime-personal-sync.js";

function openScheduleLib(home: string, projectId: string) {
  const scope = partitionPluginScope(home, projectId, SCHEDULE_PLUGIN_ID, SCHEDULE_PLUGIN_ID);
  const declaration = pluginSyncDatabaseDeclaration(scheduleManifest, SCHEDULE_DATABASE);
  return openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), declaration),
  });
}

function openFeedLib(home: string, projectId: string) {
  const scope = partitionPluginScope(home, projectId, FEED_PLUGIN_ID, FEED_PLUGIN_ID);
  const declaration = pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE);
  return openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), declaration),
  });
}

test("D0347: received Feed and Schedule content stays disabled after Runtime restart and a scheduler wakeup", { timeout: 60_000 }, async t => {
  const f = personalSyncFixture(t), previous = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = previous; });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requests.push(String(input));
    return f.transport(input, init);
  });
  const project = await withMolisWorkProjectCatalog({ homeDirectory: f.homes[0] }, async catalog => {
    const created = await catalog.createProject({ display_name: "同步后的定时内容", actor_id: "alice" });
    for (const plugin_id of ["feed", "schedule"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "alice" });
    return created;
  });
  await withMolisWorkProjectCatalog({ homeDirectory: f.homes[1] }, async catalog => {
    await catalog.ensureSyncedProject({ project_id: project.project_id, display_name: project.display_name, actor_id: "alice" }, () => {});
    for (const plugin_id of ["feed", "schedule"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "alice" });
  });
  const source = await runtimePersonalSync(f.homes[0], f.space), target = await runtimePersonalSync(f.homes[1], f.space);
  f.closeWith(() => source.close()); f.closeWith(() => target.close());
  const sourceSchedule = openScheduleLib(f.homes[0], project.project_id);
  const feedScope = partitionPluginScope(f.homes[0], project.project_id, FEED_PLUGIN_ID, FEED_PLUGIN_ID);
  openFeedLib(f.homes[0], project.project_id).close();
  const sourceFeed = openSqliteConnection(feedScope.libraryPath());
  let ruleId = "";
  try {
    sourceSchedule.writer.prepare(`INSERT INTO schedule_conversation_tasks (task_id,title,instructions,hour,minute,notify_important,enabled,unread,job_id,last_run_at,last_error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run("sync-task", "跨设备提醒", "检查进展", 9, 0, 1, 1, 0, "origin-job", null, null, "2026-11-08T00:00:00.000Z", "2026-11-08T00:00:00.000Z");
    const db = fromProjectConnection(sourceFeed);
    ruleId = new FeedOutRuleStore(db).create(project.project_id, { name: "跨设备捕捉", match: { contains: "发布" }, enabled: true }).rule_id;
    new SourcesModule(db).commands.save({ project_id: project.project_id, source_id: "portable-source", kind: "github", definition_id: "github.notifications", sync_kind: "github", name: "跨设备来源", description: "只同步描述与历史", status: "active", enabled: true, origin: "molis_work", config: { connection_id: "this-device-only-connection" }, schedule: { mode: "interval", enabled: true, interval_minutes: 30, next_pull_at: null }, connection_ref: "this-device-only-reference", account_label: "This device", last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: "2026-11-08T00:00:00.000Z", updated_at: "2026-11-08T00:00:00.000Z" });
  } finally { sourceSchedule.close(); sourceFeed.close(); }
  await source.sync.run(); await target.sync.run();
  const selections = [feedManifest, scheduleManifest].flatMap(manifest => manifest.sync!.collections.map(collection => ({ plugin_uuid: manifest.plugin_uuid, collection_id: collection.id})));
  await source.sync.save({ ...source.sync.policy(), selections });
  for (let round = 0; round < 4; round++) { await source.sync.run(); await target.sync.run(); }
  assert.equal(source.sync.status().error, null); assert.equal(target.sync.status().error, null);
  const received = await target.withCatalog({ homeDirectory: f.homes[1] }, catalog => catalog.listProjects().find(item => item.project_id === project.project_id)!);
  const assertDisabled = (homeDir: string) => {
    const sched = openScheduleLib(homeDir, project.project_id);
    const feed = openSqliteConnection(partitionPluginScope(homeDir, project.project_id, FEED_PLUGIN_ID, FEED_PLUGIN_ID).libraryPath());
    try {
      const task = sched.reader.prepare("SELECT title,enabled,job_id FROM schedule_conversation_tasks WHERE task_id=?").get("sync-task") as { title: string; enabled: number; job_id: string | null };
      assert.equal(task.title, "跨设备提醒"); assert.equal(task.enabled, 0); assert.equal(task.job_id, null);
      const db = fromProjectConnection(feed);
      const rule = new FeedOutRuleStore(db).get(project.project_id, ruleId);
      assert.equal(rule.name, "跨设备捕捉"); assert.equal(rule.enabled, false);
      const imported = new SourcesModule(db).query.get(project.project_id, "portable-source");
      assert.equal(imported.name, "跨设备来源"); assert.equal(imported.enabled, false);
      assert.equal(imported.connection_ref, null); assert.deepEqual(imported.config, {}); assert.deepEqual(imported.schedule, { mode: "manual" });
      assert.equal((sched.reader.prepare("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id=?").get("sync-task") as { n: number }).n, 0);
    } finally { sched.close(); feed.close(); }
  };
  assertDisabled(f.homes[1]);
  target.sync.close();
  const reference = molisWorkHostProjectReference({ databasePath: received.database_path, projectId: project.project_id });
  await target.host.closeProject(reference);
  const beforeRequests = requests.length;
  await target.host.withProject(reference, async () => {
    const sched = openScheduleLib(f.homes[1], project.project_id);
    try {
      const jobs = createOwnScheduleJobs(sched.reader as unknown as Parameters<typeof createOwnScheduleJobs>[0]).list();
      assert.equal(jobs.filter(job => job.object_ref === "sync-task" || job.object_ref === ruleId || job.object_ref === "portable-source").length, 0, "received content registers no job after restart");
      const services = runningPartitionPlatformServices(f.homes[1]);
      assert.ok(services, "Home PartitionPlatformServices running");
      const dueEntries = services.due.entries({ partition_id: project.project_id }).items;
      const afterDue = new Date(Math.max(Date.now() + 2 * 86400_000, ...dueEntries.map(entry => Date.parse(entry.due_at))) + 1);
      await services.timer.fire(afterDue);
      assertDisabled(f.homes[1]);
    } finally { sched.close(); }
  }, { activatePlugins: true });
  assert.equal(requests.length, beforeRequests, "neither reopening nor the scheduler pulls received content before local opt-in");
});
