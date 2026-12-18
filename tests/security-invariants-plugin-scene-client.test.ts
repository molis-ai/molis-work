import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionReference, type ActionSceneBinding, type ActionSceneClient, type ActionSceneDefinition, type ActionSceneUsage, type ActionSceneView, type ExactActionReference, type StageSceneMetadataAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalled, preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// S-89 (PG-032 P1): a plugin reaches the kernel's scene client only through `services.scenes`, for the scenes its own Manifest declares,
// from inside its own running action, as that action's original caller. The scenes of anyone else are refused and do not show up; a
// stopped, revoked, cancelled or borrowed service does nothing; the kernel's own checks stay.

const SCENES = "scenes:use";
const textInput = { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] };
const decisionOutput = { type: "object", properties: { follow_up: { type: "boolean" } }, required: ["follow_up"] };
const judgment: ActionDefinition = { capability_id: "judgments.scene-client", operation: "command",
  action: { title: "判断", description: "判断一段文字", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp", "agent"], permissions: [],
    subject_kinds: ["feedback"], input_schema: textInput, output_schema: decisionOutput } };
const judgmentRef = { capability_id: judgment.capability_id, provider_id: "system-judgments" };

/** `provider` makes the plugin name another provider of the scene itself, the way a plugin trying to reach someone else's copy would. */
interface StepInput { readonly step: string; readonly scene?: string; readonly version?: number; readonly binding?: string; readonly project?: string; readonly provider?: string }
interface ProbeOptions { readonly grants?: readonly string[]; readonly scene?: boolean; readonly sceneId?: string }

const bindingOf = (scene: string, id: string, project: string | null = DEMO_PROJECT_ID, version = 1): ActionSceneBinding => ({ binding_id: id, scene_id: scene, scene_version: version,
  project_id: project, function: { capability_id: judgment.capability_id }, enabled: true, title: "绑定", href: "/x" });

/** A plugin of the test: three actions (concurrent, serial, query) that make the scene-client call `step` names, and a scene of its own unless told not. */
function probe(short: string, options: ProbeOptions = {}) {
  const id = testPluginUuid(`com.example.${short}`), grants = options.grants ?? [SCENES], hasScene = options.scene ?? true;
  const scene: ActionSceneDefinition = { scene_id: options.sceneId ?? `${id}.arrived`, version: 1, title: "到达", description: "处理到达的文字", trigger: "arrived", scope: "project",
    subject_kinds: ["feedback"], input_schema: textInput, result_schema: decisionOutput, permissions: [], configuration_permissions: [] };
  const state = { services: undefined as PluginHostServices | undefined, value: undefined as unknown, error: undefined as unknown, hook: () => {}, consumed: [] as unknown[],
    refs: [judgmentRef] as readonly ExactActionReference[],
    bindings: new Map<string, ActionSceneBinding>(), readViews: [] as ActionCallContext[], beforeBindings: undefined as (() => Promise<void>) | undefined,
    duringAvailability: undefined as (() => void) | undefined, afterAttempt: undefined as (() => void) | undefined };
  const define = (name: string, operation: "command" | "query", scheduling?: "concurrent"): ActionDefinition<StepInput, boolean> => ({ capability_id: `${id}.${name}`, operation,
    action: { scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], title: name, description: name, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
      ...(scheduling ? { scheduling } : {}),
      input_schema: { type: "object", required: ["step"], properties: { step: { type: "string" }, scene: { type: "string" }, version: { type: "integer" }, binding: { type: "string" }, project: { type: "string" }, provider: { type: "string" } } },
      output_schema: { type: "boolean" } } });
  const wait = define("wait", "command", "concurrent"), serial = define("serial", "command"), look = define("look", "query");
  const manifest: PluginManifest = { plugin_uuid: id, name: id,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: grants.map(permission => ({ permission, reason: "用自己的场景" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [wait, serial, look],
    ...(hasScene ? { action_scenes: [scene] } : {})};
  const attempt = (input: StepInput) => {
    const scenes = state.services!.scenes!, sceneId = input.scene ?? scene.scene_id, version = input.version ?? 1;
    switch (input.step) {
      case "discover": return scenes.discoverScenes(judgment);
      case "discover-batch": return scenes.discoverScenesFor(state.refs);
      case "usages": return scenes.usages();
      case "targets": return scenes.targets();
      case "targets-scene": return scenes.targets(undefined, { scene_id: sceneId, scene_version: version, provider_id: input.provider ?? id });
      case "bind": {
        const binding = bindingOf(sceneId, input.binding ?? "own-binding", input.project === undefined ? DEMO_PROJECT_ID : input.project, version);
        return scenes.bind(input.provider ? { ...binding, scene_provider_id: input.provider } : binding);
      }
      case "configure": return scenes.bind({ ...bindingOf(sceneId, input.binding ?? "own-binding"), enabled: false }, { provider_id: input.provider ?? id, expected_revision: null });
      case "bind-unknown": return scenes.bind({ ...bindingOf(sceneId, "unknown-function"), function: { capability_id: "judgments.nope" } });
      // The plugin face takes no provider; a plugin can still put one on the object at run time.
      case "run": return scenes.runScene({ scene_id: sceneId, version, ...(input.provider ? { provider_id: input.provider } : {}) }, input.binding ?? "own-binding", { text: "hello" });
      case "revoked": state.hook(); return scenes.usages();
      case "borrow": return state.services!.scenes!.usages();
      default: throw new Error(`unknown step ${input.step}`);
    }
  };
  const handler = (definition: ActionDefinition<StepInput, boolean>) => ({ ...definition, handle: async (_caller: ActionCallContext, raw: unknown) => {
    state.readViews.push(_caller);
    try { state.value = await attempt(raw as StepInput); state.error = undefined; } catch (error) { state.value = undefined; state.error = error; }
    finally { state.afterAttempt?.(); }
    return true;
  }, availability: (caller: ActionCallContext) => { state.readViews.push(caller); state.duringAvailability?.(); return { available: true as const }; } });
  const definition: PluginDefinition = { manifest, async start(context) {
    state.services = context.services;
    return { views: [], actions: [handler(wait), handler(serial), handler(look)],
      ...(hasScene ? { action_scenes: [{ scene_id: scene.scene_id, version: 1, bindings: async (caller: ActionCallContext) => {
        state.readViews.push(caller); await state.beforeBindings?.(); return [...state.bindings.values()]; },
        availability: (caller: ActionCallContext) => { state.readViews.push(caller); state.duringAvailability?.(); return { available: true as const }; },
        targets: () => [...state.bindings.values()].map(({ binding_id, title }) => ({ binding_id, title, revision: null })),
        bind: (_caller: ActionCallContext, value: ActionSceneBinding) => { state.bindings.set(value.binding_id, value); },
        consume: (_caller: ActionCallContext, input: unknown) => { state.consumed.push(input); return { ok: true }; } }] } : {}) };
  } };
  return { id, short, scene, definition, state, wait, serial, look };
}

/** The kernel's scene client as the plugin service uses it: its directory also answers one scene reference (`HostSceneClient`). */
type HostScenes = Omit<ActionSceneClient, "discoverScenes"> & {
  discoverScenes(context: ActionCallContext, judgment?: ActionReference, reference?: { readonly scene_id: string; readonly version: number; readonly provider_id?: string }): readonly ActionSceneView[] | Promise<readonly ActionSceneView[]>;
};

async function platform(t: TestContext, wrap?: (scenes: HostScenes) => HostScenes) {
  const home = mkdtempSync(join(tmpdir(), "plugin-scenes-")), file = join(home, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID), hosted = wrap ? { ...actions, scenes: wrap(actions.scenes) } : actions;
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const running = createPluginPlatform({ actions: hosted, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: null });
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const main = probe("scenemain"), other = probe("sceneother"), ungranted = probe("sceneungranted", { grants: [] }), sceneless = probe("scenesceneless", { scene: false });
  const all = [main, other, ungranted, sceneless];
  const started = await running.start(all.map(item => (preinstalledEntry(running, item.definition))));
  assert.deepEqual(started.running.toSorted(), all.map(item => item.id).toSorted(), JSON.stringify(started));
  const evaluated: unknown[] = [], registration = { provider: { provider_id: "system-judgments", title: "判断", kind: "system" as const }, definitions: [judgment],
    handlers: [{ ...judgment, handle: (_caller: ActionCallContext, input: unknown) => { evaluated.push(input); return { follow_up: (input as { text: string }).text.includes("hello") }; } }] };
  const removeJudgment = actions.registry.registerProvider(registration);
  return { running, registry: actions.registry, client: actions.client, main, other, ungranted, sceneless, evaluated, registration, removeJudgment };
}

/** The original caller; `revoke` makes its last authority check fail from then on. */
function caller() {
  let refusal: ActionError | undefined;
  const context: ActionCallContext = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], assert_authority_current: () => { if (refusal) throw refusal; } };
  return { context, revoke: () => { refusal = new ActionError("actions.forbidden", "the caller was revoked", { text_key: "common.error.forbidden" }); } };
}

type Env = Awaited<ReturnType<typeof platform>>;
/** Runs `step` inside the concurrent action of `item`, and gives what the scene-client call returned or threw. */
async function inAction(env: Env, item: ReturnType<typeof probe>, input: StepInput, which: "wait" | "serial" | "look" = "wait", who = caller()) {
  item.state.hook = who.revoke; item.state.value = undefined; item.state.error = undefined;
  await env.client.invoke(who.context, item[which], input);
  return { value: item.state.value, error: item.state.error as { code?: string; message?: string } | undefined };
}
const refused = (error: { code?: string; message?: string } | undefined, code: string, why?: RegExp) => error?.code === code && (why === undefined || why.test(error.message ?? ""));
function assertSceneRefusal(error: unknown, code: string, textKey: string) {
  assert.ok(error instanceof ActionError);
  assert.equal(error.code, code);
  assert.equal(error.text_key, textKey);
}
const ids = (list: readonly { scene_id?: string; definition?: { scene_id: string } }[]) => list.map(item => item.scene_id ?? item.definition!.scene_id).toSorted();

test("RAC-830 S-89 the service exists only for a plugin that declares scenes:use and has scenes of its own", async t => {
  const env = await platform(t);
  assert.ok(env.main.state.services!.scenes, "a plugin with scenes:use and a scene has it");
  assert.equal(env.ungranted.state.services!.scenes, undefined, "a scene without scenes:use has no service, though its Manifest declares one");
  assert.equal(env.sceneless.state.services!.scenes, undefined, "scenes:use without a scene of its own has none");
});

test("RAC-831 S-89 a plugin binds, runs and lists its own scene, as the caller of its concurrent action", async t => {
  const env = await platform(t);
  assert.equal((await inAction(env, env.main, { step: "bind" })).error, undefined);
  assert.deepEqual(ids((await inAction(env, env.main, { step: "usages" })).value as never), [env.main.scene.scene_id]);
  assert.deepEqual(ids((await inAction(env, env.main, { step: "discover" })).value as never), [env.main.scene.scene_id]);
  const ran = await inAction(env, env.main, { step: "run" });
  assert.equal(ran.error, undefined, String(ran.error?.message));
  assert.deepEqual(env.main.state.consumed, [{ text: "hello" }], "the kernel ran the judgment and the scene's own consumer");
});

test("RAC-831 S-89 the scenes of another plugin cannot be bound, run or configured, and do not show up in a list", async t => {
  const env = await platform(t);
  await env.client.bind(caller().context, bindingOf(env.other.scene.scene_id, "their-binding"));
  assert.equal(env.other.state.bindings.size, 1, "the other plugin's scene is bound and live");
  for (const step of ["bind", "run", "targets-scene"]) {
    const { error } = await inAction(env, env.main, { step, scene: env.other.scene.scene_id, binding: "their-binding" });
    assert.ok(refused(error, "plugin.scene_not_declared"), `${step}: ${error?.code} ${error?.message}`);
  }
  assert.deepEqual(env.other.state.consumed, [], "nothing of the other plugin's scene ran");
  assert.equal(env.other.state.bindings.get("their-binding")!.title, "绑定", "its binding is untouched");
  await inAction(env, env.main, { step: "bind" });
  assert.deepEqual(ids((await inAction(env, env.main, { step: "usages" })).value as never), [env.main.scene.scene_id], "a list holds only the plugin's own");
  assert.deepEqual(ids((await inAction(env, env.main, { step: "targets" })).value as never).filter(id => id !== env.main.scene.scene_id), []);
  const host = await inAction(env, env.main, { step: "run", scene: "home.dock", binding: "home.dock:x" });
  assert.ok(refused(host.error, "plugin.scene_not_declared"), "a scene of the Host is not the plugin's either");
});

test("RAC-832 S-89 a scene that is not declared at that version, or not declared at all, is refused", async t => {
  const env = await platform(t);
  const version = await inAction(env, env.main, { step: "bind", version: 2 });
  assert.ok(refused(version.error, "plugin.scene_not_declared"), "the Manifest declares version 1");
  const unknown = await inAction(env, env.main, { step: "run", scene: `${env.main.id}.never-declared` });
  assert.ok(refused(unknown.error, "plugin.scene_not_declared"));
  assert.equal(env.main.state.bindings.size, 0);
});

test("RAC-833 S-89 a stopped installation and a handle kept past the action do nothing", async t => {
  const env = await platform(t);
  const kept = env.main.state.services!.scenes!;
  await assert.rejects(kept.usages(), (error: ActionError) => error.code === "actions.forbidden", "outside every action there is no caller to act for");
  await assert.rejects(kept.runScene({ scene_id: env.main.scene.scene_id, version: 1 }, "x", { text: "hello" }), (error: ActionError) => error.code === "actions.forbidden");
  const install = env.running.runtime.list().find(item => item.plugin_id === env.main.id)!;
  await env.running.runtime.stop(install.install_id);
  // A stopped activation's services do nothing for code it left running (BL-411): the call never answers with the kernel's scenes.
  const after = await Promise.race([kept.usages().then(value => ({ value }), (error: unknown) => ({ error })), new Promise<"pending">(resolve => setTimeout(() => resolve("pending"), 200))]);
  assert.ok(after === "pending" || (after as { error?: ActionError }).error?.code === "actions.forbidden", JSON.stringify(after));
});

test("RAC-833 S-89 a caller revoked while the action runs gets nothing from the next call", async t => {
  const env = await platform(t);
  const { error } = await inAction(env, env.main, { step: "revoked" });
  assert.ok(refused(error, "actions.forbidden", /the caller was revoked/), `${error?.code} ${error?.message}`);
});

test("RAC-834 S-89 a service reached through one installation is refused inside another installation's action, and a project that is not the call's", async t => {
  const env = await platform(t);
  // The other plugin's action reaches the main plugin's service.
  env.other.state.services = { ...env.other.state.services, scenes: env.main.state.services!.scenes } as PluginHostServices;
  const borrowed = await inAction(env, env.other, { step: "borrow" });
  assertSceneRefusal(borrowed.error, "actions.forbidden", "common.error.forbidden");
  assert.equal(borrowed.value, undefined);
  assert.equal((await inAction(env, env.main, { step: "borrow" })).error, undefined, "the same service still works in its own installation");
  const elsewhere = await inAction(env, env.main, { step: "bind", project: "another-project" });
  assert.ok(refused(elsewhere.error, "actions.scope_mismatch"), `${elsewhere.error?.code} ${elsewhere.error?.message}`);
  assert.equal(env.main.state.bindings.size, 0);
});

test("RAC-835 S-89 the kernel's checks are the ones that apply: an unknown judgment function and a missing binding are refused as they are for any caller", async t => {
  const env = await platform(t);
  const unknown = await inAction(env, env.main, { step: "bind-unknown" });
  assert.ok(refused(unknown.error, "actions.scene_incompatible"), `${unknown.error?.code} ${unknown.error?.message}`);
  assert.equal(env.main.state.bindings.size, 0);
  assert.equal((await inAction(env, env.main, { step: "bind" })).error, undefined);
  const missing = await inAction(env, env.main, { step: "run", binding: "no-such-binding" });
  assert.ok(refused(missing.error, "actions.binding_missing"), `${missing.error?.code} ${missing.error?.message}`);
  const kernel = await env.client.runScene(caller().context, env.main.scene, "own-binding", { text: "hello" });
  assert.deepEqual(kernel, { ok: true }, "the same scene run directly gives the same result");
});

test("RAC-836 S-89 runScene waits for a judgment, so only a concurrent action may call it; a query action changes nothing", async t => {
  const env = await platform(t);
  assert.equal((await inAction(env, env.main, { step: "bind" })).error, undefined);
  const serial = await inAction(env, env.main, { step: "run" }, "serial");
  assertSceneRefusal(serial.error, "actions.forbidden", "common.error.forbidden");
  const query = await inAction(env, env.main, { step: "bind", binding: "from-query" }, "look");
  assertSceneRefusal(query.error, "actions.forbidden", "common.error.forbidden");
  const queryRun = await inAction(env, env.main, { step: "run" }, "look");
  assertSceneRefusal(queryRun.error, "actions.forbidden", "common.error.forbidden");
  assert.deepEqual(env.evaluated, [], "neither the serial action nor the query reached the judgment");
  assert.deepEqual(env.main.state.consumed, [], "no judgment ran");
  assert.equal(env.main.state.bindings.has("from-query"), false);
  assert.deepEqual(ids((await inAction(env, env.main, { step: "usages" }, "look")).value as never), [env.main.scene.scene_id], "a query action may read");
  assert.equal((await inAction(env, env.main, { step: "run" }, "wait")).error, undefined, "the concurrent command can run that same scene");
  assert.deepEqual(env.main.state.consumed, [{ text: "hello" }]);
});

test("RAC-838 S-89 same-named scenes of different plugins coexist and each plugin reaches only its own", async t => {
  const env = await platform(t);
  const twin = probe("scenetwin", { sceneId: env.main.scene.scene_id });
  const started = await env.running.start([preinstalledEntry(env.running, twin.definition)]);
  assert.ok(started.running.includes(twin.id), JSON.stringify(started));
  assert.equal((await inAction(env, env.main, { step: "bind", binding: "main-binding" })).error, undefined);
  assert.equal((await inAction(env, twin, { step: "bind", binding: "twin-binding" })).error, undefined);
  assert.deepEqual([...env.main.state.bindings.keys()], ["main-binding"], "a plugin's bind reaches its own scene of the shared id");
  assert.deepEqual([...twin.state.bindings.keys()], ["twin-binding"]);
  assert.equal((await inAction(env, env.main, { step: "run", binding: "main-binding" })).error, undefined);
  assert.equal(env.main.state.consumed.length, 1, "runScene consumed in the plugin that ran it");
  assert.deepEqual(twin.state.consumed, [], "never in the other plugin of the same scene id");
  const crossed = await inAction(env, twin, { step: "run", binding: "main-binding" });
  assert.ok(crossed.error, "a plugin cannot run another plugin's binding by naming the shared id");
  assert.equal(env.main.state.consumed.length, 1);
  // A plugin that names the other provider itself still reaches only its own copy: the service puts its own provider over
  // `scene_provider_id`, `options.provider_id`, a run's `provider_id` and a targets selection.
  assert.equal((await inAction(env, twin, { step: "bind", binding: "forged-binding", provider: env.main.id })).error, undefined);
  assert.deepEqual([...env.main.state.bindings.keys()], ["main-binding"], "a bind naming the other provider never lands in its scene");
  assert.deepEqual([...twin.state.bindings.keys()], ["twin-binding", "forged-binding"], "it lands in the plugin's own");
  const configured = await inAction(env, twin, { step: "configure", binding: "twin-binding", provider: env.main.id });
  assertSceneRefusal(configured.error, "actions.provider_changed", "workbench.kernel.error.provider-changed");
  assert.equal(twin.state.bindings.get("twin-binding")?.enabled, true, "a configure naming the other provider in its options is refused and writes nothing");
  const forgedRun = await inAction(env, twin, { step: "run", binding: "main-binding", provider: env.main.id });
  assert.ok(forgedRun.error, "a run naming the other provider cannot reach that provider's binding");
  assert.equal(env.main.state.consumed.length, 1, "nothing ran in the other plugin");
  assert.equal((await inAction(env, twin, { step: "run", binding: "twin-binding", provider: env.main.id })).error, undefined);
  assert.equal(twin.state.consumed.length, 1, "the plugin's own binding runs in its own scene");
  const before = structuredClone({ main: [...env.main.state.bindings.values()], twin: [...twin.state.bindings.values()] });
  for (const step of ["usages", "targets"] as const) {
    assert.deepEqual(((await inAction(env, env.main, { step }, "look")).value as readonly { binding_id: string }[]).map(row => row.binding_id), ["main-binding"], `${step} of main`);
    assert.deepEqual(((await inAction(env, twin, { step }, "look")).value as readonly { binding_id: string }[]).map(row => row.binding_id), ["twin-binding", "forged-binding"], `${step} of twin`);
  }
  const own = await inAction(env, twin, { step: "targets-scene" }, "look");
  assert.deepEqual((own.value as readonly { binding_id: string }[]).map(row => row.binding_id), ["twin-binding", "forged-binding"], "an explicit targets choice of its own scene");
  const chosen = await inAction(env, twin, { step: "targets-scene", provider: env.main.id }, "look");
  assert.equal(chosen.error, undefined, chosen.error?.message);
  assert.deepEqual(chosen.value, [], "an explicit targets choice of the other provider's scene lists none of its places");
  assert.deepEqual({ main: [...env.main.state.bindings.values()], twin: [...twin.state.bindings.values()] }, before, "listing never edits either provider's bindings");
  const unnamed = await env.client.bind(caller().context, bindingOf(env.main.scene.scene_id, "unnamed")).then(() => undefined, (error: ActionError) => error);
  assert.equal(unnamed?.code, "actions.provider_ambiguous", "a reference naming no provider picks neither");
  const candidates = (unnamed?.details as { candidates?: readonly { plugin_id?: string }[] } | undefined)?.candidates ?? [];
  assert.deepEqual(candidates.map(item => item.plugin_id).toSorted(), [env.main.id, twin.id].toSorted(), "and lists both providers to choose from");
});

test("RAC-838 S-89 a plugin cannot register a platform scene's id and version", async t => {
  const env = await platform(t);
  const system: ActionSceneDefinition = { ...env.main.scene, scene_id: "system.taken", title: "系统场景" };
  env.registry.registerProvider({ provider: { provider_id: "system-scenes", title: "系统", kind: "system" }, definitions: [], handlers: [], scenes: [system],
    scene_handlers: [{ scene_id: system.scene_id, version: 1, bindings: () => [], bind: () => {}, consume: () => ({}) }] });
  const squat = probe("scenesquat", { sceneId: system.scene_id });
  const registrations = t.mock.method(env.registry, "registerProvider");
  const squatted = await env.running.start([preinstalledEntry(env.running, squat.definition)]);
  assert.equal(squatted.running.includes(squat.id), false, JSON.stringify(squatted));
  const refusal = registrations.mock.calls.find(call => call.error instanceof ActionError)?.error;
  assert.ok(refusal instanceof ActionError);
  assert.equal(refusal.code, "actions.scene_duplicate");
  assert.equal(refusal.text_key, "common.error.conflict");
  assert.ok(refusal.message.includes(`${system.scene_id}@${system.version}`));
  // The platform folds the kernel's refusal into its own registration failure; its record carries the code and words, never the developer message.
  assert.deepEqual(squatted.failed.filter(item => item.plugin_id === squat.id).map(item => [item.status, item.code, item.text_key]),
    [["failed", "plugin.contribution_unredeemed", "common.error.invalid"]], "the platform reports the failed registration of the reserved scene");
  assert.notEqual(env.running.runtime.list().find(item => item.plugin_id === squat.id)?.state, "running", "the squatter is not running: its actions were never registered and its activation is stopped");
  assert.equal((await inAction(env, env.main, { step: "bind", binding: "after-squat" })).error, undefined, "the plugins' own scenes still work");
});

test("RAC-839 S-89 an id that the Manifest declares but only another provider registers is refused by bind and runScene, and never listed as the plugin's", async t => {
  const calls: string[] = [];
  const lookups: (string | undefined)[] = [];
  const foreign = (view: ActionSceneView): ActionSceneView => ({ ...view, provider: { ...view.provider, provider_id: "f83028d2-11f9-4b19-946c-248c46f5ab60", plugin_id: "f83028d2-11f9-4b19-946c-248c46f5ab60" } });
  // The provider-view seam: the kernel reports the declared id as another provider's, the state a Manifest naming a scene it does not register finds.
  const env = await platform(t, scenes => ({
    discoverScenesFor: async (caller, refs, selection) => (await scenes.discoverScenesFor(caller, refs, selection))
      .map(rows => rows.flatMap(view => [foreign(view), { ...view, definition: { ...view.definition, version: view.definition.version + 1 } }])),
    discoverScenes: async (caller, judgment, reference) => {
      if (reference) lookups.push(reference.provider_id);
      return (await scenes.discoverScenes(caller, judgment, reference && { scene_id: reference.scene_id, version: reference.version })).map(foreign);
    },
    usages: (caller, judgment) => scenes.usages(caller, judgment),
    targets: (caller, judgment, scene) => scenes.targets(caller, judgment, scene),
    bind: (caller, binding, options) => { calls.push("bind"); return scenes.bind(caller, binding, options); },
    runScene: (caller, scene, bindingId, event) => { calls.push("run"); return scenes.runScene(caller, scene, bindingId, event); },
  }));
  for (const step of ["bind", "run"]) {
    lookups.length = 0;
    const { error } = await inAction(env, env.main, { step });
    assertSceneRefusal(error, "plugin.scene_not_declared", "common.error.forbidden");
    assert.deepEqual(lookups, [env.main.id, undefined], `${step} checks this installation, then finds the scene at another provider`);
  }
  assert.deepEqual(calls, [], "the kernel was not asked to bind or run it");
  assert.deepEqual((await inAction(env, env.main, { step: "discover" })).value, [], "and a list shows none of them as the plugin's");
  const batch = await inAction(env, env.main, { step: "discover-batch" }, "look");
  assert.equal(batch.error, undefined, batch.error?.message);
  assert.deepEqual(batch.value, [[]], "a batch filters even a trusted port's wrong provider and undeclared version");
});

test("RAC-833 S-89 a caller revoked while the kernel reads a list receives no result", async t => {
  let revoke = () => {};
  const env = await platform(t, scenes => ({
    discoverScenesFor: (caller, refs, selection) => scenes.discoverScenesFor(caller, refs, selection),
    discoverScenes: (caller, judgment, reference) => scenes.discoverScenes(caller, judgment, reference),
    usages: async (caller, judgment) => { const value = await scenes.usages(caller, judgment); revoke(); return value; },
    targets: async (caller, judgment, scene) => { const value = await scenes.targets(caller, judgment, scene); revoke(); return value; },
    bind: (caller, binding, options) => scenes.bind(caller, binding, options),
    runScene: (caller, scene, bindingId, event) => scenes.runScene(caller, scene, bindingId, event),
  }));
  await env.client.bind(caller().context, bindingOf(env.main.scene.scene_id, "read-binding"));
  const before = structuredClone([...env.main.state.bindings.values()]);
  for (const step of ["usages", "targets"] as const) {
    const who = caller(); revoke = who.revoke;
    // The kernel also checks a query's caller before handing back its result, so the probe's own call is refused too.
    await assert.rejects(inAction(env, env.main, { step }, "look", who), (error: { code?: string; message?: string }) => refused(error, "actions.forbidden", /the caller was revoked/));
    const result = { value: env.main.state.value, error: env.main.state.error as { code?: string; message?: string } | undefined };
    assert.ok(refused(result.error, "actions.forbidden", /the caller was revoked/), `${step}: ${result.error?.code} ${result.error?.message}`);
    assert.equal(result.value, undefined, "the caller is checked again before the list can be returned");
  }
  assert.deepEqual([...env.main.state.bindings.values()], before);
});

test("BRC-05 S-89 exact scene batches preserve order and refuse wrong providers, versions, intent, schemas and workflow-only or unauthorized targets", async t => {
  const env = await platform(t), who = caller();
  const scoped = (name: string, over: Partial<ActionDefinition["action"]>): ActionDefinition => ({
    ...judgment, capability_id: `judgments.scene-client.${name}`, action: { ...judgment.action, ...over },
  });
  const definitions = [
    scoped("workflow-only", { audiences: ["workflow"] }),
    scoped("restricted", { permissions: ["fixture:judgment"] }),
    scoped("intent", { result_scene: { scene_id: env.main.scene.scene_id, version: env.main.scene.version + 1, provider_id: env.main.id } }),
    scoped("schema", { input_schema: { type: "object", required: ["missing"], properties: { missing: { type: "string" } } } }),
  ];
  t.after(env.registry.registerProvider({
    ...env.registration, definitions,
    handlers: definitions.map(definition => ({ ...definition, handle: () => assert.fail("discovery must not run a candidate") })),
  }));
  const restricted: ActionSceneDefinition = { ...env.main.scene, scene_id: "fixture.restricted-scene", permissions: ["fixture:scene"] };
  t.after(env.registry.registerProvider({
    provider: { provider_id: "fixture-scenes", title: "Restricted scene", kind: "system" }, definitions: [], handlers: [], scenes: [restricted],
    scene_handlers: [{ scene_id: restricted.scene_id, version: restricted.version, bindings: () => [],
      bind: () => assert.fail("discovery must not bind a scene"), consume: () => assert.fail("discovery must not run a scene") }],
  }));
  const refs = [judgmentRef, { ...judgmentRef, provider_id: "different-provider" },
    ...definitions.map(definition => ({ ...judgmentRef, capability_id: definition.capability_id })), judgmentRef];
  assert.ok(env.registry.discover({ ...who.context, audience: "workflow" }).some(row => row.capability_id === refs[2]!.capability_id));
  assert.ok(env.registry.discover({ ...who.context, permissions: ["fixture:judgment"] }).some(row => row.capability_id === refs[3]!.capability_id));
  env.main.state.refs = refs;
  const batch = await inAction(env, env.main, { step: "discover-batch" }, "look", who);
  assert.equal(batch.error, undefined, batch.error?.message);
  const raw = env.registry.discoverScenesFor(who.context, refs);
  assert.deepEqual(raw, refs.map(ref => env.registry.discoverScenes(who.context, ref)));
  // An installation without scenes:use can still register a publicly visible scene. The private fixture really requires a caller grant.
  assert.deepEqual(raw[0]!.map(row => row.definition.scene_id), [env.main.scene.scene_id, env.other.scene.scene_id, env.ungranted.scene.scene_id].toSorted(), "listed by scene id");
  assert.ok(env.registry.discoverScenesFor({ ...who.context, permissions: ["fixture:scene"] }, [judgmentRef])[0]!
    .some(row => row.definition.scene_id === restricted.scene_id), "the private scene is registered and its absence is a permission refusal");
  const own = batch.value as readonly (readonly ActionSceneView[])[];
  assert.deepEqual(own, raw.map(rows => rows.filter(row => row.provider.plugin_id === env.main.id)));
  assert.deepEqual(own.map(rows => rows[0]?.mismatch?.code), [
    undefined, "judgment_provider_changed", "judgment_missing",
    "judgment_missing", "other_scene", "input_schema", undefined,
  ]);
  assert.deepEqual(own.map(rows => rows[0]?.compatible), [true, false, false, false, false, false, true]);
  for (const ref of [{ ...judgmentRef, provider_id: undefined }, { ...judgmentRef, provider_id: " " }, { ...judgmentRef, capability_id: "" }]) {
    env.main.state.refs = [judgmentRef, ref as ExactActionReference];
    const invalid = await inAction(env, env.main, { step: "discover-batch" }, "look", who);
    assert.ok(refused(invalid.error, "actions.reference_invalid"), invalid.error?.message);
    assert.equal(invalid.value, undefined);
  }
  assert.deepEqual(env.evaluated, []);
});

test("BRC-05 S-89 an empty scene batch cannot bypass the installation or active action guard", async t => {
  const env = await platform(t), kept = env.main.state.services!.scenes!;
  await assert.rejects(kept.discoverScenesFor([]), { code: "actions.forbidden" });
  env.main.state.refs = [];
  const empty = await inAction(env, env.main, { step: "discover-batch" }, "look");
  assert.equal(empty.error, undefined, empty.error?.message);
  assert.deepEqual(empty.value, []);
  env.other.state.services = { ...env.other.state.services, scenes: kept } as PluginHostServices;
  env.other.state.refs = [];
  const borrowed = await inAction(env, env.other, { step: "discover-batch" }, "look");
  assertSceneRefusal(borrowed.error, "actions.forbidden", "common.error.forbidden");
  assert.equal(borrowed.value, undefined);
});

for (const change of ["revoke", "cancel"] as const) {
  test(`BRC-05 S-89 ${change} after real batch discovery refuses the completed view before it reaches the plugin`, async t => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), completed = Promise.withResolvers<void>();
    const abort = new AbortController();
    const env = await platform(t, scenes => ({
      discoverScenes: (caller, judgment, reference) => scenes.discoverScenes(caller, judgment, reference),
      discoverScenesFor: async (caller, refs, selection) => {
        const rows = await scenes.discoverScenesFor(caller, refs, selection);
        assert.equal(caller.audience, "user");
        assert.equal(rows[0]?.[0]?.compatible, true, "the real kernel produced a result before the revocation");
        entered.resolve(); await release.promise; return rows;
      },
      usages: (caller, judgment) => scenes.usages(caller, judgment),
      targets: (caller, judgment, scene) => scenes.targets(caller, judgment, scene),
      bind: (caller, binding, options) => scenes.bind(caller, binding, options),
      runScene: (caller, scene, id, event) => scenes.runScene(caller, scene, id, event),
    }));
    const who = caller(), cancel = new ActionError("actions.forbidden", "the caller cancelled", { text_key: "common.error.forbidden" });
    env.main.state.afterAttempt = completed.resolve;
    const pending = inAction(env, env.main, { step: "discover-batch" }, "look", { ...who, context: { ...who.context, signal: abort.signal } });
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("missed real batch discovery"))]);
      if (change === "revoke") who.revoke();
      else abort.abort(cancel);
    } finally { release.resolve(); }
    // The outer query checks the same caller again at delivery, even though the plugin caught the inner refusal.
    await assert.rejects(pending, (error: ActionError) => change === "cancel" ? error === cancel
      : refused(error, "actions.forbidden", /the caller was revoked/));
    await completed.promise;
    assert.ok(refused(env.main.state.error as ActionError, "actions.forbidden", change === "revoke" ? /the caller was revoked/ : /the caller cancelled/));
    assert.equal(env.main.state.value, undefined);
    assert.deepEqual(env.evaluated, []);
  });
}

/** The trusted Host's accepted refs and exact owner, separate from this entry's execution refs. */
async function stageCaller(env: Env) {
  const who = caller(), catalog = await env.client.discover(who.context);
  const entry = catalog.find(view => view.capability_id === env.main.look.capability_id)!;
  const install = env.running.runtime.list().find(row => row.plugin_id === env.main.id)!;
  const reference = { capability_id: entry.capability_id, provider_id: entry.provider.provider_id };
  const metadata: StageSceneMetadataAuthority = { actor_id: who.context.actor_id, audience: who.context.audience, project_id: DEMO_PROJECT_ID, entry: reference,
    owner: { plugin_id: env.main.id, install_id: install.install_id, installation_generation: install.installation_generation, scope: "project" },
    scenes: [{ scene_id: env.main.scene.scene_id, version: 1 }],
    actions: catalog.map(view => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id })) };
  const context: ActionCallContext = { ...who.context, allowed_effects: ["read"], allowed_actions: [reference], stage_scene_metadata: metadata };
  env.main.state.bindings.set("metadata-binding", { ...bindingOf(env.main.scene.scene_id, "metadata-binding"), revision: "original",
    function: { capability_id: judgment.capability_id, provider_id: "system-judgments" } });
  return { ...who, context };
}

test("T405-FULL17-B/D S-89 exact owner metadata reveals its saved judgment without widening execution or any callback", async t => {
  const env = await platform(t), who = await stageCaller(env);
  const ordinary = await inAction(env, env.main, { step: "usages" }, "look", { ...who, context: { ...who.context, stage_scene_metadata: undefined } });
  const before = ordinary.value as ActionSceneUsage[];
  assert.equal(before[0]!.availability.available, false); assert.equal(Object.hasOwn(before[0]!, "function_title"), false);
  const attempts: Promise<unknown>[] = [];
  env.main.state.duringAvailability = () => attempts.push(env.main.state.services!.actions!.invokeQuery({ capability_id: "metadata.undeclared" }, {})
    .then(() => assert.fail("an undeclared callback query ran"), error => assert.equal(error.code, "actions.forbidden")));
  const result = await inAction(env, env.main, { step: "usages" }, "look", who);
  assert.equal(result.error, undefined, result.error?.message);
  const usage = (result.value as ActionSceneUsage[])[0]!;
  assert.equal(usage.function_title, judgment.action.title); assert.equal(usage.availability.available, true);
  assert.deepEqual(usage.function, { capability_id: judgment.capability_id, provider_id: "system-judgments" });
  env.main.state.duringAvailability = undefined; await Promise.all(attempts); assert.ok(attempts.length > 0);
  for (const view of env.main.state.readViews) {
    assert.equal(Object.hasOwn(view, "stage_scene_metadata"), false, "handler, action availability and scene callbacks never see accepted refs");
  }
  await assert.rejects(env.client.invoke(who.context, judgment, { text: "hello" }), { code: "actions.forbidden" });
  assert.deepEqual(env.evaluated, []);
  assert.deepEqual((await inAction(env, env.main, { step: "usages" }, "look", { ...who, context: { ...who.context, stage_scene_metadata: undefined } })).value, before,
    "ordinary usages retain their exact output shape and authority");
});

test("T405-FULL17-B S-89 metadata requires the exact entry, actor, owner, generation, scope, scene and pinned target", async t => {
  const env = await platform(t), who = await stageCaller(env), original = who.context.stage_scene_metadata!;
  const variants: StageSceneMetadataAuthority[] = [
    { ...original, entry: { ...original.entry, capability_id: env.main.serial.capability_id } },
    { ...original, actor_id: "someone-else" }, { ...original, audience: "mcp" }, { ...original, project_id: "another-project" },
    { ...original, owner: { ...original.owner, plugin_id: env.other.id } }, { ...original, owner: { ...original.owner, install_id: "another-install" } },
    { ...original, owner: { ...original.owner, installation_generation: "another-generation" } }, { ...original, owner: { ...original.owner, scope: "home" } },
    { ...original, scenes: [{ scene_id: env.main.scene.scene_id, version: 2 }] },
    { ...original, actions: original.actions.map(ref => ref.capability_id === judgment.capability_id ? { ...ref, provider_id: "another-provider" } : ref) },
  ];
  for (const metadata of variants) {
    const result = await inAction(env, env.main, { step: "usages" }, "look", { ...who, context: { ...who.context, stage_scene_metadata: metadata } });
    assert.equal(result.error, undefined, result.error?.message);
    const rows = result.value as ActionSceneUsage[];
    assert.equal(rows[0]!.availability.available, false, JSON.stringify(metadata));
    assert.equal(Object.hasOwn(rows[0]!, "function_title"), false);
  }
  const binding = env.main.state.bindings.get("metadata-binding")!;
  env.main.state.bindings.set(binding.binding_id, { ...binding, function: { capability_id: judgment.capability_id } });
  const unpinned = await inAction(env, env.main, { step: "usages" }, "look", who);
  assert.equal(Object.hasOwn((unpinned.value as ActionSceneUsage[])[0]!, "function_title"), false);
  assert.deepEqual(env.evaluated, []);
});

for (const mutation of ["target-grant", "target-replace", "source-stop", "binding-revision", "binding-function", "binding-enabled", "cancel"] as const) {
  test(`T405-FULL17-C S-89 ${mutation} during the real bindings reread refuses the old metadata snapshot`, async t => {
    const env = await platform(t), who = await stageCaller(env), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const abort = new AbortController(), callerCheck = who.context.assert_authority_current!; let targetGranted = true, reads = 0;
    who.context = { ...who.context, signal: abort.signal, assert_authority_current: (ref, permissions) => {
      callerCheck(ref, permissions);
      if (ref?.capability_id === judgment.capability_id && !targetGranted) throw new ActionError("actions.forbidden", "target grant revoked", { text_key: "common.error.forbidden" });
    } };
    env.main.state.beforeBindings = async () => { if (++reads === 2) { entered.resolve(); await release.promise; } };
    const pending = inAction(env, env.main, { step: "usages" }, "look", who).catch((error: { code?: string; message?: string }) => ({ value: undefined, error }));
    await Promise.race([entered.promise, pending.then(() => assert.fail("missed actual bindings reread"))]);
    try {
      const binding = env.main.state.bindings.get("metadata-binding")!;
      if (mutation === "target-grant") targetGranted = false;
      if (mutation === "target-replace") { env.removeJudgment(); env.registry.registerProvider(env.registration); }
      if (mutation === "source-stop") await env.running.runtime.stop(who.context.stage_scene_metadata!.owner.install_id);
      if (mutation === "binding-revision") env.main.state.bindings.set(binding.binding_id, { ...binding, revision: "changed" });
      if (mutation === "binding-function") env.main.state.bindings.set(binding.binding_id, { ...binding, function: { ...binding.function, provider_id: "replacement" } });
      if (mutation === "binding-enabled") env.main.state.bindings.set(binding.binding_id, { ...binding, enabled: false });
      if (mutation === "cancel") abort.abort();
    } finally { release.resolve(); }
    const result = await pending;
    assert.ok(result.error, `${mutation} returned metadata`); assert.equal(result.value, undefined); assert.deepEqual(env.evaluated, []);
    if (mutation === "binding-enabled") {
      const next = await inAction(env, env.main, { step: "usages" }, "look", who);
      assert.equal((next.value as ActionSceneUsage[])[0]!.availability.available, false, "a subsequent read sees the disabled binding");
    }
  });
}

test("T405-FULL17-C S-89 a target grant revoked during validate_authority is checked after that await", async t => {
  const env = await platform(t), who = await stageCaller(env), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let granted = true;
  who.context = { ...who.context, validate_authority: async ref => {
    if (ref.capability_id === judgment.capability_id) { entered.resolve(); await release.promise; }
  }, assert_authority_current: ref => { if (ref?.capability_id === judgment.capability_id && !granted) throw new ActionError("actions.forbidden", "current target grant revoked", { text_key: "common.error.forbidden" }); } };
  const pending = inAction(env, env.main, { step: "usages" }, "look", who);
  await Promise.race([entered.promise, pending.then(() => assert.fail("missed target authority await"))]);
  granted = false; release.resolve();
  const result = await pending;
  assert.ok(refused(result.error, "actions.forbidden", /current target grant revoked/)); assert.equal(result.value, undefined); assert.deepEqual(env.evaluated, []);
});

test("T405-FULL17-B/D metadata refs do not execute commands, metered or undeclared queries and a different dispatch drops the envelope", async t => {
  const env = await platform(t), who = await stageCaller(env), seen: ActionCallContext[] = [];
  const query: ActionDefinition = { capability_id: "metadata.secret.read", operation: "query", action: { title: "Secret query", description: "Metadata is not execution authority",
    kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "boolean" } } };
  const paid: ActionDefinition = { ...query, capability_id: "metadata.paid.read", action: { ...query.action, execution: { cost: "metered" } } };
  env.registry.registerProvider({ provider: { provider_id: "metadata-targets", kind: "system", title: "Metadata targets" }, definitions: [query, paid],
    handlers: [query, paid].map(definition => ({ ...definition, handle: (caller: ActionCallContext) => { seen.push(caller); return true; } })) });
  const refs = [query, paid].map(definition => ({ capability_id: definition.capability_id, provider_id: "metadata-targets" }));
  const context: ActionCallContext = { ...who.context, allowed_effects: undefined,
    stage_scene_metadata: { ...who.context.stage_scene_metadata!, actions: [...who.context.stage_scene_metadata!.actions, ...refs] } };
  for (const definition of [judgment, query, paid]) await assert.rejects(env.client.invoke(context, definition, definition === judgment ? { text: "hello" } : {}), { code: "actions.forbidden" });
  assert.deepEqual(seen, []); assert.deepEqual(env.evaluated, []);
  assert.equal(await env.client.invoke({ ...context, allowed_actions: [...context.allowed_actions!, refs[0]!] }, query, {}), true);
  assert.equal(Object.hasOwn(seen[0]!, "stage_scene_metadata"), false, "a legitimately authorized different entry still cannot inherit stage metadata");
});

test("T405-FULL17-B metadata dependencies use accepted refs while their callbacks keep the original execution refs", async t => {
  const env = await platform(t), dependency: ActionDefinition = { capability_id: "metadata.required.read", operation: "query", action: {
    title: "Required query", description: "Metadata dependency", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
  const views: ActionCallContext[] = [];
  env.registry.registerProvider({ provider: { provider_id: "metadata-dependency", title: "Dependency", kind: "system" }, definitions: [dependency],
    handlers: [{ ...dependency, handle: () => assert.fail("metadata must never execute a dependency"), availability: caller => { views.push(caller); return { available: true }; } }] });
  env.removeJudgment();
  const definition = { ...judgment, action: { ...judgment.action, required_actions: [{ capability_id: dependency.capability_id, provider_id: "metadata-dependency" }] } };
  env.registry.registerProvider({ ...env.registration, definitions: [definition], handlers: [{ ...definition, handle: () => assert.fail("metadata must never execute a judgment") }] });
  const who = await stageCaller(env); views.length = 0;
  const first = await inAction(env, env.main, { step: "usages" }, "look", who);
  assert.equal((first.value as ActionSceneUsage[])[0]!.availability.available, true);
  assert.ok(views.length > 0);
  for (const view of views) assert.deepEqual(view.allowed_actions, who.context.allowed_actions, "the metadata eligibility purpose is not propagated in a wider callback caller");
  const metadata = who.context.stage_scene_metadata!;
  const restricted = await inAction(env, env.main, { step: "usages" }, "look", { ...who, context: { ...who.context,
    stage_scene_metadata: { ...metadata, actions: metadata.actions.filter(ref => ref.capability_id !== dependency.capability_id) } } });
  assert.equal((restricted.value as ActionSceneUsage[])[0]!.availability.available, false, "a required action's declaration cannot grant its own metadata access");
});

test("113 4C-P allowed_effects enforces EffectClass directly without hiding directory metadata and never widens on narrowing", async t => {
  const { narrowAllowedEffects, READ_ONLY_EFFECTS } = await import("@molis-ai/molis-work-contracts/platform/actions");
  assert.deepEqual(narrowAllowedEffects(undefined, READ_ONLY_EFFECTS), ["read"]);
  assert.deepEqual(narrowAllowedEffects([], READ_ONLY_EFFECTS), [], "narrowing an empty allowlist never widens it (C-11)");
  assert.deepEqual(narrowAllowedEffects(["read", "local_write"], READ_ONLY_EFFECTS), ["read"]);

  const env = await platform(t), who = await stageCaller(env);
  const effects = ["read", "local_write", "exec", "external_send", "destructive"] as const;
  const defs: ActionDefinition[] = [
    ...effects.map(effect => ({
      capability_id: `effect.probe.${effect}`, operation: effect === "read" ? "query" as const : "command" as const,
      action: { title: `Probe ${effect}`, description: `Probe ${effect}`, kind: effect === "read" ? "query" as const : "operation" as const,
        effect, scope: "project" as const, audiences: ["user" as const], permissions: [], subject_kinds: [], input_schema: { type: "object" as const } },
    })),
    { capability_id: "effect.probe.metered", operation: "query",
      action: { title: "Metered read", description: "Metered read", kind: "query", effect: "read", execution: { cost: "metered" },
        scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } },
  ];
  const ran: string[] = [];
  env.registry.registerProvider({ provider: { provider_id: "effect-probes", title: "Effect probes", kind: "system", project_id: DEMO_PROJECT_ID },
    definitions: defs, handlers: defs.map(definition => ({ ...definition, handle: () => { ran.push(definition.capability_id); return definition.capability_id; } })) });
  const caller: ActionCallContext = { ...who.context, allowed_actions: undefined, stage_scene_metadata: undefined, allowed_effects: ["read"] };
  const visible = (await env.client.discover(caller)).map(view => view.capability_id);
  for (const def of defs) assert.ok(visible.includes(def.capability_id), `${def.capability_id}: allowed_effects keeps directory metadata visible`);
  assert.equal(await env.client.invoke(caller, defs[0]!, {}), "effect.probe.read");
  for (const refusedDef of defs.slice(1)) {
    await assert.rejects(env.client.invoke(caller, refusedDef, {}), { code: "actions.forbidden" }, `${refusedDef.capability_id} must be refused under allowed_effects: ["read"]`);
  }
  assert.deepEqual(ran, ["effect.probe.read"]);
});
