import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { denyToPlugins, pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  PluginContribution,
  PluginDefinition,
  PluginHostServices,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { MemoryPluginEventsRepository, MemoryPluginWiringRepository, PluginEventBus, PluginInputGraph, PluginRuntime, PluginSupervisor, portArtifactId } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import {
  DEMO_PROJECT_ID,
  LocalProjectDatabase,
  PluginHostExecutor,
  seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { artifactPreview } from "./fixtures/artifact-preview.js";

const PRODUCER = "b73bec42-e0bf-45fd-a89c-949c71d676e7";
const CONSUMER = "024d7107-c0bd-4200-8bfc-94850fa870d4";
const TYPE = "demo.payload";
const EVENT = `${PRODUCER}.updated`;

function demoAction(capability_id: string): ActionDefinition<{ value: string }, string> {
  return { capability_id, operation: "query", action: { title: capability_id, description: "Demo read", kind: "query", effect: "read", scope: "project",
    audiences: ["plugin"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, output_schema: { type: "string" } } };
}
const CAPABILITY = demoAction("demo.read.v1");
const FORBIDDEN = demoAction("demo.secret.v1");

function view(pluginId: string): UiContribution {
  return {
    descriptor: {
      contribution_id: `${pluginId}.main`,
      kind: "primary-page",
      label: "main",
      slots: [],
    },
    render: () => "<section></section>",
  };
}

function manifestFor(input: {
  id: string;
  inputs?: string[];
  outputs?: string[];
  publishes?: boolean;
  subscribes?: boolean;
}): PluginManifest {
  const events = input.publishes === true || input.subscribes === true
    ? {
      events: {
        publishes: input.publishes === true ? [{ event_type_id: EVENT, type_version: 1 }] : [],
        subscribes: input.subscribes === true
          ? [{ event_type_id: EVENT, type_version: 1, from_plugin_ids: [PRODUCER] }]
          : [],
      },
    }
    : {};
  return {
    plugin_uuid: input.id,
    name: input.id,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [
      { permission: "ui:register", reason: "注册视图" },
      ...((input.outputs ?? []).length > 0
        ? [{ permission: "artifact:write", reason: "发布端口值" }]
        : []),
      ...((input.inputs ?? []).length > 0
        ? [{ permission: "artifact:read", reason: "读取输入" }]
        : []),
    ],
    capabilities: { provides: []},
    artifacts: { produces: [], consumes: [] },
    // Port values are process items: exchange data kept out of the 成果库 (artifact-positioning A2).
    process_items: {
      produces: (input.outputs ?? []).length > 0
        ? [{ artifact_type_id: TYPE, schema_version: 1 }]
        : [],
      consumes: (input.inputs ?? []).length > 0
        ? [{ artifact_type_id: TYPE, schema_version: 1 }]
        : [],
    },
    ui: {
      contributions: [`${input.id}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Main" }],
    },
    ports: {
      inputs: (input.inputs ?? []).map((port) => ({
        port,
        artifact_type_id: TYPE,
        schema_version: 1,
      })),
      outputs: (input.outputs ?? []).map((port) => ({
        port,
        artifact_type_id: TYPE,
        schema_version: 1,
      })),
    },
    ...events,
  };
}

interface Harness {
  actions: ReturnType<typeof pluginActions>;
  runtime: PluginRuntime;
  artifacts: ArtifactsModule;
  processItems: ProcessItemsModule;
  supervisor: PluginSupervisor;
  wiring: PluginInputGraph;
  events: PluginEventBus;
  services: Record<string, PluginHostServices | undefined>;
  invoked: string[];
  received: unknown[];
  delivered: string[][];
  /** The test's Home, whose asset store keeps the bodies of the 成果 a case writes (`keepLibraryVersion`). */
  home: string;
  close(): void;
}

function harness(definitions: (register: Harness) => PluginDefinition[], partial = false): Harness {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-services-"));
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const artifacts = new ArtifactsModule({
    db: store.db,
    appendEvent: (event) => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId),
  });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: (event) => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });

  const invoked: string[] = [];
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  // The Host actions a plugin may consume, as a system provider offers them.
  actions.registry.registerProvider({ provider: { provider_id: "demo-host", title: "Demo", kind: "system" }, definitions: [CAPABILITY, FORBIDDEN],
    handlers: [CAPABILITY, FORBIDDEN].map(definition => ({ ...definition, handle: () => { invoked.push(definition.capability_id); return "ok"; } })) });
  const executor = new PluginHostExecutor({ actions: pluginActions(store, DEMO_PROJECT_ID),
    project_id: DEMO_PROJECT_ID,
    actor_id: "tester",
    artifacts,
    processItems,
    ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
  });
  // A plugin that declares actions (the preview of a 成果 type it pins) is installed against the Kernel that holds them.
  const runtime = new PluginRuntime(undefined, executor, { owners: ISOLATED_OWNERS, actions: pluginActions(store, DEMO_PROJECT_ID), ...(partial ? { redemption: () => ({ partial: true }) } : {}) });
  const supervisor = new PluginSupervisor(runtime);
  const wiring = new PluginInputGraph({
    projectId: DEMO_PROJECT_ID,
    lifecycle: supervisor,
    repository: new MemoryPluginWiringRepository(),
    artifacts: {
      read: (reference) => processItems.query.getArtifactVersion(DEMO_PROJECT_ID, reference)
        ?? artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference),
    },
  });
  const events = new PluginEventBus({
    projectId: DEMO_PROJECT_ID,
    lifecycle: supervisor,
    repository: new MemoryPluginEventsRepository(),
  });
  // The one explicit seam: the services exist only after the lifecycle does.
  executor.attach({
    events,
    wiring,
    dependencyCheck: () => ({ available: true }),
    scopeKey: "workspace-a",
  });

  const rig: Harness = {
    actions: pluginActions(store, DEMO_PROJECT_ID),
    runtime,
    artifacts,
    processItems,
    supervisor,
    wiring,
    events,
    services: {},
    invoked,
    received: [],
    delivered: [],
    home: directory,
    close() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
  void definitions;
  return rig;
}

function definitionFor(rig: Harness, manifest: PluginManifest, actions: PluginContribution["actions"] = []): PluginDefinition {
  return {
    manifest,
    ...((manifest.events?.publishes ?? []).length > 0
      ? {
        event_types: [{
          event_type_id: EVENT,
          type_version: 1,
          validate: (payload: unknown) => payload,
        }],
      }
      : {}),
    async start(context) {
      rig.services[manifest.plugin_uuid] = context.services;
      const contribution: PluginContribution = {
        views: [view(manifest.plugin_uuid)],
        ...(actions.length > 0 ? { actions } : {}),
        ...((manifest.events?.subscribes ?? []).length > 0
          ? { onEvent: (event) => { rig.received.push(event.payload); } }
          : {}),
        ...((manifest.ports?.inputs ?? []).length > 0
          ? {
            onUpstreamReady: (inputs) => { rig.delivered.push(Object.keys(inputs).sort()); },
            onUpstreamUnavailable: () => {},
          }
          : {}),
      };
      return contribution;
    },
    async stop() {},
  };
}

test("a Plugin receives exactly the services its Manifest declared", async () => {
  const rig = harness(() => []);
  try {
    const producer = manifestFor({
      id: PRODUCER,
      outputs: ["payload"],
      publishes: true,
    });
    const consumer = manifestFor({ id: CONSUMER, inputs: ["payload"], subscribes: true });
    await rig.supervisor.start([
      { definition: definitionFor(rig, producer) },
      { definition: definitionFor(rig, consumer) },
    ]);

    const producerServices = rig.services[PRODUCER];
    assert.ok(producerServices?.outputs, "声明了输出端口就该拿到 outputs");
    assert.ok(producerServices?.events, "声明了发布事件就该拿到 events");
    assert.ok(producerServices?.actions, "插件经 actions 调用它消费的动作");
    assert.equal(Reflect.get(producerServices!, "capabilities"), undefined, "typed 的 capabilities 通道已删除");
    assert.equal(producerServices?.inputs, undefined, "没有输入端口就不该拿到 inputs");

    const consumerServices = rig.services[CONSUMER];
    assert.ok(consumerServices?.inputs, "声明了输入端口就该拿到 inputs");
    assert.equal(consumerServices?.outputs, undefined, "没有输出端口就不该拿到 outputs");
    assert.equal(consumerServices?.events, undefined, "只订阅不发布就不该拿到发布口");
    assert.equal(Reflect.get(consumerServices!, "capabilities"), undefined, "typed 的 capabilities 通道已删除");
  } finally {
    rig.close();
  }
});

test("113 P 0a PW-6 PW-4 an action the Manifest never listed reaches the Host in the same space; once the person denies it, it is refused before the Host is asked", async () => {
  const rig = harness(() => []);
  try {
    await rig.supervisor.start([{
      definition: definitionFor(rig, manifestFor({ id: PRODUCER })),
    }]);
    const actions = rig.services[PRODUCER]?.actions;
    assert.ok(actions);
    const control = { beforeEffect: async () => {} };

    // PW-6: what the Manifest lists does not decide; the Host's permission service does, and in one space a read passes.
    assert.deepEqual(actions.availability(FORBIDDEN), { available: true });
    assert.equal(await actions.invoke(FORBIDDEN, { value: "x" }, control), "ok");
    assert.deepEqual(actions.availability(CAPABILITY), { available: true });
    assert.equal(await actions.invoke(CAPABILITY, { value: "x" }, control), "ok");
    assert.deepEqual(rig.invoked, ["demo.secret.v1", "demo.read.v1"]);

    // PW-4: the person denies it; the call is refused before the Host's handler runs. (`availability` is the dependency's state, which the
    // deny does not change; the permission is asked on admission and before the effect.)
    denyToPlugins(rig.actions, FORBIDDEN.capability_id);
    await assert.rejects(
      () => actions.invoke(FORBIDDEN, { value: "x" }, control),
      (error: unknown) => (error instanceof ActionError && error.code === "actions.plugin_permission"),
    );
    assert.deepEqual(rig.invoked, ["demo.secret.v1", "demo.read.v1"], "被拒绝的调用不该到达宿主");
  } finally {
    rig.close();
  }
});

test("publishing on an output port feeds a bound consumer a real Artifact version", async () => {
  const rig = harness(() => []);
  try {
    const producer = manifestFor({ id: PRODUCER, outputs: ["payload"] });
    const consumer = manifestFor({ id: CONSUMER, inputs: ["payload"] });
    await rig.supervisor.start([
      { definition: definitionFor(rig, producer) },
      { definition: definitionFor(rig, consumer) },
    ]);
    rig.wiring.bind({
      project_id: DEMO_PROJECT_ID,
      target_plugin_id: CONSUMER,
      target_port: "payload",
      source_plugin_id: PRODUCER,
      source_port: "payload",
      origin: "user",
      actor_id: "tester",
    });

    const outputs = rig.services[PRODUCER]?.outputs;
    assert.ok(outputs);
    const result = outputs.publish({
      port: "payload",
      content: { kind: "inline", payload: { note: "第一版" } },
    });
    assert.equal(result.artifact.artifact_id, portArtifactId(PRODUCER, "payload"));
    assert.equal(result.artifact.version, 1);
    await rig.wiring.drain();
    assert.deepEqual(rig.delivered, [["payload"]]);

    const inputs = rig.services[CONSUMER]?.inputs;
    assert.ok(inputs);
    assert.deepEqual(inputs.status(), { status: "ready", ports: ["payload"] });
    assert.deepEqual(inputs.read("payload")?.payload, { note: "第一版" });

    // A second publish advances the same Artifact identity, so the port has a history.
    const second = outputs.publish({ port: "payload", content: { kind: "inline", payload: { note: "第二版" } } });
    await rig.wiring.drain();
    assert.equal(second.artifact.version, 2);
    assert.deepEqual(inputs.reference("payload"), { version_uuid: second.artifact.version_uuid });
    assert.deepEqual(rig.delivered, [["payload"], ["payload"]]);
  } finally {
    rig.close();
  }
});

test("invalidating an output withdraws it from the consumer", async () => {
  const rig = harness(() => []);
  try {
    await rig.supervisor.start([
      { definition: definitionFor(rig, manifestFor({ id: PRODUCER, outputs: ["payload"] })) },
      { definition: definitionFor(rig, manifestFor({ id: CONSUMER, inputs: ["payload"] })) },
    ]);
    rig.wiring.bind({
      project_id: DEMO_PROJECT_ID,
      target_plugin_id: CONSUMER,
      target_port: "payload",
      source_plugin_id: PRODUCER,
      source_port: "payload",
      origin: "user",
      actor_id: "tester",
    });
    const outputs = rig.services[PRODUCER]!.outputs!;
    outputs.publish({ port: "payload", content: { kind: "inline", payload: { note: "x" } } });
    await rig.wiring.drain();
    assert.equal(rig.delivered.length, 1);

    outputs.invalidate("payload", "项目已切换");
    await rig.wiring.drain();
    assert.equal(rig.services[CONSUMER]!.inputs!.status().status, "missing");
    assert.equal(rig.services[CONSUMER]!.inputs!.read("payload"), null);
  } finally {
    rig.close();
  }
});

test("a published event reaches a subscriber through the real Host services", async () => {
  const rig = harness(() => []);
  try {
    await rig.supervisor.start([
      { definition: definitionFor(rig, manifestFor({ id: PRODUCER, publishes: true })) },
      { definition: definitionFor(rig, manifestFor({ id: CONSUMER, subscribes: true })) },
    ]);
    const events = rig.services[PRODUCER]?.events;
    assert.ok(events);

    const accepted = events.publish({
      event_type_id: EVENT,
      type_version: 1,
      payload: { note: "有变化" },
    });
    assert.equal(accepted.accepted, true);
    await rig.events.drain();
    assert.deepEqual(rig.received, [{ note: "有变化" }]);
  } finally {
    rig.close();
  }
});


test("a 成果 port carries a pinned version by selection: exact identity, no copy, and only the producer's own available version of its type", async () => {
  const rig = harness(() => []);
  try {
    const REPORT = "demo.report";
    const producer = manifestFor({ id: PRODUCER, outputs: ["payload"] });
    producer.permissions.push({ permission: "artifact:read", reason: "读取自己的固定成果" });
    producer.ports!.outputs.push({ port: "report", artifact_type_id: REPORT, schema_version: 1 });
    // Each 成果 type a plugin pins is named and has a preview action of its own plugin.
    const reportPreview = artifactPreview(PRODUCER, REPORT), otherPreview = artifactPreview(PRODUCER, "other.type"), consumerPreview = artifactPreview(CONSUMER, REPORT);
    producer.actions = [reportPreview.definition, otherPreview.definition];
    producer.artifacts.produces.push(reportPreview.type, otherPreview.type);
    producer.artifacts.consumes.push({ artifact_type_id: REPORT, schema_version: 1 }, { artifact_type_id: "other.type", schema_version: 1 });
    const consumer = manifestFor({ id: CONSUMER, inputs: ["payload"] });
    consumer.ports!.inputs.push({ port: "report", artifact_type_id: REPORT, schema_version: 1, optional: true });
    consumer.artifacts.consumes.push({ artifact_type_id: REPORT, schema_version: 1 });
    consumer.actions = [consumerPreview.definition];
    consumer.artifacts.produces.push(consumerPreview.type);
    consumer.permissions.push({ permission: "artifact:write", reason: "发布自己的成果" });
    await rig.supervisor.start([{ definition: definitionFor(rig, producer, [reportPreview.handler, otherPreview.handler]) }, { definition: definitionFor(rig, consumer, [consumerPreview.handler]) }]);
    rig.wiring.bind({ project_id: DEMO_PROJECT_ID, target_plugin_id: CONSUMER, target_port: "report", source_plugin_id: PRODUCER, source_port: "report", origin: "user", actor_id: "tester" });
    const services = rig.services[PRODUCER]!, outputs = services.outputs!;
    // A 成果 under a plugin's identity, as the 成果库 holds one (batch 111-3b): a reference to its body. A plugin fixes its own with `services.fixedVersions`.
    const pin = (producer: string, input: { artifact_id: string; artifact_type_id: string; payload: unknown; title: string }) => keepLibraryVersion(rig.home, rig.artifacts, {
      ...pinnedArtifact(input.title), artifact_id: input.artifact_id, version: 1, artifact_type_id: input.artifact_type_id, schema_version: 1, payload: input.payload,
      project_id: DEMO_PROJECT_ID, actor_id: "tester", producer: { plugin_id: producer, binding_signature: producer } });
    const original = await pin(PRODUCER, { artifact_id: "fixed-report-one", artifact_type_id: REPORT, payload: { note: "不可改写的原报告" }, title: "原报告" });
    const fixed = { version_uuid: original.artifact.version_uuid };
    const count = rig.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length;
    assert.deepEqual(outputs.select({ port: "report", reference: fixed, expected_reference: null }), fixed);
    await rig.wiring.drain();
    assert.deepEqual(rig.services[CONSUMER]!.inputs!.reference("report"), fixed);
    assert.deepEqual(rig.services[CONSUMER]!.artifacts!.read(fixed), original.artifact);
    assert.equal(rig.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, count, "selection does not copy the report");
    assert.deepEqual(outputs.select({ port: "report", reference: fixed, expected_reference: null }), fixed, "lost-response retry is harmless");
    assert.throws(() => outputs.publish({ port: "report", content: { kind: "inline", payload: { note: "直接写进端口" } } }), { code: "plugin.port_binding_invalid", text_key: "workbench.plugin-runtime.error.fix-version" },
      "a 成果 reaches a port only after it is pinned");
    const foreign = (await pin(CONSUMER, { artifact_id: "foreign-report", artifact_type_id: REPORT, payload: { note: "另一个生产者" }, title: "另一个生产者" })).artifact;
    assert.throws(() => outputs.select({ port: "report", reference: foreign, expected_reference: fixed }), { code: "plugin.port_binding_invalid", text_key: "workbench.plugin-runtime.error.own-version" });
    const wrong = (await pin(PRODUCER, { artifact_id: "other-kind", artifact_type_id: "other.type", payload: {}, title: "另一种成果" })).artifact;
    assert.throws(() => outputs.select({ port: "report", reference: wrong, expected_reference: fixed }), { code: "plugin.port_type_mismatch", text_key: "workbench.plugin-runtime.error.output-type" });
    rig.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "tester", ...fixed });
    // The person reads why in words; the reason stays machine-readable in the details.
    assert.throws(() => outputs.select({ port: "report", reference: fixed, expected_reference: null }),
      { code: "artifacts.plugin_incompatible", kind: "invalid", text_key: "workbench.artifacts.error.archived", details: { reason: "artifact_archived" } });
  } finally { rig.close(); }
});

test("W5-01-D1-06: a process item port keeps its own version sequence: selecting an older version guards stale choices and never rewinds generation", async () => {
  const rig = harness(() => []);
  try {
    const producer = manifestFor({ id: PRODUCER, outputs: ["payload"] });
    producer.permissions.push({ permission: "artifact:read", reason: "读取自己的过程项" });
    producer.process_items!.consumes.push({ artifact_type_id: TYPE, schema_version: 1 });
    await rig.supervisor.start([
      { definition: definitionFor(rig, producer) },
      { definition: definitionFor(rig, manifestFor({ id: CONSUMER, inputs: ["payload"], outputs: ["other"] })) },
    ]);
    rig.wiring.bind({ project_id: DEMO_PROJECT_ID, target_plugin_id: CONSUMER, target_port: "payload", source_plugin_id: PRODUCER, source_port: "payload", origin: "user", actor_id: "tester" });
    const outputs = rig.services[PRODUCER]!.outputs!;
    const first = outputs.publish({ port: "payload", content: { kind: "inline", payload: { note: "端口第一版" } } }).artifact;
    assert.equal(first.version, 1);
    assert.equal(rig.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first), null, "port values never land in the 成果库");
    const second = outputs.publish({ port: "payload", content: { kind: "inline", payload: { note: "下一版" } } }).artifact;
    assert.equal(second.version, 2);
    assert.throws(() => outputs.select({ port: "payload", reference: first, expected_reference: first }), { code: "plugin.port_binding_invalid", text_key: "workbench.plugin-runtime.error.output-changed" });
    outputs.select({ port: "payload", reference: first, expected_reference: second });
    await rig.wiring.drain();
    assert.deepEqual(rig.services[CONSUMER]!.inputs!.reference("payload"), { version_uuid: first.version_uuid });
    const third = outputs.publish({ port: "payload", content: { kind: "inline", payload: { note: "第三版" } } }).artifact;
    assert.equal(third.version, 3, "selecting an old version must not rewind generation");
    const process = rig.services[PRODUCER]!.processItems!;
    assert.deepEqual(process.head(first.artifact_id), { version_uuid: third.version_uuid, version: 3 });
    assert.deepEqual(process.readOwn(first), first);
    assert.deepEqual(process.readOwn(third), third);
    const unbound = process.record({ artifact_id: "unbound-process", version: 1, artifact_type_id: TYPE, schema_version: 1,
      content: { kind: "inline", payload: { note: "未连端口也能读取" } }, metadata: { title: "独立过程项" } }).artifact;
    const catalogue = rig.services[CONSUMER]!.artifacts!.listConsumable();
    assert.deepEqual(catalogue.map(row => [row.version_uuid, row.artifact_id, row.version]), rig.processItems.query.listArtifacts(DEMO_PROJECT_ID).map(row => [row.version_uuid, row.artifact_id, row.version]));
    assert.equal(catalogue.find(row => row.version_uuid === unbound.version_uuid)?.title, "独立过程项");
    const foreign = rig.services[CONSUMER]!.outputs!.publish({ port: "other", content: { kind: "inline", payload: { note: "另一个生产者" } } }).artifact;
    assert.throws(() => outputs.select({ port: "payload", reference: foreign, expected_reference: outputs.reference("payload") }), { code: "plugin.port_binding_invalid", text_key: "workbench.plugin-runtime.error.own-version" });
    assert.throws(() => outputs.select({ port: "undeclared", reference: first, expected_reference: null }), { code: "plugin.port_unknown", text_key: "common.error.invalid" });
    await rig.runtime.stop(rig.supervisor.state(PRODUCER)!.install_id!);
    assert.deepEqual(rig.services[CONSUMER]!.artifacts!.read(first), first, "producer stop does not invalidate a fixed consumable version");
    assert.ok(rig.services[CONSUMER]!.artifacts!.listConsumable().some(row => row.version_uuid === unbound.version_uuid));
    // BL-411: outside every call the stopped producer's handles are refused and answer nothing (they answered both above).
    assert.equal(process.readOwn(first), undefined);
    assert.equal(process.head(first.artifact_id), undefined);
  } finally { rig.close(); }
});


// The actual Runtime action scope, rather than a supplied author callback, must determine attribution through the Host.
test("W5-01-D1-04 W5-01-D1-06: Host services retain the current action author and reject another actor's personal process recovery", async () => {
  const rig = harness(() => []);
  try {
    const producer = manifestFor({ id: PRODUCER, inputs: ["input"], outputs: ["payload"] });
    const preview = artifactPreview(PRODUCER, "example.note");
    const record: ActionDefinition = { capability_id: `${PRODUCER}.record`, operation: "command", action: {
      title: "记下当前调用者", description: "用宿主绑定的身份固定结果", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"],
      permissions: ["artifact:write"], subject_kinds: [], input_schema: { type: "object", properties: {}, required: [] },
      output_schema: { type: "null" },
    } };
    producer.actions = [preview.definition, record];
    producer.artifacts.produces = [preview.type];
    // A 成果's author is recorded where the plugin fixes it (`services.fixedVersions`, `fixed_by`); a process item's here.
    const handlers: NonNullable<PluginContribution["actions"]> = [preview.handler, { ...record, execution: "sync", handle() {
      const services = rig.services[PRODUCER]!;
      services.processItems!.record({ artifact_id: "host-authored-process", version: 1, artifact_type_id: TYPE, schema_version: 1,
        content: { kind: "inline", payload: {} } });
      return null;
    } }];
    await rig.supervisor.start([{ definition: definitionFor(rig, producer, handlers) }]);
    await rig.actions.client.invoke({ actor_id: "actual-caller", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:write"] }, record, {});
    const process = rig.processItems.query.latestArtifactVersion(DEMO_PROJECT_ID, "host-authored-process");
    assert.ok(process);
    assert.equal(process.version, 1);
    assert.equal(process.created_by, "actual-caller");
    assert.equal(process.owner_actor_id, "actual-caller");
    const services = rig.services[PRODUCER]!;
    assert.throws(() => services.processItems!.head(process.artifact_id), { code: "artifacts.plugin_denied" });
    assert.throws(() => services.processItems!.readOwn(process), { code: "artifacts.plugin_denied" });
    assert.equal(services.artifacts!.listConsumable().some(row => row.version_uuid === process.version_uuid), false);
  } finally { rig.close(); }
});


test("saved history refuses a foreign Runtime before selecting its session storage", async () => {
  const rig = harness(() => []);
  try {
    const manifest = manifestFor({ id: PRODUCER });
    manifest.permissions.push({ permission: "storage:private", reason: "Read owned history" });
    const agent = { roles: [{ role_id: "reader", name: "Reader", prompts: ["reader"] }] };
    await rig.supervisor.start([{ definition: definitionFor(rig, { ...manifest, agent, prompts: declarationsOf([agentPrompt("reader", "Read.")]) }) }]);
    const history = rig.services[PRODUCER]?.savedHistory;
    assert.ok(history);
    await assert.rejects(history.read("unregistered-runtime", "same-session-id"), { code: "actions.unavailable", text_key: "common.error.unavailable" });
  } finally { rig.close(); }
});
