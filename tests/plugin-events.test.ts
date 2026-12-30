import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventCrashDefinition, EVENT_BOARD, EVENT_SOURCE, EVENT_SUBSCRIBER } from './fixtures/plugin-event-crash.js';
import type {
  PluginContribution,
  PluginDefinition,
  PluginEventDeliveryContext,
  PluginEventDeliveryFailure,
  PluginEventRecord,
  PluginEventsRepository,
  PluginManifest,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginEventError } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { buildEventContract, ledBy, PLUGIN_EVENTS_SCHEMA_SQL, PluginEventBus, PluginRuntime, PluginSupervisor, SqlitePluginEventsRepository, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginEventsRepository } from "@molis-ai/molis-work-plugin-runtime/testing";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

const BOARD = "board-events";

interface EventSpec {
  type: string;
  version: number;
  validate?: (payload: unknown) => unknown;
}

interface SubscribeSpec {
  type: string;
  version: number;
  from: string[];
}

function view(pluginId: string): UiPageContribution {
  return {
    descriptor: {
      contribution_id: `${pluginId}.main`,
      kind: "primary-page",
      label: "main",
      slots: [],
    },
  };
}

function eventPlugin(input: {
  id: string;
  publishes?: EventSpec[];
  subscribes?: SubscribeSpec[];
  onEvent?: (event: PluginEventRecord, context: PluginEventDeliveryContext) => void | Promise<void>;
  failUntil?: number;
}): { definition: PluginDefinition; starts: () => number } {
  const publishes = input.publishes ?? [];
  const subscribes = input.subscribes ?? [];
  const manifest: PluginManifest = {
    plugin_uuid: input.id,
    name: input.id,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${input.id}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Main" }],
    },
    ...(publishes.length > 0 || subscribes.length > 0
      ? {
        events: {
          publishes: publishes.map((item) => ({
            event_type_id: item.type,
            type_version: item.version,
          })),
          subscribes: subscribes.map((item) => ({
            event_type_id: item.type,
            type_version: item.version,
            from_plugin_ids: item.from,
          })),
        },
      }
      : {}),
  };

  let starts = 0;
  const definition: PluginDefinition = {
    manifest,
    event_types: publishes.map((item) => ({
      event_type_id: item.type,
      type_version: item.version,
      validate: item.validate ?? ((payload: unknown) => payload),
    })),
    async start() {
      starts += 1;
      if (input.failUntil !== undefined && starts <= input.failUntil) {
        throw new Error(`${input.id} 启动失败`);
      }
      const contribution: PluginContribution = {
        views: [view(input.id)],
        ...(subscribes.length > 0 ? { onEvent: input.onEvent ?? (() => {}) } : {}),
      };
      return contribution;
    },
    async stop() {},
  };
  return { definition, starts: () => starts };
}

function harness(definitions: PluginDefinition[], repository: PluginEventsRepository = new MemoryPluginEventsRepository(), board = BOARD) {
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const bus = new PluginEventBus({ projectId: board, lifecycle: supervisor, repository });
  const failures: PluginEventDeliveryFailure[] = [];
  bus.observeFailures((failure) => failures.push(failure));
  return {
    runtime,
    supervisor,
    repository,
    bus,
    failures,
    start: () => supervisor.start(definitions.map((definition) => ({ definition }))),
    publish: (pluginId: string, type: string, version: number, payload: unknown) => {
      const installId = supervisor.state(pluginId)?.install_id;
      assert.ok(installId, `${pluginId} 应已安装`);
      return bus.publish(
        { project_id: board, plugin_id: pluginId, install_id: installId },
        { event_type_id: type, type_version: version, payload },
      );
    },
  };
}

/**
 * Two instances of one partition over one log, joined the way the Host joins them:
 * what one bus accepts is offered to the other.
 */
function partitionInstances(left: PluginDefinition[], right: PluginDefinition[], rightBoard = BOARD) {
  const repository = new MemoryPluginEventsRepository();
  const first = harness(left, repository), second = harness(right, repository, rightBoard);
  first.bus.observeAccepted(record => second.bus.offer(record));
  second.bus.observeAccepted(record => first.bus.offer(record));
  return [first, second] as const;
}

const FILES = "4d58cf59-d69d-4fb8-8bfe-246a66520f93";
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const BYSTANDER = "3d7fefc4-e312-411b-8b31-a7cbce2450e4";
const CHANGED = `${CODING}.file-changed`;

test("a shared plugin definition validates events with the publishing project's current worker", async t => {
  const { gitManifest, GIT_FILE_CHANGED_EVENT } = await import("@molis-ai/molis-work-plugin-git");
  const { installHostUiText } = await import("@molis-ai/molis-work-app-local-host");
  const { PREINSTALLED_LIST } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { codePackageDefinition } = await import("../apps/local-host/dist/installed-code-definition.js");
  const { preinstalledRelease } = await import("../apps/local-host/dist/preinstalled-packages.js");
  const { standaloneExtensionHost, closeStandaloneExtensionHost } = await import("../apps/local-host/dist/extension-host/extension-host.js");
  installHostUiText();
  const home = mkdtempSync(join(tmpdir(), "event-workers-"));
  t.after(async () => {
    await closeStandaloneExtensionHost(home);
    rmSync(home, { recursive: true, force: true });
  });
  const entry = PREINSTALLED_LIST.find(item => item.manifest.plugin_uuid === gitManifest.plugin_uuid)!;
  const definition = codePackageDefinition(preinstalledRelease(entry), { host: () => standaloneExtensionHost(home) });
  const contract = buildEventContract(definition);
  const plugin_id = gitManifest.plugin_uuid;
  const installation = { install_id: crypto.randomUUID(), installation_generation: crypto.randomUUID(), manifest_digest: "test", holds: () => false };
  const project = (project_id: string) => {
    const context: PluginStartContext = { ...installation, plugin_id, project_id, provider_id: plugin_id,
      deployment: "local", grants: [], requireGrant() { assert.fail("no grants expected"); } };
    const bus = new PluginEventBus({
      projectId: project_id,
      repository: new MemoryPluginEventsRepository(),
      lifecycle: {
        manifest: () => gitManifest, contract: () => contract, generation: () => 1,
        installation: () => ({ ...installation, running: true }), enabledPluginIds: () => [], ensureStarted: async () => undefined,
      },
    });
    const publish = (paths: unknown) => bus.publish({ project_id, plugin_id, install_id: context.install_id }, {
      event_type_id: GIT_FILE_CHANGED_EVENT, type_version: 1, payload: { workspace_id: "one", operation_id: "changed", paths },
    });
    return { start: () => definition.start(context), stop: () => definition.stop!(context), publish };
  };
  const a = project("a"), b = project("b");
  await a.start();
  await b.start();
  assert.equal(a.publish([]).ref.sequence, 1);
  assert.equal(b.publish([]).ref.sequence, 1);
  await b.stop();
  // Keep the bus identity valid to exercise the adapter itself. It must not borrow A's worker.
  assert.throws(() => b.publish([]), { code: "plugin.event_payload_invalid" });
  assert.equal(a.publish([]).ref.sequence, 2);
  assert.throws(() => a.publish(null), { code: "plugin.event_payload_invalid" });
  await b.start();
  await a.stop();
  assert.equal(b.publish([]).ref.sequence, 2);
  await a.start();
  assert.equal(a.publish([]).ref.sequence, 3);
  await a.stop();
  await b.stop();
});

test("an event reaches its declared subscriber and nobody else", async () => {
  const received: unknown[] = [];
  const bystanderSaw: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: (event) => {
      received.push(event.payload);
    },
  });
  const bystander = eventPlugin({
    id: BYSTANDER,
    subscribes: [{ type: `${BYSTANDER}.other`, version: 1, from: [CODING] }],
    onEvent: (event) => {
      bystanderSaw.push(event.payload);
    },
  });

  const rig = harness([coding.definition, files.definition, bystander.definition]);
  await rig.start();
  const result = rig.publish(CODING, CHANGED, 1, { path: "src/a.ts" });
  assert.equal(result.accepted, true);
  assert.equal(result.ref.sequence, 1);

  await rig.bus.drain();
  assert.deepEqual(received, [{ path: "src/a.ts" }]);
  assert.deepEqual(bystanderSaw, []);
});

test("events from one source arrive in publication order", async () => {
  const seen: number[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: async (event) => {
      const payload = event.payload as { index: number };
      await new Promise((resolve) => setTimeout(resolve, payload.index === 0 ? 8 : 0));
      seen.push(payload.index);
    },
  });

  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  for (let index = 0; index < 4; index += 1) rig.publish(CODING, CHANGED, 1, { index });
  await rig.bus.drain();

  assert.deepEqual(seen, [0, 1, 2, 3], "慢的第一条不能被后面的插队");
});

test("a subscriber that is not running is started on delivery", async () => {
  const received: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: (event) => {
      received.push(event.payload);
    },
    failUntil: 1,
  });

  const rig = harness([coding.definition, files.definition]);
  const report = await rig.start();
  assert.deepEqual(report.failed.map((state) => state.plugin_id), [FILES]);

  rig.publish(CODING, CHANGED, 1, { path: "src/b.ts" });
  await rig.bus.drain();

  assert.deepEqual(received, [{ path: "src/b.ts" }], "投递时应懒激活失败过的订阅者");
  assert.equal(rig.supervisor.state(FILES)?.status, "running");
});

test("a subscriber that cannot start keeps the event pending and reports why", async () => {
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    failUntil: 99,
  });

  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { path: "src/c.ts" });
  await rig.bus.drain();

  assert.equal(rig.failures.length, 1);
  assert.equal(rig.failures[0]?.code, "plugin.subscriber_start_failed");
  assert.equal(rig.failures[0]?.subscriber_plugin_id, FILES);

  const cursors = rig.bus.cursors(BOARD, FILES);
  assert.equal(cursors.length, 1);
  assert.equal(cursors[0]?.delivered_sequence, 0, "未成功投递不能推进游标");
  assert.equal(cursors[0]?.state, "retry_wait");
  assert.equal(rig.bus.log(BOARD).length, 1, "事件仍保留在日志里");
});

test("a later event cannot acknowledge an earlier activation failure", async () => {
  const seen: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    failUntil: 2, onEvent: event => { seen.push(event.payload); } });
  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { index: 1 });
  rig.publish(CODING, CHANGED, 1, { index: 2 });
  await rig.bus.drain();
  assert.deepEqual(seen, []);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]?.delivered_sequence, 0);
  await rig.bus.resume(BOARD); await rig.bus.drain();
  assert.deepEqual(seen, [{ index: 1 }, { index: 2 }]);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]?.delivered_sequence, 2);
  await rig.bus.resume(BOARD); await rig.bus.drain();
  assert.equal(seen.length, 2);
});

test("a restart replays what the subscriber never acknowledged, exactly once", async () => {
  const received: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });

  const flaky = { fail: true };
  const files: PluginDefinition = {
    ...eventPlugin({
      id: FILES,
      subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    }).definition,
    async start() {
      if (flaky.fail) throw new Error("Files 启动失败");
      return {
        views: [view(FILES)],
        onEvent: (event: PluginEventRecord) => {
          received.push(event.payload);
        },
      };
    },
  };

  const rig = harness([coding.definition, files]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { path: "src/d.ts" });
  rig.publish(CODING, CHANGED, 1, { path: "src/e.ts" });
  await rig.bus.drain();
  assert.deepEqual(received, []);

  flaky.fail = false;
  await rig.supervisor.restart(FILES);
  await rig.bus.resume(BOARD);
  await rig.bus.drain();

  assert.deepEqual(received, [{ path: "src/d.ts" }, { path: "src/e.ts" }]);

  await rig.bus.resume(BOARD);
  await rig.bus.drain();
  assert.equal(received.length, 2, "重复 resume 不应重投已确认的事件");
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]?.delivered_sequence, 2);
});

test("a failing handler does not block the next event and is reported", async () => {
  const seen: number[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: (event) => {
      const payload = event.payload as { index: number };
      if (payload.index === 0) throw new Error("处理失败");
      seen.push(payload.index);
    },
  });

  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { index: 0 });
  rig.publish(CODING, CHANGED, 1, { index: 1 });
  await rig.bus.drain();

  assert.deepEqual(seen, [1]);
  assert.equal(rig.failures[0]?.code, "plugin.subscriber_handler_failed");
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]?.delivered_sequence, 2);
});

test("a failed delivering write cannot acknowledge an event whose handler never ran", async () => {
  const seen: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: event => { seen.push(event.payload); } });
  const rig = harness([coding.definition, files.definition]); await rig.start();
  const save = rig.repository.saveCursor.bind(rig.repository); let unavailable = true;
  rig.repository.saveCursor = record => {
    if (unavailable && record.state === "delivering") { unavailable = false; throw new Error("storage unavailable"); }
    save(record);
  };
  rig.publish(CODING, CHANGED, 1, { path: "not-lost.txt" }); await rig.bus.drain();
  assert.deepEqual(seen, []);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.delivered_sequence, 0);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.state, "retry_wait");
  await rig.bus.resume(BOARD); await rig.bus.drain();
  assert.deepEqual(seen, [{ path: "not-lost.txt" }]);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.delivered_sequence, 1);
});

test("publishing is refused outside the Plugin's own declared contract", async () => {
  const coding = eventPlugin({
    id: CODING,
    publishes: [{
      type: CHANGED,
      version: 1,
      validate: (payload) => {
        const value = payload as { path?: unknown };
        if (typeof value?.path !== "string") throw new Error("path 必须是字符串");
        return value;
      },
    }],
  });
  const rig = harness([coding.definition]);
  await rig.start();

  const cases: Array<[string, () => void, string]> = [
    ["未声明的版本", () => rig.publish(CODING, CHANGED, 2, { path: "a" }), "plugin.event_not_declared"],
    ["别人的命名空间", () => rig.publish(CODING, `${FILES}.refreshed`, 1, {}), "plugin.event_type_not_owned"],
    ["宿主保留前缀", () => rig.publish(CODING, "host.shutdown", 1, {}), "plugin.event_type_reserved"],
    ["校验器拒绝", () => rig.publish(CODING, CHANGED, 1, { path: 42 }), "plugin.event_payload_invalid"],
  ];
  for (const [label, run, code] of cases) {
    assert.throws(
      run,
      (error: unknown) => isPluginEventError(error) && error.code === code,
      label,
    );
  }
  assert.equal(rig.bus.log(BOARD).length, 0, "被拒绝的发布不应进入日志");
  // SLIM-20-L1r: the registered publisher owns this payload, including its final characters.
  const payload = { path: "x".repeat(20_000) + "末尾" };
  rig.publish(CODING, CHANGED, 1, payload);
  assert.deepEqual(rig.bus.log(BOARD).map(record => record.payload), [payload]);
});

test("a Plugin whose event validators disagree with its Manifest never runs", async () => {
  const broken: PluginDefinition = {
    ...eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] }).definition,
    event_types: [],
  };
  const rig = harness([broken]);
  const report = await rig.start();

  assert.deepEqual(report.running, []);
  assert.equal(report.failed[0]?.code, "plugin.event_type_missing");
  assert.equal(report.failed[0]?.plugin_id, CODING);
  assert.equal(report.failed[0]?.text_key, "common.error.invalid");
});

test("revoking a Plugin drops what was queued for its old enablement", async () => {
  const received: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: (event) => {
      received.push(event.payload);
    },
  });

  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { path: "src/f.ts" });
  rig.supervisor.revoke(FILES);
  await rig.bus.drain();

  assert.deepEqual(received, [], "已撤销启用的插件不应再收到旧世代的事件");
  assert.equal(rig.bus.log(BOARD).length, 1, "事件本身仍然留在日志里");
});

test("publish refuses foreign boards, stale installs and stopped publishers", async () => {
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const rig = harness([coding.definition]); await rig.start();
  const install = rig.supervisor.installation(CODING)!;
  const input = { event_type_id: CHANGED, type_version: 1, payload: {} };
  for (const identity of [ { project_id: 'elsewhere', plugin_id: CODING, install_id: install.install_id }, { project_id: BOARD, plugin_id: CODING, install_id: 'old' } ]) {
    assert.throws(() => rig.bus.publish(identity, input), { code: 'plugin.event_identity_invalid' });
  }
  await rig.runtime.stop(install.install_id);
  assert.throws(() => rig.publish(CODING, CHANGED, 1, {}), { code: 'plugin.event_identity_invalid' });
  assert.deepEqual(rig.bus.log(BOARD), []);
});

test("a revoked delivery has its own identity, refuses late effects and never acknowledges success", async () => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let writes = 0;
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: async (_event, context) => {
    assert.equal(context.actor_id, 'plugin:' + FILES);
    assert.equal(context.installation_generation, rig.supervisor.installation(FILES)!.installation_generation);
    entered.resolve(); await finish.promise; context.beforeEffect(); writes++;
  } });
  const rig = harness([coding.definition, files.definition]); await rig.start();
  rig.publish(CODING, CHANGED, 1, {}); await entered.promise;
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.state, 'delivering');
  rig.supervisor.revoke(FILES); finish.resolve(); await rig.bus.drain();
  assert.equal(writes, 0);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.delivered_sequence, 0);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.state, 'quarantined');
  await rig.supervisor.enable(FILES); await rig.bus.resume(BOARD); await rig.bus.drain();
  assert.equal(writes, 0, 'enable cannot automatically retry an uncertain delivery');
});

test('stop withdraws an activation before awaiting its cleanup hook', async () => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), stopping = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>();
  let writes = 0;
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, publishes: [{ type: FILES + '.changed', version: 1 }], subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: async (_event, context) => { entered.resolve(); await finish.promise; context.beforeEffect(); writes++; } });
  files.definition.stop = async () => { stopping.resolve(); await stopped.promise; };
  const rig = harness([coding.definition, files.definition]); await rig.start();
  rig.publish(CODING, CHANGED, 1, {}); await entered.promise;
  const stop = rig.runtime.stop(rig.supervisor.installation(FILES)!.install_id); await stopping.promise;
  assert.throws(() => rig.publish(FILES, FILES + '.changed', 1, {}), { code: 'plugin.event_identity_invalid' });
  finish.resolve(); await rig.bus.drain(); assert.equal(writes, 0);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.state, 'quarantined');
  stopped.resolve(); await stop;
});

test("reinstall binds a new cursor and cannot inherit pending work or late acknowledgements", async () => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); const seen: string[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: async (event, context) => {
    if (event.payload === 'old') { entered.resolve(); await finish.promise; }
    context.beforeEffect(); seen.push(event.payload as string);
  } });
  const rig = harness([coding.definition, files.definition]); await rig.start();
  const old = rig.supervisor.installation(FILES)!;
  rig.publish(CODING, CHANGED, 1, 'old'); await entered.promise;
  rig.supervisor.revoke(FILES); await rig.runtime.uninstall(old.install_id);
  rig.runtime.install({ definition: files.definition, deployment: 'local', grants: [] });
  await rig.start(); await rig.supervisor.enable(FILES);
  const current = rig.supervisor.installation(FILES)!;
  assert.notEqual(current.installation_generation, old.installation_generation);
  await rig.bus.resume(BOARD); finish.resolve(); await rig.bus.drain();
  rig.publish(CODING, CHANGED, 1, 'new'); await rig.bus.drain();
  assert.deepEqual(seen, ['new']);
  const cursors = rig.bus.cursors(BOARD, FILES);
  assert.equal(cursors.find(cursor => cursor.subscriber_generation === old.installation_generation)!.delivered_sequence, 0);
  assert.equal(cursors.find(cursor => cursor.subscriber_generation === current.installation_generation)!.delivered_sequence, 2);
});

test("subscriber and log readers cannot mutate another subscriber's durable payload", async () => {
  const seen: unknown[] = [], coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const first = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { (event.payload as { nested: { value: string } }).nested.value = 'changed'; } });
  const second = eventPlugin({ id: BYSTANDER, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { seen.push(event.payload); } });
  const rig = harness([coding.definition, first.definition, second.definition]); await rig.start();
  rig.publish(CODING, CHANGED, 1, { nested: { value: 'original' } });
  (rig.bus.log(BOARD)[0]!.payload as { nested: { value: string } }).nested.value = 'reader';
  await Promise.all([rig.bus.resume(BOARD), rig.bus.resume(BOARD)]); await rig.bus.drain();
  assert.deepEqual(seen, [{ nested: { value: 'original' } }]);
  assert.deepEqual(rig.bus.log(BOARD)[0]!.payload, { nested: { value: 'original' } });
});

test('an upgrade during subscriber activation hands pending events to the new version without gaps', async () => {
  const seen: unknown[] = [], entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: (event, context) => { context.beforeEffect(); seen.push(event.payload); } });
  const rig = harness([coding.definition, files.definition]); await rig.start();
  const ensure = rig.supervisor.ensureStarted.bind(rig.supervisor); let hold = true;
  rig.supervisor.ensureStarted = async id => { if (id === FILES && hold) { hold = false; entered.resolve(); await finish.promise; } return ensure(id); };
  rig.publish(CODING, CHANGED, 1, 'first'); await entered.promise;
  const upgraded = { ...files.definition, manifest: { ...files.definition.manifest, summary: 'Upgraded subscriber' } };
  assert.equal((await rig.supervisor.upgrade(FILES, upgraded))?.status, 'running');
  await rig.bus.resume(BOARD); rig.publish(CODING, CHANGED, 1, 'second'); finish.resolve(); await rig.bus.drain();
  assert.deepEqual(seen, ['first', 'second']);
  assert.equal(rig.bus.cursors(BOARD, FILES)[0]!.delivered_sequence, 2);
});

test('a real process killed after subscriber commit leaves an uncertain delivery that restart never replays', { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'plugin-event-crash-')), file = join(directory, 'events.db');
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/plugin-event-crash.ts', import.meta.url)), file], { stdio: ['ignore', 'pipe', 'pipe'] });
  const committed = Promise.withResolvers<void>(), ended = Promise.withResolvers<void>(); let output = '', errors = '';
  child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('committed\n')) committed.resolve(); });
  child.stderr.on('data', chunk => { errors += String(chunk); });
  child.once('error', error => { committed.reject(error); ended.resolve(); });
  child.once('exit', () => { if (!output.includes('committed\n')) committed.reject(new Error(errors || 'child exited before commit')); ended.resolve(); });
  t.after(async () => { child.kill('SIGKILL'); await ended.promise; rmSync(directory, { recursive: true, force: true }); });
  await committed.promise; child.kill('SIGKILL'); await ended.promise;
  const db = openTestSqlite(file), repository = new SqlitePluginEventsRepository(db), runtime = new PluginRuntime(installRecordsOf(db), undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const bus = new PluginEventBus({ projectId: EVENT_BOARD, lifecycle: supervisor, repository });
  try {
    assert.equal(repository.listCursors(EVENT_BOARD, EVENT_SUBSCRIBER)[0]!.state, 'delivering');
    await supervisor.start([{ definition: eventCrashDefinition(EVENT_SOURCE) }, { definition: eventCrashDefinition(EVENT_SUBSCRIBER, context => {
      context.beforeEffect(); db.prepare('INSERT INTO effects VALUES (?)').run('repeated');
    }) }]);
    await bus.resume(EVENT_BOARD); await bus.drain(); await bus.resume(EVENT_BOARD); await bus.drain();
    assert.deepEqual(db.prepare('SELECT * FROM effects').all(), [{ value: 'committed' }]);
    assert.equal(repository.listCursors(EVENT_BOARD, EVENT_SUBSCRIBER)[0]!.state, 'quarantined');
    assert.equal(repository.listCursors(EVENT_BOARD, EVENT_SUBSCRIBER)[0]!.last_error_code, 'plugin.subscriber_outcome_unknown');
    assert.equal(repository.listCursors(EVENT_BOARD, EVENT_SUBSCRIBER)[0]!.delivered_sequence, 0);
  } finally { await bus.close(); for (const record of runtime.list()) if (record.state === 'running') await runtime.stop(record.install_id); db.close(); }
});

test("PEV-X01: an event one instance accepts reaches a declared subscriber in the partition's other instance, in order and once", async () => {
  const seen: number[] = [], bystanderSaw: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: async event => {
    const { index } = event.payload as { index: number };
    await new Promise(resolve => setTimeout(resolve, index === 0 ? 8 : 0)); seen.push(index);
  } });
  const bystander = eventPlugin({ id: BYSTANDER, subscribes: [{ type: `${BYSTANDER}.other`, version: 1, from: [CODING] }], onEvent: event => { bystanderSaw.push(event.payload); } });
  const [publisher, subscriber] = partitionInstances([coding.definition], [files.definition, bystander.definition]);
  await publisher.start(); await subscriber.start();
  for (let index = 0; index < 3; index += 1) assert.equal(publisher.publish(CODING, CHANGED, 1, { index }).accepted, true);
  await subscriber.bus.drain();
  assert.deepEqual(seen, [0, 1, 2]);
  assert.deepEqual(bystanderSaw, [], "a Plugin that declared no such subscription hears nothing");
  await subscriber.bus.resume(BOARD); await subscriber.bus.drain();
  assert.deepEqual(seen, [0, 1, 2], "its own cursor already holds what it acknowledged");
  assert.equal(subscriber.bus.cursors(BOARD, FILES)[0]!.delivered_sequence, 3);
});

test("PEV-X02 (C-11): another partition's subscriber never hears an offered event, and an offer that is not in the log wakes nobody", async () => {
  const received: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const subscriberOf = () => eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { received.push(event.payload); } });
  const [publisher, elsewhere] = partitionInstances([coding.definition], [subscriberOf().definition], "board-elsewhere");
  await publisher.start(); await elsewhere.start();
  const { ref } = publisher.publish(CODING, CHANGED, 1, { path: "src/a.ts" });
  await elsewhere.bus.drain();
  assert.deepEqual(received, []);
  assert.deepEqual(elsewhere.bus.log("board-elsewhere"), []);

  // A sibling over the same log, not yet joined: only the logged record itself wakes it.
  const sibling = harness([subscriberOf().definition], publisher.repository);
  await sibling.start();
  const record = publisher.bus.log(BOARD)[0]!;
  assert.equal(record.sequence, ref.sequence);
  sibling.bus.offer({ ...record, event_id: "forged" });
  sibling.bus.offer({ ...record, sequence: record.sequence + 1 });
  sibling.bus.offer({ ...record, project_id: "board-elsewhere" });
  await sibling.bus.drain();
  assert.deepEqual(received, [], "an offer must name a record this partition's log holds");
  sibling.bus.offer(record);
  await sibling.bus.drain();
  assert.deepEqual(received, [{ path: "src/a.ts" }]);
});

test("PEV-X03 (C-09): a disabled subscriber in the other instance hears nothing, and on enabling again it reads on from its own cursor exactly as one in the publisher's instance does", async () => {
  const across: unknown[] = [], beside: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const local = eventPlugin({ id: BYSTANDER, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { beside.push(event.payload); } });
  const remote = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { across.push(event.payload); } });
  const [publisher, subscriber] = partitionInstances([coding.definition, local.definition], [remote.definition]);
  await publisher.start(); await subscriber.start();
  publisher.publish(CODING, CHANGED, 1, "before");
  await publisher.bus.drain(); await subscriber.bus.drain();
  publisher.supervisor.revoke(BYSTANDER); subscriber.supervisor.revoke(FILES);
  publisher.publish(CODING, CHANGED, 1, "while-off");
  await publisher.bus.drain(); await subscriber.bus.drain();
  assert.deepEqual(across, ["before"]);
  assert.deepEqual(beside, ["before"]);
  await publisher.supervisor.enable(BYSTANDER); await subscriber.supervisor.enable(FILES);
  await publisher.bus.resume(BOARD); await subscriber.bus.resume(BOARD);
  await publisher.bus.drain(); await subscriber.bus.drain();
  // Same installation, same cursor: what was published while it was off is read once it is on again.
  assert.deepEqual(beside, ["before", "while-off"]);
  assert.deepEqual(across, beside, "crossing instances changes nothing about what an enabled-again subscriber reads");
});

test("PEV-X04: a listener on accepted events that throws never undoes the publisher's accepted event", async () => {
  const received: unknown[] = [];
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], onEvent: event => { received.push(event.payload); } });
  const rig = harness([coding.definition, files.definition]);
  rig.bus.observeAccepted(() => { throw new Error("another instance is gone"); });
  await rig.start();
  const result = rig.publish(CODING, CHANGED, 1, { path: "src/a.ts" });
  assert.equal(result.accepted, true);
  await rig.bus.drain();
  assert.deepEqual(received, [{ path: "src/a.ts" }]);
  assert.equal(rig.bus.log(BOARD).length, 1);
});

test("P1-10 PluginEventBus.close() waits for an active onEvent callback to settle after abort", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let handlerFinished = false;
  const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
  const files = eventPlugin({
    id: FILES,
    subscribes: [{ type: CHANGED, version: 1, from: [CODING] }],
    onEvent: async () => {
      entered.resolve();
      await release.promise;
      handlerFinished = true;
    },
  });
  const rig = harness([coding.definition, files.definition]);
  await rig.start();
  rig.publish(CODING, CHANGED, 1, { path: "src/slow.ts" });
  await entered.promise;

  let closeResolved = false;
  const closing = rig.bus.close().then(() => { closeResolved = true; });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(closeResolved, false, "close() must wait until the active onEvent callback finishes unwinding");
  assert.equal(handlerFinished, false);

  release.resolve();
  await closing;
  assert.equal(closeResolved, true);
  assert.equal(handlerFinished, true);
});

for (const [kind, open] of [["memory", () => new MemoryPluginEventsRepository()], ["stored", () => { const db = openTestSqlite(":memory:"); db.exec(PLUGIN_EVENTS_SCHEMA_SQL); return new SqlitePluginEventsRepository(db); }]] as const) {
  test(`PEV-X03 (${kind}): what an event came of goes on with what its subscriber does about it, also when that starts late, and the event itself does not say so`, async () => {
    const heard: unknown[] = [], told: string[] = [], [JOB, OTHER] = [{ plugin_uuid: BYSTANDER, work: "job-1" }, { plugin_uuid: FILES, work: "job-2" }];
    const coding = eventPlugin({ id: CODING, publishes: [{ type: CHANGED, version: 1 }] });
    const files = eventPlugin({ id: FILES, subscribes: [{ type: CHANGED, version: 1, from: [CODING] }], failUntil: 1, onEvent: async event => {
      await new Promise(resolve => setTimeout(resolve, 1));
      heard.push(workBehind(undefined).pieces_of_work); told.push(JSON.stringify(event));
    } });
    const rig = harness([coding.definition, files.definition], open());
    await rig.start();
    const change = (index: number) => rig.publish(CODING, CHANGED, 1, { index });
    ledBy([JOB, OTHER], () => change(1)); change(2); ledBy([JOB], () => change(3));
    await rig.bus.drain();
    assert.deepEqual(heard, [[{ ...JOB, led: true }, { ...OTHER, led: true }], undefined, [{ ...JOB, led: true }]]);
    assert.doesNotMatch(told.join("\n"), /job-/u);
    assert.doesNotMatch(JSON.stringify(rig.bus.log(BOARD)), /job-/u);
  });
}
