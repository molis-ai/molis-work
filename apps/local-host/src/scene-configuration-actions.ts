import { SYSTEM_SCENE_WORDS } from "./system-action-words.js";
import { ActionError, bindActionHandler, retainActionAuthority, sceneConfigurationActions, type ActionProviderRegistration, type ActionSceneClient } from "@molis-ai/molis-work-contracts/platform/actions";

/** These adapters share the original provider registration and the Host's scene execution path. */
export function withSceneConfigurationActions(registration: ActionProviderRegistration, scenes: ActionSceneClient): ActionProviderRegistration {
  if (!registration.scenes?.length) return registration;
  const definitions = [...registration.definitions], handlers = [...registration.handlers];
  for (const scene of registration.scenes) {
    const owner = registration.scene_handlers?.find(handler => handler.scene_id === scene.scene_id && handler.version === scene.version);
    if (!owner?.targets || !scene.configuration_permissions) continue;
    const actions = sceneConfigurationActions(scene);
    const reference = { scene_id: scene.scene_id, scene_version: scene.version, provider_id: registration.provider.provider_id };
    for (const [operation, definition] of Object.entries(actions)) {
      const words = registration.provider.kind === "system"
        ? SYSTEM_SCENE_WORDS[`${registration.provider.provider_id}/${scene.scene_id}/${operation}`] : undefined;
      definitions.push(words ? { ...definition, action: { ...definition.action, ...words } } : definition);
    }
    handlers.push(bindActionHandler(actions.targets, async (input, caller) => {
      const targets = await scenes.targets(caller, input.judgment, reference);
      await caller.validate_authority?.({ ...actions.targets, provider_id: reference.provider_id });
      return { targets };
    }, { availability: owner.configuration_availability }));
    for (const [definition, enabled] of [[actions.enable, true], [actions.disable, false]] as const) {
      handlers.push(bindActionHandler(definition, async (args, caller) => {
        const origin = { ...definition, provider_id: reference.provider_id };
        const nested = retainActionAuthority(caller, origin);
        const target = (await scenes.targets(nested, undefined, reference)).find(row => row.binding_id === args.binding_id);
        if (!target) throw new ActionError("actions.binding_missing", "Configuration target missing or inaccessible", { text_key: "workbench.scene.error.target-missing" });
        await scenes.bind(nested, { scene_id: reference.scene_id, scene_version: reference.scene_version, scene_provider_id: reference.provider_id, binding_id: args.binding_id, project_id: target.project_id, function: args.judgment,
          title: target.title, href: target.href, enabled }, { provider_id: reference.provider_id, expected_revision: args.expected_revision,
          before_write: () => caller.validate_authority?.(origin) });
        return { ok: true };
      }, { availability: caller => {
        const configuration = owner.configuration_availability?.(caller) ?? { available: true };
        return configuration.available && enabled ? owner.availability?.(caller) ?? configuration : configuration;
      } }));
    }
  }
  return { ...registration, definitions, handlers };
}
