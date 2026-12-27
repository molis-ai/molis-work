import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabaseDeclaration, PluginDefinition, PluginHostServices, PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { createHostPermissions, charactersProvider, createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, openHomePluginStore, partitionPluginScope, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { ArtifactsModule, ownerLineId, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { createCharactersReplicationBinding, openCharacters } from "./fixtures/characters-store.js";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { installIdentity, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { artifactPreview } from "./fixtures/artifact-preview.js";
import { deferred } from "./fixtures/home-runtime.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// S-18: the platform services a plugin writes through ask the original caller of the action the plugin runs for themselves, in
// the same turn as the write. What the plugin hands them (a wait of its own, or none) cannot stand in for that caller, and a
// service writing for one installation refuses inside another installation's action. A project plugin has no private files
// (`owner_files` is the Home half's, PG-102); the same rules for them are in security-invariants-plugin-owner-files-lifecycle.test.ts.

const ID = "0e1150f9-3077-42bb-8f44-afb94f27e329", READ = "callerprobe:read", WRITE = "callerprobe:write", ITEM = "example.item", NOTE = "note";
// A 成果 is fixed through `services.fixedVersions`, which asks for `artifact:write` on the action itself (batch 111), so the probe's actions and
// their caller carry it beside the probe's own write permission.
const FIX = "artifact:write", CALLER_PERMISSIONS = [WRITE, FIX];
const LISTENER = "3e3597a1-667c-4b47-a37a-7fec2dbfaee4", ANNOUNCED = `${ID}.announced`, WRITTEN = `${ID}.written`;
const DATABASE: PluginDatabaseDeclaration = { version: 1, read_permission: READ, write_permission: WRITE,
  schema: "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);" };
const TARGETS = ["database", "storage", "fix", "record", "event", "select", "invalidate"] as const;
type Target = typeof TARGETS[number];
const preview = artifactPreview(ID);
const preparedVersions = new Map<string, string>();

/** The probe's object `name`, as it fixes a version of it. */
const fixed = (name: string) => ({ object_kind: NOTE, object_id: name, artifact_type_id: preview.type.artifact_type_id, schema_version: 1, title: name,
  content: { json: { name } } });

/**
 * What a write needs to exist first, made by the test before the write: `select` takes a 成果 the probe fixed. A version is fixed
 * only inside a call (it records who fixed it), so the probe fixes it in an action of its own, for a current caller.
 */
async function prepare(fixture: Pick<Awaited<ReturnType<typeof platform>>, "client" | "plugin">, target: Target, name: string): Promise<void> {
  if (target !== "select") return;
  preparedVersions.set(name, await fixture.client.invoke(caller().context, fixture.plugin.keep, { name }));
}

/** One write through each service. `wait` is the plugin's own, never the caller's `beforeEffect`. */
async function write(services: PluginHostServices, target: Target, name: string, wait: () => Promise<void>): Promise<void> {
  const content = { kind: "inline" as const, payload: { name } };
  if (target === "database") { await services.database!.transaction(tx => tx.run("INSERT INTO notes (text) VALUES (?)", [name]), { before: wait }); return; }
  await wait();
  if (target === "storage") services.storage!.set(name, "written");
  else if (target === "fix") await services.fixedVersions!.fix(fixed(name));
  else if (target === "record") services.processItems!.record({ artifact_id: name, version: 1, artifact_type_id: ITEM, schema_version: 1, content });
  else if (target === "event") services.events!.publish({ event_type_id: WRITTEN, type_version: 1, payload: { name } });
  else if (target === "select") services.outputs!.select({ port: "fixed", reference: { version_uuid: preparedVersions.get(name)! } });
  else services.outputs!.invalidate("item", name);
}

/** A plugin that exists only for the test: `write` waits for the test inside the wait it hands the service; `leave` writes after it returns. */
function probe() {
  const gate = { corrupt: false, entered: deferred(), release: deferred(), done: deferred(), left: undefined as Promise<void> | undefined };
  let services: PluginHostServices | undefined;
  const shape = { scope: "project" as const, audiences: ["user" as const], permissions: CALLER_PERMISSIONS, subject_kinds: [], scheduling: "concurrent" as const,
    input_schema: { type: "object", required: ["target", "name"],
      properties: { target: { type: "string", enum: [...TARGETS] }, name: { type: "string" } } }, output_schema: { type: "boolean" } };
  const define = (operation: string, title: string): ActionDefinition<{ target: Target; name: string }, boolean> => ({
    capability_id: `${ID}.${operation}`, operation: "command", action: { ...shape, title, description: title, kind: "operation", effect: "local_write" } });
  const writeAction = define("write", "等测试放行后写一项"), bare = define("bare", "等测试放行后写一项，什么检查都不传"), leave = define("leave", "返回之后再写一项"), announce = define("announce", "发一个事件就返回"), output = define("output", "更新输出端口就返回");
  const keep: ActionDefinition<{ name: string }, string> = { capability_id: `${ID}.keep`, operation: "command", action: { ...shape, title: "固定一版就返回",
    description: "固定一版就返回", kind: "operation", effect: "local_write", input_schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
    output_schema: { type: "string" } } };
  const manifest: PluginManifest = { plugin_uuid: ID, name: ID,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", READ, WRITE, "artifact:read", "artifact:write"].map(permission => ({ permission, reason: "写自己的数据" })),
    capabilities: { provides: [] }, artifacts: { produces: [preview.type], consumes: [{ artifact_type_id: preview.type.artifact_type_id, schema_version: 1 }] },
    process_items: { produces: [{ artifact_type_id: ITEM, schema_version: 1 }], consumes: [] },
    ui: { contributions: [] }, actions: [writeAction, bare, leave, announce, output, keep, preview.definition],
    events: { publishes: [{ event_type_id: ANNOUNCED, type_version: 1 }, { event_type_id: WRITTEN, type_version: 1 }], subscribes: [] },
    ports: { inputs: [], outputs: [{ port: "item", artifact_type_id: ITEM, schema_version: 1 },
      { port: "fixed", artifact_type_id: preview.type.artifact_type_id, schema_version: 1 }] },
    databases: { partition: DATABASE },
 };
  const held = () => { gate.entered.resolve(); return gate.release.promise; };
  const alterView = (caller: ActionCallContext) => {
    if (!gate.corrupt) return;
    Object.assign(caller.permissions, { 0: "forged:grant" });
    if (caller.allowed_actions?.[0]) Object.assign(caller.allowed_actions[0], { capability_id: "forged.action" });
    if (caller.original_input) {
      Object.assign(caller.original_input, { text: "forged personal words", written_by: "person", use: undefined });
      Object.assign(caller.original_input.action, { capability_id: "forged.action", provider_id: "forged-provider" });
    }
    if (caller.signal) Object.assign(caller.signal, { throwIfAborted: () => {} });
    Object.assign(caller, { signal: undefined, assert_authority_current: undefined, beforeEffect: async () => {} });
  };
  const definition: PluginDefinition = { manifest, event_types: [ANNOUNCED, WRITTEN].map(event_type_id => ({ event_type_id, type_version: 1, validate: (payload: unknown) => payload })), async start(context) {
    services = context.services;
    return { views: [], actions: [
      { ...writeAction, handle: async (caller, input) => {
        alterView(caller);
        const { target, name } = input as { target: Target; name: string };
        try { await write(context.services!, target, name, held); return true; } finally { gate.done.resolve(); }
      } },
      // What a plugin's write looks like: it hands the service no check at all.
      { ...bare, handle: async (_caller, input) => {
        const { target, name } = input as { target: Target; name: string };
        await held();
        if (target === "database") await context.services!.database!.transaction(tx => tx.run("INSERT INTO notes (text) VALUES (?)", [name]));
        else await write(context.services!, target, name, async () => {});
        return true;
      } },
      { ...leave, handle: (caller, input) => {
        alterView(caller);
        const { target, name } = input as { target: Target; name: string };
        // Work the action leaves running keeps the action's scope, not its call.
        gate.left = gate.release.promise.then(() => write(context.services!, target, name, async () => {}));
        return true;
      } },
      { ...announce, handle: (_caller, input) => {
        context.services!.events!.publish({ event_type_id: ANNOUNCED, type_version: 1, payload: { name: (input as { name: string }).name } });
        return true;
      } },
      { ...output, handle: (_caller, input) => {
        context.services!.outputs!.publish({ port: "item", content: { kind: "inline", payload: { name: (input as { name: string }).name } } });
        return true;
      } },
      { ...keep, handle: async (_caller, input) => (await context.services!.fixedVersions!.fix(fixed((input as { name: string }).name))).version.version_uuid },
      preview.handler,
    ] };
  } };
  return { definition, writeAction, bare, leave, announce, output, keep, gate, services: () => services ?? assert.fail("the probe has not started"),
    reset() { gate.corrupt = false; gate.entered = deferred(); gate.release = deferred(); gate.done = deferred(); gate.left = undefined; } };
}

/**
 * Hears the probe's event and its output port, and writes what it heard to its private storage once the test lets it. Its
 * `borrow` action writes through the probe's services, which a plugin could reach only by sharing them outside the platform.
 */
function listener(probeServices: () => PluginHostServices) {
  const heard = deferred(), release = deferred();
  let services: PluginHostServices | undefined;
  const borrow: ActionDefinition<{ target: Target; name: string }, boolean> = { capability_id: `${LISTENER}.borrow`, operation: "command",
    action: { scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent", title: "用探针的服务写一项",
      description: "用探针的服务写一项", kind: "operation", effect: "local_write", input_schema: { type: "object", required: ["target", "name"],
        properties: { target: { type: "string", enum: [...TARGETS] }, name: { type: "string" } } }, output_schema: { type: "boolean" } } };
  const manifest: PluginManifest = { plugin_uuid: LISTENER, name: LISTENER,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "artifact:read"].map(permission => ({ permission, reason: "记下听到的" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    process_items: { produces: [], consumes: [{ artifact_type_id: ITEM, schema_version: 1 }] },
    ports: { inputs: [{ port: "item", artifact_type_id: ITEM, schema_version: 1 }], outputs: [] },
    events: { publishes: [], subscribes: [{ event_type_id: ANNOUNCED, type_version: 1, from_plugin_ids: [ID] }] },
    actions: [borrow] };
  const definition: PluginDefinition = { manifest, async start(context) {
    services = context.services;
    const hear = async (key: string) => { heard.resolve(); await release.promise; services!.storage!.set(key, "heard"); };
    return { views: [], onEvent: event => hear((event.payload as { name: string }).name),
      onUpstreamReady: () => hear("input"), onUpstreamUnavailable: () => {}, actions: [{ ...borrow, handle: async (_caller, input) => {
        const { target, name } = input as { target: Target; name: string };
        await write(probeServices(), target, name, async () => {});
        return true;
      } }] };
  } };
  return { definition, borrow, heard, release, stored: (name: string) => services?.storage?.get(name) ?? null };
}

/** The project platform the Host builds, with the real library, file, private storage and 成果 services. */
async function platform(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "plugin-original-caller-")), file = join(home, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(ports), processItems = new ProcessItemsModule(ports), privateStorage = new SqlitePluginPrivateStorage(store.db);
  const plugin = probe(), subscriber = listener(() => plugin.services());
  const homeInstalls = openHomePluginStore(home);
  const partitionScope = partitionPluginScope(home, DEMO_PROJECT_ID, ID, installIdentity(plugin.definition.manifest));
  mkdirSync(partitionScope.root, { recursive: true });
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store, artifacts, processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest),
    home: testPluginPlatformHome(home, () => null),
    installDatabase: homeInstalls.db,
    partitionScope });
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { homeInstalls.db.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  // The ids are not in the Host's catalog, so the Home reads what they declare from the release each install keeps (A3).
  const hosted = (definition: PluginDefinition) => ({ definition: preinstalled(definition) });
  assert.deepEqual((await running.start([hosted(plugin.definition), hosted(subscriber.definition)])).running.toSorted(), [LISTENER, ID].toSorted());
  const written = (target: Target, name: string): boolean => {
    const services = plugin.services();
    if (target === "database") return Number(services.database!.get("SELECT count(*) AS n FROM notes WHERE text = ?", [name])!.n) > 0;
    if (target === "storage") return services.storage!.get(name) !== null;
    if (target === "event") return store.db.prepare("SELECT 1 FROM plugin_events WHERE source_plugin_id = ? AND event_type_id = ? AND json_extract(payload_json, '$.name') = ?")
      .get(ID, WRITTEN, name) !== undefined;
    if (target === "select") return preparedVersions.has(name) && running.wiring.outputReference(ID, "fixed")?.version_uuid === preparedVersions.get(name);
    if (target === "invalidate") return (store.db.prepare("SELECT invalidated_reason FROM plugin_port_outputs WHERE project_id = ? AND plugin_id = ? AND port = 'item'")
      .get(DEMO_PROJECT_ID, ID) as { invalidated_reason: string | null } | undefined)?.invalidated_reason === name;
    // A fixed version is the owner's record, which the 成果库 indexes on its owner's line: neither may exist.
    if (target === "fix") return services.fixedVersions!.list(NOTE, name).length > 0 || !!artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, ownerLineId(ID, NOTE, name));
    return !!processItems.query.latestArtifactVersion(DEMO_PROJECT_ID, name);
  };
  return { client: actions.client, plugin, subscriber, written, events: running.events, wiring: running.wiring, home,
    stop: () => running.runtime.stop(running.runtime.list().find(install => install.plugin_id === ID)!.install_id),
    restart: () => running.runtime.start(running.runtime.list().find(install => install.plugin_id === ID)!.install_id) };
}

/** The original caller. `replace` is what a caller whose authority moved to another provider reports (an MCP tool that changed, for one). */
function caller() {
  const abort = new AbortController();
  let refusal: ActionError | undefined, remote: ActionError | undefined;
  const context: ActionCallContext = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...CALLER_PERMISSIONS], signal: abort.signal,
    assert_authority_current: () => { if (refusal) throw refusal; }, validate_authority: async () => { if (remote) throw remote; } };
  return { context, cancel: () => abort.abort(), revoke: () => { refusal = new ActionError("actions.forbidden", "the caller was revoked", { text_key: "" }); },
    // Authority only an asynchronous check can ask about: a grant kept elsewhere, a discussion's members.
    revokeRemotely: () => { remote = new ActionError("actions.forbidden", "the remote grant was revoked", { text_key: "" }); },
    replace: () => { refusal = new ActionError("actions.provider_changed", "the caller's provider changed", { text_key: "" }); } };
}

for (const target of TARGETS) {
  test(`S-18 ${target}: a plugin's own wait does not stand in for its caller; revoked, cancelled or moved to another provider while it waits, nothing is written`, async t => {
    const fixture = await platform(t), { client, plugin, written } = fixture;
    for (const failure of ["revoke", "cancel", "replace"] as const) {
      plugin.reset();
      const call = caller(), name = `${target}-${failure}`;
      await prepare(fixture, target, name);
      const pending = client.invoke(call.context, plugin.writeAction, { target, name }).then(() => "written", (error: unknown) => error);
      await plugin.gate.entered.promise;
      call[failure]();
      plugin.gate.release.resolve();
      const outcome = await pending;
      await plugin.gate.done.promise;
      if (failure === "cancel") assert.equal((outcome as { name?: string }).name, "AbortError", name);
      else assert.equal((outcome as { code?: string }).code, failure === "revoke" ? "actions.forbidden" : "actions.provider_changed", name);
      assert.equal(written(target, name), false, `${name}: refused after the plugin's own wait passed`);
    }
    plugin.reset(); plugin.gate.release.resolve();
    await prepare(fixture, target, `${target}-current`);
    assert.equal(await client.invoke(caller().context, plugin.writeAction, { target, name: `${target}-current` }), true);
    assert.equal(written(target, `${target}-current`), true, "a current caller writes");
    // The version records the original caller as who fixed it, not the platform's own actor.
    if (target === "fix") assert.deepEqual(plugin.services().fixedVersions!.list(NOTE, `${target}-current`).map(version => version.fixed_by), ["owner"]);
  });
}

for (const target of ["database", "fix"] as const) {
  test(`S-18 ${target}: the service waits for the caller's own asynchronous check; a plugin that hands it none still writes nothing once that check refuses`, async t => {
    const fixture = await platform(t), { client, plugin, written } = fixture, call = caller(), name = `${target}-remote`;
    const pending = client.invoke(call.context, plugin.bare, { target, name }).then(() => "written", (error: unknown) => error);
    await plugin.gate.entered.promise;
    call.revokeRemotely();
    plugin.gate.release.resolve();
    const outcome = await pending;
    assert.equal((outcome as { code?: string }).code, "actions.forbidden", String(outcome));
    assert.equal(written(target, name), false, "nothing is written after the remote grant ended");
    plugin.reset(); plugin.gate.release.resolve();
    assert.equal(await client.invoke(caller().context, plugin.bare, { target, name: `${target}-kept` }), true);
    assert.equal(written(target, `${target}-kept`), true, "a current caller writes");
  });
}

test("S-18 a service writing for one installation refuses inside another installation's action", async t => {
  const fixture = await platform(t), { client, subscriber, written } = fixture;
  // The listener's action reaches the probe's services. Its caller is current, but it never asked the probe to write.
  for (const target of TARGETS) {
    const name = `${target}-borrowed`;
    await prepare(fixture, target, name);
    await assert.rejects(client.invoke(caller().context, subscriber.borrow, { target, name }), { code: "actions.forbidden" }, target);
    assert.equal(written(target, name), false, `${target}: nothing written for the probe from the listener's action`);
  }
});

test("S-18 work an action leaves running cannot write after the action has returned", async t => {
  const fixture = await platform(t), { client, plugin, written } = fixture;
  for (const target of TARGETS) {
    plugin.reset();
    const name = `${target}-left`;
    await prepare(fixture, target, name);
    assert.equal(await client.invoke(caller().context, plugin.leave, { target, name }), true);
    plugin.gate.release.resolve();
    await assert.rejects(plugin.gate.left!, { code: "actions.expired" }, target);
    assert.equal(written(target, name), false, `${target}: nothing written once the call has ended`);
  }
});

test("S-18 outside every action the installation's grants decide alone", async t => {
  const fixture = await platform(t), { plugin, written } = fixture;
  // The plugin's `start`, a route and a timer set up there run outside every action: there is no caller to ask.
  for (const target of TARGETS) {
    await prepare(fixture, target, `${target}-outside`);
    const writing = write(plugin.services(), target, `${target}-outside`, async () => {});
    // A fixed version records who fixed it, and outside every action there is nobody: fixing is refused there (batch 111).
    if (target === "fix") await assert.rejects(writing, { code: "actions.forbidden" });
    else await writing;
    assert.equal(written(target, `${target}-outside`), target !== "fix", target);
  }
});

test("S-18 a subscriber or a consumer answers to its own delivery, not to the action that set it off", async t => {
  for (const path of ["event", "input"] as const) {
    const { client, plugin, subscriber, events, wiring } = await platform(t);
    if (path === "input") wiring.bind({ project_id: DEMO_PROJECT_ID, target_plugin_id: LISTENER, target_port: "item", source_plugin_id: ID,
      source_port: "item", origin: "user", actor_id: "owner" });
    // Delivery is set off inside the probe's action; the listener writes only after that action has returned.
    const key = path === "event" ? "announced" : "input";
    assert.equal(await client.invoke(caller().context, path === "event" ? plugin.announce : plugin.output, { target: "storage", name: key }), true);
    await subscriber.heard.promise;
    subscriber.release.resolve();
    await (path === "event" ? events : wiring).drain();
    assert.equal(subscriber.stored(key), "heard", `${path}: the probe's ended call does not refuse the listener's write`);
  }
});

test("S-18 Characters save: losing the original caller before commit rolls back the role and leaves project effects unchanged", async t => {
  const home = mkdtempSync(join(tmpdir(), "characters-original-caller-")), file = join(home, "project.db");
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "owner");
  ensureStorageSpace(home, space);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID), characters = openCharacters(home, LOCAL_PERSON_ACTOR_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(ports);
  const permissions = createHostPermissions(home, { partition: () => [], home: () => undefined });
  const binding = createCharactersReplicationBinding(home, "owner");
  t.after(() => { binding.close(); permissions.close(); characters.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const original = characters.service.create({ title: "Guarded", instructions: "Original instructions", host_tools: null });
  const replica = binding.replica({ spaceId: space.spaceId, authorize() {}, canUploadProject: () => false, hasArtifact: () => false,
    project(): never { throw new Error("The role is personal"); } });
  const initial = replica.next(); assert.ok(initial);
  replica.acknowledge(initial.key, initial.operationId, 1);
  assert.equal(replica.next(), null);
  const edit = { id: original.character_id, title: "Edited", instructions: "Changed instructions", host_tools: ["search"] };
  let beforeCommit = () => {};
  const service = Object.create(characters.service) as typeof characters.service;
  service.update = (id, patch) => {
    const saved = characters.service.update(id, patch);
    beforeCommit();
    return saved;
  };
  t.after(actions.registry.registerProvider(charactersProvider({ project_id: DEMO_PROJECT_ID },
    { actorId: LOCAL_PERSON_ACTOR_ID, open: () => ({ service, close() {} }) }, undefined, permissions.service)));
  const effects = () => ({ artifacts: artifacts.query.listArtifacts(DEMO_PROJECT_ID), cursor: store.eventCursor(DEMO_PROJECT_ID) });
  const before = effects();
  for (const failure of ["revoke", "cancel", "none"] as const) {
    let reached = false, revoked = false;
    const abort = new AbortController();
    const context: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: [...charactersActions.update.action.permissions], signal: abort.signal,
      assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "the caller was revoked", { text_key: "" }); } };
    beforeCommit = () => { reached = true; if (failure === "cancel") abort.abort(); else if (failure === "revoke") revoked = true; };
    const saving = actions.client.invoke(context, charactersActions.update, edit);
    if (failure === "none") {
      assert.partialDeepStrictEqual(await saving, { character: { instructions: edit.instructions } });
      assert.equal(characters.service.get(original.character_id)?.instructions, edit.instructions);
    } else {
      await assert.rejects(saving, failure === "cancel" ? { name: "AbortError" } : { code: "actions.forbidden" });
      assert.deepEqual(characters.service.get(original.character_id), original, failure);
    }
    if (failure === "none") assert.equal(replica.next()?.key, initial.key, "a permitted save queues the role for sync");
    else assert.equal(replica.next(), null, "rollback also removes the outgoing sync effect");
    assert.equal(reached, true, "the role update ran inside the transaction before the final authority check");
    assert.deepEqual(effects(), before, failure);
  }
});

test("S-18 action callback mutations cannot rewrite original-input proof or erase cancellation, grants or end-of-call authority", async t => {
  const { client, plugin, written } = await platform(t), call = caller();
  const original: HostOfferedOriginalInput = { input_id: "host-original", text: "Host supplied words", written_by: "host", use: "supplement",
    occurred_at: "2026-10-24T00:00:00.000Z", install_id: "original-install",
    action: { capability_id: plugin.writeAction.capability_id, provider_id: "original-provider" } };
  const expected = structuredClone(original);
  const context = { ...call.context, original_input: original,
    // W1-f: a grant without a provider admits only platform providers, so it names the probe plugin.
    allowed_actions: [{ capability_id: plugin.writeAction.capability_id, provider_id: ID }] };
  plugin.gate.corrupt = true;
  const pending = client.invoke(context, plugin.writeAction, { target: "storage", name: "mutated-cancel" }).then(() => undefined, (error: unknown) => error);
  try {
    await plugin.gate.entered.promise;
    assert.deepEqual(context.permissions, CALLER_PERMISSIONS);
    assert.equal(context.allowed_actions[0]!.capability_id, plugin.writeAction.capability_id);
    assert.deepEqual(context.original_input, expected, "the plugin's mutable callback view cannot alter the Host's text, authorship, use or nested Action identity");
    // Public AgentHost admission still sees the Host's proof, so rewriting the callback's view cannot authorize a forged personal start.
    // No adapter is installed: provenance must refuse before any runtime or model can be reached.
    await assert.rejects(new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }).start("prologue", { project_id: DEMO_PROJECT_ID, actor_id: context.actor_id, plugin_id: ID,
      install_id: original.install_id, session: { session_id: "never-started", runtime_id: "prologue" },
      directory: { canonical_path: tmpdir(), realpath_verified: true }, role_id: "probe", task: "forged personal words",
      original_input: { input_id: expected.input_id, text: "forged personal words", written_by: "person", occurred_at: expected.occurred_at } },
      { manifest: { roles: [] }, authorizedDirectories: [tmpdir()], original_input: context.original_input }), { code: "agent.capability_unavailable" });
  } finally {
    call.cancel(); plugin.gate.release.resolve(); await pending;
  }
  const result = await pending;
  assert.ok(result instanceof Error); assert.equal(result.name, "AbortError");
  assert.equal(written("storage", "mutated-cancel"), false);
  plugin.reset(); plugin.gate.corrupt = true;
  await client.invoke(caller().context, plugin.leave, { target: "storage", name: "mutated-late" });
  plugin.gate.release.resolve();
  await assert.rejects(plugin.gate.left!, { code: "actions.expired" });
  assert.equal(written("storage", "mutated-late"), false);
});

test("S-18 BL411-05 stopped output clients cannot invalidate outside an action, including after restart", async t => {
  const fixture = await platform(t), { client, plugin, written, wiring } = fixture, entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  await client.invoke(caller().context, plugin.output, { target: "storage", name: "before-stop" });
  const reference = wiring.outputReference(ID, "item"); assert.ok(reference);
  const old = plugin.services().outputs!;
  await fixture.stop();
  for (const phase of ["stopped", "restarted"] as const) {
    if (phase === "restarted") await fixture.restart();
    // BL-411: outside every call the refusal throws nothing; that nothing was written shows it was refused.
    assert.equal(old.invalidate("item", phase), undefined);
    assert.equal(written("invalidate", phase), false);
  }
  assert.deepEqual(entries.filter(entry => entry.event === "stopped_service_call" && entry.fields?.plugin_id === ID).map(entry => entry.fields?.method),
    ["invalidate"], "BL411-05 the Host logs each refused method of the stopped activation once, though it was called in both phases");
  plugin.services().outputs!.invalidate("item", "current-activation");
  assert.equal(written("invalidate", "current-activation"), true);
});
