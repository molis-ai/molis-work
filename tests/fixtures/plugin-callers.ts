import { agentPrompt, bodiesOf, declarationsOf } from "./agent-prompts.js";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { holdServicesAsGranted } from "./home-runtime.js";
import { ISOLATED_OWNERS } from "./isolated-host.js";
import { declaredReviews } from "./review-plugins.js";
import assert from "node:assert/strict";
import { PluginHostExecutor, homeAgentDefinitions, homelessInstallDatabase, pluginAgentRegistration, servicePermission, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionReference, type ActionRegistryPort, type SyncActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectClient, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { testPluginUuid } from "./plugin-uuids.js";
import { runsOutsideSupervisors, type BesideSet } from "./outside-supervisors.js";

/*
 * A plugin's call reaches the action gateway only with a caller the Host issued its session. A test that calls an action the way a
 * plugin does starts a plugin fixture, has it call a probe through its SDK, and presents the caller the probe saw. Nothing here makes
 * a caller: only the Host issues one.
 */

export type CallerScope = "home" | "project";
export const CALLERS_READ = "callers:read", CALLERS_WRITE = "callers:write";

export function probeActions(scope: CallerScope) {
  const peek: ActionDefinition<Record<string, never>, string | null> = { capability_id: `callers.${scope}.peek`, operation: "query",
    action: { title: "读取探针", description: "读取探针记下的内容", kind: "query", effect: "read", scope, audiences: ["plugin"], permissions: [CALLERS_READ], subject_kinds: [],
      input_schema: { type: "object" } } };
  const note: ActionDefinition<{ text: string }, string> = { capability_id: `callers.${scope}.note`, operation: "command",
    action: { title: "记下内容", description: "记下一段内容", kind: "operation", effect: "local_write", scope, scheduling: "concurrent", audiences: ["plugin"], permissions: [CALLERS_WRITE], subject_kinds: [],
      input_schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } };
  return { peek, note };
}

/** A Host provider offered to plugins only. It records who called; its write checks the caller again right before it lands. */
export function registerProbe(registry: ActionRegistryPort, scope: CallerScope) {
  const { peek, note } = probeActions(scope);
  const state = { stored: null as string | null, callers: [] as HostPluginCaller[], refusals: [] as unknown[],
    hold: undefined as { reached(): void; release: Promise<void> } | undefined };
  registry.registerProvider({ provider: { provider_id: "platform", title: "Molis Work", kind: "system" }, definitions: [peek, note], handlers: [
    { ...peek, handle(context) { state.callers.push(context.host_plugin!); return state.stored; } },
    { ...note, async handle(context, input) {
      state.callers.push(context.host_plugin!);
      await context.beforeEffect();
      if (state.hold) { state.hold.reached(); await state.hold.release; }
      try { await context.beforeEffect(); } catch (error) { state.refusals.push(error); throw error; }
      state.stored = (input as { text: string }).text;
      return "stored";
    } },
  ] });
  return { peek, note, state };
}

export type CallerProbe = ReturnType<typeof registerProbe>;

/**
 * A plugin fixture that calls the probe. `permissions` maps each permission its Manifest declares to whether the fixture's
 * installation starts holding it (`held`): a product install holds every declared permission, and a fixture that leaves one out checks what
 * a plugin without it is refused. It always declares and holds its private storage and reading the probe.
 */
export function callerPlugin(name: string, permissions: Readonly<Record<string, boolean>> = {},
  agent?: { prompts?: readonly PromptDefinition[]; block: NonNullable<PluginDefinition["manifest"]["agent"]> }) {
  const contexts: PluginStartContext[] = [];
  const declared = { "storage:private": true, [CALLERS_READ]: true, ...permissions };
  const manifestPermissions = Object.keys(declared).map(permission => ({ permission, reason: "动作网关探针" }));
  const held = Object.entries(declared).filter(([, holds]) => holds).map(([permission]) => permission);
  const definition: PluginDefinition = { manifest: { plugin_uuid: testPluginUuid(`com.example.${name}`), name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: manifestPermissions, ...declaredReviews(name, manifestPermissions),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, routes: [], ...(agent ? { agent: agent.block, prompts: declarationsOf(agent.prompts ?? []) } : {}) },
    ...(agent?.prompts ? { prompt_bodies: bodiesOf(agent.prompts) } : {}),
  async start(context) { contexts.push(context); return {}; } };
  const context = (projectId?: string) => {
    const found = contexts.filter(item => (item.project_id ?? undefined) === projectId).at(-1);
    assert.ok(found, `${name} has started${projectId ? ` in ${projectId}` : ""}`);
    return found;
  };
  return { id: definition.manifest.plugin_uuid, definition, held, context, actions: (projectId?: string) => context(projectId).services!.actions! };
}

export type CallerPlugin = ReturnType<typeof callerPlugin>;

/** `plugin`, declaring one read-only `reader` role: a plugin a test starts rounds as, since starting one is a plugin's own action. */
export function withReaderRole(plugin: CallerPlugin): CallerPlugin {
  plugin.definition.manifest.agent = { roles: [{ role_id: "reader", name: "Reader", execution: "read-only", prompts: ["reader"], host_tools: ["read-file"] }] };
  for (const [permission, reason] of [["agent:run", "Starts rounds as itself"], ["workspace:read", "Its rounds work in the project's folder"]] as const) {
    if (plugin.held.includes(permission)) continue;
    plugin.definition.manifest.permissions = [...plugin.definition.manifest.permissions, { permission, reason }];
    plugin.held.push(permission);
  }
  const prompts = [agentPrompt("reader", "Answer from the supplied context only.", { layer: "role" })];
  Object.assign(plugin.definition.manifest, { prompts: declarationsOf(prompts) });
  plugin.definition.prompt_bodies = bodiesOf(prompts);
  return plugin;
}

/** A project's plugins start when its actions are first looked at, as the workbench does when the person opens the project. */
export async function startProjectPlugins(host: { inspectActions(caller: ActionCallContext, reference: LocalHostProjectReference): Promise<unknown> }, reference: LocalHostProjectReference) {
  await host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: [] }, reference);
}

/**
 * Starts `plugin` in a project through the Host's public plugin executor, acting for `actorId`, its installation recorded in the
 * project's own library: for a Host that starts no plugins of its own (a bare LocalHost), or a plugin that acts as itself
 * (`plugin:<id>`, as a generated plugin does). It is granted what the fixture holds, plus `grants`. With `dependencies` (the
 * Host's project client) its `services.actions.availability` asks the Host, as the running Host's does. With `permissionService` what it
 * may use is answered by the Host's permission service (`servicePermission`), as the product's Runtime asks it, so the person's switch
 * there (`setServiceSwitch`) takes a permission from it (perm-11b).
 */
export async function startPlugin(host: { actionRegistry(reference: LocalHostProjectReference): ActionRegistryPort; actionClient(reference: LocalHostProjectReference): ActionClient;
  syncActionClient(reference: LocalHostProjectReference): SyncActionClient; overviewHome?(): string | undefined;
  runsPluginsBeside?(partitionId: string, plugins: BesideSet): () => void }, reference: LocalHostProjectReference, store: Pick<LocalProjectDatabase, "db" | "appendEvent" | "eventCursor">,
  plugin: CallerPlugin, options: { actorId?: string; grants?: readonly string[]; dependencies?: Pick<LocalHostProjectClient, "availability">; home?: string; permissionService?: true } = {}) {
  const executor = new PluginHostExecutor({ project_id: reference.project_id, actor_id: options.actorId ?? LOCAL_PERSON_ACTOR_ID, ui: new UiHost(),
    actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, project_id: reference.project_id },
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    ...(options.dependencies ? { dependencyCheck: (dependency: ActionReference) => options.dependencies!.availability(dependency, { consumer: "plugin" }) } : {}) });
  // A project library keeps no install table since batch 109-3; a platform without a Home keeps one beside its own library, as the product's
  // standalone platform does (`homelessInstallDatabase`).
  const installs = homelessInstallDatabase(store.db);
  const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(installs), executor, { owners: ISOLATED_OWNERS, actions: { registry: host.actionRegistry(reference), project_id: reference.project_id },
    ...(options.permissionService ? { servicePermits: servicePermission(() => (host as Partial<MolisWorkLocalHost>).permissions?.service, reference.project_id) } : {}) });
  runsOutsideSupervisors(host, reference.project_id, runtime);
  const { install } = runtime.install({ definition: plugin.definition, deployment: "local", grants: [...plugin.held, ...(options.grants ?? [])] });
  // What it is granted that a platform service gives only on a stored allow (`vcs:run` to drive Git's reads) is the person's agreement,
  // kept in the Host's permission service as their enable keeps it (batch 113 P3).
  if ("permissions" in host) await holdServicesAsGranted(host as MolisWorkLocalHost, reference.project_id, plugin.id, [...plugin.held, ...(options.grants ?? [])]);
  await runtime.start(install.install_id);
  // Mirror product PluginHostExecutor: when the Host has a Home, register the started plugin's Agent declarations with that Home's registry.
  // `overviewHome` names the Home once its catalog is bound; a Host given a Home without a catalog passes it (batch 108 took out the
  // resting-cache Home that answered this before).
  const home = options.home ?? host.overviewHome?.();
  const registration = home ? pluginAgentRegistration(plugin.definition) : null;
  if (home && registration) homeAgentDefinitions(home).register(registration, install.install_id);
  return { runtime, install_id: install.install_id };
}

/** The caller the Host issued a plugin's current session, as the provider saw it on a call the plugin made through its SDK. */
export async function issuedCaller(probe: CallerProbe, plugin: CallerPlugin, projectId?: string): Promise<HostPluginCaller> {
  assert.equal(await plugin.actions(projectId).invoke(probe.peek, {}), probe.state.stored);
  const caller = probe.state.callers.at(-1);
  assert.ok(caller);
  assert.equal(caller.plugin_id, plugin.id);
  return caller;
}

/** A plugin-audience call that presents `issued`, as a plugin's SDK makes it, claiming whatever the test says. */
export const callAs = (issued: HostPluginCaller, permissions: readonly string[], change: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: issued.actor_id, project_id: issued.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: issued.plugin_id }, permissions,
  plugin_install_id: issued.install_id, host_plugin: issued, ...change,
});

/**
 * What `plugin`, one of a Host's project `pluginFixtures`, presents on a call in `reference`: the project's plugins start, and its
 * plugin-audience call carries the caller the Host issued its session, claiming `permissions` and whatever `change` says. It
 * registers the probe, so once per Host and project.
 */
export async function projectPluginCaller(host: { actionRegistry(reference: LocalHostProjectReference): ActionRegistryPort;
  inspectActions(caller: ActionCallContext, reference: LocalHostProjectReference): Promise<unknown> }, reference: LocalHostProjectReference,
  plugin: CallerPlugin, permissions: readonly string[], change: Partial<ActionCallContext> = {}): Promise<ActionCallContext> {
  const probe = registerProbe(host.actionRegistry(reference), "project");
  await startProjectPlugins(host, reference);
  return callAs(await issuedCaller(probe, plugin, reference.project_id), permissions, change);
}
