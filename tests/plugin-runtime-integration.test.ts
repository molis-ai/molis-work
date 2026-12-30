import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { driverConnector } from "./fixtures/connector-control.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";

import type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type {
  IntegrationProviderPort,
  PluginContribution,
  PluginDefinition,
  PluginManifest,
  PluginStartContext,
  PluginUpstreamReadyInputs,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { fromProjectConnection, SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { SourcesModule } from "@molis-ai/molis-work-plugin-feed/store";
import { ListenerHost } from "@molis-ai/molis-work-plugin-feed/store";
import {
  createGithubIntegrationPlugin,
  githubIntegrationManifest,
} from "@molis-ai/molis-work-integration-catalog";
import { advanceReadCheckGeneration, currentReadCheckGeneration, MemoryPluginRuntimeRepository, platformRefusal, PluginEventBus, PluginInputGraph, PluginRouteRouter, PluginRuntime, PluginSupervisor, SqlitePluginRuntimeRepository, readInstalledManifest, readPluginRuntimeRecords, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginEventsRepository, MemoryPluginWiringRepository } from "@molis-ai/molis-work-plugin-runtime/testing";

import { DEMO_PROJECT_ID, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { libraryBodyUuid } from "@molis-ai/molis-work-module-artifacts";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { installDatabaseFor, installRecordsOf, recordInstallation } from "./fixtures/plugin-installations.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { feedDatabaseOf } from "./fixtures/feed-library.js";

const SOURCE_ID = "source-fd3-github";
const CONNECTION_ID = "connection-fd3-github";

test("PCSYNC-20 passive installation inspection works query-only and never repairs an absent owner table", () => {
  const db = openTestSqlite(":memory:");
  try {
    assert.throws(() => readPluginRuntimeRecords(db), /no such table/);
    assert.equal(readInstalledManifest(db, { plugin_id: githubIntegrationManifest.plugin_uuid, manifest_digest: "absent" }), null);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master").all(), []);
    db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
    const repository = new SqlitePluginRuntimeRepository(db);
    const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const record = runtime.install({ definition: { manifest: githubIntegrationManifest, execution: "sandbox", async start() { throw new Error("not executable inspection"); }, async stop() {} },
      grants: [], deployment: "local" }).install;
    repository.save({ ...record, state: "disabled" });db.pragma("query_only = ON");
    assert.deepEqual(readPluginRuntimeRecords(db), [{ ...record, state: "disabled" }]);
  } finally { db.close(); }
});

test("in-memory projects keep plugin installations in memory and separate from one another", () => {
  const first = openTestSqlite(":memory:"), second = openTestSqlite(":memory:");
  try {
    const installs = installDatabaseFor(first);
    assert.equal(installDatabaseFor(first), installs);
    assert.equal((installs.prepare("PRAGMA database_list").get() as { file: string }).file, "");
    recordInstallation(first, githubIntegrationManifest);
    assert.equal(installRecordsOf(first).list().length, 1);
    assert.deepEqual(installRecordsOf(second).list(), []);
    assert.equal(first.prepare("SELECT name FROM sqlite_master WHERE name = 'plugin_runtime_installs'").get(), undefined);
  } finally { first.close(); second.close(); }
});

test("a standalone file still finds its own plugin installations after reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "molis-install-library-")), file = join(dir, "library.db");
  try {
    const first = openTestSqlite(file);
    try { recordInstallation(first, githubIntegrationManifest); } finally { first.close(); }
    const reopened = openTestSqlite(file), other = openTestSqlite(join(dir, "other.db"));
    try {
      assert.deepEqual(installRecordsOf(reopened).list().map(one => one.plugin_id), [githubIntegrationManifest.plugin_uuid]);
      assert.deepEqual(installRecordsOf(other).list(), []);
    } finally { reopened.close(); other.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a present installation table with missing columns reports the database failure", () => {
  const db = openTestSqlite(":memory:");
  try {
    db.exec("CREATE TABLE plugin_runtime_installs (install_id TEXT PRIMARY KEY)");
    assert.throws(() => readInstalledManifest(db, { plugin_id: githubIntegrationManifest.plugin_uuid, manifest_digest: "unused" }),
      { code: "ERR_SQLITE_ERROR", errcode: 1 });
  } finally { db.close(); }
});

test("a runtime repository kept per connection lets that connection go once it is closed", () => {
  execFileSync(process.execPath, ["--expose-gc", new URL("./fixtures/runtime-repository-gc.mjs", import.meta.url).pathname], { timeout: 20_000 });
});

function saveSource(db: SqliteDatabase): void {
  new SourcesModule(fromProjectConnection(db)).commands.save({
    project_id: DEMO_PROJECT_ID,
    source_id: SOURCE_ID,
    kind: "github",
    definition_id: "github",
    sync_kind: "github",
    name: "GitHub",
    description: "Source lifecycle fixture",
    status: "active",
    enabled: true,
    origin: "molis_work",
    config: {},
    schedule: { mode: "manual" },
    connection_ref: CONNECTION_ID,
    account_label: "@fixture",
    last_sync_at: null,
    last_outcome: null,
    last_error_code: null,
    imported_at: "2026-09-02T08:00:00.000Z",
    updated_at: "2026-09-02T08:00:00.000Z",
  });
}

const connectorFor = driverConnector;

test("official GitHub Plugin installs, grants, produces Signal, recovers, and uninstalls without data loss", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-fd3-runtime-"));
  try {
    const databasePath = join(directory, "molis-work.sqlite");
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const feedDb = feedDatabaseOf(store.db, DEMO_PROJECT_ID);
      saveSource(feedDb);
      let polls = 0;
      const provider: IntegrationProviderPort = {
        type: "github",
        async health() {
          return { ok: true, status: "connected", message: "ready" };
        },
        async sync() {
          polls += 1;
          return {
            ok: true,
            mode: "live",
            items: [{
              externalId: "github-notification-42",
              title: "Review Molis Work PR",
              summary: polls === 1 ? "Review requested" : "Review request updated",
              occurredAt: "2026-09-02T08:00:00.000Z",
              kind: "pr",
              priority: "high",
              tags: ["github", "review"],
              attention: {
                reason: "source_rule",
                detail: { provider_reason: "review_requested" },
              },
            }],
            cursor: { page: polls },
          } as const;
        },
      };
      const github = createGithubIntegrationPlugin({
        providerFor: () => provider,
        now: () => new Date(`2026-09-02T08:00:0${polls}.000Z`),
      });
      // Exercise a project installation with its own grants in the test's native Runtime.
      const { runtime: _scope, ...manifest } = github.manifest;
      const definition = { ...github, manifest };
      const repository = new MemoryPluginRuntimeRepository();
      const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS,
        actions: { registry: new ActionService(), project_id: DEMO_PROJECT_ID },
        now: () => new Date("2026-09-02T08:00:00.000Z"),
      });
      const install = runtime.install({ definition, deployment: "local" });
      const installId = install.install.install_id;

      // Install means grant (batch 109): the install holds every permission its Manifest declares, so no separate grant precedes its start.
      assert.deepEqual([...runtime.get(installId).grants].sort(), githubIntegrationManifest.permissions.map(permission => permission.permission).sort());
      // Nothing beyond what the Manifest declares is ever held: the Runtime holds no undeclared permission and refuses to record one.
      assert.equal(runtime.holds(installId, "filesystem:all"), false);
      assert.throws(
        () => runtime.install({ definition, deployment: "local", grants: ["filesystem:all"] }),
        (error: unknown) => (error instanceof ActionError && error.kind === "forbidden")
          && error.code === "plugin.grant_denied" && error.text_key === "common.error.invalid",
      );
      await runtime.start(installId);

      const firstContribution = runtime.contribution(installId);
      assert.ok(firstContribution?.sources?.github);
      const binding = { source_id: SOURCE_ID, connection_id: null, credential_ref: null, has_account: true, config: {} };
      const firstBound = await firstContribution.sources.github(binding);
      const signals = new SignalsModule(fromProjectConnection(feedDb));
      const firstListener = new ListenerHost(
        fromProjectConnection(feedDb),
        connectorFor(firstBound.connector_driver),
        signals.commands,
      );
      const first = await firstListener.run({
        project_id: DEMO_PROJECT_ID,
        source_id: SOURCE_ID,
        connection_id: CONNECTION_ID,
        operation_id: "fd3-first-sync",
        adapter: firstBound.signal_adapter,
      });
      assert.equal(first.created_count, 1);
      const initialSignal = signals.query.list(DEMO_PROJECT_ID, SOURCE_ID)[0]!;
      assert.equal(initialSignal.adapter.plugin_id, githubIntegrationManifest.plugin_uuid);
      assert.equal(initialSignal.provenance.provider_plugin_id, githubIntegrationManifest.plugin_uuid);

      for (let restart = 0; restart < 5; restart++) {
        await runtime.reportCrash(installId, "provider_process_crashed");
        assert.equal(runtime.get(installId).state, "crashed");
        assert.equal(runtime.get(installId).last_error_code, "plugin.process_crashed", "J1A-02: a non-owner crash marker uses the Runtime fallback");
        assert.equal(runtime.contribution(installId), null);
        await runtime.recover(installId);
        assert.equal(runtime.get(installId).state, "running");
        assert.equal(runtime.get(installId).recovery_count, 0);
      }

      const recoveredContribution = runtime.contribution(installId);
      assert.ok(recoveredContribution?.sources?.github);
      const recoveredBound = await recoveredContribution.sources.github(binding);
      const recoveredListener = new ListenerHost(
        fromProjectConnection(feedDb),
        connectorFor(recoveredBound.connector_driver),
        signals.commands,
      );
      await recoveredListener.run({
        project_id: DEMO_PROJECT_ID,
        source_id: SOURCE_ID,
        connection_id: CONNECTION_ID,
        operation_id: "fd3-recovered-sync",
        adapter: recoveredBound.signal_adapter,
      });
      const revisedSignal = signals.query.list(DEMO_PROJECT_ID, SOURCE_ID)[0]!;
      assert.equal(revisedSignal.signal_id, initialSignal.signal_id);
      assert.equal(revisedSignal.revision, 2);
      assert.equal(revisedSignal.payload.summary, "Review request updated");

      await runtime.uninstall(installId, { retain_private_data: true });
      assert.equal(runtime.get(installId).state, "uninstalled");
      assert.equal(runtime.contribution(installId), null);
      assert.equal(signals.query.list(DEMO_PROJECT_ID, SOURCE_ID).length, 1);
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function nativeProbe(): PluginDefinition {
  const id = testPluginUuid("native-install");
  return { manifest: probeManifest(id), async start() { return probeContribution(id); } };
}

test("A native definition keeps a single installation under its UUID", () => {
  const original = nativeProbe();
  const repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const first = runtime.install({ definition: original, deployment: "local" });
  const second = runtime.install({ definition: original, deployment: "local" });
  assert.equal(first.install.install_id, original.manifest.plugin_uuid);
  assert.equal(second.install.install_id, first.install.install_id);
  assert.equal(repository.list().length, 1);

  const silentlyChanged = {
    ...original,
    manifest: { ...original.manifest, name: "Changed content under the same UUID" },
  };
  // Decision 70: other content under the same UUID is a replacement the person confirms, never a silent install.
  assert.throws(
    () => new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS }).install({ definition: silentlyChanged, deployment: "local" }),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.upgrade_required"
      && error.text_key === "workbench.plugin-runtime.error.confirm-replacement",
  );
});

test("installation generations survive restart but change on same-millisecond reinstall without moving the data identity", async () => {
  const definition = nativeProbe();
  const repository = new MemoryPluginRuntimeRepository();
  let clock = new Date('2026-09-28T00:00:00.000Z');
  const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, now: () => clock });
  const grants = definition.manifest.permissions.map(item => item.permission);
  const input = { definition, deployment: 'local' as const, grants };
  const first = runtime.install(input).install, originalGeneration = first.installation_generation;
  assert.ok(first.installation_generation);
  assert.equal(runtime.install(input).install.installation_generation, originalGeneration);
  await runtime.start(first.install_id);
  await runtime.stop(first.install_id, { preserve_enabled: true });
  await runtime.start(first.install_id);
  assert.equal(runtime.get(first.install_id).installation_generation, originalGeneration);
  await runtime.uninstall(first.install_id, { retain_private_data: true });
  const second = runtime.install({ ...input, definition: { ...definition } }).install;
  assert.equal(second.install_id, first.install_id);
  assert.equal(second.installed_at, first.installed_at, 'the wall clock did not advance');
  assert.notEqual(second.installation_generation, originalGeneration, 'a timestamp alone cannot identify this reinstall');
  const reopened = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, now: () => clock });
  assert.equal(reopened.install(input).install.installation_generation, second.installation_generation);
  await reopened.uninstall(second.install_id);
  clock = new Date('2026-09-29T00:00:00.000Z');
  const third = reopened.install(input).install;
  assert.equal(third.installed_at, clock.toISOString(), 'installed_at describes the current installation');
});

const PROBE_PERMISSION = "network:probe";

function probeView(pluginId: string): UiPageContribution {
  return {
    descriptor: {
      contribution_id: `${pluginId}.main`,
      kind: "primary-page",
      label: "main",
      slots: [],
    },
  };
}

function probeManifest(pluginId: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: pluginId,
    name: pluginId,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: PROBE_PERMISSION, reason: "探针" }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${pluginId}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Main" }],
    },
    ...extra,
  };
}

function probeContribution(pluginId: string, extra: Partial<PluginContribution> = {}): PluginContribution {
  return { views: [probeView(pluginId)], ...extra };
}

function openRuntimeDatabase(directory: string, name: string): SqliteDatabase {
  return openPluginTestDatabase(join(directory, name));
}

test("J1A-01/02: a current owner crash code persists, revokes the live instance and recovers; driver codes use the fallback", async () => {
  const pluginId = "f3211c4b-2374-4604-8058-0efb32482aad";
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS });
  let live: PluginStartContext | undefined;
  const definition: PluginDefinition = { manifest: probeManifest(pluginId),
    async start(context) { live = context; return probeContribution(pluginId); }, async stop() {} };
  const id = runtime.install({ definition, deployment: "local" }).install.install_id;
  await runtime.start(id);
  const previous = live!;
  await runtime.reportCrash(id, "plugin.executor_failed");
  assert.deepEqual([runtime.get(id).state, runtime.get(id).last_error_code, runtime.contribution(id)], ["crashed", "plugin.executor_failed", null]);
  assert.throws(() => previous.requireGrant(PROBE_PERMISSION), { code: "plugin.grant_denied", text_key: "workbench.plugin-runtime.error.permission-required" });
  await runtime.recover(id);
  assert.equal(runtime.get(id).state, "running");
  assert.equal(runtime.get(id).last_error_code, null);
  assert.notEqual(live, previous);
  await runtime.reportCrash(id, "ERR_WORKER_CRASHED");
  assert.deepEqual([runtime.get(id).state, runtime.get(id).last_error_code], ["crashed", "plugin.process_crashed"]);
});

test("a rebuilt runtime activates a persisted running plugin and does not revive crashed or quarantined ones", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-runtime-rebuild-"));
  const databasePath = join(directory, "runtime.sqlite");
  const healthyId = "86b568db-ff7c-48c0-a904-fd7e78a63dbc";
  const crashedId = "1c45c866-fb8e-4e7f-b896-4f8fa26507af";
  const quarantinedId = "ed134fbf-0ae9-4035-a1ed-ec8c0c0924d3";
  let healthyStarts = 0;
  let crashedStarts = 0;
  let quarantinedStarts = 0;
  let failRecovery = false;
  const contexts: PluginStartContext[] = [];
  const healthy: PluginDefinition = {
    manifest: probeManifest(healthyId),
    async start(context) {
      healthyStarts += 1;
      context.requireGrant(PROBE_PERMISSION);
      contexts.push(context);
      return probeContribution(healthyId);
    },
    async stop() {},
  };
  const crashed: PluginDefinition = {
    manifest: probeManifest(crashedId),
    async start() {
      crashedStarts += 1;
      return probeContribution(crashedId);
    },
    async stop() {},
  };
  const quarantined: PluginDefinition = {
    manifest: probeManifest(quarantinedId),
    async start() {
      quarantinedStarts += 1;
      if (failRecovery) throw new Error("恢复失败");
      return probeContribution(quarantinedId);
    },
    async stop() {},
  };
  const dbA = openRuntimeDatabase(directory, "runtime.sqlite");
  try {
    const runtimeA = new PluginRuntime(installRecordsOf(dbA), undefined, { owners: ISOLATED_OWNERS,
      maxRecoveryAttempts: 1,
    });
    const supervisorA = new PluginSupervisor(runtimeA);
    const first = await supervisorA.start([
      { definition: healthy },
      { definition: crashed },
      { definition: quarantined },
    ]);
    assert.deepEqual(first.running.sort(), [crashedId, healthyId, quarantinedId].sort());
    const healthyInstall = supervisorA.state(healthyId)?.install_id;
    const crashedInstall = supervisorA.state(crashedId)?.install_id;
    const quarantinedInstall = supervisorA.state(quarantinedId)?.install_id;
    assert.ok(healthyInstall && crashedInstall && quarantinedInstall);
    const healthyGrants = [...runtimeA.get(healthyInstall).grants];
    await runtimeA.reportCrash(crashedInstall, "plugin.process_crashed");
    await runtimeA.reportCrash(quarantinedInstall, "plugin.process_crashed");
    failRecovery = true;
    await assert.rejects(
      runtimeA.recover(quarantinedInstall),
      (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.quarantined",
    );
    assert.equal(runtimeA.get(crashedInstall).state, "crashed");
    assert.equal(runtimeA.get(crashedInstall).recovery_count, 0);
    assert.equal(runtimeA.get(quarantinedInstall).state, "quarantined");
    assert.equal(runtimeA.get(quarantinedInstall).recovery_count, 1);
    assert.equal(healthyStarts, 1);
    assert.equal(crashedStarts, 1);
    assert.equal(quarantinedStarts, 2);
    dbA.close();

    failRecovery = false;
    const dbB = openTestSqlite(databasePath);
    try {
      const runtimeB = new PluginRuntime(installRecordsOf(dbB), undefined, { owners: ISOLATED_OWNERS,
        maxRecoveryAttempts: 1,
      });
      const supervisorB = new PluginSupervisor(runtimeB);
      const rebuilt = await supervisorB.start([
        { definition: healthy },
        { definition: crashed },
        { definition: quarantined },
      ]);
      assert.deepEqual(rebuilt.running, [healthyId], "只有本进程重新激活的健康插件算运行中");
      assert.equal(healthyStarts, 2, "新 Runtime 必须再次执行激活");
      assert.equal(crashedStarts, 1, "crashed 不能被健康启动路径执行");
      assert.equal(quarantinedStarts, 2, "quarantined 不能被健康启动路径执行");
      assert.equal(runtimeB.list().length, 3, "不能清空安装表");
      assert.equal(runtimeB.get(healthyInstall).install_id, healthyInstall);
      assert.equal(runtimeB.get(healthyInstall).recovery_count, 0);
      assert.deepEqual(runtimeB.get(healthyInstall).grants, healthyGrants);
      assert.equal(runtimeB.get(crashedInstall).state, "crashed");
      assert.equal(runtimeB.get(crashedInstall).recovery_count, 0);
      assert.deepEqual(runtimeB.get(crashedInstall).grants, healthyGrants);
      assert.equal(runtimeB.get(quarantinedInstall).state, "quarantined");
      assert.equal(runtimeB.get(quarantinedInstall).recovery_count, 1);
      assert.ok(supervisorB.contribution(healthyId));
      assert.equal(supervisorB.contribution(crashedId), null);
      const instance = await supervisorB.ensureStarted(healthyId);
      assert.equal(instance?.active(), true);
      assert.equal(contexts.at(-1)?.install_id, healthyInstall);
      contexts.at(-1)?.requireGrant(PROBE_PERMISSION);

      const replayed = await Promise.all([
        runtimeB.start(healthyInstall),
        runtimeB.start(healthyInstall),
      ]);
      assert.equal(healthyStarts, 2, "同进程并发 start 不能再次注册");
      assert.equal(replayed[0]?.replayed, true);
      assert.equal(replayed[0]?.receipt_id, replayed[1]?.receipt_id);
      const again = await runtimeB.start(healthyInstall);
      assert.equal(again.replayed, true);
      assert.equal(healthyStarts, 2);

      const generation = supervisorB.generation(healthyId);
      const restarted = await supervisorB.restart(healthyId);
      assert.equal(restarted.status, "running");
      assert.equal(supervisorB.generation(healthyId), generation, "重启不能改变启用世代");
      assert.equal(runtimeB.get(healthyInstall).recovery_count, 0);
      assert.equal(healthyStarts, 3);
      const previous = contexts.at(-2);
      const current = contexts.at(-1);
      assert.notEqual(previous, current);
      assert.throws(
        () => previous?.requireGrant(PROBE_PERMISSION),
        (error: unknown) => (error instanceof ActionError && error.kind === "forbidden") && error.code === "plugin.grant_denied",
      );
      current?.requireGrant(PROBE_PERMISSION);
    } finally {
      dbB.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a failed reactivation revokes grants, and a cold stop does not activate or spend recovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-runtime-reactivate-"));
  const failingId = "5e2e3cd1-1aad-4a83-ab74-27edfb9102be";
  const parkedId = "2867a40a-f4eb-40af-aa8f-7802da32137a";
  let failingStarts = 0;
  let parkedStarts = 0;
  let parkedStops = 0;
  let allow = true;
  let failedContext: PluginStartContext | undefined;
  const failing: PluginDefinition = {
    manifest: probeManifest(failingId),
    async start(context) {
      failingStarts += 1;
      failedContext = context;
      context.requireGrant(PROBE_PERMISSION);
      if (!allow) throw new Error("激活失败");
      return probeContribution(failingId);
    },
    async stop() {},
  };
  const parked: PluginDefinition = {
    manifest: probeManifest(parkedId),
    async start() {
      parkedStarts += 1;
      return probeContribution(parkedId);
    },
    async stop() {
      parkedStops += 1;
    },
  };
  const dbA = openRuntimeDatabase(directory, "runtime.sqlite");
  try {
    const runtimeA = new PluginRuntime(installRecordsOf(dbA), undefined, { owners: ISOLATED_OWNERS });
    const supervisorA = new PluginSupervisor(runtimeA);
    await supervisorA.start([{ definition: failing }, { definition: parked }]);
    const failingInstall = supervisorA.state(failingId)?.install_id;
    const parkedInstall = supervisorA.state(parkedId)?.install_id;
    assert.ok(failingInstall && parkedInstall);
    const grants = [...runtimeA.get(failingInstall).grants];
    dbA.close();

    allow = false;
    const dbB = openTestSqlite(join(directory, "runtime.sqlite"));
    try {
      const runtimeB = new PluginRuntime(installRecordsOf(dbB), undefined, { owners: ISOLATED_OWNERS });
      const supervisorB = new PluginSupervisor(runtimeB);
      const report = await supervisorB.start([{ definition: failing }]);
      assert.deepEqual(report.running, []);
      assert.equal(failingStarts, 2);
      assert.equal(parkedStarts, 1, "没有被这次启动点名的插件不能被顺手激活");
      assert.equal(runtimeB.get(failingInstall).state, "crashed");
      assert.equal(runtimeB.get(failingInstall).recovery_count, 0, "失败的重新激活不能消耗恢复预算");
      assert.equal(runtimeB.get(failingInstall).install_id, failingInstall);
      assert.deepEqual(runtimeB.get(failingInstall).grants, grants);
      assert.equal(runtimeB.contribution(failingInstall), null);
      assert.throws(
        () => failedContext?.requireGrant(PROBE_PERMISSION),
        (error: unknown) => (error instanceof ActionError && error.kind === "forbidden") && error.code === "plugin.grant_denied",
      );
      await assert.rejects(
        runtimeB.start(failingInstall),
        (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.state_invalid",
      );
      assert.equal(failingStarts, 2, "crashed 记录不能被下一次 start 重置成 running");
      assert.equal(runtimeB.get(failingInstall).state, "crashed");
    } finally {
      dbB.close();
    }

    const dbC = openTestSqlite(join(directory, "runtime.sqlite"));
    try {
      const runtimeC = new PluginRuntime(installRecordsOf(dbC), undefined, { owners: ISOLATED_OWNERS });
      runtimeC.install({ definition: parked, deployment: "local", grants: [PROBE_PERMISSION] });
      const stopped = await runtimeC.stop(parkedInstall);
      assert.equal(stopped.install.state, "disabled");
      assert.equal(stopped.replayed, false);
      assert.equal(parkedStarts, 1, "没有本进程实例时停止不能激活");
      assert.equal(parkedStops, 0, "没有本进程实例时不能调用插件 stop");
      assert.equal(runtimeC.get(parkedInstall).recovery_count, 0);
      assert.deepEqual(runtimeC.get(parkedInstall).grants, grants);
    } finally {
      dbC.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("repeated and concurrent start register once, and a stop queued behind start revokes grants", async () => {
  const pluginId = "a64d95d8-f41f-4968-a3fe-1750e01030ba";
  let starts = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold = true;
  let context: PluginStartContext | undefined;
  const definition: PluginDefinition = {
    manifest: probeManifest(pluginId),
    async start(started) {
      starts += 1;
      context = started;
      started.requireGrant(PROBE_PERMISSION);
      if (hold) {
        hold = false;
        await gate;
      }
      return probeContribution(pluginId);
    },
    async stop() {},
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const installed = runtime.install({ definition,
    deployment: "local",
    grants: [PROBE_PERMISSION],
  });
  const installId = installed.install.install_id;
  const starting = Promise.all([runtime.start(installId), runtime.start(installId)]);
  const stopping = runtime.stop(installId);
  release();
  const started = await starting;
  const stopped = await stopping;
  assert.equal(starts, 1, "并发 start 只能注册一次");
  assert.equal(started[0]?.receipt_id, started[1]?.receipt_id);
  assert.equal(started[0]?.replayed, false);
  assert.equal(stopped.install.state, "disabled");
  assert.equal(runtime.get(installId).recovery_count, 0);
  assert.equal(runtime.contribution(installId), null);
  assert.throws(
    () => context?.requireGrant(PROBE_PERMISSION),
    (error: unknown) => (error instanceof ActionError && error.kind === "forbidden") && error.code === "plugin.grant_denied",
  );

  await runtime.start(installId);
  const replayed = await runtime.start(installId);
  assert.equal(starts, 2);
  assert.equal(replayed.replayed, true);
  assert.equal(runtime.get(installId).state, "running");
  assert.equal(runtime.get(installId).recovery_count, 0);
});

test("revoke withdraws enablement until enable, including delivery, routes, and inputs", async () => {
  const producerId = "53bcf6a2-565d-4f80-8ef5-20fe1cd19160";
  const consumerId = "27ae2862-d5b2-4626-b3dd-fe12494c6c56";
  const eventType = `${producerId}.changed`;
  const projectId = "board-revoke";
  const received: unknown[] = [];
  const delivered: PluginUpstreamReadyInputs[] = [];
  let consumerStarts = 0;
  let routes = 0;
  const producer: PluginDefinition = {
    manifest: probeManifest(producerId, {
      permissions: [{ permission: "artifact:write", reason: "发布探针成果" }],
      ports: {
        inputs: [],
        outputs: [{ port: "project", artifact_type_id: "audit.project", schema_version: 1 }],
      },
      process_items: { produces: [{ artifact_type_id: "audit.project", schema_version: 1 }], consumes: [] },
      events: {
        publishes: [{ event_type_id: eventType, type_version: 1 }],
        subscribes: [],
      },
    }),
    event_types: [{ event_type_id: eventType, type_version: 1, validate: (payload) => payload }],
    async start() {
      return probeContribution(producerId);
    },
    async stop() {},
  };
  const consumer: PluginDefinition = {
    manifest: probeManifest(consumerId, {
      permissions: [{ permission: "artifact:read", reason: "读取探针成果" }],
      ports: {
        inputs: [{ port: "project", artifact_type_id: "audit.project", schema_version: 1 }],
        outputs: [],
      },
      process_items: { produces: [], consumes: [{ artifact_type_id: "audit.project", schema_version: 1 }] },
      events: {
        publishes: [],
        subscribes: [{ event_type_id: eventType, type_version: 1, from_plugin_ids: [producerId] }],
      },
      routes: [{ route_id: "ping", method: "GET", path: "/ping" }],
    }),
    async start() {
      consumerStarts += 1;
      return probeContribution(consumerId, {
        onEvent: (event) => {
          received.push(event.payload);
        },
        onUpstreamReady: (inputs) => {
          delivered.push(inputs);
        },
        onUpstreamUnavailable: () => {},
        routes: [{
          route_id: "ping",
          handle: () => {
            routes += 1;
            return { status: 200, body: { ok: true } };
          },
        }],
      });
    },
    async stop() {},
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const entries = [{ definition: producer }, { definition: consumer }];
  const started = await supervisor.start(entries);
  assert.deepEqual(started.running.sort(), [producerId, consumerId].sort(), JSON.stringify(started.failed));
  const before = supervisor.generation(consumerId);
  assert.equal(typeof before, "number");
  await supervisor.restart(consumerId);
  assert.equal(supervisor.generation(consumerId), before, "重启不能使旧队列失效");
  assert.equal(runtime.get(supervisor.state(consumerId)!.install_id!).recovery_count, 0);
  const startsAfterRestart = consumerStarts;
  await supervisor.enable(consumerId);
  assert.equal(supervisor.generation(consumerId), before, "重复 enable 不能换世代");
  assert.equal(consumerStarts, startsAfterRestart, "已经启用时 enable 不能再次启动");

  const artifacts = new Map<string, ArtifactVersionRecord>();
  const graph = new PluginInputGraph({
    projectId,
    lifecycle: supervisor,
    repository: new MemoryPluginWiringRepository(),
    artifacts: {
      read: (reference: ArtifactReference) => artifacts.get(reference.version_uuid) ?? null,
    },
  });
  const bus = new PluginEventBus({
    projectId,
    lifecycle: supervisor,
    repository: new MemoryPluginEventsRepository(),
  });
  const router = new PluginRouteRouter(supervisor, [producer.manifest, consumer.manifest]);
  graph.bind({
    project_id: projectId,
    target_plugin_id: consumerId,
    target_port: "project",
    source_plugin_id: producerId,
    source_port: "project",
    origin: "user",
    actor_id: "actor",
  });
  // The 成果库's row as the store answers it: a reference to the body the 成果库 keeps, with no body of its own (batch 111-3b).
  const publishArtifact = (version: number) => {
    const reference = { version_uuid: randomUUID() };
    artifacts.set(reference.version_uuid, {
      ...reference, artifact_id: "artifact-project", version,
      project_id: projectId,
      artifact_type_id: "audit.project",
      schema_version: 1,
      producer_plugin_id: producerId,
      owner_actor_id: "actor",
      content_kind: "reference",
      payload: null,
      content_ref: libraryBodyUuid(projectId, reference.version_uuid),
      content_digest: "digest",
      size_bytes: 1,
      metadata: {},
      origin: { kind: "imported", file_name: "project.json" },
      title: "Project",
      media_type: "application/json",
      trace: [],
      scope: "personal",
      availability: "available",
      unavailable_reason: null,
      lifecycle_state: "active",
      supersedes_version: null,
      created_by: "actor",
      created_at: "2026-09-22T00:00:00.000Z",
      archived_at: null,
      archived_by: null,
    });
    graph.publish({ plugin_id: producerId, port: "project", reference });
  };
  const publishEvent = (payload: unknown) => {
    const installId = supervisor.state(producerId)?.install_id;
    assert.ok(installId);
    bus.publish(
      { project_id: projectId, plugin_id: producerId, install_id: installId },
      { event_type_id: eventType, type_version: 1, payload },
    );
  };

  publishArtifact(1);
  graph.evaluate(consumerId);
  await graph.drain();
  publishEvent({ path: "src/a.ts" });
  await bus.drain();
  const routed = await router.dispatch({
    method: "GET",
    pathname: `/api/plugins/${consumerId}/ping`,
    actor_id: "actor",
  });
  assert.equal(delivered.length, 1);
  assert.deepEqual(received, [{ path: "src/a.ts" }]);
  assert.equal(routed?.status, 200);
  assert.equal(routes, 1);
  const handle = await supervisor.ensureStarted(consumerId);
  assert.equal(handle?.active(), true);

  publishEvent({ path: "src/queued.ts" });
  supervisor.revoke(consumerId);
  await bus.drain();
  assert.equal(handle?.active(), false, "旧句柄在撤销后失效");
  assert.deepEqual(received, [{ path: "src/a.ts" }], "旧队列不能投递");
  assert.equal(supervisor.generation(consumerId), undefined);
  assert.equal(supervisor.generation(consumerId), undefined, "重复读取不能重新启用");
  assert.equal(supervisor.enabledPluginIds().includes(consumerId), false);
  assert.equal(await supervisor.ensureStarted(consumerId), undefined);
  assert.equal(supervisor.contribution(consumerId), null);
  publishEvent({ path: "src/after.ts" });
  await bus.drain();
  publishArtifact(2);
  graph.evaluate(consumerId);
  await graph.drain();
  const denied = await router.dispatch({
    method: "GET",
    pathname: `/api/plugins/${consumerId}/ping`,
    actor_id: "actor",
  });
  assert.deepEqual(received, [{ path: "src/a.ts" }], "撤销后的新投递不能拿到活动实例");
  assert.equal(delivered.length, 1, "撤销后的输入不能拿到活动实例");
  assert.equal(denied?.status, 403);
  const { error, ...refusal } = denied!.body as Record<string, unknown>;
  assert.ok(typeof error === "string" && error.length > 0);
  assert.deepEqual(refusal, { code: "actions.plugin_disabled", text_key: "common.error.plugin-disabled" });
  assert.equal(routes, 1);

  await supervisor.start(entries);
  assert.equal(supervisor.generation(consumerId), undefined, "再次 start 不能取消撤销");
  assert.equal(await supervisor.ensureStarted(consumerId), undefined);
  const restored = await supervisor.enable(consumerId);
  assert.equal(restored.status, "running");
  const next = supervisor.generation(consumerId);
  assert.equal(typeof next, "number");
  assert.notEqual(next, before);
  assert.equal(supervisor.generation(consumerId), next);
  assert.equal(supervisor.enabledPluginIds().includes(consumerId), true);
  assert.equal(handle?.active(), false, "重新启用也不能复活旧句柄");
  const revived = await supervisor.ensureStarted(consumerId);
  assert.equal(revived?.active(), true);
  publishEvent({ path: "src/restored.ts" });
  await bus.drain();
  graph.evaluate(consumerId);
  await graph.drain();
  const allowed = await router.dispatch({
    method: "GET",
    pathname: `/api/plugins/${consumerId}/ping`,
    actor_id: "actor",
  });
  assert.deepEqual(received, [
    { path: "src/a.ts" },
    { path: "src/queued.ts" },
    { path: "src/after.ts" },
    { path: "src/restored.ts" },
  ], "新启用世代按序接回同一安装尚未派出的事件，不能越过或卡住旧队列");
  assert.equal(delivered.length, 2);
  assert.equal(allowed?.status, 200);
  assert.equal(routes, 2);
  await supervisor.restart(consumerId);
  assert.equal(supervisor.generation(consumerId), next, "重新启用后的重启仍然保持世代");
  assert.equal(runtime.get(supervisor.state(consumerId)!.install_id!).recovery_count, 0);
});

test("a start that finishes after revoke does not become the active instance", async () => {
  const pluginId = "e9fcad48-bd69-46d9-869e-a1bba431a6c4";
  let starts = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let context: PluginStartContext | undefined;
  let entered: () => void = () => {};
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const definition: PluginDefinition = {
    manifest: probeManifest(pluginId),
    async start(started) {
      starts += 1;
      context = started;
      started.requireGrant(PROBE_PERMISSION);
      if (starts === 1) {
        entered();
        await gate;
      }
      return probeContribution(pluginId);
    },
    async stop() {},
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const pending = supervisor.start([{ definition }]);
  await inside;
  supervisor.revoke(pluginId);
  release();
  const report = await pending;
  assert.equal(report.running.includes(pluginId), false);
  assert.equal(supervisor.generation(pluginId), undefined);
  assert.equal(supervisor.generation(pluginId), undefined);
  assert.equal(supervisor.enabledPluginIds().includes(pluginId), false);
  assert.equal(await supervisor.ensureStarted(pluginId), undefined);
  assert.equal(supervisor.contribution(pluginId), null);
  const installId = supervisor.state(pluginId)?.install_id;
  assert.ok(installId);
  assert.equal(runtime.get(installId).state, "disabled");
  assert.equal(runtime.get(installId).recovery_count, 0);
  assert.throws(
    () => context?.requireGrant(PROBE_PERMISSION),
    (error: unknown) => (error instanceof ActionError && error.kind === "forbidden") && error.code === "plugin.grant_denied",
  );

  const enabled = await supervisor.enable(pluginId);
  assert.equal(enabled.status, "running");
  assert.equal(typeof supervisor.generation(pluginId), "number");
  assert.equal((await supervisor.ensureStarted(pluginId))?.active(), true);
  assert.equal(starts, 2);
  assert.equal(runtime.get(installId).recovery_count, 0);
});

test("ensureStarted that finishes after revoke cannot register an active instance", async () => {
  const pluginId = "15f60c68-74aa-4f04-a33d-6fa72eadf193";
  let starts = 0;
  let mode: "fail" | "block" | "ok" = "fail";
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered: () => void = () => {};
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const definition: PluginDefinition = {
    manifest: probeManifest(pluginId),
    async start() {
      starts += 1;
      if (mode === "fail") throw new Error("先失败");
      if (mode === "block") {
        mode = "ok";
        entered();
        await gate;
      }
      return probeContribution(pluginId);
    },
    async stop() {},
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const failed = await supervisor.start([{ definition }]);
  assert.equal(failed.running.includes(pluginId), false);
  assert.equal(starts, 1);
  mode = "block";
  const pending = supervisor.ensureStarted(pluginId);
  await inside;
  supervisor.revoke(pluginId);
  release();
  assert.equal(await pending, undefined);
  assert.equal(supervisor.generation(pluginId), undefined);
  assert.equal(supervisor.enabledPluginIds().includes(pluginId), false);
  assert.deepEqual(supervisor.enabledPluginIds(pluginId), [], "asked about the one plugin, the revoke is seen as well");
  const installId = supervisor.state(pluginId)?.install_id;
  assert.ok(installId);
  assert.notEqual(runtime.get(installId).state, "running");
  const enabled = await supervisor.enable(pluginId);
  assert.equal(enabled.status, "running");
  assert.equal((await supervisor.ensureStarted(pluginId))?.active(), true);
  assert.equal(supervisor.enabledPluginIds().includes(pluginId), true);
  assert.deepEqual(supervisor.enabledPluginIds(pluginId), [pluginId]);
  assert.deepEqual(supervisor.enabledPluginIds("unknown"), []);
  assert.equal(starts, 3);
});

// PRERR-02: real start failure keeps only Runtime-owned refusals detailed; every failure is still recorded.
test("PRERR-02: Runtime distinguishes its current refusals from plugin-raised and foreign common errors", async () => {
  const failures = [
    platformRefusal(pluginErrors.state_invalid("原始状态拒绝", { key: "" })),
    pluginErrors.state_invalid("插件伪造的状态拒绝", { key: "" }),
    pluginErrors.storage_denied("private-store-fixture-detail", { key: "" }),
    new ActionError("actions.forbidden", "foreign-fixture-detail", { text_key: "", kind: "forbidden" }),
  ];
  for (const [index, failure] of failures.entries()) {
    const pluginId = testPluginUuid(`prerr-02-${index}`);
    const repository = new MemoryPluginRuntimeRepository();
    const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const definition: PluginDefinition = { manifest: probeManifest(pluginId), async start() { throw failure; } };
    const { install } = runtime.install({ definition, deployment: "local", grants: ["network:probe"] });
    await assert.rejects(runtime.start(install.install_id), (error: unknown) => index === 0 ? error === failure : error instanceof ActionError
      && error.code === "plugin.executor_failed" && error.kind === "invalid"
      && error.text_key === "workbench.project-plugin-stages.start-failed" && error.message !== failure.message);
    assert.equal(runtime.get(install.install_id).state, "crashed");
    assert.equal(runtime.get(install.install_id).last_error_code, failure.code);
    assert.equal(runtime.contribution(install.install_id), null);
  }
});

// BL-read-check-generation: the read cache is keyed by the process generation as well as the microtask turn; a writer that changes
// authorization, enablement, display or the catalog advances it, so a same-turn continuation cannot keep an answer from the old epoch.
test("BL-read-check-generation a write generation still advances", () => {
  const before = currentReadCheckGeneration();
  advanceReadCheckGeneration();
  assert.equal(currentReadCheckGeneration(), before + 1);
});
