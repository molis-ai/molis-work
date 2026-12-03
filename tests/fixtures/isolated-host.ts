import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginOwners } from "@molis-ai/molis-work-plugin-runtime";

/**
 * What a test's Host build owns: exactly the definition objects given (by identity, as the Host's own registrations are) and their
 * `plugin_uuid`s, plus any further ids named. Nothing a definition says about itself makes it owned. `own` adds a definition later,
 * as a Host registers its own code before it installs it.
 */
export function ownersOf(definitions: readonly PluginDefinition[] = [], options: { ids?: Iterable<string>; ruleKeys?: ReadonlyMap<string, string>; textPrefixes?: ReadonlyMap<string, string | null> } = {}): PluginOwners & { readonly ids: Set<string>; own(definition: PluginDefinition): void } {
  const owned = new Set<PluginDefinition>(), ids = new Set<string>(options.ids ?? []);
  const own = (definition: PluginDefinition) => { owned.add(definition); ids.add(definition.manifest.plugin_uuid); };
  definitions.forEach(own);
  return {
    ids,
    owns: definition => owned.has(definition),
    ruleKeyOwners: () => options.ruleKeys ?? new Map(),
    textPrefixOwners: () => options.textPrefixes ?? new Map(),
    own,
  };
}

/** Direct Runtime fixtures load no Host build or shipped plugin catalog: the Host owns nothing. Platform fixtures use the actual Host's owners. */
export const ISOLATED_OWNERS: PluginOwners = Object.freeze({
  ids: new Set<string>(),
  owns: () => false,
  ruleKeyOwners: () => new Map<string, string>(),
  textPrefixOwners: () => new Map<string, string | null>(),
});
