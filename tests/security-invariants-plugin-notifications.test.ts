import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHostPermissions, createPluginPlatform, DEMO_PROJECT_ID, hostEnabledPlugins, LocalProjectDatabase, partitionPluginScope, runningPartitionPlatformServices, seedDemoBoard, servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PersonNotices, withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { tellReminder } from "../apps/local-host/dist/notifications/reminders.js";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { NOTIFICATION_HOME_TABLES } from "@molis-ai/molis-work-service-notifications";
import { ensureStorageSpace, openHomeBlockDatabase, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { PluginDefinition, PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
import { openTestHome } from "./fixtures/test-home.js";

const KIND = "result", notice = { channel_id: KIND, key: "one", title: "A reminder", body: "The result is ready." };
const channels = [{ channel_id: KIND, name: "Results", description: "A result is ready", recommended: "gentle" as const }];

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
    const serial: ActionDefinition = { ...command, capability_id: name + ".serial", action: { ...command.action, permissions: [], scheduling: undefined } };
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      ...(declare ? { notifications: { channels } } : {}),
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
  const told = () => withPersonNotices(directory, false, ({ all }) => all.current()) ?? [];
  const remind = (plugin_id: string, id: string) => withPersonNotices(directory, true, notices => tellReminder(notices, { partition_id: projectId, plugin_id, install_id: plugin_id, entry_key: id, due_at: "2026-12-24T09:00:00.000Z",
    late: false, source: "plugin", title: "周报", open: { surface: plugin_id, id } }));
  return { home: directory, start, turnOff, told, remind };
}

test("SLIM-20-L1o the person's words are kept whole; who says it, where and at which level is the platform's word", async t => {
  const f = fixture(t), sender = await f.start("notifier");
  const input = { channel_id: KIND, key: "k".repeat(301), title: "t".repeat(1001), body: "字".repeat(100_001), open: { surface: sender.id, id: "result-1", title: "名".repeat(1001) } };
  await sender.invoke(async () => {
    const outcomes: string[] = [];
    for (const forged of [{}, { level: "strong", owner_id: "system.platform", partition_id: "elsewhere", install_id: "another" }]) outcomes.push((await sender.notifications!.send({ ...input, ...forged })).outcome);
    assert.deepEqual(outcomes, ["new", "same"]);
  });
  const [row, ...more] = f.told();
  assert.equal(more.length, 0);
  assert.deepEqual([row!.owner_id, row!.install_id, row!.partition_id, row!.channel_id, row!.level, row!.waits, row!.object_id],
    [sender.id, sender.installation().install_id, DEMO_PROJECT_ID, KIND, "gentle", undefined, "result-1"]);
  assert.deepEqual([row!.content.text, row!.content.detail, row!.content.open], [{ literal: input.title }, { literal: input.body }, { ...input.open, project_id: DEMO_PROJECT_ID }]);
});

test("SYS-15-N1: a notification follows its committed business record, once for a key, news again in other words, and is over when its object is", async t => {
  const f = fixture(t), a = await f.start("notifier"), b = await f.start("another"), about = (plugin: string) => ({ ...notice, open: { surface: plugin, id: "42", title: "周报" } });
  await a.invoke(async () => {
    await a.database.transaction(tx => { tx.run("INSERT INTO notifier_notes VALUES ('kept')"); });
    const first = await a.notifications!.send(about(a.id)), again = await a.notifications!.send(about(a.id)), changed = await a.notifications!.send({ ...about(a.id), body: "Another result." });
    assert.deepEqual([first.outcome, again.outcome, changed.outcome, first.notification_id === again.notification_id, first.notification_id === changed.notification_id], ["new", "same", "changed", true, true]);
  });
  await b.invoke(async () => { await b.notifications!.send(about(b.id)); });
  assert.equal(a.count(), 1);
  // One thing about the object is over, then the object is, its reminder with it.
  f.remind(a.id, "42");
  await a.invoke(async () => { await a.notifications!.send({ ...about(a.id), key: "unsure:1" }); await a.notifications!.settle({ id: "42", key_prefix: "unsure:" }); });
  assert.deepEqual(f.told().filter(row => row.owner_id === a.id).map(row => row.key.split(":")[0]).sort(), ["own", "reminder"]);
  await assert.rejects(a.invoke(async () => { await a.notifications!.settle({ id: "42", key_prefix: "" }); }), { code: "actions.input_invalid" });
  await a.invoke(async () => { await a.notifications!.settle({ id: "42" }); });
  assert.deepEqual(f.told().map(row => row.owner_id), [b.id], "another plugin's about an object of the same id stands");
});

test("what a plugin says waits for the person counts until the plugin takes it down, seen or not and however long; news does not", async t => {
  const f = fixture(t), a = await f.start("notifier"), open = { surface: a.id, id: "42", title: "周报" }, asks = { ...notice, key: "asks", open, waits: true as const };
  const seen = (now?: () => Date) => { const db = openHomeBlockDatabase(f.home, NOTIFICATION_HOME_TABLES); try { return new PersonNotices(db, now).all.current().map(({ key, state, waits }) => [key, state, waits]); } finally { db.close(); } };
  await a.invoke(async () => {
    for (const wrong of [{ waits: false }, { waits: "yes" }, { open: undefined }]) await assert.rejects(a.notifications!.send({ ...asks, ...wrong } as never), { code: "actions.input_invalid" }, JSON.stringify(wrong));
    for (const one of [asks, { ...notice, key: "news", open }]) await a.notifications!.send(one);
  });
  for (const { notification_id } of f.told()) withPersonNotices(f.home, false, notices => notices.settle({ notice_id: notification_id }, "seen"));
  assert.deepEqual(seen(), [["own:asks", "seen", true]]);
  assert.deepEqual(seen(() => new Date(Date.now() + 30 * 86_400_000)), [["own:asks", "seen", true]]);
  // The person has done it; should it wait for them once more under the same key, it is said again.
  await a.invoke(async () => { await a.notifications!.settle({ id: "42" }); });
  assert.deepEqual(seen(), []);
  await a.invoke(async () => { assert.equal((await a.notifications!.send(asks)).outcome, "changed"); });
  assert.deepEqual(seen(), [["own:asks", "new", true]]);
});

test("S-notification-source a plugin says something only under a kind it declares, in its own words", async t => {
  const f = fixture(t), a = await f.start("notifier");
  await a.invoke(async () => {
    for (const channel_id of ["other", "reminder", "confirm", "", undefined]) await assert.rejects(a.notifications!.send({ ...notice, channel_id } as never), { code: "plugin.notification_channel_not_declared" }, String(channel_id));
    for (const title of [{ key: "workbench.notification.kind-confirm" }, { key: "another.title" }]) await assert.rejects(a.notifications!.send({ ...notice, title }), { code: "ui.text_ref_invalid" }, title.key);
    for (const wrong of [{ key: " " }, { title: " " }, { body: "" }, { open: { surface: a.id, id: "", title: "周报" } }, { open: { surface: a.id, id: "1", title: " " } }, { open: { surface: a.id, id: "1" } as never }]) await assert.rejects(a.notifications!.send({ ...notice, ...wrong }), { code: "actions.input_invalid" }, JSON.stringify(wrong));
    await a.notifications!.send({ ...notice, title: { key: `${a.id}.ready`, args: [] } });
  });
  assert.deepEqual(f.told().map(row => row.content.text), [{ owner: a.id, key: `${a.id}.ready`, args: [] }]);
});

test("SYS-15-N1: rollback, async writes and cancellation leave neither notification nor business record", async t => {
  const f = fixture(t), a = await f.start("notifier");
  await a.invoke(async () => {
    await assert.rejects(a.database.transaction(tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('rollback')"); throw new Error("rollback");
    }), /rollback/);
    await assert.rejects(a.database.transaction(async tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('async')");
    }), { code: "actions.async_required", message: "Plugin database transactions must be synchronous" });
  });
  const controller = new AbortController();
  await assert.rejects(a.invoke(async () => {
    await a.database.transaction(tx => {
      tx.run("INSERT INTO notifier_notes VALUES ('cancelled')"); controller.abort();
    });
    await a.notifications!.send(notice);
  }, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(a.count(), 0); assert.deepEqual(f.told(), []);
});

test("SYS-15-N1: what is taken down is what was asked to be told before it, whichever call is let through first; nothing when it is refused", async t => {
  const f = fixture(t), a = await f.start("notifier"), about = (id: string, key = id) => ({ ...notice, key, open: { surface: a.id, id, title: "周报" } });
  /** A call whose own check, from inside its work on, is done only when `go` says so. */
  const slow = async (work: () => Promise<unknown>) => {
    const asked = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
    let inside = false;
    const done = a.invoke(async () => { inside = true; await work(); }, { validate_authority: async () => { if (inside) { asked.resolve(); await go.promise; } } });
    done.catch(() => undefined);
    // Refused before it came to its check, it fails here instead of being waited for.
    await Promise.race([asked.promise, done]);
    return { done, go };
  };
  const send = (id: string, key?: string) => () => a.notifications!.send(about(id, key)), settle = (id: string) => () => a.notifications!.settle({ id }), now = async (work: () => Promise<unknown>) => { await a.invoke(async () => { await work(); }); };
  const told = () => f.told().map(row => row.key).sort();

  const over = await slow(send("1")), other = await slow(send("2"));
  await now(settle("1"));
  over.go.resolve(); other.go.resolve(); await over.done; await other.done;
  assert.deepEqual(told(), ["own:2"], "told too late: only what is about the other object stands");

  const taking = await slow(settle("2"));
  await now(send("2", "2-next"));
  taking.go.resolve(); await taking.done;
  assert.deepEqual(told(), ["own:2-next"], "what was told after it was asked stands");

  const telling = await slow(send("3")), refused = await slow(settle("3"));
  refused.go.reject(new ActionError("actions.forbidden", "revoked", { text_key: "common.error.forbidden" }));
  await assert.rejects(refused.done, { code: "actions.forbidden" });
  telling.go.resolve(); await telling.done;
  assert.deepEqual(told(), ["own:2-next", "own:3"], "refused, it takes nothing down");

  const again = await slow(settle("3"));
  await now(send("3"));
  again.go.resolve(); await again.done;
  assert.deepEqual(told(), ["own:2-next"], "the same said once more is not news: it goes too");
});

test("SYS-15-N2: notification clients reject foreign targets, borrowed clients and stopped installations", async t => {
  const f = fixture(t), a = await f.start("notifier"), b = await f.start("another");
  const other = fixture(t, "another-project"), elsewhere = await other.start("notifier");
  await a.invoke(async () => {
    await assert.rejects(a.notifications!.send({ ...notice, open: { surface: "9a903d36-2794-4606-886d-299f0c0e6422", id: "1", title: "周报" } }), { code: "actions.input_invalid" });
    await assert.rejects(b.notifications!.send(notice), { code: "actions.forbidden" });
    await assert.rejects(elsewhere.notifications!.send(notice), { code: "actions.forbidden" });
    for (const client of [b, elsewhere]) await assert.rejects(client.notifications!.settle({ id: "1" }), { code: "actions.forbidden" });
    await a.notifications!.send(notice);
  });
  await a.stop();
  await assert.rejects(b.invoke(async () => { await a.notifications!.send({ ...notice, key: "after-stop" }); }), { code: "actions.forbidden" });
  await assert.rejects(b.invoke(async () => { await a.notifications!.settle({ id: "1" }); }), { code: "actions.forbidden" });
  void a.notifications!.send({ ...notice, key: "after-stop-stray" });
  assert.equal(f.told().length, 1, "only the foreign, borrowed and stopped calls were refused");
});

test("SYS-15-N2: turned off by the person, unauthorized, query and serial notification calls are refused", async t => {
  const f = fixture(t, DEMO_PROJECT_ID, { permissionService: true }), a = await f.start("notifier"), undeclared = await f.start("absent", false);
  // Batch 113 P3 (总规范 §5.9 统筹口径二十四, 统筹 12-05): the service is handed to every enabled plugin, declared or not, and each call asks the
  // permission service. The person turns notifications:write off for this plugin: it is refused and nothing is told.
  assert.ok(undeclared.notifications, "handed to an enabled plugin whether it declares it or not");
  await f.turnOff(undeclared.id, "notifications:write");
  await assert.rejects(undeclared.invoke(async () => { await undeclared.notifications!.send(notice); }), { code: "plugin.grant_denied" });
  assert.deepEqual(f.told(), [], "turned off: nothing told");
  const send = async () => { await a.notifications!.send(notice); };
  await assert.rejects(a.invoke(send, { permissions: [] }), { code: "actions.forbidden" });
  await assert.rejects(a.invoke(send, {}, "query"), { code: "actions.forbidden" });
  await assert.rejects(a.invoke(send, {}, "serial"), { code: "actions.forbidden" });
  assert.deepEqual(f.told(), []);
  await a.invoke(async () => { await a.notifications!.send({ ...notice, open: { surface: a.id, id: "1", title: "周报" } }); });
  const settle = async () => { await a.notifications!.settle({ id: "1" }); };
  await assert.rejects(a.invoke(settle, {}, "query"), { code: "actions.forbidden" });
  assert.equal(f.told().length, 1, "a query changes nothing");
  // Taking down one's own tells nothing: an action that deletes the object does it, and still once the person turned the telling off.
  await f.turnOff(a.id, "notifications:write");
  await assert.rejects(a.invoke(send), { code: "actions.plugin_permission" });
  await a.invoke(settle, {}, "serial");
  assert.deepEqual(f.told(), []);
});

test("PR-09 / P1-09: notifications.send awaits scope.caller.beforeEffect() and tells nothing when revoked", async t => {
  const { pluginNotificationsFor } = await import("../apps/local-host/dist/notifications/plugins.js");
  const { runInPluginAction } = await import("@molis-ai/molis-work-plugin-runtime");
  const directory = mkdtempSync(join(tmpdir(), "plugin-notifications-pr09-"));
  ensureStorageSpace(directory);
  t.after(() => { rmSync(directory, { recursive: true, force: true }); });

  const id = testPluginUuid("pr09-notifier");
  const manifest = {
    plugin_uuid: id, name: "pr09-notifier", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }], notifications: { channels },
    permissions: [{ permission: "notifications:write", reason: "notify" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  };
  const context = {
    install_id: "pr09-install", plugin_id: id, installation_generation: "1",
    grants: ["notifications:write"], requireGrant: () => {},
  } as never;
  const record = { install_id: "pr09-install", plugin_id: id, installation_generation: "1", state: "running" } as never;
  const client = pluginNotificationsFor(manifest, context, directory, DEMO_PROJECT_ID, () => {}, () => record)!;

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
  assert.equal(withPersonNotices(directory, false, ({ all }) => all.current().length) ?? 0, 0);
});

test("P1-09 notifications.send awaits caller.beforeEffect before writing", async t => {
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
  assert.deepEqual(f.told(), [], "refused beforeEffect() writes zero notifications");
});

test("S-notification-source a due entry is told only under a kind the plugin declares, and what it told goes with its time", { timeout: 60_000 }, async t => {
  const id = testPluginUuid("timekeeper");
  const set: ActionDefinition = { capability_id: "timekeeper.set", operation: "command", action: { title: "Set a time", description: "Keep a time, or drop it", kind: "operation", effect: "local_write", scope: "project",
    audiences: ["user"], permissions: ["storage:private"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name: "timekeeper", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "storage:private", reason: "Keep times" }], notifications: { channels }, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [set],
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE IF NOT EXISTS times (id TEXT PRIMARY KEY);" } } },
    async start({ services }) {
      return { actions: [{ ...set, handle: (_caller, input) => {
        const { entry_key, due_at } = input as { entry_key: string; due_at?: string };
        if (due_at) services!.due!.register({ entry_key, due_at }); else services!.due!.cancel(entry_key);
        return {};
      } }], onDue: async ({ entry_key }) => ({ reminder: { title: entry_key, ...(entry_key === "unnamed" ? {} : { channel_id: entry_key }) } }) };
    } };
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } }), project = await home.createProject("Times"), client = home.host.actionClient(project.reference);
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["storage:private"] };
  await client.discover(person);
  const change = (input: object) => client.invoke(person, set, input), due_at = new Date(Date.now() + 60_000).toISOString(), wrong = ["another", "confirm", "reminder", "unnamed"];
  for (const entry_key of [KIND, ...wrong]) await change({ entry_key, due_at });
  const services = runningPartitionPlatformServices(home.home)!;
  await services.timer.fire(new Date(Date.parse(due_at) + 1000));
  const told = () => (withPersonNotices(home.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === id).map(row => [row.channel_id, row.level, row.content.text]);
  assert.deepEqual(told(), [[KIND, "gentle", { literal: KIND }]]);
  assert.deepEqual(services.due.entries({ partition_id: project.project_id }).items.filter(entry => entry.plugin_id === id).map(entry => entry.entry_key).sort(), wrong, "a refused answer leaves its time to be tried again");
  await change({ entry_key: KIND });
  assert.deepEqual(told(), []);
});
