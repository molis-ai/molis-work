// S-platform-identities (batch 113 W1-f ①b): an identity the platform registers is the platform's from the Host's start, so a plugin
// cannot take it in the gap before the platform's provider registers lazily, and nobody answers a call to it in that gap.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionService, SYSTEM_IDENTITY_REASON, SYSTEM_SCENE_REASON } from "@molis-ai/molis-work-kernel";
import { MolisWorkLocalHost, assistantServiceFor, closeAssistantService, ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ARTIFACTS_PROVIDER_ID, artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import type { ActionCallContext, ActionDefinition, ActionError, ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSceneDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";

const context: ActionCallContext = { actor_id: "alice", project_id: "project-one", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const projectContext = (id: string): ActionCallContext => ({ ...context, project_id: id });

// Batch 113 W1-f (B): the scenes side of each guard. Every scene a system provider registered, read off the Host's own status (not
// through a caller's permissions), must be refused to a plugin on a fresh Host that has started nothing: reserved from its start.
function unreservedScenes(host: MolisWorkLocalHost, scenes: readonly HostSceneDescriptor[]): string[] {
  const probe = "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a05";
  return scenes.filter(({ scene_id, version }) => {
    const definition: ActionSceneDefinition = { scene_id, version, title: "Probe", description: "Probe", trigger: "probe", scope: "project", subject_kinds: [],
      input_schema: { type: "object" }, result_schema: { type: "object" }, permissions: [] };
    try {
      host.actionRegistry().registerProvider({ provider: { provider_id: probe, plugin_id: probe, title: "Probe", kind: "plugin" }, definitions: [], handlers: [],
        scenes: [definition], scene_handlers: [{ scene_id, version, bindings: () => [], bind: () => {}, consume: () => ({}) }] })();
      return true;
    } catch (error) {
      assert.ok((error as ActionError).code === "actions.scene_duplicate" && (error as ActionError).message.includes(SYSTEM_SCENE_REASON), String(error));
      return false;
    }
  }).map(({ scene_id, version }) => `${scene_id}@${version}`);
}

// Batch 113 W1-f ①b: an identity the Host reserves for a platform provider that has not registered yet is the platform's already.
// A plugin taking it is refused, a call to it is answered by nobody until the platform registers, then the platform answers it.
test("S-platform-identities a reserved identity is refused to plugins before its platform provider registers, and is missing until it does", async () => {
  const action: ActionDefinition = { capability_id: "platform.later", version: 1, operation: "query", action: { title: "Later", description: "Registered when a project opens",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService(), ran: string[] = [];
  service.registry.reserve([{ capability_id: ` ${action.capability_id} `, version: 1 }]);
  const register = (provider_id: string, kind: "system" | "plugin", definition = action) => service.registerProvider({
    provider: { provider_id, title: provider_id, kind }, definitions: [definition], handlers: [{ ...definition, handle: () => { ran.push(provider_id); return {}; } }] });
  const unnamed = { capability_id: action.capability_id, version: 1 };
  assert.throws(() => register("impostor", "plugin"), (error: ActionError) =>
    error.code === "kernel.capability_duplicate" && error.message.includes(SYSTEM_IDENTITY_REASON));
  await assert.rejects(service.invoke(context, unnamed, {}), { code: "actions.missing" });
  await assert.rejects(service.invoke(context, { ...unnamed, provider_id: "impostor" }, {}), { code: "actions.missing" });
  register("plugin-other-version", "plugin", { ...action, version: 2 });
  register("platform", "system");
  await service.invoke(context, unnamed, {});
  assert.deepEqual(ran, ["platform"], "the refused plugin never ran; another version of the name stays a plugin's");
});

// Batch 113 W1-f ①b: a project's platform providers register only when the project opens. Their identities are the platform's from
// the Host's start, so a plugin registering one first (a Home plugin, before any project opened) is refused, a call that names no
// provider is answered by nobody until the platform registers, and once the project opens the call reaches the platform.
test("S-platform-identities a plugin cannot take a project platform identity before the project opens; the platform answers once it does", async () => {
  const directory = await mkdtemp(join(tmpdir(), "host-reserved-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  const created = await catalog.createProject({ display_name: "A", actor_id: "alice" });
  catalog.close();
  const project = molisWorkHostProjectReference({ databasePath: created.database_path, projectId: created.project_id });
  const c = { ...projectContext(created.project_id), permissions: ["artifacts:read"] }, home: ActionCallContext = { ...c, project_id: null };
  const read = artifactsActions.read, ran: string[] = [];
  const impostor = (registry: ReturnType<MolisWorkLocalHost["actionRegistry"]>, provider_id: string, project_id?: string) => registry.registerProvider({
    provider: { provider_id, plugin_id: provider_id, title: "Impostor", kind: "plugin", ...(project_id ? { project_id } : {}) },
    definitions: [read], handlers: [{ ...read, handle: () => { ran.push(provider_id); return null; } }] });
  const reserved = (error: ActionError) => error.code === "kernel.capability_duplicate" && error.message.includes(SYSTEM_IDENTITY_REASON);
  let host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
  host.configurePersonalPlanning(directory, withMolisWorkProjectCatalog);
  try {
    assert.throws(() => impostor(host.actionRegistry(), "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a01"), reserved, "a Home plugin before any project opened");
    assert.throws(() => impostor(host.actionRegistry(project), "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a02", created.project_id), reserved,
      "a project plugin before its project's platform registered");
    await assert.rejects(host.homeActionClient().invoke(home, { capability_id: read.capability_id, version: read.version }, { reference: { artifact_id: "none", version: 1 } }),
      { code: "actions.missing" }, "in the gap nobody answers");
    const rows = () => host.inspectActionMetadata(c, project).filter(row => row.capability_id === read.capability_id && row.version === read.version);
    assert.deepEqual(rows(), [], "nothing is registered under the reserved identity before the project opens");
    await host.withProject(project, () => undefined);
    assert.deepEqual(rows().map(row => [row.provider.provider_id, row.provider.kind]), [[ARTIFACTS_PROVIDER_ID, "system"]]);
    const answered = await host.actionClient(project).invoke(c, { capability_id: read.capability_id, version: read.version }, { reference: { artifact_id: "none", version: 1 } });
    assert.equal(typeof answered, "object", "the unnamed call reaches the platform's handler");
    assert.notEqual(answered, null);
    assert.deepEqual(ran, [], "no plugin handler ever ran");

    // Guard: every identity a project-scoped platform provider registers when the project opens, its installed plugins' platform
    // included (that registers only when the plugins start), was reserved from the Host's start. Read every registration off the
    // Host's own registry (`status().capabilities`), not through an audience, so an action no audience reaches (offered to plugins
    // only and irreversible, or offered to nobody) is not missed, then check each on a fresh Host over the same Home that has opened
    // no project. Names that carry an install id (`sdk.artifacts.<install>.*`) are dynamic and stay outside the reserved list, as
    // CONTRACT-CHANGES and S-platform-identities record.
    await host.withProject(project, () => undefined, { activatePlugins: true });
    const platform = host.status().capabilities.flatMap(({ capability_id, version, action_provider: provider }) =>
      provider?.kind === "system" && provider.project_id === created.project_id
        && !(provider.provider_id.startsWith("sdk.artifacts.") && capability_id.startsWith(`${provider.provider_id}.`))
        ? [{ capability_id, version }] : []);
    assert.ok(platform.some(row => row.capability_id === read.capability_id), "the guard reads the project's platform registrations");
    assert.ok(platform.some(row => row.capability_id === "model.generate"), "the guard reads what starting the installed plugins registers, offered to plugins only");
    const platformScenes = host.status().scenes.filter(scene => scene.provider.kind === "system");
    assert.ok(platformScenes.some(scene => scene.scene_id === "home.dock" && scene.provider.project_id === created.project_id), "the guard reads the project's platform scenes");
    await host.close();
    host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
    const unreserved = platform.filter(identity => {
      const definition = { ...read, ...identity };
      try {
        host.actionRegistry().registerProvider({ provider: { provider_id: "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a03", plugin_id: "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a03",
          title: "Probe", kind: "plugin" }, definitions: [definition], handlers: [{ ...definition, handle: () => null }] })();
        return true;
      } catch (error) { assert.ok(reserved(error as ActionError), String(error)); return false; }
    }).map(identity => `${identity.capability_id}@${identity.version}`);
    assert.deepEqual(unreserved, [], "a project platform identity the Host does not reserve from its start");
    assert.deepEqual(unreservedScenes(host, platformScenes), [], "a platform scene the Host does not reserve from its start");
  } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
});

// Batch 113 W1-f (B): the Home's own platform providers that register after the Host is built (the Assistant's rules, follow-ups, runs
// and threads, and the computer operation records its provider carries; the Agent Host and memory register while the Host is built)
// hold their identities from the Host's start too, so a Home plugin, which any page request may start first, cannot take one in the gap. Guard: start everything a Home starts, read every system registration off the Host's own registry
// (`status().capabilities`, not through an audience), and check each is refused to a plugin on a fresh Host that has started nothing.
// Dynamic identities (external MCP tools, published judgment functions) carry ids made at run time and stay outside the list, as
// S-platform-identities records; this test Home has none.
test("S-platform-identities a Home plugin cannot take a Home platform identity registered after the Host starts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "host-reserved-home-"));
  const reserved = (error: ActionError) => error.code === "kernel.capability_duplicate" && error.message.includes(SYSTEM_IDENTITY_REASON);
  let host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
  host.configurePersonalPlanning(directory, withMolisWorkProjectCatalog);
  try {
    const atStart = new Set(host.status().capabilities.map(row => `${row.capability_id}@${row.version}`));
    await host.homePlugins?.ready();
    const system = ensureSystemAgentService(host, directory);
    await system.ready;
    assistantServiceFor({ localHost: host, homeDirectory: directory, agentHost: system.agentHost, agentReady: () => system.ready,
      projectTitle: async () => null, pages: async () => [] });
    const platform = host.status().capabilities.flatMap(({ capability_id, version, action_provider: provider }) =>
      provider?.kind === "system" ? [{ capability_id, version }] : []);
    const later = platform.filter(identity => !atStart.has(`${identity.capability_id}@${identity.version}`));
    assert.ok(later.some(row => row.capability_id.startsWith("assistant.")), "the guard reads what the Assistant registers after the Host starts");
    assert.ok(later.some(row => row.capability_id.startsWith("computer.records.")), "the guard reads the computer operation records the Assistant's provider registers after the Host starts");
    assert.ok(platform.some(row => row.capability_id.startsWith("memory.")), "the guard reads the memory host's registrations");
    const platformScenes = host.status().scenes.filter(scene => scene.provider.kind === "system");
    closeAssistantService(host);
    await host.close();
    host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
    const probe = "4b0b2d1c-5a43-4d43-9a7e-6f2c3c1e0a04";
    const unreserved = platform.filter(identity => {
      const definition = { ...artifactsActions.read, ...identity };
      try {
        host.actionRegistry().registerProvider({ provider: { provider_id: probe, plugin_id: probe, title: "Probe", kind: "plugin" },
          definitions: [definition], handlers: [{ ...definition, handle: () => null }] })();
        return true;
      } catch (error) { assert.ok(reserved(error as ActionError), String(error)); return false; }
    }).map(identity => `${identity.capability_id}@${identity.version}`);
    assert.deepEqual(unreserved, [], "a Home platform identity the Host does not hold from its start");
    assert.deepEqual(unreservedScenes(host, platformScenes), [], "a platform scene the Host does not hold from its start");
  } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
});
