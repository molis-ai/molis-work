import { createHostPermissions, hostEnabledPlugins, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProviderRegistration, type ActionSceneBinding,
  type ActionSceneDefinition,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { ownersOf } from "./fixtures/isolated-host.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

const pluginId = "080f81e9-82e1-416f-854a-6129b37fd6da";
const action: ActionDefinition = { capability_id: "callbackcontext.read", operation: "query", action: {
  title: "Read", description: "Read through the installed action", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [],
  subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "boolean" },
} };
const scene: ActionSceneDefinition = { scene_id: "callbackcontext.scene", version: 1, title: "Scene", description: "Read and consume in the installed scene",
  trigger: "manual", scope: "project", subject_kinds: [], permissions: [], input_schema: { type: "object" }, result_schema: { type: "boolean" } };
const binding: ActionSceneBinding = { binding_id: "one", scene_id: scene.scene_id, scene_version: scene.version, project_id: "sample",
  function: { capability_id: "callbackcontext.judgment", provider_id: "test-judgment" }, enabled: true, title: "One", revision: "1" };

test("BRC-01 BSH-12 · each Runtime callback copies references on its first read", async t => {
  const seen: ActionCallContext[] = [], registrations: ActionProviderRegistration[] = [];
  const capture = (view: ActionCallContext): true => { seen.push(view); return true; };
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: pluginId, name: "Callback context", kind: "app",
      publisher: { publisher_id: "callbackcontext" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] }, actions: [action], action_scenes: [scene] },
    start: async () => ({ kind: "app", views: [], actions: [{ ...action, handle: capture, availability: caller => ({ available: capture(caller) }) }],
      action_scenes: [{ ...scene, bindings: caller => { capture(caller); return [binding]; },
        bind: () => undefined, consume: capture }] }),
  };
  // The port receives the actual bindings the Kernel dispatches. Calling them here also exposes the empty-list shape,
  // which the Kernel normally rejects before selecting any action.
  const runtime = new PluginRuntime(undefined, undefined, {
    owners: ownersOf([definition]), actions: { project_id: "sample", registry: {
      registerProvider(registration) {
        registrations.push(registration);
        return () => { registrations.pop(); };
      },
    } },
  });
  const install = runtime.install({ definition: registerHostCode(definition), deployment: "local" }).install;
  t.after(async () => { await runtime.stop(install.install_id); });
  assert.equal((await runtime.start(install.install_id)).install.state, "running");
  const [registered] = registrations;
  assert.ok(registered);
  const [handler] = registered.handlers, [consumer] = registered.scene_handlers ?? [];
  assert.ok(handler?.availability && consumer);
  const callbacks = {
    action: (caller: ActionExecutionContext) => handler.handle(caller, {}),
    availability: (caller: ActionExecutionContext) => handler.availability!(caller),
    sceneRead: (caller: ActionExecutionContext) => consumer.bindings(caller),
    sceneWrite: (caller: ActionExecutionContext) => consumer.consume(caller, {}, true, { binding }),
  };
  const caller: ActionExecutionContext = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "sample", permissions: [], beforeEffect: async () => undefined };
  let copies = 0;
  // The symbol is not read by authorization or JSON. The original getter runs when a reference is copied by spread.
  const copied = Symbol("reference copy");
  const source = [action.capability_id, binding.function.capability_id].map(capability_id => ({
    capability_id, 
    get [copied]() { copies++; return true; },
  }));
  const identities = Object.freeze([{ install_id: "host-only-secret" }]) as unknown as NonNullable<ActionCallContext["artifact_read_callers"]>;
  const scoped = { ...caller, allowed_actions: source, artifact_read_callers: identities };

  for (const [name, invoke] of Object.entries(callbacks)) {
    const view = async (input: ActionExecutionContext): Promise<ActionCallContext> => {
      const index = seen.length;
      await invoke(input);
      assert.equal(seen.length, index + 1, name);
      return seen[index]!;
    };
    copies = 0;
    const first = await view(scoped), second = await view(scoped), overwritten = await view(scoped);
    assert.ok(Object.keys(first).includes("allowed_actions"), name);
    assert.equal(Object.hasOwn(first, "artifact_read_callers"), false, `${name}: Host installations are not plugin data`);
    Reflect.set(first, "artifact_read_callers", []);
    assert.equal(scoped.artifact_read_callers, identities);
    assert.equal(scoped.artifact_read_callers.length, 1, `${name}: editing the view cannot remove original authority`);
    assert.equal(copies, 0, `${name} must hand the plugin its view without copying references`);

    assert.ok(Reflect.set(overwritten, "allowed_actions", undefined));
    assert.equal(overwritten.allowed_actions, undefined);
    assert.equal(Object.hasOwn(overwritten, "allowed_actions"), true);
    assert.equal(copies, 0, `${name} setting the field before its first read skips the copy`);

    const own = first.allowed_actions!;
    assert.equal(copies, source.length, name);
    assert.notEqual(own, source);
    assert.ok(own.every((reference, index) => reference !== source[index]));
    assert.ok(Reflect.set(own[0]!, "capability_id", "forged.action"));
    assert.ok(Reflect.set(own, "length", 1));
    assert.equal(first.allowed_actions, own);
    assert.equal(first.allowed_actions?.[0]?.capability_id, "forged.action");
    assert.deepEqual(source.map(reference => reference.capability_id), [action.capability_id, binding.function.capability_id]);

    const serialized = JSON.parse(JSON.stringify(second));
    assert.equal(JSON.stringify(serialized).includes("host-only-secret"), false, name);
    assert.deepEqual(serialized.allowed_actions, source.map(({ capability_id }) => ({ capability_id })));
    const expanded = { ...second };
    assert.equal(expanded.allowed_actions, second.allowed_actions);
    assert.notEqual(expanded.allowed_actions, own);
    assert.equal(copies, 2 * source.length, name);

    assert.equal(Object.hasOwn(await view(caller), "allowed_actions"), false, name);
    const empty: [] = [];
    const emptyView = await view({ ...caller, allowed_actions: empty });
    assert.ok(Object.keys(emptyView).includes("allowed_actions"), name);
    assert.deepEqual(emptyView.allowed_actions, []);
    assert.notEqual(emptyView.allowed_actions, empty, name);
    assert.equal(emptyView.allowed_actions, emptyView.allowed_actions, name);
  }
});

/**
 * A running plugin whose one action waits until `release()` or until its signal ends it, and reports the signal it was handed. Either
 * way it then writes the way a plugin does, through the `beforeEffect` it was handed and only once that returns; `writes()` counts the
 * records written. `call()` goes through the handler the Runtime registered, as the action gateway does; `handler()` is the one
 * registered last.
 */
async function waitingPlugin(t: TestContext, pluginUuid: string) {
  const registrations: ActionProviderRegistration[] = [], waiting: { signal: AbortSignal | undefined; release(): void }[] = [];
  let written = 0;
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: pluginUuid, name: "Waiting", kind: "app",
      publisher: { publisher_id: "callbackcontext" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] }, actions: [action] },
    start: async () => ({ kind: "app", views: [], actions: [{ ...action, handle: view => new Promise<true>((resolve, reject) => {
      const signal = view.signal;
      const write = () => { (async () => { await view.beforeEffect!(); written++; })().then(() => resolve(true), reject); };
      waiting.push({ signal, release: write });
      signal?.addEventListener("abort", write, { once: true });
    }) }] }),
  };
  const runtime = new PluginRuntime(undefined, undefined, {
    owners: ownersOf([definition]), actions: { project_id: "sample", registry: {
      registerProvider(registration) {
        registrations.push(registration);
        return () => { registrations.splice(registrations.indexOf(registration), 1); };
      },
    } },
  });
  const install = runtime.install({ definition: registerHostCode(definition), deployment: "local" }).install;
  t.after(async () => { await runtime.stop(install.install_id); });
  assert.equal((await runtime.start(install.install_id)).install.state, "running");
  const caller: ActionExecutionContext = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "sample", permissions: [], beforeEffect: async () => undefined };
  const handler = () => registrations.at(-1)!.handlers[0]!;
  /** Starts a call and returns it once its handler waits, with what it was handed. */
  const call = async (through = handler()) => {
    const index = waiting.length, result = Promise.resolve(through.handle(caller, {}));
    result.catch(() => undefined);
    while (waiting.length === index) await new Promise(resolve => setImmediate(resolve));
    return { result, ...waiting[index]! };
  };
  return { runtime, install_id: install.install_id, handler, call, writes: () => written };
}

test("113 N C-09 S-18 switching a plugin off ends the calls it has under way at once; switched on again, its new calls run", async t => {
  const plugin = await waitingPlugin(t, "4f0c2a8e-6b1d-4e57-9a3c-2d8e1f7b6a01");
  const stopped = plugin.handler(), pending = await plugin.call();
  assert.equal(pending.signal?.aborted, false, "a running activation's call is not ended");
  await plugin.runtime.stop(plugin.install_id);
  assert.equal(pending.signal?.aborted, true, "the handler hears the stop while it still waits");
  await assert.rejects(pending.result, { code: "actions.plugin_unavailable" }, "its write after the stop is refused at beforeEffect");
  assert.equal(plugin.writes(), 0, "the ended call wrote no record");
  assert.equal((await plugin.runtime.start(plugin.install_id)).install.state, "running");
  assert.notEqual(plugin.handler(), stopped, "a new activation registers its own handlers");
  const fresh = await plugin.call();
  assert.equal(fresh.signal?.aborted, false, "the new activation's call does not inherit the stopped one's end");
  fresh.release();
  assert.equal(await fresh.result, true);
  assert.equal(plugin.writes(), 1, "the new call's write goes through");
});

test("113 N C-09 S-18 revoking a plugin's grant ends the calls it has under way with plugin.grant_denied; the plugin keeps running and its next call runs", async t => {
  const pluginUuid = "4f0c2a8e-6b1d-4e57-9a3c-2d8e1f7b6a02", other = await waitingPlugin(t, "4f0c2a8e-6b1d-4e57-9a3c-2d8e1f7b6a03");
  const plugin = await waitingPlugin(t, pluginUuid);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-callback-revoke-")));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const { service, close } = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [{ project_id: "sample", store: {} as never }] }, shelf: () => undefined }));
  t.after(close);
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
  const { grantId } = await service.recordGrant(me, { scope: { kind: "partition", partitionId: "sample" }, subjectKey: `plugin:${pluginUuid}`,
    capability: "action:callbackcontext.read", origin: "explicit_grant" });
  const pending = await plugin.call(), bystander = await other.call();
  await service.revoke(me, grantId);
  assert.equal(pending.signal?.aborted, true, "the handler hears the revocation while it still waits");
  await assert.rejects(pending.result, { code: "plugin.grant_denied" }, "its write after the revocation is refused at beforeEffect");
  assert.equal(plugin.writes(), 0, "the ended call wrote no record");
  assert.equal(bystander.signal?.aborted, false, "another plugin's call is not ended");
  assert.equal(plugin.runtime.get(plugin.install_id).state, "running", "the plugin itself keeps running");
  const next = await plugin.call();
  assert.equal(next.signal?.aborted, false, "a call begun after the revocation is not ended by it");
  next.release(); bystander.release();
  assert.equal(await next.result, true);
  assert.equal(await bystander.result, true);
  assert.equal(plugin.writes(), 1, "only the call begun after the revocation wrote");
  assert.equal(other.writes(), 1, "another plugin's write goes through");
});

test("113 N C-09 S-18 switching off a plugin that delegated a call through its action directory ends the nested call it is waiting on at once", { timeout: 60_000 }, async t => {
  /** A project plugin with one action, run by `handle`; both reachable by the person and, delegated, as a step of a flow. */
  const probe = (name: string, permissions: readonly string[], handle: (context: PluginStartContext, caller: ActionExecutionContext) => Promise<unknown>) => {
    const id = testPluginUuid(`com.example.nested-${name}`);
    const action: ActionDefinition = { capability_id: `nested${name}.run`, operation: "command", action: { title: name, description: "Wait for the nested call",
      kind: "operation", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "workflow"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name, kind: "app", publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "Delegate the call" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action] },
    async start(context) { return { kind: "app", actions: [{ ...action, handle: (caller: ActionExecutionContext) => handle(context, caller) }] }; } };
    return { id, action, definition };
  };
  // The target waits until its signal ends it, and says which signal it was handed.
  const waiting: AbortSignal[] = [];
  const target = probe("target", [], async (_context, caller) => {
    assert.ok(caller.signal, "a delegated call carries the delegating call's signal");
    waiting.push(caller.signal);
    if (!caller.signal.aborted) await new Promise(resolve => caller.signal!.addEventListener("abort", resolve, { once: true }));
    return {};
  });
  const relay = probe("relay", ["actions:delegate"], context => context.services!.actions!.directory!.invoke(target.action, {}));
  const local = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [relay.definition, target.definition] } } });
  const project = await local.createProject("Nested", []);
  const { platform, install } = await grantPartitionFixture(local.host, project, relay.id, ["actions:delegate"]);
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] };
  // The person's own call carries no signal: only the relaying plugin's activation can end the nested call.
  const relayed = Promise.resolve(local.host.actionClient(project.reference).invoke(person, relay.action, {}));
  relayed.catch(() => undefined);
  while (waiting.length === 0) await new Promise(resolve => setImmediate(resolve));
  const [nested] = waiting;
  assert.equal(nested!.aborted, false, "the nested call runs while the relaying plugin does");
  await platform.runtime.stop(install.install_id);
  assert.equal(nested!.aborted, true, "the nested call hears the relaying plugin's stop while it still waits");
  await assert.rejects(relayed, { code: "actions.forbidden" }, "the relaying plugin's call ends refused, not with the nested result");
});
