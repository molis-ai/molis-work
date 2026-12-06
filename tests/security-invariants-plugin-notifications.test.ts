import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHostPermissions, createPluginPlatform, DEMO_PROJECT_ID, hostEnabledPlugins, LocalProjectDatabase, seedDemoBoard, registerHostCode, servicePermission } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PluginNotificationQueue } from "@molis-ai/molis-work-plugin-runtime";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { PluginDatabaseTransaction, PluginDefinition, PluginHostServices, PluginNotificationReceipt } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

const notice = { key: "one", title: "A reminder", summary: "Read the result", body: "The result is ready." };

function fixture(t: TestContext, projectId = DEMO_PROJECT_ID, options: { readonly permissionService?: true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "plugin-notifications-")), file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, projectId);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  // With `permissionService`, the platform's services ask the Host's one permission service, as a Host's platform does (batch 113 P3); this
  // platform's supervisor is the partition's enabled set. Without it, a platform with no Home answers from its installations' grants.
  let supervisor: ReturnType<typeof createPluginPlatform>["supervisor"] | undefined;
  const permissions = options.permissionService
    ? createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, homePlugins: () => undefined, beside: () => supervisor ? [supervisor] : [] }))
    : undefined;
  if (permissions) t.after(permissions.close);
  const platform = createPluginPlatform({ db: store.db, project_id: projectId, actor_id: "tester", actions, home: null,
    ...permissions ? { servicePermits: servicePermission(() => permissions.service, projectId) } : {},
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  supervisor = platform.supervisor;
  t.after(async () => {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    store.close(); rmSync(directory, { recursive: true, force: true });
  });
  const start = async (name: string, declare = true) => {
    const id = testPluginUuid(name);
    let services: PluginHostServices, work: (caller: ActionExecutionContext) => Promise<void> = async () => {};
    const command: ActionDefinition = { capability_id: name + ".deliver", version: 1, operation: "command", action: {
      title: "Deliver", description: "Deliver a notification with a business record", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"],
      permissions: declare ? ["notifications:write"] : [], scheduling: "concurrent", subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
    const query: ActionDefinition = { ...command, capability_id: name + ".read", operation: "query", action: { ...command.action, kind: "query" } };
    const serial: ActionDefinition = { ...command, capability_id: name + ".serial", action: { ...command.action, scheduling: undefined } };
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name, version: "1.0.0", kind: "app",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: ["storage:private", "example:read", "example:write", ...declare ? ["notifications:write"] : []].map(permission => ({ permission, reason: "Store and deliver" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [command, query, serial],
      databases: { project: { version: 1, read_permission: "example:read", write_permission: "example:write", schema: `CREATE TABLE ${name}_notes (text TEXT NOT NULL);` } } },
      async start(context) { services = context.services!; return { kind: "app", actions: [command, query, serial].map(action => ({ ...action, handle: async caller => { await work(caller); return {}; } })) }; } };
    const report = await platform.start([{ definition: registerHostCode(definition) }]); assert.deepEqual(report.failed, []);
    const installation = () => platform.runtime.list().find(record => record.plugin_id === id)!;
    return { id, installation, get database() { return services.project_database!; }, get notifications() { return services.notifications; },
      invoke: (execute: typeof work, caller: Partial<ActionCallContext> = {}, mode: "command" | "query" | "serial" = "command") => {
        work = execute;
        return actions.client.invoke({ actor_id: "tester", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notifications:write"], ...caller },
          mode === "query" ? query : mode === "serial" ? serial : command, {});
      },
      count: () => Number((store.db.prepare(`SELECT COUNT(*) AS n FROM ${name}_notes`).get() as { n: number }).n),
      stop: () => platform.runtime.stop(installation().install_id),
    };
  };
  // The person turns a platform service off for one plugin in this partition, in the permission service (C-09).
  const turnOff = (pluginId: string, permission: string) => permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId },
    { scope: { kind: "partition", partitionId: projectId }, subjectKey: `plugin:${pluginId}`, capability: capability.service(permission), enabled: false });
  // The notification is the platform's queue row until a receiver takes it; no project host runs here, so none does.
  return { start, turnOff, queued: () => new PluginNotificationQueue(store.db).pending(projectId) };
}

test("SLIM-20-L1o the real sender transaction preserves plugin-owned notification fields and their idempotency key", async t => {
  const f = fixture(t), sender = await f.start("notifier");
  const input = { key: "k".repeat(301), title: "t".repeat(201), summary: "s".repeat(1001), body: "字".repeat(100_001) };
  await sender.invoke(async caller => {
    for (const created of [true, false]) {
      const receipt = await sender.database.transaction(caller.beforeEffect, tx => sender.notifications!.deliver(tx, input));
      assert.equal(receipt.created, created);
      await receipt.settle();
    }
  });
  const rows = f.queued();
  assert.equal(rows.length, 1);
  const { key, title, summary, body } = rows[0]!;
  assert.deepEqual({ key, title, summary, body }, input);
});

test("SYS-15-N1: a Runtime notification and business record commit together and deduplicate", async t => {
  const f = fixture(t), a = await f.start("notifier");
  let first: PluginNotificationReceipt | undefined, second: PluginNotificationReceipt | undefined;
  await a.invoke(async caller => {
    first = await a.database.transaction(caller.beforeEffect, tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('kept')"); return a.notifications!.deliver(tx, notice);
    });
    await first.settle();
    second = await a.database.transaction(caller.beforeEffect, tx => a.notifications!.deliver(tx, notice));
    await second.settle();
  });
  assert.equal(a.count(), 1); assert.equal(first!.created, true); assert.equal(second!.created, false); assert.equal(first!.notification_id, second!.notification_id);
  const queued = f.queued();
  assert.equal(queued.length, 1, "the same key is the same notification");
  const [row] = queued;
  assert.deepEqual([row!.notification_id, row!.sender_plugin_id, row!.open_plugin_id, row!.key, row!.title, row!.summary, row!.body],
    [first!.notification_id, a.id, a.id, notice.key, notice.title, notice.summary, notice.body]);
  assert.equal(row!.sender_install_id, a.installation().install_id); assert.equal(row!.sender_generation, a.installation().installation_generation);
});

test("SYS-15-N1: rollback, async writes and cancellation leave neither notification nor business record", async t => {
  const f = fixture(t), a = await f.start("notifier");
  let receipt: PluginNotificationReceipt | undefined;
  await a.invoke(async caller => {
    await assert.rejects(a.database.transaction(caller.beforeEffect, tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('rollback')"); receipt = a.notifications!.deliver(tx, notice); throw new Error("rollback");
    }), /rollback/);
    await assert.rejects(receipt!.settle(), /回滚/);
    await assert.rejects(a.database.transaction(caller.beforeEffect, async tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('async')"); a.notifications!.deliver(tx, notice);
    }), /同步/);
  });
  const controller = new AbortController();
  await assert.rejects(a.invoke(async caller => {
    await a.database.transaction(caller.beforeEffect, tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('cancelled')"); a.notifications!.deliver(tx, notice); controller.abort();
    });
  }, { signal: controller.signal }));
  assert.equal(a.count(), 0); assert.deepEqual(f.queued(), []);
});

test("SYS-15-N2: notification transactions and clients reject foreign, copied and ended handles", async t => {
  const f = fixture(t), a = await f.start("notifier"), b = await f.start("another");
  const other = fixture(t, "another-project"), elsewhere = await other.start("notifier");
  let retained: PluginDatabaseTransaction | undefined, receipt: PluginNotificationReceipt | undefined;
  await a.invoke(async caller => {
    receipt = await a.database.transaction(caller.beforeEffect, tx => {
      retained = tx;
      assert.throws(() => a.notifications!.deliver(tx, { ...notice, open_plugin_id: "9a903d36-2794-4606-886d-299f0c0e6422" }), { code: "actions.input_invalid" });
      assert.throws(() => b.notifications!.deliver(tx, notice), { code: "actions.forbidden" });
      assert.throws(() => elsewhere.notifications!.deliver(tx, notice), { code: "actions.forbidden" });
      assert.throws(() => a.notifications!.deliver({ ...tx }, notice), { code: "actions.forbidden" });
      return a.notifications!.deliver(tx, notice);
    });
    assert.throws(() => a.notifications!.deliver(retained!, notice), { code: "actions.forbidden" });
  });
  await assert.rejects(b.invoke(async () => { await receipt!.settle(); }), { code: "actions.forbidden" });
  await a.stop(); await assert.rejects(receipt!.settle(), { code: "actions.forbidden" });
  assert.equal(f.queued().length, 1, "only the copied, foreign and ended handles were refused; the one real delivery is queued");
});

test("SYS-15-N2: turned off by the person, unauthorized, query and serial notification calls are refused", async t => {
  const f = fixture(t, DEMO_PROJECT_ID, { permissionService: true }), a = await f.start("notifier"), undeclared = await f.start("absent", false);
  // Batch 113 P3 (总规范 §5.9 统筹口径二十四, 统筹 12-05): the service is handed to every enabled plugin, declared or not, and each call asks the
  // permission service. The person turns notifications:write off for this plugin: its delivery is refused and nothing is queued.
  assert.ok(undeclared.notifications, "handed to an enabled plugin whether it declares it or not");
  await f.turnOff(undeclared.id, "notifications:write");
  await assert.rejects(undeclared.invoke(async caller => { await undeclared.database.transaction(caller.beforeEffect, tx => undeclared.notifications!.deliver(tx, notice)); }));
  assert.deepEqual(f.queued(), [], "turned off: nothing queued");
  const deliver = async (caller: ActionExecutionContext) => { await a.database.transaction(caller.beforeEffect, tx => a.notifications!.deliver(tx, notice)); };
  await assert.rejects(a.invoke(deliver, { permissions: [] }));
  await assert.rejects(a.invoke(deliver, {}, "query"));
  await assert.rejects(a.invoke(deliver, {}, "serial"), { code: "actions.forbidden" });
  assert.deepEqual(f.queued(), []);
});
