import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definitionOrigin } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginOwnerFilesEntry } from "./plugin-owner-files-entries.js";

/**
 * Only the Host's actual definition objects may inherit the Host's per-entry facts. The Runtime hands back its view of such
 * an object (`platformDefinition`: the same object with the platform's frozen Manifest copy), so each lookup asks about the
 * object that view was made from; any other object, a copy included, is not one of the Host's.
 */
export function pluginEntryIdentity() {
  const locales = new WeakMap<PluginDefinition, (definition: PluginDefinition) => PluginTextReader | null>();
  return {
    localePacks: (definition: PluginDefinition) => locales.get(definitionOrigin(definition))?.(definition) ?? null,
    /** The Host's own definition objects, with the per-entry facts they carry. */
    remember(entries: readonly (PluginOwnerFilesEntry & { localePacks?: (definition: PluginDefinition) => PluginTextReader | null })[]) {
      for (const entry of entries) {
        if (entry.localePacks) locales.set(entry.definition, entry.localePacks);
      }
    },
  };
}
