import { ActionError, delegationPersonEntry, requireSynchronous, type ActionExecutionContext, type ActionSceneView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_SCENES_PERMISSION, pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginSceneClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, enclosingPluginsOf, inPluginInstance, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import type { HostSceneClient } from "./local-host-types.js";
import { checkedReference } from "./plugin-action-query.js";

/** What the Host gives `services.scenes` of one installation: the kernel's scene client for the project, and the questions every call asks. */
export interface PluginSceneServicePorts {
  readonly scenes: HostSceneClient | undefined;
  readonly project_id: string;
  readonly assertActive: () => void;
  readonly record: () => PluginInstanceRecord | null;
}

const sceneKey = (sceneId: string, version: number) => `${sceneId}@${version}`;

/**
 * `services.scenes` (PG-032 P1, S-89): the consumption scenes this plugin's Manifest declares (`action_scenes`), reached from inside its
 * own running action as that action's original caller, with the kernel's checks of the function, the scene, the audience and the
 * permissions as they are for any caller. What this adds on top: the installation's `scenes:use` grant on every call and again
 * after it (a stopped, revoked or replaced installation is refused), the caller the plugin never passes, a scene that is not one of
 * the Manifest's (`plugin.scene_not_declared`), every scene named as this installation's own (`context.provider_id`), so a scene of the same id
 * that another plugin or the Host registers is never bound, run or listed through here (S-89), and `bind` and `runScene` only from an action that may change things; `runScene` waits for a judgment, so only from a
 * concurrent one. Nothing here works outside a running action: not in `start`, a route, a timer or a scene callback.
 */
export function pluginScenesFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginSceneServicePorts): PluginSceneClient | undefined {
  const declared = manifest.action_scenes ?? [];
  if (!ports.scenes || declared.length === 0 || !manifest.permissions.some(item => item.permission === PLUGIN_SCENES_PERMISSION)) return undefined;
  const selection = { plugin_id: manifest.plugin_uuid, scenes: declared.map(({ scene_id, version }) => ({ scene_id, version })) };
  const scenes = ports.scenes, own = new Set(selection.scenes.map(scene => sceneKey(scene.scene_id, scene.version))), generation = ports.record()?.installation_generation;
  /** This installation's provider: its scenes are registered under it, so naming it picks this plugin's scene among same-named ones. */
  const provider = context.provider_id;
  const isOwn = (view: ActionSceneView) => view.provider.provider_id === provider && own.has(sceneKey(view.definition.scene_id, view.definition.version));
  const holding = () => {
    ports.assertActive(); context.requireGrant(PLUGIN_SCENES_PERMISSION);
    const current = ports.record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "Scene owner stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" });
    }
  };
  const declares = (sceneId: string, version: number) => {
    if (!own.has(sceneKey(sceneId, version))) throw pluginErrors.scene_not_declared(`Plugin did not declare scene ${sceneKey(sceneId, version)}`, { key: "common.error.forbidden" });
  };
  /** The running action of this installation whose caller the call is made for; the grant first, so a revoked grant is said as one. */
  const originOf = () => {
    holding();
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "Scene access requires an action running in this plugin instance", { text_key: "common.error.forbidden" });
    if (scope.caller.project_id !== ports.project_id) throw new ActionError("actions.scope_mismatch", "Scene caller and plugin instance belong to different projects", { text_key: "common.error.forbidden" });
    return scope;
  };
  /** One call as the action's original caller: the grant and the caller's own last check before it and again after it. */
  const call = async <T>(change: "none" | "change" | "wait", run: (caller: ActionExecutionContext, origin: ReturnType<typeof originOf>) => Promise<T> | T): Promise<T> => {
    const scope = originOf(), original = scope.caller;
    if (change !== "none" && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A read-only invocation cannot change a scene", { text_key: "common.error.forbidden" });
    if (change === "wait" && scope.definition.action.scheduling !== "concurrent") throw new ActionError("actions.forbidden", "Running a scene requires a concurrent action", { text_key: "common.error.forbidden" });
    const check = () => { holding(); requireSynchronous(original.assert_authority_current?.(), "Final scene authority check must be synchronous"); };
    check();
    // With the action's own signal (its caller's and its activation's, C-09): a stop or a revoked grant ends what the scene is waiting on.
    // The plugins the action's call came through (the one that handed it on, the ones it runs inside) stay with it, so what the scene reaches
    // is asked of them too (C-11; 统筹 12-05 security review, fifth round).
    const nested: ActionExecutionContext = { ...original, ...(scope.signal ? { signal: scope.signal } : {}), delegated_by: manifest.plugin_uuid,
      delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
      ...enclosingPluginsOf(original, manifest.plugin_uuid) };
    // Where the action that runs the scene was handed in from is that action's own fact, one hop; the scene's targets are not told it (BL-803).
    Reflect.deleteProperty(nested, "delegated_action"); Reflect.deleteProperty(nested, "direct_person_entry");
    // Nor whose object a Host grant was for (S-acceptance-subject-owner).
    Reflect.deleteProperty(nested, "acting_for");
    const result = await run(nested, scope);
    check();
    return result;
  };
  /**
   * The declared scene is one this installation registers: scenes of the same id from different plugins coexist, each used by its own
   * plugin, so a Manifest declaring an id that only another provider (another plugin, the Host) holds in the project is refused, never
   * routed to that provider's scene.
   */
  const registeredByThis = async (caller: ActionExecutionContext, sceneId: string, version: number) => {
    if ((await scenes.discoverScenes(caller, undefined, { scene_id: sceneId, version, provider_id: provider })).some(isOwn)) return;
    if ((await scenes.discoverScenes(caller, undefined, { scene_id: sceneId, version })).length) throw pluginErrors.scene_not_declared(`Scene ${sceneKey(sceneId, version)} is registered by another provider`, { key: "common.error.forbidden" });
  };
  return Object.freeze<PluginSceneClient>({
    discoverScenes: judgment => call("none", async caller => (await scenes.discoverScenes(caller, judgment)).filter(isOwn)),
    discoverScenesFor: judgments => call("none", async caller => {
      const refs = Array.from(judgments, judgment => {
        const ref = checkedReference(judgment);
        if (!ref.provider_id) throw new ActionError("actions.reference_invalid", "Scene judgment reference requires a provider", { text_key: "common.error.invalid" });
        return { ...ref, provider_id: ref.provider_id };
      });
      if (!refs.length) return [];
      return (await scenes.discoverScenesFor(caller, refs, selection)).map(rows => rows.filter(isOwn));
    }),
    usages: judgment => call("none", async (caller, scope) => {
      const metadata = caller.stage_scene_metadata, entry = caller.current_action;
      if (metadata && (!entry || metadata.entry.capability_id !== scope.definition.capability_id
        || metadata.entry.provider_id !== entry.provider_id || metadata.owner.plugin_id !== manifest.plugin_uuid
        || metadata.owner.install_id !== scope.install_id || metadata.owner.installation_generation !== scope.installation_generation
        || metadata.actor_id !== caller.actor_id || metadata.audience !== caller.audience || metadata.project_id !== caller.project_id)) {
        caller = { ...caller }; Reflect.deleteProperty(caller, "stage_scene_metadata");
      }
      return (await scenes.usages(caller, judgment)).filter(usage => usage.scene_provider_id === provider && own.has(sceneKey(usage.scene_id, usage.scene_version)));
    }),
    targets: (judgment, scene) => {
      if (scene) declares(scene.scene_id, scene.scene_version);
      return call("none", async caller => {
        return (await scenes.targets(caller, judgment, scene)).filter(target => target.provider_id === provider && own.has(sceneKey(target.scene_id, target.scene_version)));
      });
    },
    bind: (binding, options) => {
      declares(binding.scene_id, binding.scene_version);
      return call("change", async caller => {
        await registeredByThis(caller, binding.scene_id, binding.scene_version);
        return scenes.bind(caller, { ...binding, scene_provider_id: provider }, options);
      });
    },
    runScene: (scene, bindingId, event) => {
      declares(scene.scene_id, scene.version);
      return call("wait", async caller => {
        await registeredByThis(caller, scene.scene_id, scene.version);
        return scenes.runScene(caller, { scene_id: scene.scene_id, version: scene.version, provider_id: provider }, bindingId, event);
      });
    },
  });
}
