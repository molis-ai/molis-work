import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ArtifactsModule, ProcessItemsModule, createPluginArtifactClient, libraryBytesBodyOf } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { assertPluginActionCurrent, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginArtifactClient, PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { DEMO_PROJECT_ID, versionBodyContent } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { artifactPreview } from "./fixtures/artifact-preview.js";
import { boardSnapshot, seedBoard } from "./fixtures/goal-application.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
/** The kind each Runtime refusal carries (P1-20): a denied grant is forbidden, a definition clash a conflict, the rest invalid. */
const runtimeRefusalKind = (code: string) => code === "plugin.grant_denied" ? "forbidden" : code === "plugin.definition_conflict" ? "conflict" : "invalid";
/** A bare kernel has no action gateway; the client still runs under the caller its Host would issue the session. */
const sessionCaller = (manifest: PluginManifest, context: PluginStartContext, actor: string): HostPluginCaller =>
  ({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, actor_id: actor, project_id: DEMO_PROJECT_ID, declaration: { manifest }, assertActive: () => {} });

/**
 * The Host's reader of the bodies the 成果库 keeps (`pluginKeptContentFor`), over a test Home and one permission service: read as the plugin, JSON
 * when the asset is JSON, the bytes otherwise.
 */
function keptContentReader(home: string) {
  const { database, close } = memoryPermissionDatabase();
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: home, permissions: () => permissions };
  const forPlugin = (pluginId: string, actor = "author") => async (version: Parameters<typeof versionBodyContent>[2]) => {
    const body = await versionBodyContent(reader, { actor_id: actor, project_id: DEMO_PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: pluginId }, permissions: [] },
      version, { bytes: true });
    return "json" in body ? body.json : body.bytes;
  };
  return { forPlugin, close };
}

/**
 * A 成果 a plugin produced, as the 成果库 holds it (batch 111-3b): a reference to its body, here one the 成果库 keeps in the test Home, recorded
 * under the producer's identity. A plugin no longer writes 成果 through this client; it fixes them with `services.fixedVersions`.
 */
function producedBy(pluginId: string, input: Omit<LibraryVersionInput, "project_id" | "actor_id" | "producer">): LibraryVersionInput {
  return { ...input, project_id: DEMO_PROJECT_ID, actor_id: "author", producer: { plugin_id: pluginId, binding_signature: pluginId } };
}

function artifactAuthor(name: string, schemaVersion = 1) {
  const pluginId = testPluginUuid(`com.example.${name}`);
  const preview = artifactPreview(pluginId);
  const manifest: PluginManifest = {
    plugin_uuid: pluginId, name,
    publisher: { publisher_id: "fixture" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [
      { permission: "artifact:write", reason: "Publish notes" },
      { permission: "artifact:read", reason: "Read notes" },
    ],
    capabilities: { provides: [] },
    actions: [preview.definition],
    artifacts: { produces: [preview.type], consumes: [{ artifact_type_id: "example.note", schema_version: schemaVersion }] },
    ui: { contributions: [] },
  };
  return { manifest, handler: preview.handler };
}

test("W5-01-D1-01: installed Plugins exchange exact Artifact versions by type, with bound authority and real denied side effects", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-artifacts-"));
  const bodies = keptContentReader(directory);
  const databasePath = join(directory, "board.db");
  seedBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const api = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  // A plugin that declares actions (the preview of its 成果 type) is installed against the Kernel that holds them.
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS, actions: pluginActions(store, DEMO_PROJECT_ID) });
  try {
    // W5-08-MOD-03/04: process-item publication stays behind the same business services.
    for (const entry of [processItems, processItems.service, processItems.query, processItems.commands]) {
      assert.equal("repository" in entry, false);
    }
    async function author(name: string, options: { read?: boolean; schema?: number; actor?: string; nameText?: PluginManifest["name_text"] } = {}) {
      let client!: PluginArtifactClient;
      let dispose = () => {};
      // A produced 成果 type is named and has a preview of its own (specs/artifact-positioning A1/A7).
      const { manifest, handler } = artifactAuthor(name, options.schema);
      if (options.nameText) manifest.name_text = options.nameText;
      const definition: PluginDefinition = { manifest, async start(context) {
        const hosted = createPluginArtifactClient({ assertInput: assertActionInput, api, process: processItems, context, manifest, actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID,
          actor_id: options.actor ?? "author", plugin_caller: sessionCaller(manifest, context, options.actor ?? "author"), assertCallerCurrent: () => assertPluginActionCurrent(context),
          keptContent: bodies.forPlugin(manifest.plugin_uuid, options.actor ?? "author") });
        client = hosted.client; dispose = hosted.dispose;
        return { actions: [handler] };
      }, async stop() { dispose(); } };
      const installed = runtime.install({ definition, deployment: "local", grants: [
        "artifact:write", ...(options.read === false ? [] : ["artifact:read"]),
      ] });
      await runtime.start(installed.install.install_id);
      return { get client() { return client; }, installId: installed.install.install_id, pluginId: manifest.plugin_uuid };
    }
    const producer = await author("producer");
    const consumer = await author("consumer", { nameText: { literal: "Notes reader" } });
    // The client only reads: a plugin fixes its own 成果 with `services.fixedVersions` (batch 111-3b).
    assert.deepEqual(Object.keys(producer.client).sort(), ["content", "listConsumable", "read"]);
    const value = producedBy(producer.pluginId, { ...pinnedArtifact("First", { kind: "note", id: "plugin-note" }), artifact_id: "plugin-note", version: 1,
      artifact_type_id: "example.note", schema_version: 1, payload: { title: "First", custom: [1, "opaque", null] } });
    const first = await keepLibraryVersion(directory, api, value);
    assert.equal(first.artifact.producer_plugin_id, "0f5af56e-5d56-4b3e-b4b2-8481f1954201");
    assert.deepEqual(consumer.client.read({ version_uuid: first.artifact.version_uuid }), first.artifact);
    const actions = pluginActions(store, DEMO_PROJECT_ID);
    const caller = { actor_id: "author", project_id: DEMO_PROJECT_ID, audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: UNNAMED_TEST_PLUGIN },
      plugin_install_id: consumer.installId, permissions: ["artifact:read", "artifact:write"] };
    const read = actions.registry.discover(caller).find(action => action.capability_id === `sdk.artifacts.${consumer.installId}.read`)!;
    assert.ok(read, "the SDK operation must exist in the same Kernel directory");
    assert.deepEqual(read.provider.title_args?.plugin, { literal: "Notes reader" }, "the artifact provider keeps the plugin's declared display name");
    assert.deepEqual(await actions.client.invoke(caller, { ...read, provider_id: read.provider.provider_id }, { version_uuid: first.artifact.version_uuid }), first.artifact);
    assert.deepEqual(actions.registry.discover({ ...caller, audience: "mcp" }), [], "producer-bound SDK calls are not public MCP tools");
    // ARTACC-01/ARTACC-02: the real Kernel carries the declared forbidden kind through provider availability.
    const wrongInstall = actions.registry.discover({ ...caller, plugin_install_id: producer.installId }).find(action => action.capability_id === read.capability_id)?.availability;
    assert.ok(wrongInstall && !wrongInstall.available);
    assert.equal(wrongInstall.code, "artifacts.plugin_denied");
    assert.equal(wrongInstall.kind, "forbidden");
    await assert.rejects(actions.client.invoke({ ...caller, plugin_install_id: producer.installId }, read, { version_uuid: first.artifact.version_uuid }),
      (error: unknown) => error instanceof ActionError && error.code === "artifacts.plugin_denied" && error.kind === "forbidden" && actionHttpStatus(error) === 403);
    // W1-b: an actor beside the reference is dropped before the handler, so the read is the caller's plain one.
    assert.deepEqual(await actions.client.invoke(caller, read, { version_uuid: first.artifact.version_uuid, actor_id: "forged" }), first.artifact);
    const second = await keepLibraryVersion(directory, api, { ...value, version: 2, payload: { title: "Second" } });
    // The record holds no body; the consumer reads each exact version's content as itself.
    assert.equal(consumer.client.read({ version_uuid: first.artifact.version_uuid })!.payload, null);
    assert.deepEqual(await consumer.client.content({ version_uuid: first.artifact.version_uuid }), value.payload);
    assert.deepEqual(await consumer.client.content({ version_uuid: second.artifact.version_uuid }), { title: "Second" });

    const oldConsumerClient = consumer.client;
    await runtime.reportCrash(consumer.installId);
    assert.throws(() => oldConsumerClient.read({ version_uuid: first.artifact.version_uuid }), (error: unknown) => (error instanceof ActionError && error.kind === "forbidden")
      && error.code === "plugin.grant_denied");
    await runtime.recover(consumer.installId);
    assert.deepEqual(consumer.client.read({ version_uuid: first.artifact.version_uuid }), first.artifact);
    assert.throws(() => oldConsumerClient.read({ version_uuid: first.artifact.version_uuid }), (error: unknown) => (error instanceof ActionError && ["plugin.manifest_invalid","plugin.definition_missing","plugin.definition_conflict","plugin.entrypoint_missing","plugin.grant_denied","plugin.state_invalid","plugin.install_replaced","plugin.executor_failed","plugin.contribution_unredeemed","plugin.quarantined","plugin.upgrade_required","plugin.kept_data_incompatible","plugin.upgrade_validation_missing"].includes(error.code) && error.kind === runtimeRefusalKind(error.code)),
      "recovery must not restore authority to stale pre-crash clients");

    const noRead = await author("denied", { read: false });
    const denied = actions.registry.discover({ ...caller, plugin_install_id: noRead.installId })
      .find(action => action.capability_id === `sdk.artifacts.${noRead.installId}.read`);
    assert.equal(denied?.availability.available, false, "directory reflects the actual Runtime grant");
    assert.ok(denied && !denied.availability.available);
    assert.equal(denied.availability.code, "artifacts.plugin_denied");
    assert.equal(denied.availability.kind, "forbidden");
    const wrongSchema = await author("wrong-schema", { schema: 2 });
    const otherUser = await author("other-user", { actor: "other" });
    const before = boardSnapshot(store, DEMO_PROJECT_ID);
    const versions = api.query.listArtifactVersions(DEMO_PROJECT_ID, value.artifact_id);
    assert.throws(() => noRead.client.read({ version_uuid: first.artifact.version_uuid }), (error: unknown) => (error instanceof ActionError && error.kind === "forbidden")
      && error.code === "plugin.grant_denied");
    assert.throws(() => wrongSchema.client.read({ version_uuid: first.artifact.version_uuid }), (error: unknown) => error instanceof ActionError
      && error.code === "artifacts.plugin_incompatible" && error.kind === "invalid");
    await assert.rejects(wrongSchema.client.content({ version_uuid: first.artifact.version_uuid }), { code: "artifacts.plugin_incompatible" });
    // ARTACC-01/ARTACC-03: A personal 成果 belongs to the Home's person whoever produced it: another actor's installation reads it by type, not by being its producer.
    assert.deepEqual(otherUser.client.read({ version_uuid: first.artifact.version_uuid }), first.artifact);
    assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID), before);
    assert.deepEqual(api.query.listArtifactVersions(DEMO_PROJECT_ID, value.artifact_id), versions);
    await runtime.uninstall(producer.installId);
    assert.deepEqual(consumer.client.read({ version_uuid: first.artifact.version_uuid }), first.artifact, "uninstall preserves exchanged content");
    assert.deepEqual(await consumer.client.content({ version_uuid: first.artifact.version_uuid }), value.payload);
  } finally { bodies.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("the artifact provider exposes only the operations its installation declares", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-artifact-permissions-"));
  const databasePath = join(directory, "board.db");
  seedBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const journal = { db: store.db, appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store) };
  const api = new ArtifactsModule(journal), processItems = new ProcessItemsModule(journal);
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS, actions });
  for (const permission of [undefined, "artifact:read", "artifact:write"]) {
    const grants = permission ? [permission] : [];
    const manifest: PluginManifest = { ...artifactAuthor(permission ?? "none").manifest,
      permissions: grants.map(permission => ({ permission, reason: "Test" })), artifacts: { produces: [], consumes: [] }, actions: [] };
    let hosted!: ReturnType<typeof createPluginArtifactClient>;
    const answered: unknown[] = [];
    const definition: PluginDefinition = { manifest, async start(context) {
      hosted = createPluginArtifactClient({ assertInput: assertActionInput, api, process: processItems, context, manifest, forModel: () => ({ for_model: true }),
        actions: { ...actions, client: { ...actions.client, invokeSync: (caller, definition, value) => { answered.push(caller.for_model); return actions.client.invokeSync(caller, definition, value); } } },
        project_id: DEMO_PROJECT_ID, actor_id: "author", plugin_caller: sessionCaller(manifest, context, "author"),
        assertCallerCurrent: () => assertPluginActionCurrent(context) });
      return {};
    }, async stop() { hosted.dispose(); } };
    const { install } = runtime.install({ definition, deployment: "local", grants });
    await runtime.start(install.install_id);
    const offered = actions.registry.discover({ actor_id: "author", project_id: DEMO_PROJECT_ID, audience: "plugin",
      principal: { kind: "plugin", plugin_uuid: manifest.plugin_uuid }, plugin_install_id: install.install_id,
      permissions: ["artifact:read", "artifact:write"] }).filter(row => row.provider.provider_id === `sdk.artifacts.${install.install_id}`);
    assert.deepEqual(new Set(offered.flatMap(row => row.action.permissions)), new Set(grants));
    if (permission === "artifact:read") {
      assert.deepEqual(hosted.client.listConsumable(), []);
      assert.deepEqual(answered, [true], "read inside a call that answers a model, it says so: what is kept from AI stays kept");
    }
    else assert.throws(() => hosted.client.listConsumable(), { code: "artifacts.plugin_denied" });
    await runtime.stop(install.install_id);
  }
});

test("SCC-02 W5-01-D1-01 W5-01-D1-04 W5-01-D1-05: SDK actions expose fixed contracts and preserve real installation authority", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-process-read-"));
  const databasePath = join(directory, "board.db");
  seedBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const api = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  // A plugin that declares actions (the preview of its 成果 type) is installed against the Kernel that holds them.
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS, actions: pluginActions(store, DEMO_PROJECT_ID) });
  try {
    async function install(name: string, actor: string, read = true) {
      let hosted!: ReturnType<typeof createPluginArtifactClient>;
      const author = artifactAuthor(name);
      const manifest: PluginManifest = { ...author.manifest,
        process_items: { produces: [{ artifact_type_id: "example.item", schema_version: 1 }], consumes: [{ artifact_type_id: "example.item", schema_version: 1 }] } };
      const definition: PluginDefinition = { manifest, async start(context) {
        hosted = createPluginArtifactClient({ assertInput: assertActionInput, api, process: processItems, context, manifest, actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: actor,
          plugin_caller: sessionCaller(manifest, context, actor), assertCallerCurrent: () => assertPluginActionCurrent(context) });
        return { actions: [author.handler] };
      }, async stop() { hosted.dispose(); } };
      const installed = runtime.install({ definition, deployment: "local", grants: ["artifact:write", ...(read ? ["artifact:read"] : [])] });
      await runtime.start(installed.install.install_id);
      return { ...hosted, installId: installed.install.install_id, manifest };
    }
    const producer = await install("producer", "author"), sameActor = await install("same-actor", "author"), otherActor = await install("other-actor", "other");

    // ARTACC-01/ARTACC-02: A process item belongs to the actor whose installation recorded it: the ownership decision (2026-10-07) is about personal 成果 only.
    const item = { artifact_id: "item-1", version: 1, artifact_type_id: "example.item", schema_version: 1,
      content: { kind: "inline" as const, payload: { step: "draft" } } };
    const forgedItem = { ...item, project_id: "forged-project", actor_id: "forged-actor", owner_actor_id: "forged-owner",
      producer: { plugin_id: "forged", binding_signature: "forged" }, scope: "team_project" };
    const recorded = producer.process.record(forgedItem);
    assert.equal(recorded.artifact.owner_actor_id, "author");
    assert.deepEqual(sameActor.client.read({ version_uuid: recorded.artifact.version_uuid }), recorded.artifact);
    assert.throws(() => otherActor.client.read({ version_uuid: recorded.artifact.version_uuid }), (error: unknown) => error instanceof ActionError && error.code === "artifacts.plugin_denied" && error.kind === "forbidden");

    // A personal 成果 is the person's whoever produced it, so any installation of the Home reads it by type.
    const note = producedBy(producer.manifest.plugin_uuid, { ...pinnedArtifact("Note", { kind: "note", id: "n-1" }), artifact_id: "note-1", version: 1,
      artifact_type_id: "example.note", schema_version: 1, payload: { title: "Note" } });
    const published = await keepLibraryVersion(directory, api, note);
    assert.deepEqual(otherActor.client.read({ version_uuid: published.artifact.version_uuid }), published.artifact);
    assert.deepEqual(producer.process.head(item.artifact_id), { version_uuid: recorded.artifact.version_uuid, version: 1 });
    assert.deepEqual(producer.process.readOwn(item), recorded.artifact);
    assert.deepEqual(producer.client.listConsumable().map(row => row.kind), ["artifact", "process_item"]);
    assert.deepEqual(otherActor.client.listConsumable().map(row => row.kind), ["artifact"]);

    const actions = pluginActions(store, DEMO_PROJECT_ID);
    const caller = { actor_id: "author", project_id: DEMO_PROJECT_ID, audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: UNNAMED_TEST_PLUGIN },
      plugin_install_id: producer.installId, permissions: ["artifact:read", "artifact:write"] };
    const prefix = `sdk.artifacts.${producer.installId}`;
    const sdk = actions.registry.discover(caller).filter(row => row.provider.provider_id === prefix);
    assert.equal(sdk.length, 6, "all operations live in the existing single installation provider: no publish, no line head (batch 111-3b)");
    const expected = sdkContracts();
    for (const operation of Object.keys(expected) as (keyof typeof expected)[]) {
      const row = sdk.find(value => value.capability_id === `${prefix}.${operation}`);
      assert.ok(row);
      assert.equal(row.operation, operation === "record" ? "command" : "query");
      assert.equal(row.action.scope, "project");
      assert.deepEqual(row.action.audiences, ["plugin"]);
      assert.deepEqual(row.action.subject_kinds, ["artifact"]);
      assert.deepEqual(row.action.permissions, [operation === "record" ? "artifact:write" : "artifact:read"]);
      assert.deepEqual(row.action.input_schema, expected[operation].input);
      assert.deepEqual(row.action.output_schema, expected[operation].output);
    }
    const noGrant = await install("no-grant", "author", false);
    for (const operation of ["process-head", "process-own", "list"]) {
      const row = sdk.find(value => value.capability_id === `${prefix}.${operation}`)!;
      const input = operation === "list" ? {} : operation === "process-head" ? { artifact_id: item.artifact_id } : { artifact_id: item.artifact_id, version: 1 };
      assert.doesNotThrow(() => actions.client.invokeSync(caller, row, input), "new queries really execute synchronously");
      assert.equal(row.action.kind, "query");
      assert.throws(() => actions.client.invokeSync({ ...caller, plugin_install_id: sameActor.installId }, row, input), { code: "artifacts.plugin_denied" });
      assert.throws(() => actions.client.invokeSync({ ...caller, actor_id: "other" }, row, input), { code: "artifacts.plugin_denied" });
      for (const audience of ["user", "mcp"] as const) {
        assert.equal(actions.registry.discover({ ...caller, audience }).some(value => value.capability_id === row.capability_id), false);
        assert.throws(() => actions.client.invokeSync({ ...caller, audience }, row, input), { code: "actions.forbidden" });
      }
      const noRead = { ...caller, plugin_install_id: noGrant.installId };
      const unavailable = actions.registry.discover(noRead).find(value => value.capability_id === `sdk.artifacts.${noGrant.installId}.${operation}`)!;
      assert.deepEqual(unavailable.availability.available, false);
      assert.throws(() => actions.client.invokeSync(noRead, unavailable, input), { code: "artifacts.plugin_denied" });
    }
    const listAction = sdk.find(value => value.capability_id === `${prefix}.list`)!;
    for (const badFilter of [null, "0f5af56e-5d56-4b3e-b4b2-8481f1954201", ["example.item"], 123]) {
      assert.throws(() => Reflect.apply(producer.client.listConsumable, null, [badFilter]), { code: "actions.input_invalid" });
      assert.throws(() => actions.client.invokeSync(caller, listAction, badFilter), { code: "actions.input_invalid" });
    }
    // W1-b: a field the filter does not declare (an unknown producer key, an actor, a project) is dropped before the handler, so the list
    // is the caller's plain one in its own project.
    const outcome = (run: () => unknown) => { try { return { value: run() }; } catch (error) { return { code: (error as { code?: string }).code }; } };
    for (const extra of [{ producer_id: "0f5af56e-5d56-4b3e-b4b2-8481f1954201" }, { actor_id: "forged" }, { project_id: "other" }]) {
      assert.deepEqual(outcome(() => Reflect.apply(producer.client.listConsumable, null, [extra])), outcome(() => producer.client.listConsumable({})), JSON.stringify(extra));
      assert.deepEqual(outcome(() => actions.client.invokeSync(caller, listAction, extra)), outcome(() => actions.client.invokeSync(caller, listAction, {})), JSON.stringify(extra));
    }
    const before = { artifacts: api.query.listArtifacts(DEMO_PROJECT_ID), process: processItems.query.listArtifacts(DEMO_PROJECT_ID), cursor: store.eventCursor(DEMO_PROJECT_ID) };
    for (const invalid of [
      () => producer.process.record({ ...item, version: 0 }),
      () => Reflect.apply(producer.process.record, null, [{ ...item, content: { kind: "inline" } }]),
      () => producer.process.head(" "),
      () => producer.process.readOwn({ artifact_id: item.artifact_id, version: 0 }),
    ]) assert.throws(invalid, { code: "actions.input_invalid" });
    assert.throws(() => Reflect.apply(producer.process.record, null, [
      { ...item, artifact_id: "bad-payload", content: { kind: "inline", payload: new Date(0) } },
    ]), { code: "artifacts.artifact.payload_invalid" });
    assert.throws(() => Reflect.apply(producer.process.record, null, [
      { ...item, artifact_id: "bad-metadata", metadata: { received_at: new Date(0) } },
    ]), { code: "artifacts.artifact.metadata_invalid" });
    assert.deepEqual({ artifacts: api.query.listArtifacts(DEMO_PROJECT_ID), process: processItems.query.listArtifacts(DEMO_PROJECT_ID), cursor: store.eventCursor(DEMO_PROJECT_ID) }, before);
    await runtime.stop(producer.installId);
    assert.deepEqual(sameActor.client.read({ version_uuid: recorded.artifact.version_uuid }), recorded.artifact, "producer stop keeps fixed process versions consumable");
    assert.deepEqual(sameActor.client.read({ version_uuid: published.artifact.version_uuid }), published.artifact);
    assert.deepEqual(sameActor.client.listConsumable().map(row => row.kind), ["artifact", "process_item"]);
    for (const retained of [() => producer.process.head(item.artifact_id), () => producer.process.readOwn(item), () => producer.client.listConsumable()]) {
      assert.throws(retained, { code: "plugin.grant_denied" });
    }
    assert.equal(actions.registry.discover(caller).some(row => row.provider.provider_id === prefix), false, "stop disposes the SDK provider");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

// A version restored from a work-assets bundle is kept by the 成果库, no longer by the plugin that produced it (batch 111-3b): that plugin still reads
// its content through `services.artifacts.content`, its record asked for through the SDK call that reads a plugin's own version; a plugin that
// neither consumes nor produced the type is refused, and `read` stays as it was.
test("a plugin reads the content of a version it produced, restored into the 成果库 and archived or not, through services.artifacts.content; a plugin that neither consumes nor produced the type is refused", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-own-restored-"));
  const databasePath = join(directory, "board.db");
  seedBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const journal = { db: store.db, appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store) };
  const api = new ArtifactsModule(journal), processItems = new ProcessItemsModule(journal);
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS, actions });
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: directory, permissions: () => permissions };
  async function install(name: string, produces: string) {
    const pluginId = testPluginUuid(`com.example.${name}`), preview = artifactPreview(pluginId, produces);
    const manifest: PluginManifest = { plugin_uuid: pluginId, name, publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [{ permission: "artifact:read", reason: "Read its pictures" }], capabilities: { provides: [] }, actions: [preview.definition],
      artifacts: { produces: [preview.type], consumes: [] }, ui: { contributions: [] } };
    let hosted!: ReturnType<typeof createPluginArtifactClient>;
    const definition: PluginDefinition = { manifest, async start(context) {
      // As the Host gives it (`pluginKeptContentFor`): read as the plugin, JSON when the asset is JSON, the bytes otherwise.
      const keptContent = async (version: Parameters<typeof versionBodyContent>[2]) => {
        const body = await versionBodyContent(reader, { actor_id: "author", project_id: DEMO_PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: pluginId }, permissions: [] },
          version, { bytes: true });
        return "json" in body ? body.json : body.bytes;
      };
      hosted = createPluginArtifactClient({ assertInput: assertActionInput, api, process: processItems, context, manifest, actions, project_id: DEMO_PROJECT_ID, actor_id: "author",
        plugin_caller: sessionCaller(manifest, context, "author"), assertCallerCurrent: () => assertPluginActionCurrent(context), keptContent });
      return { actions: [preview.handler] };
    }, async stop() { hosted.dispose(); } };
    const { install } = runtime.install({ definition, deployment: "local", grants: ["artifact:read"] });
    await runtime.start(install.install_id);
    t.after(() => runtime.stop(install.install_id));
    return { pluginId, client: () => hosted.client };
  }
  const producer = await install("picture-maker", "example.picture"), stranger = await install("stranger", "example.other");
  // What a restore writes: the 成果库 keeps the bytes in this project and the row keeps its producer.
  const picture = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5]), version_uuid = randomUUID();
  const kept = libraryBytesBodyOf({ project_id: DEMO_PROJECT_ID, version_uuid, artifact_id: "picture-1", media_type: "image/png" }, picture);
  await openAssetBlobStore(directory).put(kept.asset);
  api.commands.registerVersion({ project_id: DEMO_PROJECT_ID, actor_id: "continuity:local-restore", artifact_id: "picture-1", version: 1, version_uuid,
    artifact_type_id: "example.picture", schema_version: 1, producer: { plugin_id: producer.pluginId, binding_signature: producer.pluginId }, content: kept.content,
    origin: { kind: "pinned", subject: { kind: "picture", id: "p-1" }, revision: "1" }, title: "封面", media_type: "image/png" });
  const reference = { version_uuid };
  assert.deepEqual(new Uint8Array(await producer.client().content(reference) as Uint8Array), picture, "its producer reads its own restored picture");
  assert.throws(() => producer.client().read(reference), { code: "artifacts.plugin_incompatible" }, "`read` still answers only what the plugin consumes");
  await assert.rejects(stranger.client().content(reference), { code: "artifacts.plugin_incompatible" }, "a plugin that neither consumes nor produced the type is refused");
  // Its own version stays its own once archived: still read, by its producer only.
  api.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, version_uuid, actor_id: "continuity:local-restore" });
  assert.deepEqual(new Uint8Array(await producer.client().content(reference) as Uint8Array), picture, "an archived version of its own is still read");
  await assert.rejects(stranger.client().content(reference), { code: "artifacts.plugin_incompatible" });
});

test("PR-27 / P0-27: produced/content check artifact:read before peeking, never trigger versionMissed on unauthorized calls, and fall back to own after read reconciles", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-pr27-p027-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "board.db");
  seedBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  t.after(() => store.close());
  const pluginId = testPluginUuid("com.example.pr27-owner");
  const versionUuid = randomUUID();
  let missedCalls = 0;
  let reconcileOnMiss = false;
  const api = new ArtifactsModule({
    db: store.db,
    appendEvent: event => store.appendEvent(event),
    eventCursor: projectId => store.eventCursor(projectId),
    versionMissed: () => {
      missedCalls += 1;
      if (!reconcileOnMiss) return false;
      reconcileOnMiss = false;
      api.commands.reconcileOwnerVersions(DEMO_PROJECT_ID, { plugin_id: pluginId, binding_signature: pluginId }, {
        versions: [{
          version_uuid: versionUuid, object_kind: "note", object_id: "n-1", ordinal: 1, source_revision: "1",
          artifact_type_id: "example.owned-only", schema_version: 1, title: "Owned", media_type: "application/json",
          sha256: "a".repeat(64), size: 2, fixed_at: "2026-12-19T00:00:00.000Z", fixed_by: "author",
          withdrawn_at: null, local_refs_json: null,
        }],
      });
      return true;
    },
  });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  let allowRead = true;
  const runtime = new PluginRuntime(undefined, undefined, {
    owners: ISOLATED_OWNERS,
    actions,
    servicePermits: (_record, permission) => permission !== "artifact:read" || allowRead,
  });
  const preview = artifactPreview(pluginId);
  const manifest: PluginManifest = {
    plugin_uuid: pluginId, name: "pr27-owner",
    publisher: { publisher_id: "fixture" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:read", reason: "Read notes" }],
    capabilities: { provides: [] },
    actions: [preview.definition],
    artifacts: { produces: [preview.type], consumes: [{ artifact_type_id: "example.other", schema_version: 1 }] },
    ui: { contributions: [] },
  };
  let hosted!: ReturnType<typeof createPluginArtifactClient>;
  const definition: PluginDefinition = {
    manifest,
    async start(context) {
      hosted = createPluginArtifactClient({
        assertInput: assertActionInput, api, process: processItems, context, manifest, actions,
        project_id: DEMO_PROJECT_ID, actor_id: "author", plugin_caller: sessionCaller(manifest, context, "author"),
        assertCallerCurrent: () => assertPluginActionCurrent(context),
        keptContent: async () => ({ ok: true }),
      });
      return { actions: [preview.handler] };
    },
    async stop() { hosted.dispose(); },
  };
  const { install } = runtime.install({ definition, deployment: "local", grants: ["artifact:read"] });
  await runtime.start(install.install_id);
  t.after(() => runtime.stop(install.install_id));

  // Missing version with authorized caller: content triggers versionMissed once via read (peek itself does not).
  assert.equal(await hosted.client.content({ version_uuid: randomUUID() }), null);
  assert.equal(missedCalls, 1, "read reconciles once; produced peeks without reconciling");

  // Unindexed owner-kept version of an unconsumed type: read reconciles it and throws plugin_incompatible; content falls back to own.
  reconcileOnMiss = true;
  assert.deepEqual(await hosted.client.content({ version_uuid: versionUuid }), { ok: true });

  // Revoke artifact:read grant: content refuses before calling produced or triggering versionMissed.
  allowRead = false;
  const missedBeforeRevoke = missedCalls;
  await assert.rejects(() => hosted.client.content({ version_uuid: randomUUID() }), { code: "plugin.grant_denied" });
  assert.equal(missedCalls, missedBeforeRevoke, "revoked content call must never trigger versionMissed");
});

/** W5-01-D1-05: independent expected contracts pin the full schemas for all six operations. */
function sdkContracts() {
  const id = { type: "string", minLength: 1, pattern: "\\S" }, version = { type: "integer", minimum: 1 }, text = { type: "string" };
  const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: "object", properties, required });
  const nullable = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
  const array = (items: unknown) => ({ type: "array", items });
  const version_uuid = { type: "string", pattern: UUID_PATTERN };
  const reference = object({ version_uuid });
  const processOwn = { anyOf: [reference, object({ artifact_id: id, version })] };
  const fields = { version_uuid, artifact_id: id, version, project_id: id, artifact_type_id: id, schema_version: version,
    producer_plugin_id: id, producer_binding_signature: id, owner_actor_id: id,
    content_kind: { enum: ["inline", "reference"] }, payload: {}, content_ref: nullable(text), content_digest: text,
    size_bytes: { type: "integer", minimum: 0 }, metadata: { type: "object" }, scope: { enum: ["personal", "team_project"] },
    availability: { enum: ["available", "unavailable"] }, unavailable_reason: nullable(text), lifecycle_state: { enum: ["active", "archived"] },
    supersedes_version: nullable(version), created_by: id, created_at: text, archived_at: nullable(text), archived_by: nullable(text) };
  const origin = { oneOf: [object({ kind: { const: "pinned" }, subject: object({ kind: id, id }), revision: id }), object({ kind: { const: "imported" }, file_name: id })] };
  // A 成果 is a reference to its body (batch 111-3b); a process item keeps either kind.
  const processRecord = object(fields), record = object({ ...fields, content_kind: { const: "reference" }, origin, title: id, media_type: id, trace: array(reference) });
  const versionProperties = { artifact_id: id, version, artifact_type_id: id, schema_version: version,
    content: { oneOf: [object({ kind: { const: "inline" }, payload: {} }), object({ kind: { const: "reference" }, content_ref: id,
      digest: id, size_bytes: { type: "integer", minimum: 0 }, observed_digest: nullable(text), available: { type: "boolean" } }, ["kind", "content_ref", "digest", "size_bytes"])] },
    metadata: { type: "object" }, supersedes_version: nullable(version) };
  const required = ["artifact_id", "version", "artifact_type_id", "schema_version", "content"];
  const result = (artifact: unknown) => object({ artifact, observed_event_cursor: { type: "integer", minimum: 0 }, replayed: { type: "boolean" } });
  return {
    read: { input: reference, output: nullable({ anyOf: [record, processRecord] }) },
    // The record of a 成果 this plugin produced, asked for before `content` opens its body.
    own: { input: reference, output: nullable(record) },
    record: { input: object(versionProperties, required), output: result(processRecord) },
    "process-head": { input: object({ artifact_id: id }), output: nullable(object({ version_uuid, version })) },
    "process-own": { input: processOwn, output: nullable(processRecord) },
    // BL-375: the listing takes an optional type and producer, and names each version's producer.
    list: { input: object({ artifact_type_id: id, producer_plugin_id: id }, []), output: array(object({ version_uuid, artifact_id: id, version, kind: { enum: ["artifact", "process_item"] }, artifact_type_id: id, schema_version: version, title: nullable(text), producer_plugin_id: id })) },
  };
}
