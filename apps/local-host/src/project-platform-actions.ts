import type { ActionDefinition, ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { CHARACTERS_ACTIONS } from "@molis-ai/molis-work-module-characters";
import { HOME_PROVIDER_DEFINITIONS, HOME_SCENES } from "./home-actions.js";
import { PLATFORM_CAPABILITY_ACTIONS } from "./installed-plugin-catalog.js";
import { PROJECT_GUIDANCE_DEFINITIONS } from "./project-guidance-actions.js";
import { RUNTIME_SETTING_DEFINITIONS } from "./project-runtime-setting-actions.js";
import { PROJECT_WORKSPACE_DEFINITIONS } from "./project-workspace-actions.js";
import { SURFACE_ACTION_DEFINITIONS } from "./surface-actions.js";
import { SYSTEM_MATERIALS_DEFINITIONS } from "./system-materials-actions.js";

/**
 * Every action the platform's own providers register when a project opens (`MolisWorkLocalHost`'s project runtime), each read from the
 * constant its provider registers (batch 113 W1-f ①b). The Host reserves them before any provider registers
 * (`CapabilityRegistry.reserve`): a plugin, a Home instance or a partition woken before the project's platform, cannot take one of
 * these identities and receive the calls that name no provider. Until the platform registers one, a call to it is `actions.missing`.
 */
export const PROJECT_PLATFORM_ACTIONS: readonly Pick<ActionDefinition, "capability_id" | "version">[] = [
  ...SURFACE_ACTION_DEFINITIONS, ...RUNTIME_SETTING_DEFINITIONS, ...PROJECT_WORKSPACE_DEFINITIONS, ...ARTIFACT_ACTIONS, ...SYSTEM_MATERIALS_DEFINITIONS,
  ...PROJECT_GUIDANCE_DEFINITIONS, ...CHARACTERS_ACTIONS, ...HOME_PROVIDER_DEFINITIONS, ...PLATFORM_CAPABILITY_ACTIONS,
];

/**
 * Every scene the platform's own providers register when a project opens, reserved the same way (`ActionService.reserveScenes`): plugins'
 * scenes of one id coexist, each its own, but a plugin cannot register a scene of one of these identities, and the platform's scene,
 * once registered, withdraws any plugin's of the same identity.
 */
export const PROJECT_PLATFORM_SCENES: readonly Pick<ActionSceneDefinition, "scene_id" | "version">[] = HOME_SCENES;
