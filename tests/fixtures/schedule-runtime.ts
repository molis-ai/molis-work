import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionPluginScope, pluginInstallRecords, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { SCHEDULE_PLUGIN_ID, scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { LocalSqliteStorage, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./test-home.js";
import { createLocalFeedApplication } from "./feed-library.js";

interface OwnerOptions { name?: string; title?: string }

/** Opens Schedule's own WAL partition database for a project under a Home. */
export function openScheduleDatabase(home: string, projectId: string): LocalSqliteStorage {
  const scope = partitionPluginScope(home, projectId, SCHEDULE_PLUGIN_ID, SCHEDULE_PLUGIN_ID);
  return new LocalSqliteStorage(scope.libraryPath());
}

/** Fires the Home due timer at `at` and counts how many Schedule entries in `projectId` were due and settled. */
export async function fireScheduleDue(home: string, projectId: string, at: string | Date): Promise<{ invoked: number; failed: number; skipped: number }> {
  const target = at instanceof Date ? at : new Date(at);
  const services = runningPartitionPlatformServices(home);
  assert.ok(services, "Home PartitionPlatformServices must be running");
  const listDue = () => services.due.entries({ partition_id: projectId }).items
    .filter(entry => entry.plugin_id === SCHEDULE_PLUGIN_ID && Date.parse(entry.due_at) <= target.getTime());
  const before = listDue();
  await services.timer.fire(target);
  const still = new Set(listDue().map(entry => `${entry.entry_key}@${entry.due_at}`));
  let failed = 0;
  for (const entry of before) {
    if (still.has(`${entry.entry_key}@${entry.due_at}`)) failed += 1;
  }
  return { invoked: before.length - failed, failed, skipped: 0 };
}

/** A normal Runtime plugin consumes Schedule's public actions; the caller is the ordinary person, not a magic actor prefix. */
export function scheduledOwnerPlugin(options: OwnerOptions = {}) {
  const id = "c0e291ad-8f48-464e-b0b8-d86e558306a8";
  const action: ActionDefinition = { capability_id: "scheduled-owner.summarize", operation: "command", action: {
    title: options.title ?? "汇总", description: "汇总当前内容", local_id: "summarize", kind: "operation", effect: "local_write", scope: "project", audiences: ["plugin"], permissions: [], subject_kinds: [], scheduling: "concurrent",
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, output_schema: { type: "object" },
  } };
  const contexts: PluginStartContext[] = [];
  let calls = 0, execute: (caller: ActionExecutionContext, input: unknown) => Promise<unknown> = async (_caller, input) => input;
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name: options.name ?? "定时笔记",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [],
    capabilities: { provides: [] },
    actions: [action], artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } },
    async start(value) { contexts.push(value); return { actions: [{ ...action, handle: async (caller, input) => { calls++; return execute(caller, input); } }] }; } };
  const context = (projectId?: string) => { const value = contexts.findLast(item => item.project_id === projectId); assert.ok(value); return value; };
  return { id, definition, context, actions: (projectId?: string) => context(projectId).services!.actions!, calls: () => calls, execute: (handler: typeof execute) => { execute = handler; } };
}

export async function scheduleRuntimeFixture(t: TestContext, plugins: readonly string[] = ["feed", "inbox"].map(builtinPluginUuid), options: OwnerOptions = {}) {
  const owner = scheduledOwnerPlugin(options), { id, definition } = owner;
  const f = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } }), project = await f.createProject("Schedule public runtime", plugins);
  const client = f.host.actionClient(project.reference);
  const prepare = () => client.discover({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });
  await prepare(); owner.context(project.project_id);
  const store = () => f.host.withProject(project.reference, runtime => runtime.store);
  let ownStorage: LocalSqliteStorage | undefined;
  const closeScheduleDb = () => { if (ownStorage) { ownStorage.close(); ownStorage = undefined; } };
  t.after(closeScheduleDb);
  const scheduleDb = (): SqliteDatabase => {
    if (!ownStorage || !ownStorage.db.open) ownStorage = openScheduleDatabase(f.home, project.project_id);
    return ownStorage.db;
  };
  const person = { actor_id: "web-user", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["schedule:read", "schedule:write"] };
  /** One scheduled item as the person's page reads it. */
  const item = async (id: string) => (await client.invoke(person, scheduleActions.get, { id }) as { item: ScheduleItem }).item;
  // The installation is the Home's one (batch 109), read as this project sees it.
  const record = async () => pluginInstallRecords((await store()).db).list().find(row => row.plugin_id === id)!;
  const inbox = async () => {
    const feed = createLocalFeedApplication((await store()).db, undefined, project.project_id);
    // FBR-02: the directory carries metadata; delivery assertions read each notice's exact persisted body.
    return feed.snapshot(project.project_id).feed_items.filter(item => item.source_id === "plugin-notifications:" + SCHEDULE_PLUGIN_ID)
      .map(item => feed.getFeedItem(project.project_id, item.item_id));
  };
  return { ...f, project, id, client, prepare, store, scheduleDb, person, item, record, inbox, calls: owner.calls, execute: owner.execute,
    get sdk() { return owner.actions(project.project_id); },
    tick: async (at: string) => fireScheduleDue(f.home, project.project_id, new Date(Date.parse(at) + 1000)),
    reopen: async () => { closeScheduleDb(); await f.host.closeProject(project.reference); await prepare(); },
  };
}
