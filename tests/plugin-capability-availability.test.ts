import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalHost, LocalProjectDatabase, PluginHostExecutor } from "@molis-ai/molis-work-app-local-host/testing";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { bindActionClient, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindOwnerPluginAction } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginActionClient, PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";

import { hostOwnClient } from "./fixtures/principals.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";
const reference = (id: string) => ({ project_id: id, storage_key: `memory:${id}` });
/** The plugins these tests start, enabled in their space for the Home-less Host's own permission service (113 P 0a). */
const PLUGINS = ["b5b512e1-8353-4e20-b4ce-43168e55656b", "8b508f3e-cf1f-49d6-b999-dd5309faa691"];
const shape = { scope: "project" as const, permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "number" } };
/** A Host action a plugin may consume: offered to plugins, so its availability is asked as the plugin audience. */
const backend: ActionDefinition<Record<string, never>, number> = { capability_id: "unfamiliar.backend", operation: "query",
  action: { title: "Backend", description: "Answer a number", kind: "query", effect: "read", audiences: ["user", "plugin"], ...shape } };
const save: ActionDefinition<Record<string, never>, number> = { capability_id: "unfamiliar.save", operation: "command",
  action: { owner_only: true, title: "Save", description: "Wait for the backend then write", kind: "operation", effect: "local_write", audiences: ["user"], ...shape } };

function offerBackend(host: LocalHost<unknown>, project: ReturnType<typeof reference>, handle: ActionHandlerBinding["handle"]): () => void {
  return host.actionRegistry(project).registerProvider({ provider: { provider_id: "example", title: "Example", kind: "system" }, definitions: [backend],
    handlers: [{ ...backend, handle }] });
}

/**
 * A plugin started by the real executor, whose `services.actions` asks the Host's project client as the
 * running Host does (`hostDependencyCheck`); `check: false` is a Host that gives no check. `actions` are the plugin's own.
 */
async function startPlugin(host: LocalHost<unknown>, project: ReturnType<typeof reference>, options: {
  background?: import("@molis-ai/molis-work-contracts/platform/plugin").PluginManifest["background"]; permissions?: import("@molis-ai/molis-work-contracts/platform/plugin").PluginManifest["permissions"]; check?: boolean; actions?: (context: PluginStartContext) => ActionHandlerBinding[]; definitions?: ActionDefinition[]; onStop?: (actions: PluginActionClient) => void;
} = {}) {
  const home = await mkdtemp(join(tmpdir(), "plugin-action-availability-"));
  const store = new LocalProjectDatabase(join(home, "project.sqlite"));
  const modules = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const raw = host.client(project), contexts: PluginStartContext[] = [];
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: "b5b512e1-8353-4e20-b4ce-43168e55656b", name: "Dependency",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: options.permissions ?? [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      ...(options.definitions ? { actions: options.definitions } : {}), ...(options.background ? { background: options.background } : {}) },
    async start(context) { contexts.push(context); return { ...(options.actions ? { actions: options.actions(context) } : {}) }; },
    async stop(context) { options.onStop?.(context.services!.actions!); },
  };
  const actions = { registry: host.actionRegistry(project), client: { ...host.actionClient(project), ...host.syncActionClient(project) }, project_id: project.project_id };
  const executor = new PluginHostExecutor({ actions, project_id: project.project_id, actor_id: "owner", artifacts: new ArtifactsModule(modules), processItems: new ProcessItemsModule(modules), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    ...(options.check === false ? {} : { dependencyCheck: dependency => raw.availability(dependency, { consumer: "plugin" }) }) });
  const runtime = new PluginRuntime(undefined, executor, { owners: ISOLATED_OWNERS, actions });
  const { install } = runtime.install({ definition, deployment: "local", grants: [] });
  await runtime.start(install.install_id);
  return { actions: contexts[0]!.services!.actions!, stop: () => runtime.stop(install.install_id),
    close: async () => { if (runtime.get(install.install_id).state === "running") await runtime.stop(install.install_id); store.close(); await rm(home, { recursive: true, force: true }); } };
}

test("a plugin's call through services.actions reaches its Host action's cancellation and blocks a late write", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("cancelled");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
  let saved = 0;
  offerBackend(host, project, async caller => { entered.resolve(); await release.promise; await caller.beforeEffect(); saved++; return saved; });
  const plugin = await startPlugin(host, project);
  try {
    const pending = plugin.actions.invoke(backend, {}, { signal: controller.signal, beforeEffect: async () => {} });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await entered.promise; controller.abort(); release.resolve(); await rejected;
    assert.equal(saved, 0);
  } finally { release.resolve(); await plugin.close(); await host.close(); permits.close(); }
});

test("removing a dependency during a real nested call blocks the caller's write, and its page shows the action unavailable", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("waiting");
  const person = bindActionClient(host.actionClient(project), () => ({ actor_id: "owner", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] }));
  let writes = 0, entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const remove = offerBackend(host, project, async () => { entered(); await waiting; return 3; });
  const plugin = await startPlugin(host, project, { definitions: [save],
    actions: context => [bindOwnerPluginAction(context, save, async (_input, beforeWrite) => {
      await context.services!.actions!.invoke(backend, {}); await beforeWrite(); return ++writes;
    }, [backend])] });
  try {
    // The in-flight dependency query itself now refuses its withdrawn registration before the parent reaches beforeWrite.
    const pending = assert.rejects(person.invoke(save, {}), { code: "actions.provider_changed" });
    await started; remove(); release(); await pending;
    assert.equal(writes, 0);
    const shown = (await person.discover()).find(row => row.capability_id === save.capability_id)!.availability;
    assert.deepEqual([shown.available, !shown.available && shown.code], [false, "actions.dependency_missing"], "the page reads the action as unavailable, for its dependency");
    await assert.rejects(person.invoke(save, {}), { code: "actions.dependency_missing" }, "the route refuses it with the same code, before it runs");
    assert.equal(writes, 0);
    const stop = offerBackend(host, project, () => 4);
    assert.equal(await person.invoke(save, {}), 1);
    stop();
  } finally { release(); await plugin.close(); await host.close(); permits.close(); }
});

test("a plugin query does not discover every action on each read; a command confirms via discoverOne without full discovery", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("reads");
  const caller = { actor_id: "owner", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  const client = host.actionClient(project);
  let discovered = 0;
  let discoveredOne = 0;
  const actions = bindActionClient({
    ...client,
    discover: async (who) => { discovered++; return client.discover(who); },
    discoverOne: async (who, target) => { discoveredOne++; return client.discoverOne!(who, target); },
  }, () => caller);
  const context: PluginStartContext = { install_id: "fixture", installation_generation: "1", provider_id: "fixture", plugin_id: "8b508f3e-cf1f-49d6-b999-dd5309faa691", deployment: "local", grants: [], actor_id: caller.actor_id,
    services: { actions: { ...actions, availability: () => ({ available: true }), invokeQuery: async () => { throw new Error("No query delegation expected"); } },
      artifacts: { read: () => { throw new Error("No Artifact reads expected"); }, content: async () => null, listConsumable: () => [] },
      ui: { register: () => { throw new Error("No UI expected"); }, unregister: () => {}, invalidate: () => {} } },
    requireGrant: () => { throw new Error("No grant is declared"); } };
  const read: ActionDefinition<Record<string, never>, number> = { capability_id: "example.read", operation: "query", action: { title: "Read", description: "Read a value", kind: "query", effect: "read", audiences: ["user"], ...shape } };
  const write: ActionDefinition<Record<string, never>, number> = { capability_id: "example.save", operation: "command", action: { owner_only: true, title: "Save", description: "Write a value", kind: "operation", effect: "local_write", audiences: ["user"], ...shape } };
  host.actionRegistry(project).registerProvider({ provider: { provider_id: context.install_id, plugin_install_id: context.install_id, title: "Fixture", kind: "plugin" }, definitions: [read, write],
    handlers: [bindOwnerPluginAction(context, read, () => 7), bindOwnerPluginAction(context, write, () => 8)] });
  try {
    for (let i = 0; i < 3; i++) assert.equal(await actions.invoke(read, {}), 7);
    assert.equal(discovered, 0, "reads are routed by the registry; they do not list every action");
    assert.equal(discoveredOne, 0, "reads do not call discoverOne either");
    assert.equal(await actions.invoke(write, {}), 8);
    assert.equal(discovered, 0, "writes confirm via single-action lookup instead of full catalog discovery");
    assert.equal(discoveredOne, 1, "a command confirms it is still the published action via discoverOne before writing");
  } finally { await host.close(); permits.close(); }
});

test("PW-6 services.actions.availability asks the live Host registry without opening or invoking, with no Manifest list in front of it", async () => {
  let opened = 0, calls = 0;
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => { opened++; return {}; }, close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("a");
  const plugin = await startPlugin(host, project);
  const opening = opened;
  try {
    // An action the Manifest does not list is the Host's to answer too (113 P 0a, R2A-1): what is missing is the action, not a declaration.
    const undeclared = plugin.actions.availability({ ...backend, capability_id: "undeclared" });
    assert.deepEqual([undeclared.available, !undeclared.available && undeclared.code], [false, "actions.dependency_missing"]);
    const missing = plugin.actions.availability(backend);
    assert.deepEqual([missing.available, !missing.available && missing.code], [false, "actions.dependency_missing"]);
    const stop = offerBackend(host, project, () => { calls++; return 3; });
    assert.deepEqual(plugin.actions.availability(backend), { available: true });
    assert.equal(plugin.actions.availability({ ...backend, capability_id: "missing.backend" }).available, false);
    const foreign = plugin.actions.availability({ ...backend, provider_id: "foreign" });
    assert.deepEqual([foreign.available, !foreign.available && foreign.code], [false, "actions.provider_changed"]);
    assert.equal(opened, opening, "a check opens no runtime"); assert.equal(calls, 0, "a check runs no handler");
    assert.equal(await plugin.actions.invoke(backend, {}), 3);
    assert.equal(calls, 1);
    stop(); assert.equal(plugin.actions.availability(backend).available, false);
    await assert.rejects(plugin.actions.invoke(backend, {}), { code: "actions.dependency_missing" });
    assert.equal(calls, 1);
  } finally { await plugin.close(); await host.close(); permits.close(); }
});

test("services.actions.availability answers a stopping instance as stopped, and a Host with no check as unknown", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("stopping");
  offerBackend(host, project, () => 1);
  let whileStopping: ReturnType<PluginActionClient["availability"]> | undefined;
  const plugin = await startPlugin(host, project, { onStop: actions => { whileStopping = actions.availability(backend); } });
  const unchecked = await startPlugin(host, reference("unchecked"), { check: false });
  try {
    assert.deepEqual(plugin.actions.availability(backend), { available: true });
    await plugin.stop();
    for (const [state, code, text_key] of [
      [whileStopping, "actions.provider_stopped", "common.error.plugin-unavailable"],
      [unchecked.actions.availability(backend), "actions.dependency_unknown", "common.error.unavailable"],
    ] as const) {
      assert.ok(state && !state.available);
      const { reason, ...refusal } = state;
      assert.match(reason, /^[\x20-\x7e]+$/u);
      assert.deepEqual(refusal, { available: false, code, text_key });
    }
  } finally { await plugin.close(); await unchecked.close(); await host.close(); permits.close(); }
});

test("dependency inspection cannot cross project or provider scope", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  try {
    const stop = offerBackend(host, reference("a"), () => 5);
    assert.equal(host.client(reference("a")).availability({ ...backend, provider_id: "example" }).available, true);
    assert.equal(host.client(reference("b")).availability(backend).available, false);
    assert.equal(host.client(reference("a")).availability({ ...backend, provider_id: "different" }).available, false);
    stop(); assert.equal(host.client(reference("a")).availability(backend).available, false);
  } finally { await host.close(); permits.close(); }
});

test("W3-07-6-02: a removed developer protocol cannot be granted by a manifest or forged descriptor", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("protected");
  const raw = host.client(project);
  const protectedEntry = { ...backend, capability_id: "io.molis.work.local-host.plugin.development", operation: "command" as const };
  const plugin = await startPlugin(host, project);
  try {
    assert.equal(raw.availability(protectedEntry).available, false);
    await assert.rejects(hostOwnClient(host, project).invoke(protectedEntry, {}), { code: "actions.missing" });
    const available = plugin.actions.availability(protectedEntry);
    assert.equal(available.available, false); assert.equal(!available.available && available.code, "actions.dependency_missing");
    const forged = { ...protectedEntry, host_only: false };
    await assert.rejects(plugin.actions.invoke(forged, {}), { code: "actions.dependency_missing" });
    await assert.rejects(plugin.actions.invoke(forged, { authority: { actor_kind: "user" } } as never), { code: "actions.dependency_missing" });
  } finally { await plugin.close(); await host.close(); permits.close(); }
});

test("A4-K retained owner current re-enters a synchronous read-only plugin scope without extending the old effect", async () => {
  const { SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, defineSubjectContextAction, defineSearchEntriesAction } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits }), project = reference("retained-state");
  const reader = defineSubjectContextAction("owner.read", "doc", "资料", []), source = defineSearchEntriesAction("owner.entries", [{ kind: "doc", title: "资料", surface: "owner" }], "资料", []);
  const state: ActionDefinition = { ...reader, capability_id: "owner.state", action: { ...reader.action, input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_STATE_TYPE, input_schema: SUBJECT_STATE_INPUT_SCHEMA, output_schema: SUBJECT_STATE_OUTPUT_SCHEMA } };
  const write: ActionDefinition = { ...save, capability_id: "host.write", action: { ...save.action, audiences: ["user", "plugin"] } };
  let writes = 0, jobs = 0, armed = false, retained: import("@molis-ai/molis-work-contracts/platform/actions").RetainedSubjectState | undefined;
  const attempts: Promise<void>[] = [];
  const remove = host.actionRegistry(project).registerProvider({ provider: { provider_id: "host", kind: "system", title: "Host" }, definitions: [write], handlers: [{ ...write, handle: () => ++writes }] });
  const plugin = await startPlugin(host, project, { definitions: [reader, source, state],
    background: { jobs: [{ job_id: "owner-job", reason: "test read-only gate", permissions: [] }] },
    actions: context => [{ ...reader, handle: () => ({}) }, { ...source, handle: () => ({}) }, { ...state, handle: caller => {
      assert.equal(caller.subject_state_capture, undefined, "the plugin never receives the Host accept receiver");
      caller.provideSubjectState?.(() => {
        if (armed) {
          attempts.push(assert.rejects(context.services!.actions!.invoke(write, {}), { code: "actions.dependency_missing" }));
          attempts.push(assert.rejects(caller.beforeEffect(), { code: "actions.expired" }));
          assert.throws(() => context.services!.background!.keep("owner-job", async () => { jobs++; }), error => !!error && typeof error === "object" && "code" in error && String(error.code).startsWith("plugin.background_"));
        }
        return { subject: { kind: "doc", id: "one" }, state: "active", execution_session: null };
      });
      return { subject: { kind: "doc", id: "one" }, state: "active" };
    } }] });
  try {
    const client = host.actionClient(project), caller = { actor_id: "owner", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
    const offered = await client.discover(caller), provider = offered.find(view => view.capability_id === state.capability_id)!.provider.provider_id;
    const exact = (ref: ActionDefinition) => ({ capability_id: ref.capability_id, provider_id: provider });
    await client.invoke({ ...caller, subject_state_capture: { subject: { kind: "doc", id: "one" }, reader: exact(reader), source: exact(source), accept: value => { retained = value; } } }, exact(state), { subject_id: "one" });
    assert.ok(retained); armed = true; retained.current(); await Promise.all(attempts);
    assert.equal(writes, 0); assert.equal(jobs, 0);
  } finally { remove(); await plugin.close(); await host.close(); permits.close(); }
});

test("declarative owner_only evaluates in Host RAM before plugin availability and respects grant precedence", async () => {
  const permits = hostPluginPermits(...PLUGINS);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const project = reference("owner-only");
  const ownerOnlyRead: ActionDefinition<Record<string, never>, number> = {
    capability_id: "owner.only.read", operation: "query",
    action: { owner_only: true, title: "Owner Read", description: "Owner-only read", kind: "query", effect: "read", audiences: ["user"], ...shape },
  };
  const ownerAndDep: ActionDefinition<Record<string, never>, number> = {
    capability_id: "owner.only.dep", operation: "query",
    action: { owner_only: true, title: "Owner Dep", description: "Owner + dependency", kind: "query", effect: "read", audiences: ["user"], ...shape },
  };
  const ownerNeedsGrant: ActionDefinition<Record<string, never>, number> = {
    capability_id: "owner.only.grant", operation: "query",
    action: { owner_only: true, title: "Owner Grant", description: "Owner + missing grant", kind: "query", effect: "read", audiences: ["user"], ...shape, permissions: ["artifact:read"] },
  };
  let workerAvailabilityCalls = 0;
  let ownerBindingHasCallback = true;
  const plugin = await startPlugin(host, project, {
    permissions: [{ permission: "artifact:read", reason: "optional read permission" }],
    definitions: [ownerOnlyRead, ownerAndDep, ownerNeedsGrant],
    actions: context => {
      const bound = bindOwnerPluginAction(context, ownerOnlyRead, () => 42);
      ownerBindingHasCallback = bound.availability !== undefined;
      return [
        bound,
        {
          capability_id: ownerAndDep.capability_id,
          availability: () => {
            workerAvailabilityCalls++;
            return { available: false, code: "example.dep_down", reason: "dependency unavailable" };
          },
          handle: () => 99,
        },
        { capability_id: ownerNeedsGrant.capability_id, handle: () => 7 },
      ];
    },
  });
  try {
    assert.equal(ownerBindingHasCallback, false, "bindOwnerPluginAction with no dependencies omits worker availability callback");
    const client = host.actionClient(project);
    const ownerCaller = { actor_id: "owner", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["artifact:read"] };
    const foreignCaller = { ...ownerCaller, actor_id: "intruder" };

    // Foreign caller: owner_only refuses in Host RAM without calling worker availability; missing grant still takes precedence.
    const foreignDir = await client.discover(foreignCaller);
    assert.equal(workerAvailabilityCalls, 0, "Host-evaluated owner_only must refuse non-owner without calling plugin availability");
    const foreignRead = foreignDir.find(row => row.capability_id === ownerOnlyRead.capability_id)!;
    const wrongOwner = foreignRead.availability;
    assert.ok(!wrongOwner.available);
    const { reason: wrongOwnerReason, ...wrongOwnerRefusal } = wrongOwner;
    assert.ok(typeof wrongOwnerReason === "string" && wrongOwnerReason.length > 0);
    assert.deepEqual(wrongOwnerRefusal, { available: false, code: "actions.owner_mismatch", text_key: "common.error.owner-only" });
    const foreignDep = foreignDir.find(row => row.capability_id === ownerAndDep.capability_id)!;
    assert.equal(foreignDep.availability.available, false);
    assert.equal(!foreignDep.availability.available && foreignDep.availability.code, "actions.owner_mismatch");
    const foreignGrant = foreignDir.find(row => row.capability_id === ownerNeedsGrant.capability_id)!;
    assert.equal(foreignGrant.availability.available, false);
    assert.equal(!foreignGrant.availability.available && foreignGrant.availability.code, "actions.plugin_permission");
    await assert.rejects(client.invoke(foreignCaller, ownerOnlyRead, {}), { code: "actions.owner_mismatch" });

    // Owner caller: ownerOnlyRead succeeds, ownerAndDep intersects with worker availability, ownerNeedsGrant still refuses missing grant.
    const ownerDir = await client.discover(ownerCaller);
    assert.equal(workerAvailabilityCalls, 1, "owner caller reaches plugin availability when both owner_only and availability are declared");
    assert.equal(ownerDir.find(row => row.capability_id === ownerOnlyRead.capability_id)!.availability.available, true);
    const ownerDep = ownerDir.find(row => row.capability_id === ownerAndDep.capability_id)!;
    assert.equal(ownerDep.availability.available, false);
    assert.equal(!ownerDep.availability.available && ownerDep.availability.code, "example.dep_down");
    const ownerGrant = ownerDir.find(row => row.capability_id === ownerNeedsGrant.capability_id)!;
    assert.equal(ownerGrant.availability.available, false);
    assert.equal(!ownerGrant.availability.available && ownerGrant.availability.code, "actions.plugin_permission");
    assert.equal(await client.invoke(ownerCaller, ownerOnlyRead, {}), 42);
  } finally { await plugin.close(); await host.close(); permits.close(); }
});
