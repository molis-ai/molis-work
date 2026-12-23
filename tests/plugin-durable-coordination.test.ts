import { openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type {
  ArtifactVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import type {
  PluginContribution,
  PluginDefinition,
  PluginEventRecord,
  PluginManifest,
  PluginUpstreamReadyInputs,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { libraryBodyUuid } from "@molis-ai/molis-work-module-artifacts";
import { PluginEventBus, PluginInputGraph, PluginRuntime, PluginSupervisor, SqlitePluginEventsRepository, SqlitePluginWiringRepository } from "@molis-ai/molis-work-plugin-runtime";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

const BOARD = "board-durable";
const PROJECTS = "c11f5a02-6db0-417c-bb7d-d044d26829cc";
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const projectVersion = { version_uuid: "d003368f-2058-434f-b754-8fb41eba5121" };
const PROJECT_TYPE = "projects.project";
const CHANGED = `${CODING}.file-changed`;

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

function baseManifest(pluginId: string): PluginManifest {
  return {
    plugin_uuid: pluginId,
    name: pluginId,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${pluginId}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Main" }],
    },
  };
}

/** The 成果库's row for the version, as the store answers it: a reference to the body the 成果库 keeps, no body of its own (batch 111-3b). */
function artifactRecord(): ArtifactVersionRecord {
  return {
    ...projectVersion, artifact_id: "artifact-project", version: 3,
    project_id: BOARD,
    artifact_type_id: PROJECT_TYPE,
    schema_version: 1,
    producer_plugin_id: PROJECTS,
    producer_binding_signature: "sig",
    owner_actor_id: "actor",
    content_kind: "reference",
    payload: null,
    content_ref: libraryBodyUuid(BOARD, projectVersion.version_uuid),
    content_digest: "digest",
    size_bytes: 1,
    metadata: {},
    scope: "personal",
    availability: "available",
    unavailable_reason: null,
    lifecycle_state: "active",
    supersedes_version: null,
    created_by: "actor",
    created_at: "2026-09-19T00:00:00.000Z",
    archived_at: null,
    archived_by: null,
    origin: { kind: "pinned", subject: { kind: "project", id: "artifact-project" }, revision: "3" },
    title: "artifact-project",
    media_type: "application/json",
    trace: [],
  };
}

/** Build a host process over the same database file, as a restart would. */
function process(file: string, options: {
  codingStarts: boolean;
  onEvent?: (event: PluginEventRecord) => void;
  onReady?: (inputs: PluginUpstreamReadyInputs) => void;
}) {
  const db = openPluginTestDatabase(file);
  const runtime = new PluginRuntime(installRecordsOf(db), undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const bus = new PluginEventBus({
    projectId: BOARD,
    lifecycle: supervisor,
    repository: new SqlitePluginEventsRepository(db),
  });
  const graph = new PluginInputGraph({
    projectId: BOARD,
    lifecycle: supervisor,
    repository: new SqlitePluginWiringRepository(db),
    artifacts: { read: (reference) => reference.version_uuid === projectVersion.version_uuid ? artifactRecord() : null },
  });

  const projects: PluginDefinition = {
    manifest: {
      ...baseManifest(PROJECTS),
      // Ports imply these declarations; the Manifest validator refuses a Plugin without them.
      permissions: [{ permission: "artifact:write", reason: "发布当前项目" }],
      // Port values are process items: exchange data kept out of the 成果库 (artifact-positioning A2).
      artifacts: { produces: [], consumes: [] },
      process_items: { produces: [{ artifact_type_id: PROJECT_TYPE, schema_version: 1 }], consumes: [] },
      ports: {
        inputs: [],
        outputs: [{ port: "project", artifact_type_id: PROJECT_TYPE, schema_version: 1 }],
      },
      events: {
        publishes: [{ event_type_id: `${PROJECTS}.switched`, type_version: 1 }],
        subscribes: [],
      },
    },
    event_types: [{
      event_type_id: `${PROJECTS}.switched`,
      type_version: 1,
      validate: (payload) => payload,
    }],
    async start() {
      return { views: [view(PROJECTS)] } satisfies PluginContribution;
    },
    async stop() {},
  };

  const coding: PluginDefinition = {
    manifest: {
      ...baseManifest(CODING),
      permissions: [{ permission: "artifact:read", reason: "读取当前项目" }],
      artifacts: { produces: [], consumes: [] },
      process_items: { produces: [], consumes: [{ artifact_type_id: PROJECT_TYPE, schema_version: 1 }] },
      ports: {
        inputs: [{ port: "project", artifact_type_id: PROJECT_TYPE, schema_version: 1 }],
        outputs: [],
      },
      events: {
        publishes: [{ event_type_id: CHANGED, type_version: 1 }],
        subscribes: [{
          event_type_id: `${PROJECTS}.switched`,
          type_version: 1,
          from_plugin_ids: [PROJECTS],
        }],
      },
    },
    event_types: [{ event_type_id: CHANGED, type_version: 1, validate: (payload) => payload }],
    async start() {
      if (!options.codingStarts) throw new Error("Coding 启动失败");
      return {
        views: [view(CODING)],
        onEvent: (event) => options.onEvent?.(event),
        onUpstreamReady: (inputs) => options.onReady?.(inputs),
        onUpstreamUnavailable: () => {},
      } satisfies PluginContribution;
    },
    async stop() {},
  };

  return {
    db,
    supervisor,
    bus,
    graph,
    start: () => supervisor.start([{ definition: projects }, { definition: coding }]),
    publishEvent: (payload: unknown) => {
      const installId = supervisor.state(PROJECTS)?.install_id;
      assert.ok(installId);
      return bus.publish(
        { project_id: BOARD, plugin_id: PROJECTS, install_id: installId },
        { event_type_id: `${PROJECTS}.switched`, type_version: 1, payload },
      );
    },
  };
}

test("events and wiring survive a host restart on the same database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-durable-"));
  const file = join(directory, "coordination.db");
  try {
    // First process: Coding cannot start, so nothing reaches it.
    const received: unknown[] = [];
    const first = process(file, { codingStarts: false, onEvent: (event) => received.push(event.payload) });
    await first.start();
    first.graph.bind({
      project_id: BOARD,
      target_plugin_id: CODING,
      target_port: "project",
      source_plugin_id: PROJECTS,
      source_port: "project",
      origin: "user",
      actor_id: "actor",
    });
    first.graph.publish({
      plugin_id: PROJECTS,
      port: "project",
      reference: projectVersion,
      scope_key: "workspace-a",
    });
    first.publishEvent({ project: "alpha" });
    first.graph.evaluate(CODING);
    await first.bus.drain();
    await first.graph.drain();
    assert.deepEqual(received, []);
    assert.equal(first.bus.log(BOARD).length, 1);
    assert.equal(first.bus.cursors(BOARD, CODING)[0]?.delivered_sequence, 0);
    const installation = first.supervisor.installation(CODING);
    await first.bus.close();
    first.db.close();

    // Second process over the same file: the binding is restored from storage and
    // the unacknowledged event is replayed exactly once.
    const replayed: unknown[] = [];
    const delivered: PluginUpstreamReadyInputs[] = [];
    const second = process(file, {
      codingStarts: true,
      onEvent: (event) => replayed.push(event.payload),
      onReady: (inputs) => delivered.push(inputs),
    });
    await second.start();
    assert.equal(second.supervisor.installation(CODING)?.installation_generation, installation?.installation_generation,
      "重启必须续接原安装，不能重装后继承旧事件");

    assert.equal(
      second.graph.status(CODING).status,
      "ready",
      "重启后应从库里恢复连线和端口当前版本",
    );
    second.graph.evaluateAll();
    await second.graph.drain();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.project?.version, 3);
    assert.equal(delivered[0]?.project?.version_uuid, projectVersion.version_uuid);

    await second.bus.resume(BOARD);
    await second.bus.drain();
    assert.deepEqual(replayed, [{ project: "alpha" }]);
    assert.equal(second.bus.cursors(BOARD, CODING)[0]?.delivered_sequence, 1);

    await second.bus.resume(BOARD);
    await second.bus.drain();
    assert.equal(replayed.length, 1, "再次 resume 不应重复投递");
    await second.bus.close();
    second.db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// One source per input port in the durable store too (artifact-positioning, 2026-10-04): a fixed 成果 version and another
// plugin's output replace each other, survive reopening, and go with the plugin that is removed.
test("a port's fixed version and plugin source replace each other durably and leave with the plugin", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-wiring-fixed-"));
  const path = join(directory, "wiring.sqlite");
  try {
    let db = openPluginTestDatabase(path);
    let repository = new SqlitePluginWiringRepository(db);
    const fixed = { project_id: "b", target_plugin_id: "consumer", target_port: "report", version_uuid: "600ccea4-b24e-4d14-b5f6-75147d018ee9", actor_id: "web-user", created_at: "2026-10-04T00:00:00.000Z" };
    const plugin = { project_id: "b", target_plugin_id: "consumer", target_port: "report", source_plugin_id: "producer", source_port: "report",
      origin: "default" as const, created_at: "2026-10-04T00:00:00.000Z", updated_at: "2026-10-04T00:00:00.000Z" };
    repository.saveBinding(plugin);
    repository.saveArtifactBinding(fixed);
    assert.equal(repository.getBinding("b", "consumer", "report"), null);
    db.close(); db = openTestSqlite(path); repository = new SqlitePluginWiringRepository(db);
    assert.deepEqual(repository.getArtifactBinding("b", "consumer", "report"), fixed);
    repository.saveBinding(plugin);
    assert.equal(repository.getArtifactBinding("b", "consumer", "report"), null);
    repository.saveArtifactBinding(fixed);
    repository.deleteBindingsForPlugin("b", "consumer");
    assert.deepEqual([repository.getArtifactBinding("b", "consumer", "report"), repository.getBinding("b", "consumer", "report")], [null, null]);
    db.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("P2-08 SqlitePluginWiringRepository wraps dual-statement writes and deletes in SAVEPOINT", () => {
  const db = openPluginTestDatabase(":memory:");
  try {
    const repository = new SqlitePluginWiringRepository(db);
    const plugin = {
      project_id: "b", target_plugin_id: "consumer", target_port: "report",
      source_plugin_id: "producer", source_port: "report",
      origin: "default" as const, created_at: "2026-10-04T00:00:00.000Z", updated_at: "2026-10-04T00:00:00.000Z",
    };
    const fixed = {
      project_id: "b", target_plugin_id: "consumer", target_port: "report",
      version_uuid: "600ccea4-b24e-4d14-b5f6-75147d018ee9", actor_id: "web-user", created_at: "2026-10-04T00:00:00.000Z",
    };

    repository.saveArtifactBinding(fixed);
    db.exec("CREATE TRIGGER fail_port_insert BEFORE INSERT ON plugin_port_bindings BEGIN SELECT RAISE(ABORT, 'boom_insert_binding'); END;");
    assert.throws(() => repository.saveBinding(plugin), /boom_insert_binding/);
    assert.deepEqual(repository.getArtifactBinding("b", "consumer", "report"), fixed, "failed saveBinding rolls back deleting artifact binding");
    db.exec("DROP TRIGGER fail_port_insert;");

    repository.saveBinding(plugin);
    db.exec("CREATE TRIGGER fail_artifact_insert BEFORE INSERT ON plugin_port_artifact_bindings BEGIN SELECT RAISE(ABORT, 'boom_insert_artifact'); END;");
    assert.throws(() => repository.saveArtifactBinding(fixed), /boom_insert_artifact/);
    assert.deepEqual(repository.getBinding("b", "consumer", "report"), plugin, "failed saveArtifactBinding rolls back deleting plugin binding");
    db.exec("DROP TRIGGER fail_artifact_insert;");

    repository.saveBinding(plugin);
    const secondFixed = { ...fixed, target_port: "other" };
    repository.saveArtifactBinding(secondFixed);
    db.exec("CREATE TRIGGER fail_artifact_delete BEFORE DELETE ON plugin_port_artifact_bindings BEGIN SELECT RAISE(ABORT, 'boom_delete_artifact'); END;");
    assert.throws(() => repository.deleteBindingsForPlugin("b", "consumer"), /boom_delete_artifact/);
    assert.deepEqual(repository.getBinding("b", "consumer", "report"), plugin, "failed deleteBindingsForPlugin rolls back deleting plugin bindings");
    assert.deepEqual(repository.getArtifactBinding("b", "consumer", "other"), secondFixed);
    db.exec("DROP TRIGGER fail_artifact_delete;");
  } finally {
    db.close();
  }
});
