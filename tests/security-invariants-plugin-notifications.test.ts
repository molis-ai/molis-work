import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHostPermissions, createPluginPlatform, DEMO_PROJECT_ID, hostEnabledPlugins, LocalProjectDatabase, partitionPluginScope, seedDemoBoard, servicePermission } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PluginNotificationQueue } from "@molis-ai/molis-work-plugin-runtime";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { ensureStorageSpace, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { PluginDefinition, PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

const notice = { key: "one", title: "A reminder", summary: "Read the result", body: "The result is ready." };

function fixture(t: TestContext, projectId = DEMO_PROJECT_ID, options: { readonly permissionService?: true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "plugin-notifications-")), file = partitionDatabasePath(directory, projectId);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(directory);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, projectId);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  // With `permissionService`, the platform's services ask the Host's one permission service, as a Host's platform does (batch 113 P3); this
  // fixture's supervisors are the partition's enabled set. Without it, a platform answers from its installations' grants.
  const supervisors: Array<ReturnType<typeof createPluginPlatform>["supervisor"]> = [];
  const platforms: Array<ReturnType<typeof createPluginPlatform>> = [];
  const permissions = options.permissionService
    ? createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined, beside: () => supervisors }))
    : undefined;
  if (permissions) t.after(permissions.close);
  t.after(async () => {
    for (const platform of platforms) {
      await platform.closeCoordination();
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    }
    store.close(); rmSync(directory, { recursive: true, force: true });
  });
  const start = async (name: string, declare = true) => {
    const id = testPluginUuid(name);
    const scope = partitionPluginScope(directory, projectId, id, id);
    const platform = createPluginPlatform({ db: store.db, project_id: projectId, actor_id: "tester", actions,
      home: testPluginPlatformHome(directory, () => null), partitionScope: scope,
      ...permissions ? { servicePermits: servicePermission(() => permissions.service, projectId) } : {},
      artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
    supervisors.push(platform.supervisor);
    platforms.push(platform);
    let services: PluginHostServices, work: (caller: ActionExecutionContext) => Promise<void> = async () => {};
    const command: ActionDefinition = { capability_id: name + ".deliver", operation: "command", action: {
      title: "Deliver", description: "Deliver a notification with a business record", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"],
      permissions: declare ? ["notifications:write"] : [], scheduling: "concurrent", subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
    const query: ActionDefinition = { ...command, capability_id: name + ".read", operation: "query", action: { ...command.action, kind: "query" } };
    const serial: ActionDefinition = { ...command, capability_id: name + ".serial", action: { ...command.action, scheduling: undefined } };
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: ["storage:private", "example:read", "example:write", ...declare ? ["notifications:write"] : []].map(permission => ({ permission, reason: "Store and deliver" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [command, query, serial],
      databases: { partition: { version: 1, read_permission: "example:read", write_permission: "example:write", schema: `CREATE TABLE ${name}_notes (text TEXT NOT NULL);` } } },
      async start(context) { services = context.services!; return { actions: [command, query, serial].map(action => ({ ...action, handle: async caller => { await work(caller); return {}; } })) }; } };
    const report = await platform.start([preinstalledEntry(platform, definition)]); assert.deepEqual(report.failed, []);
    const installation = () => platform.runtime.list().find(record => record.plugin_id === id)!;
    return { id, installation, get database() { return services.database!; }, get notifications() { return services.notifications; },
      invoke: (execute: typeof work, caller: Partial<ActionCallContext> = {}, mode: "command" | "query" | "serial" = "command") => {
        work = execute;
        return actions.client.invoke({ actor_id: "tester", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notifications:write"], ...caller },
          mode === "query" ? query : mode === "serial" ? serial : command, {});
      },
      count: () => {
        const db = openSqliteConnection(scope.libraryPath(), { readonly: true });
        try { return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${name}_notes`).get() as { n: number }).n); }
        finally { db.close(); }
      },
      stop: () => platform.runtime.stop(installation().install_id),
    };
  };
  // The person turns a platform service off for one plugin in this partition, in the permission service (C-09).
  const turnOff = (pluginId: string, permission: string) => permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId },
    { scope: { kind: "partition", partitionId: projectId }, subjectKey: `plugin:${pluginId}`, capability: capability.service(permission), enabled: false });
  // The notification is the platform's queue row until a receiver takes it; no project host runs here, so none does.
  return { start, turnOff, queued: () => new PluginNotificationQueue(store.db).pending(projectId) };
}

test("SLIM-20-L1o the real sender preserves plugin-owned notification fields and their idempotency key", async t => {
  const f = fixture(t), sender = await f.start("notifier");
  const input = { key: "k".repeat(301), title: "t".repeat(201), summary: "s".repeat(1001), body: "字".repeat(100_001) };
  await sender.invoke(async () => {
    for (const created of [true, false]) {
      const receipt = await sender.notifications!.send(input);
      assert.equal(receipt.created, created);
    }
  });
  const rows = f.queued();
  assert.equal(rows.length, 1);
  const { key, title, summary, body } = rows[0]!;
  assert.deepEqual({ key, title, summary, body }, input);
});

test("SYS-15-N1: a Runtime notification commits after its business record and deduplicates by sender key", async t => {
  const f = fixture(t), a = await f.start("notifier");
  let first: Awaited<ReturnType<NonNullable<typeof a.notifications>["send"]>> | undefined, second: Awaited<ReturnType<NonNullable<typeof a.notifications>["send"]>> | undefined;
  await a.invoke(async caller => {
    await a.database.transaction(caller.beforeEffect, tx => { tx.run("INSERT INTO notifier_notes VALUES ('kept')"); });
    first = await a.notifications!.send(notice);
    second = await a.notifications!.send(notice);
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
  await a.invoke(async caller => {
    await assert.rejects(a.database.transaction(caller.beforeEffect, tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('rollback')"); throw new Error("rollback");
    }), /rollback/);
    await assert.rejects(a.database.transaction(caller.beforeEffect, async tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('async')");
    }), { code: "actions.async_required", message: "Plugin database transactions must be synchronous" });
  });
  const controller = new AbortController();
  await assert.rejects(a.invoke(async caller => {
    await a.database.transaction(caller.beforeEffect, tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('cancelled')"); controller.abort();
    });
    await a.notifications!.send(notice);
  }, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(a.count(), 0); assert.deepEqual(f.queued(), []);
});

test("SYS-15-N2: notification clients reject foreign targets, borrowed clients and stopped installations", async t => {
  const f = fixture(t), a = await f.start("notifier"), b = await f.start("another");
  const other = fixture(t, "another-project"), elsewhere = await other.start("notifier");
  await a.invoke(async () => {
    await assert.rejects(a.notifications!.send({ ...notice, open_plugin_id: "9a903d36-2794-4606-886d-299f0c0e6422" }), { code: "actions.input_invalid" });
    await assert.rejects(b.notifications!.send(notice), { code: "actions.forbidden" });
    await assert.rejects(elsewhere.notifications!.send(notice), { code: "actions.forbidden" });
    await a.notifications!.send(notice);
  });
  await a.stop();
  await assert.rejects(b.invoke(async () => { await a.notifications!.send({ ...notice, key: "after-stop" }); }), { code: "actions.forbidden" });
  void a.notifications!.send({ ...notice, key: "after-stop-stray" });
  assert.equal(f.queued().length, 1, "only the foreign, borrowed and stopped calls were refused; the one real delivery is queued");
});

test("SYS-15-N2: turned off by the person, unauthorized, query and serial notification calls are refused", async t => {
  const f = fixture(t, DEMO_PROJECT_ID, { permissionService: true }), a = await f.start("notifier"), undeclared = await f.start("absent", false);
  // Batch 113 P3 (总规范 §5.9 统筹口径二十四, 统筹 12-05): the service is handed to every enabled plugin, declared or not, and each call asks the
  // permission service. The person turns notifications:write off for this plugin: its delivery is refused and nothing is queued.
  assert.ok(undeclared.notifications, "handed to an enabled plugin whether it declares it or not");
  await f.turnOff(undeclared.id, "notifications:write");
  await assert.rejects(undeclared.invoke(async () => { await undeclared.notifications!.send(notice); }), { code: "plugin.grant_denied" });
  assert.deepEqual(f.queued(), [], "turned off: nothing queued");
  const send = async () => { await a.notifications!.send(notice); };
  await assert.rejects(a.invoke(send, { permissions: [] }), { code: "actions.forbidden" });
  await assert.rejects(a.invoke(send, {}, "query"), { code: "actions.forbidden" });
  await assert.rejects(a.invoke(send, {}, "serial"), { code: "actions.forbidden" });
  assert.deepEqual(f.queued(), []);
});

test("PR-09 / P1-09: notifications.send awaits scope.caller.beforeEffect() and queues nothing when revoked", async t => {
  const { pluginNotificationsFor } = await import("../apps/local-host/dist/plugin-notification-service.js");
  const { runInPluginAction } = await import("@molis-ai/molis-work-plugin-runtime");
  const directory = mkdtempSync(join(tmpdir(), "plugin-notifications-pr09-"));
  const file = partitionDatabasePath(directory, DEMO_PROJECT_ID);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(directory);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const id = testPluginUuid("pr09-notifier");
  const manifest = {
    plugin_uuid: id, name: "pr09-notifier", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }],
    permissions: [{ permission: "notifications:write", reason: "notify" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  };
  const context = {
    install_id: "pr09-install", plugin_id: id, installation_generation: "1",
    grants: ["notifications:write"], requireGrant: () => {},
  } as never;
  const record = { install_id: "pr09-install", plugin_id: id, installation_generation: "1", state: "running" } as never;
  const client = pluginNotificationsFor(manifest, context, store.db, DEMO_PROJECT_ID, () => {}, () => record)!;

  let beforeEffectCalls = 0;
  const definition: ActionDefinition = {
    capability_id: "pr09-notifier.deliver", operation: "command",
    action: {
      title: "Deliver", description: "Deliver", kind: "operation", effect: "local_write",
      scope: "project", audiences: ["user"], permissions: ["notifications:write"], scheduling: "concurrent",
      subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" },
    },
  };
  const caller = {
    actor_id: "tester", project_id: DEMO_PROJECT_ID, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["notifications:write"],
    signal: new AbortController().signal,
    beforeEffect: async () => {
      beforeEffectCalls += 1;
      await new Promise<void>(resolve => queueMicrotask(resolve));
      throw new Error("REVOKED_BEFORE_NOTIFY");
    },
  };
  await assert.rejects(
    runInPluginAction({ install_id: "pr09-install", installation_generation: "1", definition, caller }, () => client.send(notice)),
    /REVOKED_BEFORE_NOTIFY/,
  );
  assert.equal(beforeEffectCalls, 1);
  assert.deepEqual(new PluginNotificationQueue(store.db).pending(DEMO_PROJECT_ID), []);
});

test("P1-09 notifications.send awaits caller.beforeEffect before writing or flushing", async t => {
  const f = fixture(t), a = await f.start("notifier");
  const events: string[] = [];
  await assert.rejects(
    a.invoke(async () => {
      await a.notifications!.send(notice);
    }, {
      validate_authority: async () => {
        events.push("beforeEffect");
        throw new ActionError("actions.forbidden", "revoked during beforeEffect", { text_key: "common.error.forbidden" });
      },
    }),
    { code: "actions.forbidden" },
  );
  assert.deepEqual(events, ["beforeEffect"], "send() must await beforeEffect()");
  assert.deepEqual(f.queued(), [], "refused beforeEffect() writes zero notifications");
});
});
