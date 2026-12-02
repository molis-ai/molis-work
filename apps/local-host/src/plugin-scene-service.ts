import { ActionError, requireSynchronous, type ActionExecutionContext, type ActionSceneView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_SCENES_PERMISSION, pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginSceneClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, inPluginInstance, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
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
 * the Manifest's (`plugin.scene_not_declared`, so the scenes of another plugin or of the Host cannot be bound or run, nor do they show up
 * in a list), and `bind` and `runScene` only from an action that may change things; `runScene` waits for a judgment, so only from a
 * concurrent one. Nothing here works outside a running action: not in `start`, a route, a timer or a scene callback.
 */
export function pluginScenesFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginSceneServicePorts): PluginSceneClient | undefined {
  const declared = manifest.action_scenes ?? [];
  if (!ports.scenes || declared.length === 0 || !manifest.permissions.some(item => item.permission === PLUGIN_SCENES_PERMISSION)) return undefined;
  const selection = { plugin_id: manifest.plugin_uuid, scenes: declared.map(({ scene_id, version }) => ({ scene_id, version })) };
  const scenes = ports.scenes, own = new Set(selection.scenes.map(scene => sceneKey(scene.scene_id, scene.version))), generation = ports.record()?.installation_generation;
  const isOwn = (view: ActionSceneView) => view.provider.plugin_id === selection.plugin_id && own.has(sceneKey(view.definition.scene_id, view.definition.version));
  const holding = () => {
    ports.assertActive(); context.requireGrant(PLUGIN_SCENES_PERMISSION);
    const current = ports.record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running" || !current.grants.includes(PLUGIN_SCENES_PERMISSION)) {
      throw new ActionError("actions.forbidden", "所属安装已停止或撤权");
    }
  };
  const declares = (sceneId: string, version: number) => {
    if (!own.has(sceneKey(sceneId, version))) throw pluginErrors.scene_not_declared(`场景 ${sceneKey(sceneId, version)} 不是这个插件在 Manifest 里声明的`);
  };
  /** The running action of this installation whose caller the call is made for; the grant first, so a revoked grant is said as one. */
  const originOf = () => {
    holding();
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "场景只能由本插件正在执行的动作使用");
    if (scope.caller.project_id !== ports.project_id) throw new ActionError("actions.scope_mismatch", "调用所在的项目与插件实例不一致");
    return scope;
  };
  /** One call as the action's original caller: the grant and the caller's own last check before it and again after it. */
  const call = async <T>(change: "none" | "change" | "wait", run: (caller: ActionExecutionContext, origin: ReturnType<typeof originOf>) => Promise<T> | T): Promise<T> => {
    const scope = originOf(), original = scope.caller;
    if (change !== "none" && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "只读调用不能修改场景");
    if (change === "wait" && scope.definition.action.scheduling !== "concurrent") throw new ActionError("actions.forbidden", "运行场景要等判断结果，只能由并行动作调用");
    const check = () => { holding(); requireSynchronous(original.assert_authority_current?.(), "最终授权检查必须同步完成"); };
    check();
    const nested: ActionExecutionContext = { ...original, delegated_by: manifest.plugin_uuid };
    // Where the action that runs the scene was handed in from is that action's own fact, one hop; the scene's targets are not told it (BL-803).
    Reflect.deleteProperty(nested, "delegated_action"); Reflect.deleteProperty(nested, "direct_person_entry");
    // Nor whose object a Host grant was for (S-acceptance-subject-owner).
    Reflect.deleteProperty(nested, "acting_for");
    const result = await run(nested, scope);
    check();
    return result;
  };
  /**
   * The scene the kernel resolves for an id is registered by this plugin: an id that a Manifest declares but another provider holds in the
   * project (a Host scene, another plugin's, when this activation did not register it itself) is refused. The kernel names a scene by
   * `scene_id@version` only and rejects a second registration of the same id (`actions.scene_duplicate`), so this answers who holds it.
   */
  const registeredByThis = async (caller: ActionExecutionContext, sceneId: string, version: number) => {
    const view = (await scenes.discoverScenes(caller, undefined, { scene_id: sceneId, version })).find(item => item.definition.scene_id === sceneId && item.definition.version === version);
    if (view && view.provider.plugin_id !== manifest.plugin_uuid) throw pluginErrors.scene_not_declared(`场景 ${sceneKey(sceneId, version)} 是别的提供方登记的`);
  };
  /** Resolve ownership after reading the rows: a declared id alone does not identify its current provider. */
  const ownProviders = async (caller: ActionExecutionContext) => new Map((await scenes.discoverScenes(caller))
    .filter(isOwn)
    .map(view => [sceneKey(view.definition.scene_id, view.definition.version), view.provider.provider_id]));
  return Object.freeze<PluginSceneClient>({
    discoverScenes: judgment => call("none", async caller => (await scenes.discoverScenes(caller, judgment)).filter(isOwn)),
    discoverScenesFor: judgments => call("none", async caller => {
      const refs = Array.from(judgments, judgment => {
        const ref = checkedReference(judgment);
        if (!ref.provider_id) throw new ActionError("actions.reference_invalid", "场景判断引用必须指定提供方");
        return { ...ref, provider_id: ref.provider_id };
      });
      if (!refs.length) return [];
      return (await scenes.discoverScenesFor(caller, refs, selection)).map(rows => rows.filter(isOwn));
    }),
    usages: judgment => call("none", async (caller, scope) => {
      const metadata = caller.stage_scene_metadata, entry = caller.current_action;
      if (metadata && (!entry || metadata.entry.capability_id !== scope.definition.capability_id || metadata.entry.version !== scope.definition.version
        || metadata.entry.provider_id !== entry.provider_id || metadata.owner.plugin_id !== manifest.plugin_uuid
        || metadata.owner.install_id !== scope.install_id || metadata.owner.installation_generation !== scope.installation_generation
        || metadata.actor_id !== caller.actor_id || metadata.audience !== caller.audience || metadata.project_id !== caller.project_id)) {
        caller = { ...caller }; Reflect.deleteProperty(caller, "stage_scene_metadata");
      }
      const providers = await ownProviders(caller), usages = await scenes.usages(caller, judgment);
      return usages.filter(usage => providers.has(sceneKey(usage.scene_id, usage.scene_version)));
    }),
    targets: (judgment, scene) => {
      if (scene) declares(scene.scene_id, scene.scene_version);
      return call("none", async caller => {
        const targets = await scenes.targets(caller, judgment, scene), providers = await ownProviders(caller);
        return targets.filter(target => providers.get(sceneKey(target.scene_id, target.scene_version)) === target.provider_id);
      });
    },
    bind: (binding, options) => {
      declares(binding.scene_id, binding.scene_version);
      return call("change", async caller => { await registeredByThis(caller, binding.scene_id, binding.scene_version); return scenes.bind(caller, binding, options); });
    },
    runScene: (scene, bindingId, event) => {
      declares(scene.scene_id, scene.version);
      return call("wait", async caller => { await registeredByThis(caller, scene.scene_id, scene.version); return scenes.runScene(caller, scene, bindingId, event); });
    },
  });
}
