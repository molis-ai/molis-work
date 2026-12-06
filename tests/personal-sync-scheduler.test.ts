import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalPersonalSync } from "@molis-ai/molis-work-app-local-host";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalProjectDatabase, molisWorkHostProjectReference, scheduleServiceFor } from "@molis-ai/molis-work-app-local-host";
import { feedManifest, FeedOutRuleStore } from "@molis-ai/molis-work-plugin-feed";
import { SourcesModule, fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { personalSyncFixture } from "./fixtures/personal-sync-coordinator.js";
import { runtimePersonalSync } from "./fixtures/runtime-personal-sync.js";

test("SYNC-PERF-01 the automatic scheduler makes no Billing rounds over ten simulated idle minutes", async t => {
  const home = mkdtempSync(join(tmpdir(), 'idle-sync-scheduler-'));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const requests: string[] = [];
  let notices = 0;
  const client = new LocalPersonalSync({home, spaceId: space.spaceId, endpoint: 'https://sync.example.test', registrations: [],
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'fixture' },
    fetch: async url => {
      const path = new URL(String(url));
      requests.push(path.pathname + path.search);
      return Response.json({format: 1, policy: {spaceId: space.spaceId, revision: 0, selections: []}, heads: [],
        quota: path.searchParams.get('quota') === '0' ? null : {limitBytes: 10, usedBytes: 0}});
    },
  }, {home,check(){},projectJournals:new Set(),available:()=>"",changed(){notices++;}});
  t.after(() => {client.close(); rmSync(home, {recursive: true, force: true});});
  await client.run();
  assert.deepEqual(requests, ['/v1/round']);
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const run = t.mock.method(client, 'run');
  await client.setDevice(true);
  assert.equal(run.mock.callCount(), 1);
  await run.mock.calls[0]!.result;
  const initialNotices = notices;
  assert.ok(initialNotices>0);
  const minutes = 10;
  for (let elapsed = 0; elapsed < minutes * 60_000; elapsed += 15_000) {
    const seen = run.mock.callCount();
    t.mock.timers.tick(15_000);
    if (run.mock.callCount() > seen) await run.mock.calls[seen]!.result;
  }
  assert.equal(run.mock.callCount(), 7);
  assert.equal(notices,initialNotices,"SYNC-PERF-02 idle rounds must not wake UI readers");
  assert.deepEqual(requests.slice(1), Array(7).fill('/v1/round?quota=0'));
  assert.equal(client.status().error, null);
});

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
    for (const plugin_id of ["feed", "schedule"]) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "alice" });
    return created;
  });
  await withMolisWorkProjectCatalog({ homeDirectory: f.homes[1] }, async catalog => {
    await catalog.ensureSyncedProject({ project_id: project.project_id, display_name: project.display_name, actor_id: "alice" }, () => {});
    for (const plugin_id of ["feed", "schedule"]) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "alice" });
  });
  const source = await runtimePersonalSync(f.homes[0], f.space), target = await runtimePersonalSync(f.homes[1], f.space);
  f.closeWith(() => source.close()); f.closeWith(() => target.close());
  const sourceStore = new LocalProjectDatabase(project.database_path);
  let ruleId = "";
  try {
    sourceStore.db.prepare(`INSERT INTO schedule_conversation_tasks (task_id,title,instructions,hour,minute,notify_important,enabled,archived,unread,job_id,last_run_at,last_error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run("sync-task", "跨设备提醒", "检查进展", 9, 0, 1, 1, 0, 0, "origin-job", null, null, "2026-11-08T00:00:00.000Z", "2026-11-08T00:00:00.000Z");
    const db = fromProjectConnection(sourceStore.db);
    ruleId = new FeedOutRuleStore(db).create(project.project_id, { name: "跨设备捕捉", match: { contains: "发布" }, enabled: true }).rule_id;
    new SourcesModule(db).commands.save({ project_id: project.project_id, source_id: "portable-source", kind: "github", definition_id: "github.notifications", sync_kind: "github", name: "跨设备来源", description: "只同步描述与历史", status: "active", enabled: true, origin: "molis_work", config: { connection_id: "this-device-only-connection" }, schedule: { mode: "interval", enabled: true, interval_minutes: 30, next_pull_at: null }, connection_ref: "this-device-only-reference", account_label: "This device", last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: "2026-11-08T00:00:00.000Z", updated_at: "2026-11-08T00:00:00.000Z" });
  } finally { sourceStore.close(); }
  await source.sync.run(); await target.sync.run();
  const selections = [feedManifest, scheduleManifest].flatMap(manifest => manifest.sync!.collections.map(collection => ({ plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher.publisher_id, publisher_signature: manifest.publisher.signature, collection_id: collection.id, schema_version: collection.schema_version })));
  await source.sync.save({ ...source.sync.policy(), selections });
  for (let round = 0; round < 4; round++) { await source.sync.run(); await target.sync.run(); }
  assert.equal(source.sync.status().error, null); assert.equal(target.sync.status().error, null);
  const received = await target.withCatalog({ homeDirectory: f.homes[1] }, catalog => catalog.listProjects().find(item => item.project_id === project.project_id)!);
  const assertDisabled = (store: Pick<LocalProjectDatabase, "db">) => {
    const task = store.db.prepare("SELECT title,enabled,job_id FROM schedule_conversation_tasks WHERE task_id=?").get("sync-task") as { title: string; enabled: number; job_id: string | null };
    assert.equal(task.title, "跨设备提醒"); assert.equal(task.enabled, 0); assert.equal(task.job_id, null);
    const db = fromProjectConnection(store.db);
    const rule = new FeedOutRuleStore(db).get(project.project_id, ruleId);
    assert.equal(rule.name, "跨设备捕捉"); assert.equal(rule.enabled, false);
    const imported = new SourcesModule(db).query.get(project.project_id, "portable-source");
    assert.equal(imported.name, "跨设备来源"); assert.equal(imported.enabled, false);
    assert.equal(imported.connection_ref, null); assert.deepEqual(imported.config, {}); assert.deepEqual(imported.schedule, { mode: "manual" });
    assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id=?").get("sync-task") as { n: number }).n, 0);
  };
  const beforeRestart = new LocalProjectDatabase(received.database_path);
  try { assertDisabled(beforeRestart); } finally { beforeRestart.close(); }
  target.sync.close();
  const reference = molisWorkHostProjectReference({ databasePath: received.database_path, projectId: project.project_id });
  await target.host.closeProject(reference);
  const beforeRequests = requests.length;
  await target.host.withProject(reference, async runtime => {
    const scheduler = scheduleServiceFor(runtime.store.db), jobs = scheduler.list();
    assert.equal(jobs.filter(job => job.object_ref === "sync-task" || job.object_ref === ruleId || job.object_ref === "portable-source").length, 0, "received content registers no job after restart");
    // Cross the daily task, the 30-minute source and every existing maintenance due point.
    const afterDue = new Date(Math.max(Date.now() + 2 * 86400_000, ...jobs.filter(job => job.enabled).map(job => Date.parse(job.next_due_at))) + 1);
    const result = await scheduler.tick(afterDue);
    assert.equal(result.failed, 0, "the maintenance wakeup still succeeds");
    assertDisabled(runtime.store);
  }, { activatePlugins: true });
  assert.equal(requests.length, beforeRequests, "neither reopening nor the scheduler pulls received content before local opt-in");
});
