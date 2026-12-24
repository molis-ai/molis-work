import "./own-home.js";
import { createHash } from "node:crypto";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, type PluginOwners } from "@molis-ai/molis-work-plugin-runtime";

/** The package digest a test's release lists for a UUID when the definition given carries none: fixed, so a copy matches it too. */
export const listedDigest = (pluginId: string): string => createHash("sha256").update(`listed:${pluginId}`).digest("hex");

/**
 * A definition as the release's package of its UUID (129-6 ②): run in the extension process with the digest the test's list names for it
 * (`listedDigest` unless it carries one). The code still runs in this process: the Runtime asks only who it is.
 */
export function listedPackage<Definition extends PluginDefinition>(definition: Definition, digest = definition.package_digest ?? listedDigest(definition.manifest.plugin_uuid)): Definition {
  return { ...definition, execution: "sandbox", package_digest: digest };
}

/**
 * What a test's Host build owns: a release list of preinstalled packages, one per definition given (its UUID, its package digest as
 * `listedPackage` marks it, and its Manifest), and the platform's own ids named. Nothing a definition says about itself makes it listed.
 * `list` adds one later, as a release ships another package; `unlist` takes one out, as a release that no longer ships it.
 */
export function ownersOf(definitions: readonly Pick<PluginDefinition, "manifest" | "package_digest">[] = [], options: { ids?: Iterable<string>; ruleKeys?: ReadonlyMap<string, string>; textPrefixes?: ReadonlyMap<string, string | null> } = {}): PluginOwners & { readonly ids: Set<string>; list(definition: Pick<PluginDefinition, "manifest" | "package_digest">): void; unlist(pluginId: string): void } {
  const packages = new Map<string, { readonly digest: string; readonly manifest: PluginDefinition["manifest"] }>(), ids = new Set<string>(options.ids ?? []);
  const list = (definition: Pick<PluginDefinition, "manifest" | "package_digest">) => {
    packages.set(definition.manifest.plugin_uuid, { digest: definition.package_digest ?? listedDigest(definition.manifest.plugin_uuid), manifest: definition.manifest });
  };
  definitions.forEach(list);
  return {
    ids,
    preinstalled: {
      has: pluginId => packages.has(pluginId),
      matches: (pluginId, digest, manifestDigest) => {
        const listed = packages.get(pluginId);
        return listed?.digest === digest && pluginManifestDigest(listed.manifest) === manifestDigest;
      },
    },
    ruleKeyOwners: () => options.ruleKeys ?? new Map(),
    textPrefixOwners: () => options.textPrefixes ?? new Map(),
    list,
    unlist: pluginId => { packages.delete(pluginId); },
  };
}

/** Direct Runtime fixtures load no Host build or shipped plugin catalog: the Host owns nothing and preinstalls nothing. Platform fixtures use the actual Host's owners. */
export const ISOLATED_OWNERS: PluginOwners = Object.freeze({
  ids: new Set<string>(),
  preinstalled: Object.freeze({ has: () => false, matches: () => false }),
  ruleKeyOwners: () => new Map<string, string>(),
  textPrefixOwners: () => new Map<string, string | null>(),
});
