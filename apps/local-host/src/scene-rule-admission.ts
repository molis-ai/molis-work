import { functionsErrors } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionProvider, ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { admitSceneRules, ruleDeclarer } from "./judgment-rules-host.js";
import { SYSTEM_HOME_DOCK_FUNCTION_KEY } from "@molis-ai/molis-work-contracts/modules/functions";
import { HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import { shippedParts } from "./plugin-registry.js";

let owners: ReadonlyMap<string, string> | undefined;

/**
 * The default-rule keys this build's own scenes declare, each with its owner: the shipped plugin, or the Host's home provider for the
 * scene the Host declares. The Home dock keeps its reserved key even when no plugin joins it. Only the owner declares a key, and an install
 * declaring another's is refused (the Runtime's `PluginOwners.ruleKeyOwners`).
 */
export function hostRuleKeyOwners(): ReadonlyMap<string, string> {
  owners ??= new Map([
    ...shippedParts().flatMap(({ manifest }) => (manifest.action_scenes ?? []).flatMap(scene => scene.default_rule ? [[scene.default_rule.function_key, manifest.plugin_uuid] as const] : [])),
    [SYSTEM_HOME_DOCK_FUNCTION_KEY, HOME_PROVIDER_ID],
  ]);
  return owners;
}

/**
 * Registering a provider whose scenes declare default rules: refused when a key is a reserved one and the provider is not its owner,
 * or when another plugin already declared it. Throws before the provider is registered, so a refusal writes nothing.
 */
export function admitProviderRules(homeDirectory: string | undefined, provider: ActionProvider, scenes: readonly ActionSceneDefinition[] | undefined): void {
  if (!homeDirectory || !scenes?.length) return;
  const declarer = ruleDeclarer(provider);
  for (const { default_rule: rule } of scenes) {
    const owner = rule ? hostRuleKeyOwners().get(rule.function_key) : undefined;
    if (rule && owner !== undefined && owner !== declarer) throw functionsErrors.rule_key_taken("Default rule key belongs to another provider", { key: "common.error.conflict" });
  }
  admitSceneRules(homeDirectory, provider, scenes);
}
